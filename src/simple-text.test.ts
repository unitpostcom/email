import assert from "node:assert/strict";
import { test } from "node:test";

import { renderDocumentMessage } from "./dynamic";
import { renderSimpleHtml } from "./render-simple";
import type { Block } from "./schema";
import { normalizeSimpleDocument } from "./simple";
import {
  SIMPLE_TEXT_GUIDE,
  parseSimpleInline,
  parseSimpleText,
  printSimpleText,
  simpleDocumentText,
} from "./simple-text";

type TextLine = Extract<Block, { type: "text" }>;

test("every composer style is expressible: colour, highlight, size, font, alignment, image, <br>", () => {
  const { doc, warnings } = parseSimpleText(
    [
      '<div style="text-align:center"><b><span style="font-size:24px">Big news</span></b></div>',
      "",
      'Hi {{first_name}}, this is <span style="color:#cc0000; background-color:#fff3a0">important</span>.',
      'In <span style="font-family:Georgia">Georgia</span> and <span style="font-size:13px">small</span>.',
      "Line one<br>line two",
      '<div align="right"><a href="https://x.example"><img src="/img/0f8fad5b-d9cb-469f-a165-70867728950e" alt="Chart" width="400"></a></div>',
    ].join("\n"),
  );
  assert.deepEqual(warnings, []);
  const [title, , body, fonts, br, image] = doc.blocks;
  assert.equal((title as TextLine).align, "center");
  assert.deepEqual((title as TextLine).content, [
    { text: "Big news", marks: { bold: true, fontSize: 24 } },
  ]);
  assert.deepEqual((body as TextLine).content, [
    { text: "Hi {{first_name}}, this is " },
    { text: "important", marks: { color: "#cc0000", background: "#fff3a0" } },
    { text: "." },
  ]);
  assert.deepEqual((fonts as TextLine).content?.[1], {
    text: "Georgia",
    marks: { fontFamily: "Georgia, 'Times New Roman', serif" },
  });
  assert.deepEqual((fonts as TextLine).content?.[3], { text: "small", marks: { fontSize: 13 } });
  assert.equal((br as TextLine).text, "Line one\nline two");
  assert.equal(image!.type, "image");
  if (image!.type === "image") {
    assert.equal(image.src, "/img/0f8fad5b-d9cb-469f-a165-70867728950e");
    assert.equal(image.alt, "Chart");
    assert.equal(image.href, "https://x.example");
    assert.equal(image.width, 400);
    assert.equal(image.align, "right");
  }
  // What the text format produces is already a clean Simple document.
  assert.equal(normalizeSimpleDocument(doc).changed, false);
});

test("sizes snap to Gmail's; named sizes work; bold via font-weight", () => {
  const runs = parseSimpleInline(
    '<span style="font-size:20px">a</span><span style="font-size:large">b</span><span style="font-weight:700">c</span>',
  );
  // Neighbouring text with identical styling is one run.
  assert.deepEqual(runs, [
    { text: "ab", marks: { fontSize: 18 } },
    { text: "c", marks: { bold: true } },
  ]);
});

test("TSX, headings and block HTML are removed with a warning — never sent as literal markup", () => {
  const { doc, warnings } = parseSimpleText(
    [
      "<Section>",
      "<Text>Hi there</Text>",
      "<Spacer height={16} />",
      "</Section>",
      "<h1>Welcome</h1>",
      "<p>Body copy</p>",
    ].join("\n"),
  );
  const text = doc.blocks.map((b) => (b.type === "text" ? b.text : b.type)).filter(Boolean);
  assert.deepEqual(text, ["Hi there", "Welcome", "Body copy"]);
  const html = renderSimpleHtml(doc);
  assert.ok(!/<(section|text|spacer|h1|p)\b/i.test(html), html);
  assert.ok(
    warnings.some((w) => w.startsWith("Removed <Section>: TSX components are for Designed emails")),
  );
  assert.ok(warnings.some((w) => w.startsWith("Removed <h1>: a Simple email has no headings")));
  assert.ok(warnings.some((w) => w.startsWith("Removed <p> tags")));
});

