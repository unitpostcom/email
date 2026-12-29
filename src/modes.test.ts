import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";

import { parseTsx, parseTsxDocument, printTsx, htmlToBlocks, TsxParseError } from "./codec";
import { checkDocumentLogic, renderDocumentMessage } from "./dynamic";
import { convertTemplateDocument, templateEditor } from "./modes";
import { renderToHtml } from "./render";
import { SAMPLE_TEMPLATES } from "./samples";
import { sanitizeEmailHtml } from "./sanitize";
import { EmailDocumentSchema, type Block, type EmailDocument } from "./schema";
import { fromJsx } from "./react";
import { createElement } from "react";
import { Email, Heading, Section, Text } from "./react";

const BODY = `<Section padding-x={24}>
  <Heading level={1}>October, shipped</Heading>
  <Text>Hello {{first_name}}, here is what's new.</Text>
  <Button href="{{cta_url}}">Read more</Button>
</Section>`;

const BRANDED = `<Email background-color="#f5f5f4" body-color="#ffffff" content-width={560} body-padding={0} body-radius={16} body-border-width={1} body-border-color="#e7e5e4" text-color="#191c1f" category="marketing" preview-text="What's new &amp; next">
${BODY}
</Email>`;

describe("<Email> document element (TSX)", () => {
  test("sets the theme, preview text and category in one parse", () => {
    const { doc, warnings } = parseTsxDocument(BRANDED);
    assert.deepEqual(warnings, []);
    assert.equal(doc.theme.backgroundColor, "#f5f5f4");
    assert.equal(doc.theme.contentWidth, 560);
    assert.equal(doc.theme.bodyRadius, 16);
    assert.equal(doc.theme.bodyPadding, 0);
    assert.deepEqual(doc.theme.bodyBorder, { width: 1, color: "#e7e5e4" });
    assert.equal(doc.category, "marketing");
    assert.equal(doc.previewText, "What's new & next");
    assert.equal(doc.blocks.length, 1);
    assert.equal(doc.blocks[0].type, "section");
  });

  // Verifier on #1036: a read's tsx sent back must parse to the same email.
  test('preview text with < > & " prints and parses back unchanged', () => {
    const doc = parseTsx(BODY);
    const previewText = `Save > spend, "now" & <later>`;
    const printed = printTsx({ ...doc, previewText }, { document: true });
    const again = parseTsxDocument(printed);
    assert.deepEqual(again.warnings, []);
    assert.equal(again.doc.previewText, previewText);
    // The same blocks (ids are fresh per parse), nothing spilled into the body.
    assert.equal(printTsx(again.doc), printTsx(doc));
  });

  test("overrides only what it names; the rest of the base theme stays", () => {
    const base = EmailDocumentSchema.parse({
      theme: { linkColor: "#ff0000", contentWidth: 640 },
      category: "transactional",
    });
    const doc = parseTsx(`<Email content-width={480}>${BODY}</Email>`, base);
    assert.equal(doc.theme.contentWidth, 480);
    assert.equal(doc.theme.linkColor, "#ff0000");
    assert.equal(doc.category, "transactional");
  });

  test("without <Email> a fragment parses against the base exactly as before", () => {
    const base = EmailDocumentSchema.parse({ theme: { bodyColor: "#000000" } });
    assert.equal(parseTsx(BODY, base).theme.bodyColor, "#000000");
  });

  test("unknown attributes and invalid values are dropped and reported, never fatal", () => {
    const { doc, warnings } = parseTsxDocument(
      `<Email bg="#000" content-width="wide" category="promo">${BODY}</Email>`,
    );
    assert.equal(doc.theme.contentWidth, 600);
    assert.equal(doc.category, "transactional");
    assert.equal(warnings.length, 3);
    assert.match(warnings.join("\n"), /no `bg` attribute/);
    assert.match(warnings.join("\n"), /`content-width` value isn't valid/);
    assert.match(warnings.join("\n"), /`category` must be/);
  });

  test("a theme object literal works too", () => {
    const doc = parseTsx(`<Email theme={{ bodyColor: "#fafafa", bodyRadius: 8 }}>${BODY}</Email>`);
    assert.equal(doc.theme.bodyColor, "#fafafa");
    assert.equal(doc.theme.bodyRadius, 8);
  });

  test("an unclosed outermost <Email> is an actionable error", () => {
    assert.throws(() => parseTsx(`<Email>${BODY}`), TsxParseError);
  });

  // Backward compatibility: <Email> is only the document element when it is
  // the outermost element. Anywhere else it parses exactly as before ADR-0099.
  test("an <Email> that isn't the outermost element parses exactly as before", () => {
    const inCode = `<Section><Code>import { Email } from "@unitpost/email/react";\n<Email bodyRadius={16}>…</Email></Code></Section>`;
    const doc = parseTsx(inCode);
    assert.equal(doc.theme.bodyRadius, 0);
    const code = (doc.blocks[0] as { children: { type: string; code?: string }[] }).children[0];
    assert.equal(code.type, "code");
    assert.match(code.code!, /<Email bodyRadius=\{16\}>…<\/Email>/);
    // A stray tag after the blocks stays raw HTML, as it always did.
    const stray = parseTsx(`${BODY}</Email>`);
    assert.equal(stray.blocks.at(-1)!.type, "html");
    const later = parseTsx(`${BODY}<Email body-radius={16}></Email>`);
    assert.equal(later.theme.bodyRadius, 0);
    assert.equal(later.blocks.at(-1)!.type, "html");
  });

  test("printTsx({ document: true }) round-trips the whole design", () => {
    for (const sample of SAMPLE_TEMPLATES) {
      const doc = EmailDocumentSchema.parse({
        ...sample.design,
        previewText: `Quote " and & in "${sample.key}"`,
      });
      const printed = printTsx(doc, { document: true });
      assert.match(printed, /^<Email /);
      const again = parseTsx(printed);
      assert.deepEqual(again.theme, doc.theme, sample.key);
      assert.equal(again.previewText, doc.previewText, sample.key);
      assert.equal(again.category, doc.category, sample.key);
      assert.equal(printTsx(again), printTsx(doc), sample.key);
    }
  });

  test("printTsx without options still prints the bare block list (the Code tab)", () => {
    const doc = parseTsx(BRANDED);
    assert.doesNotMatch(printTsx(doc), /<Email/);
  });
});

describe("<Email> document element (React)", () => {
  test("fromJsx reads the same settings from props", () => {
    const doc = fromJsx(
      createElement(
        Email,
        {
          backgroundColor: "#f5f5f4",
          bodyRadius: 16,
          bodyBorderWidth: 1,
          category: "marketing",
          previewText: "Hi",
        },
        createElement(
          Section,
          null,
          createElement(Heading, { level: 1 }, "Hello"),
          createElement(Text, null, "Body"),
        ),
      ),
    );
    assert.equal(doc.theme.backgroundColor, "#f5f5f4");
    assert.equal(doc.theme.bodyRadius, 16);
    assert.deepEqual(doc.theme.bodyBorder, { width: 1 });
    assert.equal(doc.category, "marketing");
    assert.equal(doc.previewText, "Hi");
    assert.equal(doc.blocks[0].type, "section");
    // Same document as the TSX dialect.
    const tsx = parseTsx(
      `<Email background-color="#f5f5f4" body-radius={16} body-border-width={1} category="marketing" preview-text="Hi"><Section><Heading level={1}>Hello</Heading><Text>Body</Text></Section></Email>`,
    );
    assert.deepEqual(doc.theme, tsx.theme);
  });
});

describe("body border", () => {
  test("a bordered card switches to the separate table model and draws a rounded stroke", () => {
    const html = renderToHtml(parseTsx(BRANDED), {}, { showPoweredBy: false });
    const card = /<table[^>]*class="ee-body"[^>]*style="([^"]*)"/.exec(html)?.[1] ?? "";
    assert.match(card, /border-collapse:separate/);
    assert.match(card, /border:1px solid #e7e5e4/);
    assert.match(card, /border-radius:16px/);
  });

  test("no border leaves the card exactly as before (collapse, no stroke)", () => {
    const html = renderToHtml(parseTsx(BODY), {}, { showPoweredBy: false });
    const card = /<table[^>]*class="ee-body"[^>]*style="([^"]*)"/.exec(html)?.[1] ?? "";
    assert.match(card, /border-collapse:collapse/);
    assert.doesNotMatch(card, /(^|;)border:/);
  });

  test("a document className border renders exactly as before (only bodyBorder switches models)", () => {
    const html = renderToHtml(
      parseTsx(`<Email className="border rounded-2xl">${BODY}</Email>`),
      {},
      { showPoweredBy: false },
    );
    const card = /<table[^>]*class="ee-body[^"]*"[^>]*style="([^"]*)"/.exec(html)?.[1] ?? "";
    assert.match(card, /border-collapse:collapse/);
  });

  test("every sample renders byte-identically to its pre-ADR-0099 shape (no bodyBorder → unchanged card)", () => {
    for (const sample of SAMPLE_TEMPLATES) {
      const html = renderToHtml(
        EmailDocumentSchema.parse(sample.design),
        {},
        { showPoweredBy: false },
      );
      assert.doesNotMatch(html, /border-collapse:separate/, sample.key);
    }
  });
});