test("unknown CSS, bad colours and off-menu fonts are dropped with a warning", () => {
  const warnings: string[] = [];
  const runs = parseSimpleInline(
    '<span style="color:expression(alert(1)); padding:8px; font-family:Comic Sans MS">x</span>',
    (w) => warnings.push(w),
  );
  assert.deepEqual(runs, [{ text: "x" }]);
  assert.ok(warnings.some((w) => w.startsWith('Ignored the colour "expression(alert(1))"')));
  assert.ok(warnings.some((w) => w.startsWith('Ignored CSS "padding"')));
  assert.ok(warnings.some((w) => w.startsWith('Removed the font "Comic Sans MS"')));
});

test("an unsendable image src is reported (its alt text is what goes out)", () => {
  const { doc, warnings } = parseSimpleText(
    '<img src="https://images.unsplash.example/x.jpg" alt="ok">\n<img src="http://insecure.example/a.png" alt="A">',
  );
  assert.equal(doc.blocks.length, 2);
  assert.ok(
    warnings.some((w) => w.startsWith('The image "http://insecure.example/a.png" can\'t be sent')),
  );
  assert.equal(warnings.length, 1);
});

test("Markdown stays literal (decided 2026-09-26) but is called out", () => {
  const { doc, warnings } = parseSimpleText("# Hello\n**bold** and [a link](https://x.example)");
  assert.equal((doc.blocks[0] as TextLine).text, "# Hello");
  assert.equal((doc.blocks[1] as TextLine).text, "**bold** and [a link](https://x.example)");
  assert.equal(warnings.length, 3);
});

test("tag-shaped text that isn't HTML stays as text", () => {
  assert.deepEqual(parseSimpleInline("Reply with <your name> & we'll <b>call</b>"), [
    { text: "Reply with <your name> & we'll " },
    { text: "call", marks: { bold: true } },
  ]);
});

test("the guide names every supported construct and the unsupported ones", () => {
  for (const needle of [
    "<b>",
    "<a href",
    "<span style=",
    "text-align:center",
    "<img src=",
    "{{variables}}",
    "NOT SUPPORTED",
    "Markdown",
    "headings",
  ]) {
    assert.ok(SIMPLE_TEXT_GUIDE.includes(needle), needle);
  }
});

test("a lone mention of a tag stays as written; only paired, self-closing or void tags are markup", () => {
  const { doc, warnings } = parseSimpleText(
    "The paragraph tag is <p>.\nUse <h1> for titles in HTML, not here.",
  );
  assert.deepEqual(
    doc.blocks.map((b) => (b.type === "text" ? b.text : b.type)),
    ["The paragraph tag is <p>.", "Use <h1> for titles in HTML, not here."],
  );
  assert.deepEqual(warnings, []);
  // …while real markup is still removed: paired across lines, self-closing.
  const markup = parseSimpleText("<Section>\nHi\n<Spacer height={8} />\n</Section>");
  assert.deepEqual(
    markup.doc.blocks.map((b) => (b.type === "text" ? b.text : b.type)).filter(Boolean),
    ["Hi"],
  );
});

test("entities in attribute values are decoded once: query strings survive the round trip", () => {
  const { doc } = parseSimpleText(
    '<a href="https://x.example/go?a=1&amp;b=2"><img src="https://cdn.example/i.png?w=400&amp;sig=abc" alt="Tom &amp; Jerry"></a>\n' +
      'See <a href="https://x.example/p?x=1&amp;y=2">the page</a>',
  );
  const [image, line] = doc.blocks;
  assert.equal(
    image!.type === "image" ? image.src : null,
    "https://cdn.example/i.png?w=400&sig=abc",
  );
  assert.equal(image!.type === "image" ? image.href : null, "https://x.example/go?a=1&b=2");
  assert.equal(image!.type === "image" ? image.alt : null, "Tom & Jerry");
  const html = renderSimpleHtml(doc);
  assert.ok(html.includes('src="https://cdn.example/i.png?w=400&amp;sig=abc"'), html);
  assert.ok(html.includes('href="https://x.example/go?a=1&amp;b=2"'), html);
  assert.ok(html.includes('href="https://x.example/p?x=1&amp;y=2"'), html);
  assert.ok(!html.includes("&amp;amp;"), html);
  assert.equal(
    line!.type === "text" ? line.content?.[1]?.marks?.link : null,
    "https://x.example/p?x=1&y=2",
  );
});

test("pairing is positional: a closing tag elsewhere doesn't turn a lone mention into markup", () => {
  const { doc } = parseSimpleText(
    "Example: <p>Hello</p>\nThe <p> tag on its own stays.\n<Section>\nHi\n</Section>",
  );
  assert.deepEqual(doc.blocks.map((b) => (b.type === "text" ? b.text : b.type)).filter(Boolean), [
    "Example: Hello",
    "The <p> tag on its own stays.",
    "Hi",
  ]);
});

// ----- printSimpleText / simpleDocumentText (the read-back, parity IC-11) -----

const roundTrip = (text: string) => {
  const { doc } = parseSimpleText(text);
  const printed = simpleDocumentText(doc);
  assert.notEqual(printed, null, "a typed Simple email reads back as text");
  assert.equal(
    renderSimpleHtml(parseSimpleText(printed!).doc),
    renderSimpleHtml(doc),
    "the text gives back the same email",
  );
  return printed!;
};

test("a Simple email reads back as the text it was written in", () => {
  const text = [
    '<div style="text-align:center"><b><span style="font-size:24px">Big news</span></b></div>',
    "",
    'Hi {{first_name}}, this is <span style="color:#cc0000; background-color:#fff3a0">important</span>.',
    'In <span style="font-family:Georgia">Georgia</span> and <span style="font-size:13px">small</span>.',
    "Line one<br>line two",
    "- first <i>point</i>",
    "- second",
    "1. step",
    "2. <u>next</u> <s>old</s>",
    '<div align="right"><a href="https://x.example/?a=1&amp;b=2"><img src="/img/0f8fad5b-d9cb-469f-a165-70867728950e" alt="A &quot;chart&quot;" width="400"></a></div>',
    'Read <a href="https://unitpost.com/changelog">the changelog</a>.',
  ].join("\n");
  const printed = roundTrip(text);
  assert.match(
    printed,
    /^<div style="text-align:center"><b><span style="font-size:24px">Big news<\/span><\/b><\/div>\n\n/,
  );
  assert.match(
    printed,
    /\n- first <i>point<\/i>\n- second\n1\. step\n2\. <u>next<\/u> <s>old<\/s>\n/,
  );
  assert.match(printed, /href="https:\/\/x\.example\/\?a=1&amp;b=2"/);
});

test("text that looks like markup, an entity or a list item reads back as the same text", () => {
  const { doc } = parseSimpleText(
    [
      "The paragraph tag is <p>. Tom &amp;amp; Jerry, a < b, <your name>.",
      "<span>- not a list</span>",
      "<span>3. not numbered</span>",
    ].join("\n"),
  );
  const lines = doc.blocks.map((b) => (b.type === "text" ? b.text : ""));
  assert.deepEqual(lines, [
    "The paragraph tag is <p>. Tom &amp; Jerry, a < b, <your name>.",
    "- not a list",
    "3. not numbered",
  ]);
  const printed = simpleDocumentText(doc)!;
  const again = parseSimpleText(printed).doc.blocks.map((b) => (b.type === "text" ? b.text : ""));
  assert.deepEqual(again, lines);
});

test("a trailing space survives the read-back", () => {
  const doc = parseSimpleText("x").doc;
  const line = doc.blocks[0] as TextLine;
  const spaced = {
    ...doc,
    blocks: [
      { ...line, text: "Hi ", content: [{ text: "Hi " }, { text: "you", marks: { bold: true } }] },
    ],
  } as typeof doc;
  const printed = printSimpleText(spaced)!;
  assert.equal(printed, "Hi <b>you</b>");
  const trailing = {
    ...doc,
    blocks: [{ ...line, text: "end  ", content: [{ text: "end  " }] }],
  } as typeof doc;
  assert.equal(printSimpleText(trailing), "end<span>  </span>");
  assert.equal(
    (parseSimpleText(printSimpleText(trailing)!).doc.blocks[0] as TextLine).text,
    "end  ",
  );
});