describe("sanitizer", () => {
  test("a whole email's <title> never becomes body text", () => {
    const { html } = sanitizeEmailHtml(
      "<html><head><title>October Wrapped</title></head><body><p>Hi</p></body></html>",
    );
    assert.doesNotMatch(html, /October Wrapped/);
    assert.match(html, /<p>Hi<\/p>/);
  });
});

describe("template editors", () => {
  const design = parseTsx(BRANDED);
  const code = EmailDocumentSchema.parse({
    blocks: [
      { type: "html", id: "h", html: '<table width="600"><tr><td><h1>Hi</h1></td></tr></table>' },
    ],
  });
  const simple = EmailDocumentSchema.parse({
    compositionMode: "simple",
    blocks: [{ type: "text", id: "t", text: "Hi there" }],
  });

  test("templateEditor tells simple, design and code apart", () => {
    assert.equal(templateEditor(simple), "simple");
    assert.equal(templateEditor(design), "design");
    assert.equal(templateEditor(code), "code");
    assert.equal(templateEditor(EmailDocumentSchema.parse({ blocks: [] })), "design");
    assert.equal(templateEditor(null), "design");
  });

  test("same editor in, same document out", () => {
    assert.equal(convertTemplateDocument(design, "design").doc, design);
  });

  test("Simple -> Design keeps every line, no warnings", () => {
    const { doc, warnings } = convertTemplateDocument(simple, "design");
    assert.equal(templateEditor(doc), "design");
    assert.deepEqual(warnings, []);
    assert.equal(doc.blocks.length, simple.blocks.length);
  });

  test("Design -> Code renders the same email as HTML, keeps variables, no doubled footer or preview", () => {
    const { doc, warnings } = convertTemplateDocument(design, "code");
    assert.equal(templateEditor(doc), "code");
    assert.equal(warnings.length, 1);
    const html = (doc.blocks[0] as { html: string }).html;
    assert.match(html, /\{\{first_name\}\}/);
    assert.match(html, /href="\{\{cta_url\}\}"/);
    assert.doesNotMatch(html, /unsubscribe/i);
    assert.doesNotMatch(html, /What's new/);
    // Category and preview text stay on the document: added once, at send.
    assert.equal(doc.category, "marketing");
    assert.equal(doc.previewText, design.previewText);
    // The shell steps aside around it.
    assert.equal(doc.theme.bodyPadding, 0);
    assert.equal(doc.theme.bodyRadius, 0);
  });

  // Verifier on #1036: the conversion renders without an asset host, so a
  // library image's src stays `/img/{id}`; the send's render resolves it.
  test("Design -> Code keeps library images loadable at send", () => {
    const id = "6a210000-6a21-425c-a627-708f1986a4e3";
    const withImage = parseTsx(`<Section><Image src="/img/${id}" alt="Logo" /></Section>`);
    const { doc } = convertTemplateDocument(withImage, "code");
    assert.match((doc.blocks[0] as { html: string }).html, new RegExp(`src="/img/${id}"`));
    const sent = renderToHtml(doc, {}, { assetBaseUrl: "https://assets.unitpost.com" });
    assert.match(sent, new RegExp(`src="https://assets\\.unitpost\\.com/img/${id}"`));
    assert.doesNotMatch(sent, /src="\/img\//);
    // The same-origin preview (no asset host) is unchanged.
    assert.match(renderToHtml(doc), new RegExp(`src="/img/${id}"`));
  });

  test("Code -> Design rebuilds what maps and says what didn't", () => {
    const { doc, warnings } = convertTemplateDocument(
      convertTemplateDocument(design, "code").doc,
      "design",
    );
    assert.equal(templateEditor(doc), "design");
    const types = doc.blocks.map((b) => b.type);
    assert.ok(types.includes("heading"));
    assert.ok(types.includes("button"));
    assert.match(warnings.join("\n"), /Rebuilt \d+ parts/);
  });

  test("Code that maps to nothing stays Code, with a warning", () => {
    const opaque = EmailDocumentSchema.parse({
      blocks: [{ type: "html", id: "h", html: "<video src=x></video>" }],
    });
    const { doc, warnings } = convertTemplateDocument(opaque, "design");
    assert.equal(doc, opaque);
    assert.match(warnings[0], /stays in Code/);
  });

  test("Design -> Simple flattens with plain-language warnings", () => {
    const { doc, warnings } = convertTemplateDocument(design, "simple");
    assert.equal(templateEditor(doc), "simple");
    assert.ok(warnings.some((w) => /button/.test(w)));
    assert.ok(warnings.some((w) => /heading/.test(w)));
  });

  test("Code -> Simple keeps the words", () => {
    const { doc } = convertTemplateDocument(code, "simple");
    assert.equal(templateEditor(doc), "simple");
    assert.ok(doc.blocks.some((b) => b.type === "text" && b.text.includes("Hi")));
  });
});

describe("htmlToBlocks", () => {
  test("a paragraph's <br> stays a line break (it was a space)", () => {
    const r = htmlToBlocks(`<p>Ann Smith<br>Acme Support<br/>Berlin</p>`);
    const text = r.blocks.find((b) => b.type === "text") as {
      text?: string;
      runs?: { text: string }[];
    };
    const plain = text.text ?? (text.runs ?? []).map((x) => x.text).join("");
    assert.equal(plain, "Ann Smith\nAcme Support\nBerlin");
  });

  test("maps semantic HTML to components and keeps the rest as Html", () => {
    const r = htmlToBlocks(
      `<h2 style="text-align:center">Title</h2><p>Hello <b>you</b>&nbsp;there</p><ul><li>One</li><li>Two</li></ul>` +
        `<p><a href="https://x.test" style="background-color:#111;color:#fff;padding:8px">Go</a></p><hr><img src="https://x.test/a.png" alt="A" width="200"><video></video>`,
    );
    const byType = (t: string) => r.blocks.filter((b) => b.type === t);
    assert.equal((byType("heading")[0] as { align: string }).align, "center");
    assert.equal((byType("text")[0] as { text: string }).text, "Hello you there");
    assert.equal(byType("list").length, 1);
    assert.equal((byType("button")[0] as { backgroundColor: string }).backgroundColor, "#111");
    assert.equal(byType("divider").length, 1);
    assert.equal((byType("image")[0] as { width: number }).width, 200);
    assert.equal(r.kept, 1);
  });

  test("an element holding several images, or an image and copy, is kept as Html: nothing is dropped", () => {
    // Verifier on #1036: an image-only paragraph with two images became one
    // Image block and the second image was dropped without a warning.
    const two = `<p><a href="https://x.test/a"><img src="https://x.test/a.png" alt="A"></a><img src="https://x.test/b.png" alt="B"></p>`;
    const r = htmlToBlocks(two);
    assert.equal(r.blocks.filter((b) => b.type === "image").length, 0);
    assert.equal(r.kept, 1);
    const kept = JSON.stringify(r.blocks);
    assert.ok(kept.includes("a.png") && kept.includes("b.png"), "both images survive");
    // An image beside copy is kept too: a Text block can't hold it.
    const mixed = htmlToBlocks(
      `<p>Hello <img src="https://x.test/logo.png" alt="Logo"></p><h2>Title <img src="https://x.test/i.png"></h2>`,
    );
    // (Adjacent kept elements share one Html block.)
    assert.deepEqual(
      mixed.blocks.map((b) => b.type),
      ["html"],
    );
    assert.equal(mixed.kept, 2);
    assert.ok(
      JSON.stringify(mixed.blocks).includes("logo.png") &&
        JSON.stringify(mixed.blocks).includes("Hello"),
    );
    // One image in a paragraph or a link still becomes an Image block.
    const one = htmlToBlocks(
      `<p><a href="https://x.test/a"><img src="https://x.test/a.png" alt="A"></a></p>`,
    );
    assert.deepEqual(
      one.blocks.map((b) => b.type),
      ["image"],
    );
    assert.equal((one.blocks[0] as { href?: string }).href, "https://x.test/a");
  });

  test("a whole email's head never becomes copy", () => {
    const r = htmlToBlocks(
      "<!doctype html><html><head><title>T</title><style>p{}</style></head><body><p>Body</p></body></html>",
    );
    assert.deepEqual(
      r.blocks.map((b) => (b as { text?: string }).text),
      ["Body"],
    );
  });
});

// Every design surface agrees: an <Email> TSX design printed for read-back and
// parsed again renders byte-identically.
test("read-back TSX re-renders identically", () => {
  const doc: EmailDocument = parseTsx(BRANDED);
  const again = parseTsx(printTsx(doc, { document: true }));
  const strip = (h: string) => h.replace(/data-block-id="[^"]*"/g, "");
  assert.equal(
    strip(renderToHtml(again, {}, { showPoweredBy: false })),
    strip(renderToHtml(doc, {}, { showPoweredBy: false })),
  );
});

// Review 2026-12-23: Code to Simple left `{% for %}` and `{% endfor %}` on lines
// of their own, which never closed, so the template couldn't be published.
test("Code to Simple turns a list's {% for %} into a Loop, as Code to Design does", () => {
  const code = EmailDocumentSchema.parse({
    version: 5,
    language: "v2",
    category: "transactional",
    blocks: [
      {
        id: "h",
        type: "html",
        html: "<p>Your order</p><ul>{% for i in items %}<li>{{ i.title }}</li>{% endfor %}</ul>",
      },
    ],
  });
  const { doc } = convertTemplateDocument(code, "simple");
  assert.deepEqual(checkDocumentLogic(doc).problems, []);
  const loop = doc.blocks.find((b) => b.type === "loop");
  assert.equal(loop?.type === "loop" && loop.each, "items");
  const out = renderDocumentMessage({
    doc,
    data: { items: [{ title: "Cap" }, { title: "Tee" }] },
    html: {},
    text: false,
  });
  assert.match(out.html ?? "", /Cap[\s\S]*Tee/);
  assert.doesNotMatch(out.html ?? "", /\{%/);
});

// Audit 2026-12-25: tags in an HTML, Markdown or Code block inside a Condition
// or a Loop stayed on lines of their own there, so the Simple email couldn't be
// published. At the top level they were lifted after the blank lines went in,
// which doubled them.
test("tags on lines of their own become blocks at any depth, one blank line apart", () => {
  const list = "{% for i in items %}\n<p>{{ i.title }}</p>\n{% endfor %}";
  const sources: [string, object][] = [
    ["html", { type: "html", id: "x", html: list }],
    [
      "table",
      {
        type: "html",
        id: "x",
        html: "<table>\n{% for i in items %}\n<tr><td>{{ i.title }}</td></tr>\n{% endfor %}\n</table>",
      },
    ],
    [
      "markdown",
      {
        type: "markdown",
        id: "x",
        markdown: "{% for i in items %}\n\n{{ i.title }}\n\n{% endfor %}",
      },
    ],
    ["code", { type: "code", id: "x", code: "{% for i in items %}\n{{ i.title }}\n{% endfor %}" }],
  ];
  const text = (id: string) => ({ type: "text", id, text: id.toUpperCase() });
  const within = (block: object) => ({
    type: "condition",
    id: "c",
    branches: [{ if: "vip", children: [block] }, { children: [text("no")] }],
  });
  const data = { vip: true, items: [{ title: "Cap" }, { title: "Tee" }] };
  for (const [name, source] of sources)
    for (const block of [
      source,
      within(source),
      { type: "section", id: "s", children: [within(source)] },
    ]) {
      const design = EmailDocumentSchema.parse({
        version: 5,
        language: "v2",
        category: "transactional",
        blocks: [text("a"), block, text("z")],
      });
      const { doc } = convertTemplateDocument(design, "simple");
      assert.deepEqual(checkDocumentLogic(doc).problems, [], name);
      const lines = (from: EmailDocument, vip = true) =>
        [
          ...renderDocumentMessage({
            doc: from,
            data: { ...data, vip },
            html: { showPoweredBy: false },
          }).html!.matchAll(/<div>(.*?)<\/div>/g),
        ].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
      assert.deepEqual(lines(doc), ["A", "", "Cap", "", "Tee", "", "Z"], name);
      if (block !== source) assert.deepEqual(lines(doc, false), ["A", "", "NO", "", "Z"], name);
      const back = convertTemplateDocument(
        convertTemplateDocument(doc, "design").doc,
        "simple",
      ).doc;
      const read = ({ blocks }: EmailDocument) =>
        JSON.stringify(blocks).replace(/"id":"[^"]*"/g, "");
      assert.equal(read(back), read(doc), name);
    }
});

test("Design to Simple and back keeps a Loop and the Condition after it", () => {
  const design = EmailDocumentSchema.parse({
    version: 5,
    language: "v2",
    category: "transactional",
    blocks: [
      {
        type: "loop",
        id: "l",
        each: "items",
        as: "item",
        max: 2,
        children: [{ type: "text", id: "t", text: "{{ item.title }}" }],
      },
      {
        type: "condition",
        id: "c",
        branches: [
          {
            if: "items.size > 2",
            children: [{ type: "link", id: "k", text: "See all", href: "https://s.test/all" }],
          },
        ],
      },
    ],
  });
  const simple = convertTemplateDocument(design, "simple").doc;
  assert.deepEqual(checkDocumentLogic(simple).problems, []);
  const back = convertTemplateDocument(simple, "design").doc;
  for (const doc of [simple, back]) {
    const out = (n: number) =>
      renderDocumentMessage({
        doc,
        data: { items: ["Cap", "Tee", "Mug"].slice(0, n).map((title) => ({ title })) },
        html: {},
      }).html ?? "";
    assert.match(out(3), /Cap[\s\S]*Tee[\s\S]*href="https:\/\/s\.test\/all"[^>]*>See all/);
    assert.doesNotMatch(out(3), /Mug/);
    assert.match(out(2), /Cap[\s\S]*Tee/);
    assert.doesNotMatch(out(2), /See all/);
  }
});

// Audit 2026-12-25: HTML reads `{% endfor %} {% if … %}` as one piece of text,
// so a Loop with a Condition right after it came back from Code as loose tags
// and the email couldn't be sent.
describe("two tags on one line of HTML", () => {
  const parse = (blocks: unknown[]) =>
    EmailDocumentSchema.parse({ version: 5, language: "v2", category: "transactional", blocks });
  const words = (doc: EmailDocument, data: Record<string, unknown>) => {
    const out = renderDocumentMessage({ doc, data, html: { showPoweredBy: false } });
    assert.equal(out.outcome, "rendered", JSON.stringify(out.error));
    return out.text!.split(/\s*\n\s*/).filter(Boolean);
  };
  const list = (n: number) => ({
    items: ["Cap", "Tee", "Mug"].slice(0, n).map((title) => ({ title })),
    url: "https://s.test/all",
  });

  test("a Loop and the Condition after it come back from Code as blocks", () => {
    const text = (id: string, say: string) => ({ type: "text", id, text: say });
    const design = parse([
      text("a", "Your order"),
      {
        type: "loop",
        id: "l",
        each: "items",
        as: "item",
        max: 2,
        children: [
          {
            type: "row",
            id: "r",
            columns: [{ type: "column", id: "c", children: [text("t", "{{ item.title }}")] }],
          },
        ],
      },
      {
        type: "condition",
        id: "c1",
        branches: [
          {
            if: "items.size > 2",
            children: [{ type: "link", id: "k", text: "See all", href: "{{ url }}" }],
          },
          { children: [text("o", "That's all.")] },
        ],
      },
      text("z", "Thanks"),
    ]);
    const code = convertTemplateDocument(design, "code").doc;
    for (const to of ["design", "simple"] as const) {
      const back = convertTemplateDocument(code, to).doc;
      assert.deepEqual(checkDocumentLogic(back).problems, []);
      const shape = back.blocks.map((b) => b.type).filter((t) => t !== "text");
      assert.deepEqual(shape, ["loop", "condition"], to);
      for (const n of [3, 2, 0]) assert.deepEqual(words(back, list(n)), words(design, list(n)));
    }
  });

  test("words between tags stay, and tags that close on their line stay text", () => {
    const html = (body: string) =>
      convertTemplateDocument(parse([{ type: "html", id: "h", html: body }]), "design").doc;
    const around = html(
      "<h1>Hi</h1>{% if vip %} Thank you {% else %} Join us {% endif %} {% for i in items %} One {{ i.title }} {% endfor %} Bye",
    );
    assert.deepEqual(
      around.blocks.map((b) => (b.type === "text" ? b.text : b.type)),
      [
        "heading",
        "{% if vip %} Thank you {% else %} Join us {% endif %} {% for i in items %} One {{ i.title }} {% endfor %} Bye",
      ],
    );
    const across = html(
      "<h1>Hi</h1>{% if vip %} Thank you <hr> {% else %} Join us <hr>{% endif %} Bye",
    );
    assert.deepEqual(checkDocumentLogic(across).problems, []);
    assert.deepEqual(words(across, { vip: true }), ["Hi", "Thank you", "———", "Bye"]);
    assert.deepEqual(words(across, { vip: false }), ["Hi", "Join us", "———", "Bye"]);
  });

  test("a line whose tags can't be blocks is left as it was", () => {
    const doc = convertTemplateDocument(
      parse([{ type: "html", id: "h", html: "<h1>Hi</h1>{% endfor %} {% if a %}<hr>" }]),
      "design",
    ).doc;
    const lines = doc.blocks.flatMap((b) => (b.type === "text" ? [b.text] : []));
    assert.deepEqual(lines, ["{% endfor %} {% if a %}"]);
  });
});

// Found on dev, 2026-12-26: Design -> Simple dropped every Condition and Loop
// with its text, and the report didn't say so.
describe("Design to Simple keeps template logic", () => {
  const { doc: parsed } = parseTsxDocument(`<Email category="transactional">
<Section padding-x={24}>
  <Text>Thanks</Text>
  <Condition><Branch if="vip == true"><Text>VIP: 30% off</Text></Branch><Branch><Text>Welcome</Text></Branch></Condition>
</Section>
<Loop each="items" as="item"><Row><Column><Text>{{ item.name }}</Text></Column><Column><Text>{{ item.price }}</Text></Column></Row></Loop>
<Condition if="note != blank"><Spacer height={20} /></Condition>
</Email>`);
  const { doc, warnings } = convertTemplateDocument(
    EmailDocumentSchema.parse({ ...parsed, language: "v2" }),
    "simple",
  );
  const text = (data: Record<string, unknown>) => {
    const sent = renderDocumentMessage({ doc, subject: "S", data });
    assert.equal(sent.outcome, "rendered");
    return sent.text ?? "";
  };
  const items = [
    { name: "Mug", price: "$8" },
    { name: "Tea", price: "$5" },
  ];

  test("each reader gets their own branch, and every item", () => {
    const vip = text({ vip: true, items });
    assert.match(vip, /Thanks[\s\S]*VIP: 30% off[\s\S]*Mug[\s\S]*\$8[\s\S]*Tea[\s\S]*\$5/);
    assert.doesNotMatch(vip, /Welcome/);
    assert.match(text({ vip: false, items: [] }), /Welcome/);
  });

  test("a Condition with nothing to read goes, and the result is a clean Simple email", () => {
    assert.equal(doc.blocks.filter((b) => b.type === "condition").length, 1);
    assert.deepEqual(convertTemplateDocument(doc, "simple").warnings, []);
    assert.ok(warnings.some((w) => w.includes("column row")));
  });
});

// Found on dev, 2026-12-26: a receipt's loop followed by its discount line, or a
// Condition at the end of a column, came back from Code with a tag never closed.
test("Design to Code and on to Design or Simple keeps logic that sits side by side", () => {
  const { doc } = parseTsxDocument(`<Email category="transactional">
<Loop each="items" as="item"><Row><Column><Text>{{ item.name }}</Text><Condition if="item.sale == true"><Text>Sale</Text></Condition></Column><Column><Text>{{ item.price }}</Text></Column></Row></Loop>
<Condition if="discount != blank"><Text>Discount {{ discount }}</Text></Condition>
</Email>`);
  const code = convertTemplateDocument(
    EmailDocumentSchema.parse({ ...doc, language: "v2" }),
    "code",
  ).doc;
  const items = [
    { name: "Mug", price: "$8", sale: true },
    { name: "Tea", price: "$5", sale: false },
  ];
  for (const to of ["design", "simple"] as const) {
    const back = convertTemplateDocument(code, to).doc;
    const sent = renderDocumentMessage({
      doc: back,
      subject: "S",
      data: { items, discount: "$1" },
    });
    assert.equal(sent.outcome, "rendered", to);
    assert.match(sent.text ?? "", /^Mug\s+Sale\s+\$8\s+Tea\s+\$5\s+Discount \$1$/, to);
    const none = renderDocumentMessage({ doc: back, subject: "S", data: { items: [items[1]] } });
    assert.match(none.text ?? "", /^Tea\s+\$5$/, to);
  }
});

// Second reader and verifier of the audit fixes, 2026-12-26: what shares a line
// with a tag once HTML has become lines.
describe("tags that share a line with other content", () => {
  const convert = (blocks: unknown[], to: "design" | "simple") =>
    convertTemplateDocument(
      EmailDocumentSchema.parse({ language: "v2", category: "transactional", blocks }),
      to,
    ).doc;
  const sent = (doc: ReturnType<typeof convert>, data: Record<string, unknown>) => {
    const out = renderDocumentMessage({ doc, subject: "S", data });
    assert.equal(out.outcome, "rendered");
    return (out.text ?? "").split(/\s*\n\s*/).filter(Boolean);
  };
  const html = (source: string) => [{ id: "h", type: "html", html: source }];
  const items = [
    { name: "Mug", price: "$8" },
    { name: "Tea", price: "$5", free: true },
  ];

  for (const to of ["design", "simple"] as const) {
    test(`to ${to}: an ordinary receipt table, bold names and all`, () => {
      const doc = convert(
        html(
          "<p>Order</p><table>{% for i in items %}<tr><td><b>{{ i.name }}</b></td><td>{% if i.free %}Free{% else %}{{ i.price }}{% endif %}</td></tr>{% endfor %}</table><p>Bye</p>",
        ),
        to,
      );
      assert.equal(doc.blocks.filter((b) => b.type === "loop").length, 1);
      assert.match(sent(doc, { items }).join(" "), /^Order Mug \$8 Tea Free Bye$/);
      assert.deepEqual(sent(doc, { items: [] }), ["Order", "Bye"]);
    });

    test(`to ${to}: a closing tag, then a whole condition and text on its line`, () => {
      const doc = convert(
        html("{% if vip %}<p>VIP</p>{% endif %}{% if a %}A{% endif %} for you<p>End</p>"),
        to,
      );
      assert.deepEqual(sent(doc, { vip: true, a: true }), ["VIP", "A for you", "End"]);
      assert.deepEqual(sent(doc, {}), ["for you", "End"]);
    });

    test(`to ${to}: {% raw %}, {% comment %} and {% case %} lines stay whole`, () => {
      const lines = {
        "{% raw %}{% if x %}{% endif %}{% endraw %}": "{% if x %}{% endif %}",
        "{% comment %}{% if x %}{% endcomment %}note": "note",
        "{% case a %}{% when 1 %}One{% else %}Other{% endcase %}": "One",
      };
      for (const [line, shown] of Object.entries(lines)) {
        const doc = convert(html(`{% if vip %}<p>VIP</p>{% endif %}<p>${line}</p><p>End</p>`), to);
        assert.deepEqual(sent(doc, { vip: true, a: 1 }), ["VIP", shown, "End"], line);
      }
    });
  }

  test("a bold tag still opens its block, and hundreds inside each other don't throw", () => {
    const bold = convert(html("<b>{% if vip %}</b><p>VIP</p>{% endif %}<p>End</p>"), "simple");
    assert.deepEqual(sent(bold, { vip: true }), ["VIP", "End"]);
    const deep = html(`${"{% if a %}".repeat(900)}<p>x</p>${"{% endif %}".repeat(900)}`);
    assert.doesNotThrow(() => convert(deep, "simple"));
  });

  test("to simple: a Condition block's own HTML and Markdown keep their loops", () => {
    const inside = (child: Record<string, unknown>) =>
      convert(
        [
          {
            id: "c",
            type: "condition",
            branches: [{ if: "vip", children: [{ id: "x", ...child }] }],
          },
        ],
        "simple",
      );
    const list = inside({
      type: "html",
      html: "<ul>{% for i in items %}<li>{{ i.name }}</li>{% endfor %}</ul>",
    });
    assert.match(sent(list, { vip: true, items }).join(" "), /Mug.*Tea/);
    const note = inside({
      type: "markdown",
      markdown: "{% if note %}\n\nNote {{ note }}\n\n{% endif %}",
    });
    assert.deepEqual(sent(note, { vip: true, note: "N" }), ["Note N"]);
    assert.deepEqual(sent(note, { vip: true }), []);
  });
});

// Lines typed close together in Simple came back from Design (or Code) with a
// blank line between each (found 2026-12-27).
test("a Simple email that only visited Design or Code comes back line for line", () => {
  const line = (text: string) => ({ type: "text", id: randomUUID(), text, marginBottom: 0 });
  const simple = EmailDocumentSchema.parse({
    version: 5,
    language: "v2",
    compositionMode: "simple",
    blocks: [
      line("Hi Ann,"),
      line("two tight lines"),
      line(""),
      line(""),
      { type: "list", id: randomUUID(), items: [{ text: "a" }, { text: "b" }], marginBottom: 0 },
      line("after the list"),
      line(""),
      line("Best,"),
      line("Mike"),
    ],
  });
  const lines = (doc: EmailDocument) =>
    doc.blocks.map((b) => (b.type === "text" ? b.text : b.type));
  const inDesign = convertTemplateDocument(simple, "design").doc;
  // The Code tab shows the design as tsx and reads it back.
  const inCode = parseTsxDocument(printTsx(inDesign), inDesign).doc;
  for (const doc of [inDesign, inCode]) {
    assert.deepEqual(lines(convertTemplateDocument(doc, "simple").doc), lines(simple));
  }
});

test("a designed line's own space still becomes one blank line in Simple", () => {
  const text = (words: string, marginBottom: number) => ({
    type: "text",
    id: randomUUID(),
    text: words,
    marginBottom,
  });
  const designed = EmailDocumentSchema.parse({
    version: 5,
    blocks: [
      text("Spaced", 16),
      text("Tight", 0),
      text("Under it", 0),
      { type: "button", id: randomUUID(), text: "Open", href: "https://example.com" },
      text("Last", 0),
    ],
  });
  const { doc } = convertTemplateDocument(designed, "simple");
  assert.deepEqual(
    doc.blocks.map((b) => (b.type === "text" ? b.text : b.type)),
    ["Spaced", "", "Tight", "Under it", "", "Open", "", "Last"],
  );
});

test("a Simple email with loops only visited Design or Code: line for line too", () => {
  const line = (text: string) => ({ type: "text", id: randomUUID(), text, marginBottom: 0 });
  const loop = (...children: object[]) => ({
    type: "loop",
    id: randomUUID(),
    each: "order.items",
    as: "item",
    max: 3,
    children,
  });
  const when = (...children: object[]) => ({
    type: "condition",
    id: randomUUID(),
    branches: [{ if: "order.items.size > 3", children }],
  });
  const outline = (blocks: Block[]): unknown[] =>
    blocks.map((b) =>
      b.type === "text"
        ? b.text
        : b.type === "loop"
          ? [b.max, ...outline(b.children as Block[])]
          : b.type === "condition"
            ? b.branches.map((x) => [x.if, ...outline(x.children as Block[])])
            : b.type,
    );
  const emails: Record<string, object[]> = {
    "items apart": [
      line("Hi"),
      loop(line(""), line("{{ item.name }}"), line("{{ item.price }}")),
      when(line(""), line("See all")),
      line(""),
      line("Bye"),
    ],
    "items close together": [line("Hi"), loop(line("{{ item.name }}")), line("Bye")],
    "the loop ends the email": [line("Hi"), line(""), loop(line("{{ item.name }}"), line(""))],
    "nothing in them yet": [line("Hi"), loop(line("")), when(), line("Bye")],
  };
  for (const [name, blocks] of Object.entries(emails)) {
    const simple = EmailDocumentSchema.parse({
      version: 5,
      language: "v2",
      compositionMode: "simple",
      blocks,
    });
    const inDesign = convertTemplateDocument(simple, "design").doc;
    const inCode = parseTsxDocument(printTsx(inDesign), inDesign).doc;
    for (const doc of [inDesign, inCode]) {
      const back = convertTemplateDocument(doc, "simple").doc;
      assert.deepEqual(outline(back.blocks), outline(simple.blocks), name);
    }
  }
});

test("between designed lines a Loop or a Condition holds its own blank line", () => {
  const text = (words: string, marginBottom: number) => ({
    type: "text",
    id: randomUUID(),
    text: words,
    marginBottom,
  });
  const between = (block: object) => {
    const blocks = [text("Hi", 16), { id: randomUUID(), ...block }, text("Bye", 16)];
    const doc = EmailDocumentSchema.parse({ version: 5, language: "v2", blocks });
    const inside = (children: Block[]) =>
      children.map((c) => (c.type === "text" ? c.text : c.type));
    return convertTemplateDocument(doc, "simple").doc.blocks.map((b) =>
      b.type === "loop"
        ? inside(b.children as Block[])
        : b.type === "condition"
          ? inside(b.branches[0]!.children as Block[])
          : b.type === "text" && b.text,
    );
  };
  // Close-set lines too: outside it, the blank line would double when nothing shows.
  for (const space of [0, 16]) {
    const children = [text("item", space)];
    const loop = { type: "loop", each: "order.items", as: "item", children };
    const when = { type: "condition", branches: [{ if: "vip", children }] };
    assert.deepEqual(between(loop), ["Hi", ["", "item"], "", "Bye"]);
    assert.deepEqual(between(when), ["Hi", ["", "item"], "", "Bye"]);
  }
  const apart = [text("", 0), text("item", 0)];
  assert.deepEqual(between({ type: "loop", each: "order.items", as: "item", children: apart }), [
    "Hi",
    ["", "item"],
    "",
    "Bye",
  ]);
});

// A List block holds only items. HTML with more in it than that stays HTML: a
// condition around an item was dropped, so "members only" reached everyone
// (release tests 2026-12-28).
describe("Code to Design keeps what stands between list items", () => {
  const code = (html: string) =>
    EmailDocumentSchema.parse({
      version: 5,
      language: "v2",
      category: "transactional",
      blocks: [{ type: "html", id: randomUUID(), html, marginBottom: 0 }],
    });
  const words = (doc: EmailDocument, data: Record<string, unknown>) => {
    const out = renderDocumentMessage({ doc, data, html: { showPoweredBy: false } });
    assert.equal(out.outcome, "rendered", JSON.stringify(out.error));
    return out.text!.replace(/\s+/g, " ").trim();
  };

  for (const [name, list] of [
    ["a condition", "<ul><li>All</li>{% if vip %}<li>Members only</li>{% endif %}</ul>"],
    ["a loop", "<ol>{% for x in items %}<li>{{ x }}</li>{% endfor %}</ol>"],
    [
      "a condition in a list in a list",
      "<ul><li>All<ul>{% if vip %}<li>In</li>{% endif %}</ul></li></ul>",
    ],
    ["words outside an item", "<ul>First <li>One</li></ul>"],
    ["items nobody closed", "<ul><li>One<li>Two</ul>"],
  ] as const) {
    test(name, () => {
      const before = code(`<h1>Title</h1>${list}`);
      const { doc, warnings } = convertTemplateDocument(before, "design");
      assert.equal(templateEditor(doc), "design");
      for (const vip of [true, false])
        assert.equal(
          words(doc, { vip, items: ["A", "B"] }),
          words(before, { vip, items: ["A", "B"] }),
        );
      assert.match(warnings.join(" "), /Kept 1 part as raw HTML/);
    });
  }

  test("a list with only items becomes a List block", () => {
    const { doc } = convertTemplateDocument(
      code("<h1>Title</h1><ul>\n<!-- a -->\n<li>One{% if vip %} more{% endif %}</li>\n</ul>"),
      "design",
    );
    assert.deepEqual(
      doc.blocks.map((b) => b.type),
      ["heading", "list"],
    );
  });
});