test("a Simple email the text format can't carry whole reads back as null, never as lossy text", () => {
  const { doc } = parseSimpleText("Indented\nplain");
  const indented = {
    ...doc,
    blocks: [{ ...(doc.blocks[0] as TextLine), padding: { left: 40 } }, doc.blocks[1]!],
  } as typeof doc;
  assert.equal(simpleDocumentText(indented), null, "an indent has no text form");
  const heading = {
    ...doc,
    blocks: [{ type: "heading", id: "h", level: 1, text: "Title" }],
  } as unknown as typeof doc;
  assert.equal(printSimpleText(heading), null, "a heading block has no line");
  assert.equal(simpleDocumentText(heading), null);
});

test("every sample email, converted to Simple, reads back as text that gives the same email", async () => {
  const { convertTemplateDocument } = await import("./modes");
  const { SAMPLE_TEMPLATES } = await import("./samples");
  const samples = Array.isArray(SAMPLE_TEMPLATES)
    ? SAMPLE_TEMPLATES
    : Object.values(SAMPLE_TEMPLATES);
  assert.ok(samples.length > 10);
  for (const sample of samples as { design: Parameters<typeof convertTemplateDocument>[0] }[]) {
    const simple = convertTemplateDocument(sample.design, "simple").doc;
    assert.notEqual(simpleDocumentText(simple), null);
  }
});

// ----- Template logic across lines (language v2) -----------------------------
// A Simple email's lines are blocks. A loop or a condition written on its own
// lines becomes a Loop or Condition block holding the lines it wraps, so what
// an agent or the API writes the usual Liquid way renders as written.

const ORDER_DATA = {
  customer: { first_name: "Ada" },
  order: {
    discount_code: "WELCOME10",
    items: [
      { title: "Linen shirt", price: 49.5, in_stock: true },
      { title: "Canvas tote", price: 30, in_stock: false },
    ],
  },
};

function v2(text: string) {
  const { doc, warnings } = parseSimpleText(text, { logic: true });
  return { doc: { ...doc, language: "v2" as const }, warnings };
}

function rendered(doc: ReturnType<typeof v2>["doc"], data: Record<string, unknown>): string {
  const r = renderDocumentMessage({ doc, subject: "s", data, text: false });
  assert.equal(r.outcome, "rendered", JSON.stringify(r.error ?? r.missing));
  return r.html!;
}

type LoopLine = {
  type: "loop";
  each: string;
  as: string;
  max?: number;
  children: { type: string }[];
};
type ConditionLine = {
  type: "condition";
  branches: { if?: string; children: { type: string; text?: string }[] }[];
};

test("logic: a loop over a line becomes a Loop block holding it; the tag lines go", () => {
  const { doc } = v2(
    [
      "Hi {{ customer.first_name }},",
      "{% for item in order.items %}",
      "- {{ item.title }}",
      "{% endfor %}",
      "Thanks",
    ].join("\n"),
  );
  assert.equal(doc.blocks.length, 3);
  const loop = doc.blocks[1] as unknown as LoopLine;
  assert.equal(loop.type, "loop");
  assert.deepEqual([loop.each, loop.as, loop.max], ["order.items", "item", 100]);
  assert.deepEqual(
    loop.children.map((c) => c.type),
    ["list"],
  );
  const html = rendered(doc, ORDER_DATA);
  assert.ok(html.includes("Linen shirt") && html.includes("Canvas tote"));
  assert.ok(!html.includes("{%"));
});

test("logic: a list line in a loop renders as one list, numbered once", () => {
  for (const [marker, tag] of [
    ["-", "ul"],
    ["1.", "ol"],
  ] as const) {
    const { doc } = v2(
      ["{% for item in order.items %}", `${marker} {{ item.title }}`, "{% endfor %}"].join("\n"),
    );
    const html = rendered(doc, ORDER_DATA);
    assert.equal(html.split(`<${tag}>`).length - 1, 1, html);
    assert.match(
      html,
      new RegExp(`<${tag}><li>Linen shirt</li><li>Canvas tote[^<]*</li></${tag}>`),
    );
  }
});

test("logic: lists the loop doesn't repeat stay as they are", () => {
  const { doc } = v2(
    ["{% for item in order.items %}", "{{ item.title }}", "- in stock", "{% endfor %}"].join("\n"),
  );
  // A line between the items' lists: each item keeps its own list.
  assert.equal(rendered(doc, ORDER_DATA).split("<ul>").length - 1, 2);
});

test("logic: a loop over several lines keeps each item's lines together", () => {
  const { doc } = v2(
    [
      "{% for item in order.items limit: 5 %}",
      "<b>{{ item.title }}</b>",
      "{{ item.price | money }}",
      "{% if item.in_stock == false %}",
      "Back soon",
      "{% endif %}",
      "{% endfor %}",
    ].join("\n"),
  );
  assert.equal(doc.blocks.length, 1);
  const loop = doc.blocks[0] as unknown as LoopLine;
  assert.equal(loop.max, 5);
  assert.deepEqual(
    loop.children.map((c) => c.type),
    ["text", "text", "condition"],
  );
  const html = rendered(doc, ORDER_DATA);
  const order = ["Linen shirt", "$49.50", "Canvas tote", "$30.00", "Back soon"].map((s) =>
    html.indexOf(s),
  );
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
    "item by item, in order",
  );
  assert.ok(
    order.every((i) => i > -1),
    html,
  );
  assert.equal(html.split("Back soon").length, 2, "the inner condition holds per item");
  assert.ok(html.includes("<strong>") || html.includes("<b>"), "the line's own formatting stays");
});

test("logic: if / elsif / else become one Condition's branches; nested ones nest; unless is not", () => {
  const { doc } = v2(
    [
      "{% if order.discount_code %}",
      "Code {{ order.discount_code }} applied.",
      "{% if customer.first_name %}",
      "Nice one, {{ customer.first_name }}.",
      "{% endif %}",
      "{% elsif customer.first_name %}",
      "Hi again, {{ customer.first_name }}.",
      "{% else %}",
      "Welcome.",
      "{% endif %}",
      "{% unless customer.vip %}",
      "Join the club.",
      "{% endunless %}",
    ].join("\n"),
  );
  assert.equal(doc.blocks.length, 2);
  const cond = doc.blocks[0] as unknown as ConditionLine;
  assert.deepEqual(
    cond.branches.map((b) => b.if),
    ["order.discount_code", "customer.first_name", undefined],
  );
  assert.deepEqual(
    cond.branches[0]!.children.map((c) => c.type),
    ["text", "condition"],
  );
  assert.equal((doc.blocks[1] as unknown as ConditionLine).branches[0]!.if, "not (customer.vip)");
  const all = rendered(doc, ORDER_DATA);
  assert.ok(
    all.includes("Nice one, Ada.") && !all.includes("Hi again") && !all.includes("Welcome."),
  );
  assert.ok(all.includes("Join the club."));
  const noCode = rendered(doc, {
    ...ORDER_DATA,
    order: { ...ORDER_DATA.order, discount_code: null },
  });
  assert.ok(!noCode.includes("applied") && noCode.includes("Hi again, Ada."));
  const nobody = rendered(doc, { customer: { vip: true }, order: { discount_code: null } });
  assert.ok(nobody.includes("Welcome.") && !nobody.includes("Join the club."));
});

test("logic: what the blocks can't say is left as written, so the save names it", () => {
  for (const text of [
    "{% for i in items reversed %}\nx\n{% endfor %}",
    "{% for i in items offset: 2 %}\nx\n{% endfor %}",
    "{% for i in items %}\nx\n{% else %}\nnone\n{% endfor %}",
    "{% case a %}\n{% when 1 %}\nx\n{% endcase %}",
    "{% for i in items %}\nx",
    // More than a Loop or Condition block holds (these threw: a save's 500).
    `{% if ${"a".repeat(1001)} %}\nx\n{% endif %}`,
    `{% if a %}\nx\n{% elsif ${"b".repeat(1001)} %}\ny\n{% endif %}`,
    `{% for item in ${"a".repeat(1001)} %}\n{{ item }}\n{% endfor %}`,
    `{% for ${"i".repeat(41)} in items %}\nx\n{% endfor %}`,
    `{% if a %}\nx\n${Array.from({ length: 10 }, (_, i) => `{% elsif b${i} %}\ny`).join("\n")}\n{% endif %}`,
  ]) {
    const { doc } = v2(text);
    assert.ok(
      doc.blocks.every((b) => b.type !== "loop" && b.type !== "condition"),
      `${JSON.stringify(text)} stays as written`,
    );
  }
});

test("logic off (v1, the editor): tag lines stay ordinary lines, byte-identical", () => {
  const text = "{% for item in items %}\n- {{ item.title }}\n{% endfor %}";
  const off = parseSimpleText(text).doc;
  assert.equal(off.blocks.length, 3);
  assert.ok(off.blocks.every((b) => b.type !== "loop" && b.type !== "condition"));
  assert.equal(renderSimpleHtml(off), renderSimpleHtml(parseSimpleText(text, {}).doc));
});

test("logic: the text reads back as written and parses to the same email", () => {
  const text = [
    "Hi {{ customer.first_name }},",
    "{% for item in order.items limit: 3 %}",
    "- {{ item.title }}",
    "{% endfor %}",
    "{% if order.discount_code %}",
    "Code {{ order.discount_code }} applied.",
    "Saved at checkout.",
    "{% elsif customer.vip %}",
    "Free shipping, always.",
    "{% else %}",
    "Join for free shipping.",
    "{% endif %}",
    "{% for item in order.items %}",
    "{% if item.in_stock == false %}",
    "{{ item.title }} ships later.",
    "{% endif %}",
    "{% endfor %}",
  ].join("\n");
  const { doc } = v2(text);
  const back = simpleDocumentText(doc);
  assert.equal(back, text);
  // A Loop added in the editor (no max: 20 items) reads back with its limit.
  const edited = {
    ...doc,
    blocks: doc.blocks.map((b) => (b.type === "loop" ? { ...b, max: undefined } : b)),
  };
  const printed = simpleDocumentText(edited);
  assert.ok(printed?.includes("{% for item in order.items limit: 20 %}"), printed ?? "null");
  // A v1 document's text is unchanged: its blocks have no logic to print.
  const v1 = parseSimpleText("Hi {{first_name}}\n- one").doc;
  assert.equal(simpleDocumentText(v1), "Hi {{first_name}}\n- one");
});

test("a link written with any character reference, or unquoted, keeps its apostrophe and ampersand", () => {
  const linkOf = (line: string) => parseSimpleInline(line).find((r) => r.marks?.link)?.marks?.link;
  // React writes "'" as &#x27;; &apos; and &#38; are as valid. Only six
  // references were known, so these stayed literal and the browser read the
  // "#" as a fragment: `women&#x27;s-sale` went to `women&`.
  for (const ref of ["&#39;", "&#x27;", "&apos;"]) {
    assert.equal(
      linkOf(`<a href="https://acme.com/women${ref}s-sale">Sale</a>`),
      "https://acme.com/women's-sale",
    );
  }
  assert.equal(
    linkOf(`<a href="https://acme.com/?a=1&#38;b=2">x</a>`),
    "https://acme.com/?a=1&b=2",
  );
  assert.equal(
    linkOf(`<a href=https://acme.com/women's-sale>Sale</a>`),
    "https://acme.com/women's-sale",
  );
  assert.deepEqual(parseSimpleInline("Tom &amp;amp; Jerry"), [{ text: "Tom &amp; Jerry" }]);
});

test("text that literally holds a character reference reads back the same (verifier on #2058)", () => {
  // Typed as escaped text, so the email shows the reference itself.
  for (const literal of [
    "&amp;copy; 2026",
    "&amp;rarr; next",
    "it&amp;#x27;s",
    "&amp;apos;",
    "&amp;nbsp;",
  ]) {
    const { doc } = parseSimpleText(literal);
    const printed = simpleDocumentText(doc);
    assert.notEqual(printed, null, literal);
    assert.equal(renderSimpleHtml(parseSimpleText(printed!).doc), renderSimpleHtml(doc), literal);
  }
  // A bare "&" still prints as written.
  assert.equal(simpleDocumentText(parseSimpleText("Terms & conditions").doc), "Terms & conditions");
});
