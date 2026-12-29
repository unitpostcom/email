import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import {
  EmailDocumentSchema,
  FONT_STACKS,
  createBlock,
  lintEmailDesign,
  parseSimpleText,
  parseTsx,
  parseTsxDocument,
  printTsx,
  renderTemplatePreview,
  removedStylesheetsNote,
  renderSimpleHtml,
  renderToHtml,
  sanitizeEmailHtml,
  type EmailDocument,
} from "./index";
import {
  WEB_FONTS,
  brandFontStack,
  canonicalFontStack,
  documentFontNotes,
  documentFontStacks,
  loadWebFonts,
  ownFontStack,
  parseWebFontStack,
  unloadedFontName,
  webFontFaceCss,
  webFontStack,
  webFontsIn,
  withCanonicalFonts,
  withFallbackFonts,
} from "./web-fonts";
import { convertTemplateDocument } from "./modes";

// Arial picked by hand: what templates written before 2026-12-28 hold.
const INTER = "'Inter', Arial, Helvetica, sans-serif";
// What a sans font starts with: the reader's system font.
const INTER_NEW = `'Inter', ${FONT_STACKS[0].value}`;
const PLAYFAIR = "'Playfair Display', Georgia, 'Times New Roman', serif";

const faces = (html: string) =>
  [...html.matchAll(/@font-face\{font-family:'([^']+)';[^}]*?font-weight:(\d+);/g)].map(
    (m) => `${m[1]} ${m[2]}`,
  );
const email = (tsx: string) => renderToHtml(parseTsx(tsx));

test("the catalog: every font starts at 400 over one of our email-safe stacks", () => {
  assert.equal(WEB_FONTS.length, 32);
  const safe = new Set<string>(FONT_STACKS.map((f) => f.value));
  for (const font of WEB_FONTS) {
    assert.equal(font.weights[0], 400, font.family);
    assert.ok(safe.has(font.fallback), font.family);
    assert.equal(parseWebFontStack(webFontStack(font.family))?.font, font);
    assert.equal(webFontFaceCss(font).match(/@font-face/g)?.length, font.weights.length);
  }
});

// Emails load these files for as long as they are read, from our own server
// (ADR-0300): every one we ever served has to stay, as it was. The public
// unitpostcom/email repo is this package alone, with no apps/web to check;
// skip only there, so a missing folder still fails here.
const web = path.resolve(import.meta.dirname, "../../../apps/web");
const standalone = !existsSync(web) && "no apps/web: the public package repo hosts no fonts";
test(
  "the files: every one ever served is there, unchanged, with its licence",
  { skip: standalone },
  () => {
    const dir = path.join(web, "public/email-assets/fonts");
    const served = readFileSync(
      path.resolve(import.meta.dirname, "../scripts/web-fonts.sha256"),
      "utf8",
    );
    const sums = new Map(
      served
        .trim()
        .split("\n")
        .map((line) => line.split("  ").reverse() as [string, string]),
    );
    for (const [file, sum] of sums)
      assert.equal(
        createHash("sha256")
          .update(readFileSync(path.join(dir, file)))
          .digest("hex"),
        sum,
        `${file} changed: sent emails load it`,
      );
    assert.deepEqual(readdirSync(dir).sort(), ["LICENSE.md", ...sums.keys()].sort());

    const licence = readFileSync(path.join(dir, "LICENSE.md"), "utf8");
    for (const font of WEB_FONTS) {
      assert.ok(licence.includes(`- **${font.family}**: Copyright `), font.family);
      for (const [, url] of webFontFaceCss(font).matchAll(/url\(([^)]+)\)/g)) {
        assert.match(
          url!,
          /^https:\/\/www\.unitpost\.com\/email-assets\/fonts\/[a-z0-9]+-v\d+-\d00\.woff2$/,
        );
        assert.ok(sums.has(path.basename(url!)), url);
      }
    }
  },
);

test("no web font: the email has nothing of ours in it", () => {
  for (const { value } of FONT_STACKS) {
    const html = email(`<Email font-family="${value}"><Heading>Hi</Heading></Email>`);
    assert.doesNotMatch(html, /@font-face|email-assets\/fonts|up-f-/, value);
  }
});

test("a font only named, as templates before web fonts do, doesn't load", () => {
  for (const stack of [
    "Inter, Arial, Helvetica, sans-serif",
    "'Inter', sans-serif",
    "'Inter', Arial, sans-serif",
    "Inter",
    "'Not A Font', Arial, Helvetica, sans-serif",
  ]) {
    const html = email(`<Email font-family="${stack}"><Text>Hi</Text></Email>`);
    assert.doesNotMatch(html, /@font-face|up-f-/, stack);
    assert.match(html, /<\/style>\n<\/head>/);
  }
});

test("one font: only the weights the email uses, in a style of its own", () => {
  const html = email(`<Email font-family="${INTER}"><Text>Hi there</Text></Email>`);
  assert.deepEqual(faces(html), ["Inter 400"]);
  assert.match(html, /<!--\[if !mso\]><!--><style>@font-face\{[^<]+\}<\/style><!--<!\[endif\]-->/);
  assert.match(
    html,
    /font-display:swap;src:url\(https:\/\/www\.unitpost\.com\/email-assets\/fonts\/inter-/,
  );
  assert.ok(html.indexOf("@font-face") < html.indexOf("</head>"));
  // The rest of the email's rules are in their own <style>, before it.
  assert.equal(html.match(/<style>/g)?.length, 4);
});

test("several weights and fonts", () => {
  const html = email(
    `<Email font-family="${INTER}" heading-font-family="${PLAYFAIR}">
       <Heading level={1}>Title</Heading>
       <Text font-weight="600">Semi</Text>
       <Text>Plain and <strong>bold</strong></Text>
     </Email>`,
  );
  assert.deepEqual(faces(html).sort(), [
    "Inter 400",
    "Inter 600",
    "Inter 700",
    "Playfair Display 400",
    "Playfair Display 600",
    "Playfair Display 700",
  ]);
  assert.match(html, /<h1[^>]*font-family:'Playfair Display', Georgia/);
  assert.match(html, /<p[^>]*font-family:'Inter', Arial/);
});

test("a weight the font has no file for takes the nearest one", () => {
  const of = (family: string, weights: number[]) =>
    faces(
      webFontFaceCss(
        WEB_FONTS.find((f) => f.family === family)!,
        weights,
      ),
    );
  assert.deepEqual(of("Lato", [500]), ["Lato 400"]);
  assert.deepEqual(of("Lato", [600]), ["Lato 700"]);
  assert.deepEqual(of("Bebas Neue", [400, 700]), ["Bebas Neue 400"]);
  assert.deepEqual(of("Inter", [100, 900]), ["Inter 400", "Inter 700"]);
});

test("Outlook for Windows: never sees the font files, and gets the fallback by class", () => {
  const html = email(
    `<Email font-family="${INTER}">
       <Heading font-family="${PLAYFAIR}">Title</Heading>
       <Text>Body <span style="font-family:${PLAYFAIR}">word</span></Text>
       <Button href="https://acme.com">Go</Button>
     </Email>`,
  );
  assert.match(
    html,
    /<!--\[if mso\]><style>\.up-f-arial\{font-family:Arial,sans-serif !important;\}\.up-f-georgia\{font-family:Georgia,'Times New Roman',serif !important;\}<\/style><!\[endif\]-->/,
  );
  // What Outlook reads: the conditional block for others is gone.
  const outlook = html.replace(/<!--\[if !mso\]><!-->[\s\S]*?<!--<!\[endif\]-->/g, "");
  assert.doesNotMatch(outlook, /@font-face/);
  // Every element that names a web font has the class with its fallback.
  for (const [tag] of outlook.matchAll(
    /<[a-z][^<>]*style="[^"]*font-family:'(?:Inter|Play)[^>]*>/g,
  ))
    assert.match(
      tag,
      /'Inter'/.test(tag) ? /class="up-f-arial[ "]/ : /class="up-f-georgia[ "]/,
      tag,
    );
  assert.equal(outlook.match(/class="up-f-arial/g)!.length, 2); // body and paragraph
  assert.equal(outlook.match(/class="up-f-georgia/g)!.length, 2); // heading and word
});

test("a class the element has stays, in the same attribute", () => {
  const html = email(
    `<Email font-family="${INTER}"><Text className="hover:underline">Hi</Text></Email>`,
  );
  const p = /<p[^>]*>/.exec(html)![0];
  assert.equal(p.match(/class="/g)?.length, 1);
  assert.match(p, /class="up-f-arial [^"]+"/);
});

test("a missing or blocked file: the email's own stack still names the fallback", () => {
  const html = email(`<Email font-family="${INTER}"><Text>Hi</Text></Email>`);
  const noFiles = html.replace(/<!--\[if !mso\]><!-->[\s\S]*?<!--<!\[endif\]-->/, "");
  assert.match(noFiles, /<p[^>]*font-family:'Inter', Arial, Helvetica, sans-serif/);
  assert.match(html, /font-display:swap/);
});

test("the preview of the fallback is the email without the font", () => {
  const plain = `<Email font-family="Arial, Helvetica, sans-serif"><Heading>A</Heading><Text>B</Text></Email>`;
  const web = plain.replace("Arial, Helvetica, sans-serif", INTER);
  const shown = withFallbackFonts(email(web)).replace(/ class="up-f-[a-z-]+"/g, "");
  const squash = (s: string) => s.replace(/\s+/g, " ");
  assert.equal(squash(shown), squash(email(plain)));
  assert.deepEqual(webFontsIn(email(web)), [
    { family: "Inter", fallback: "Arial, Helvetica, sans-serif" },
  ]);
  assert.deepEqual(webFontsIn(email(plain)), []);
  assert.equal(withFallbackFonts(email(plain)), email(plain));
});

test("HTML an author wrote is theirs: a font it names isn't loaded for it", () => {
  const html = email(`<Html><p style="font-family:${INTER}">Hi</p></Html>`);
  assert.match(html, /'Inter', Arial/);
  assert.doesNotMatch(html, /@font-face|up-f-/);
});

test("a reply from the inbox loads the font too, once", () => {
  const { doc } = parseSimpleText(`Hi <span style="font-family:Inter">there</span>`);
  const fragment = renderSimpleHtml(doc);
  assert.deepEqual(faces(fragment), ["Inter 400"]);
  assert.match(fragment, /\.up-f-system-default\{/);
  assert.equal(renderToHtml(doc), fragment);
  assert.equal(
    loadWebFonts(fragment, () => [INTER_NEW]),
    fragment,
  );
});

test("a Simple email: the font of a few words, right inside its one div", () => {
  const { doc, warnings } = parseSimpleText(`Hi <span style="font-family:Inter">there</span>`);
  assert.deepEqual(warnings, []);
  const html = renderToHtml(doc);
  assert.ok(
    html.startsWith(`<div dir="ltr"><!--[if !mso]><!--><style>@font-face{font-family:'Inter'`),
  );
  assert.ok(html.includes(`<span class="up-f-system-default" style="font-family:${INTER_NEW}">`));
  assert.doesNotMatch(renderToHtml(parseSimpleText("Hi there").doc), /style/);
});

// Audit, 2026-12-25: each of these sent the wrong thing, or took seconds.
test("a design turned into Code: nothing twice, and the preview still knows the font", () => {
  const design = parseTsx(
    `<Email font-family="${INTER}"><Heading>Hi</Heading><Text>There</Text></Email>`,
  );
  const code = convertTemplateDocument(design, "code").doc;
  const html = renderToHtml(code);
  assert.deepEqual(faces(html), faces(renderToHtml(design)));
  assert.equal(html.match(/\.up-f-arial\{/g)?.length, 1);
  assert.doesNotMatch(html, /up-f-arial up-f-arial/);
  assert.deepEqual(webFontsIn(html), [
    { family: "Inter", fallback: "Arial, Helvetica, sans-serif" },
  ]);
  assert.doesNotMatch(withFallbackFonts(html), /font-family:'Inter',/);
});

test("a pasted copy of another email of ours keeps its fallback, and ours keeps its own", () => {
  const pasted = email(`<Email font-family="${PLAYFAIR}"><Text>Theirs</Text></Email>`);
  const ours = parseTsx(`<Email font-family="${INTER}"><Text>Ours</Text></Email>`);
  const html = renderToHtml({
    ...ours,
    blocks: [...ours.blocks, createBlock("html", { html: pasted })],
  });
  const tag = (text: string) => new RegExp(`<p[^>]*>(?=${text})`).exec(html)![0];
  assert.match(tag("Ours"), /class="up-f-arial"/);
  assert.match(tag("Theirs"), /class="up-f-georgia"/);
  assert.match(html, /\.up-f-arial\{font-family:Arial,sans-serif !important;\}/);
  assert.match(html, /\.up-f-georgia\{font-family:Georgia,/);
});

test("a block whose own CSS sets another font keeps it in Outlook", () => {
  const html = email(
    `<Email font-family="${INTER}"><Text custom-css="font-family: Verdana, sans-serif">A</Text><Text custom-css="color: red">B</Text></Email>`,
  );
  assert.doesNotMatch(/<p[^>]*>(?=A)/.exec(html)![0], /up-f-/);
  assert.match(/<p[^>]*>(?=B)/.exec(html)![0], /class="up-f-arial"/);
});

test("one tag with thousands of fonts is read once", () => {
  const many = `${`font-family:${INTER};`.repeat(20_000)}`;
  for (const body of [
    `<p style="${many}">x</p>`,
    `<p ${`style="font-family:${INTER}" `.repeat(20_000)}>x</p>`,
    `<style>.a{${many}}</style>`,
  ]) {
    const start = process.cpuUsage().user;
    loadWebFonts(`<html><head></head><body>${body}</body></html>`, () => [INTER]);
    // It took minutes; one pass takes a few milliseconds.
    assert.ok((process.cpuUsage().user - start) / 1000 < 1_000, body.slice(0, 40));
  }
});

test("the Sent with Unitpost mark keeps no class: it is set in the fallback", () => {
  const html = renderToHtml(
    parseTsx(`<Email font-family="${INTER}"><Text>Hi</Text></Email>`),
    {},
    { showPoweredBy: true },
  );
  const mark = html.slice(html.lastIndexOf("<table", html.indexOf("utm_medium=powered_by")));
  assert.doesNotMatch(mark, /class=|Inter/);
  assert.match(mark, /font-family:Arial, Helvetica, sans-serif/);
});

test("a preview with marks loads the font as the send does", () => {
  const doc = parseTsx(
    `<Email font-family="${INTER}"><Condition if="vip"><Text>Hi {{first_name}}</Text></Condition></Email>`,
  );
  const sample = { vip: true, first_name: "Ada" };
  const sent = renderTemplatePreview({ doc, sample, html: {} });
  const marked = renderTemplatePreview({ doc, sample, html: {}, annotate: true });
  assert.deepEqual(faces(sent.html!), ["Inter 400"]);
  assert.deepEqual(faces(marked.html!), faces(sent.html!));
});

test("a data value can't add a font of its own", () => {
  const doc = parseTsx(`<Text>Hi {{name}}</Text>`);
  const html = renderToHtml(doc, { name: `<p style="font-family:${INTER}">` });
  assert.doesNotMatch(html, /@font-face|up-f-/);
});

test("canonicalFontStack: a name, or a stack that starts with it", () => {
  assert.equal(canonicalFontStack("inter"), INTER_NEW);
  assert.equal(webFontStack("Inter"), INTER_NEW);
  assert.equal(webFontStack("Inter", "Arial, Helvetica, sans-serif"), INTER);
  assert.equal(canonicalFontStack(`"Inter", Arial, sans-serif`), INTER);
  assert.equal(
    canonicalFontStack("Inter, -apple-system, 'Segoe UI', Arial, sans-serif"),
    `'Inter', ${FONT_STACKS[0].value}`,
  );
  assert.equal(
    canonicalFontStack("Inter, Georgia, serif"),
    `'Inter', ${webFontStack("Lora").slice(8)}`,
  );
  assert.equal(canonicalFontStack("Playfair Display"), PLAYFAIR);
  for (const same of [INTER, "Arial, Helvetica, sans-serif", "Georgia", "Acme Sans, Arial", ""])
    assert.equal(canonicalFontStack(same), same);
});

test("ownFontStack: our stack as the browser rewrote it is ours again, any other stays", () => {
  const asBrowser = (stack: string) => stack.replace(/'(\w+)'/g, "$1").replace(/'/g, '"');
  for (const stack of [
    ...FONT_STACKS.map((f) => f.value),
    ...WEB_FONTS.map((f) => webFontStack(f.family)),
  ]) {
    assert.equal(ownFontStack(asBrowser(stack)), stack);
    assert.equal(ownFontStack(stack), stack);
  }
  for (const other of [
    "Inter, sans-serif",
    "Inter",
    "Gotham, Arial, Helvetica, sans-serif",
    "inherit",
    "",
  ])
    assert.equal(ownFontStack(other), other);
});

test("brandFontStack: a web font or an email-safe one, nothing else", () => {
  assert.equal(brandFontStack("Inter"), INTER_NEW);
  assert.equal(brandFontStack(INTER), INTER);
  assert.equal(brandFontStack("georgia"), "Georgia, 'Times New Roman', serif");
  assert.equal(brandFontStack("Arial, Helvetica, sans-serif"), "Arial, Helvetica, sans-serif");
  for (const none of ["Acme Sans", "", "url(x)"]) assert.equal(brandFontStack(none), null);
});

test("unloadedFontName: a font no reader would see", () => {
  assert.equal(unloadedFontName("Acme Sans, Arial, sans-serif"), "Acme Sans");
  assert.equal(unloadedFontName("Inter, Arial, sans-serif"), "Inter");
  for (const fine of [INTER, "Georgia, serif", "'Helvetica Neue', Arial", undefined])
    assert.equal(unloadedFontName(fine), null);
  const hints = (font: string) =>
    lintEmailDesign(parseTsx(`<Email font-family="${font}"><Text>Hi</Text></Email>`), { max: 99 })
      .filter((h) => h.rule === "font-not-loaded")
      .map((h) => h.message);
  assert.match(hints("Acme Sans, Arial, sans-serif")[0]!, /^The font Acme Sans isn't loaded, so/);
  assert.match(
    hints("Inter, Arial, sans-serif")[0]!,
    /Write `'Inter', Arial, Helvetica, sans-serif`/,
  );
  assert.deepEqual(hints(INTER), []);
});

test("withCanonicalFonts: every place that holds a font, and the same document when none does", () => {
  const doc = parseTsx(
    `<Email font-family="Inter" heading-font-family="Lora, Georgia, serif">
       <Section><Text font-family="Poppins">A <span style="font-family:Caveat">b</span></Text></Section>
       <Html><p style="font-family:Inter">c</p></Html>
     </Email>`,
  );
  const next = withCanonicalFonts(doc);
  assert.deepEqual(documentFontStacks(next).sort(), [
    "'Caveat', Georgia, 'Times New Roman', serif",
    INTER_NEW,
    "'Lora', Georgia, 'Times New Roman', serif",
    `'Poppins', ${FONT_STACKS[0].value}`,
  ]);
  assert.match(JSON.stringify(next.blocks), /font-family:Inter/);
  assert.equal(withCanonicalFonts(next), next);
  const plain = parseTsx("<Text>Hi</Text>");
  assert.equal(withCanonicalFonts(plain), plain);
});

test("TSX: the fonts print and read back as they are", () => {
  const doc = parseTsx(
    `<Email font-family="${INTER}" heading-font-family="${PLAYFAIR}"><Text>Hi</Text></Email>`,
  );
  const tsx = printTsx(doc, { document: true, meta: true });
  assert.match(tsx, /heading-font-family="'Playfair Display', Georgia/);
  assert.deepEqual(parseTsx(tsx).theme, doc.theme);
  const { doc: cleared, warnings } = parseTsxDocument(
    `<Email heading-font-family=""><Text>Hi</Text></Email>`,
    doc,
  );
  assert.deepEqual(warnings, []);
  assert.equal(cleared.theme.headingFontFamily, undefined);

  // The font of a few words too (it was dropped before 0.13).
  const words = parseTsx(
    `<Text>One <span style="color: #ff0000; font-family: ${PLAYFAIR}">two</span></Text><List><li>a <span style="font-family: ${INTER}">b</span></li></List>`,
  );
  assert.deepEqual(
    new Set(documentFontStacks(words)),
    new Set([FONT_STACKS[0].value, INTER, PLAYFAIR]),
  );
  const again = parseTsx(printTsx(words));
  const plain = (doc: EmailDocument) => JSON.stringify(doc.blocks).replace(/"id":"[^"]+"/g, "");
  assert.equal(plain(again), plain(words));
});

test("no heading font: headings are in the email's font, and the document is unchanged", () => {
  const doc: EmailDocument = EmailDocumentSchema.parse({ blocks: [] });
  assert.ok(!("headingFontFamily" in doc.theme));
  assert.match(
    email(`<Email font-family="Georgia, serif"><Heading>Hi</Heading></Email>`),
    /<h2[^>]*font-family:Georgia, serif/,
  );
});

test("a markdown heading takes the heading font", () => {
  const html = email(
    `<Email font-family="${INTER}" heading-font-family="${PLAYFAIR}"><Markdown># Title</Markdown></Email>`,
  );
  assert.match(html, /<h1[^>]*font-family:'Playfair Display'/);
});

test("a font the template already had stays as it is; a written one loads", () => {
  const stored = parseTsx(`<Text font-family="Inter, Arial, sans-serif">Old</Text>`);
  const edited = parseTsx(
    `<Text font-family="Inter, Arial, sans-serif">Edited</Text><Text font-family="Lora">New</Text>`,
  );
  assert.deepEqual(documentFontStacks(withCanonicalFonts(edited, stored)).slice(1), [
    "Inter, Arial, sans-serif",
    "'Lora', Georgia, 'Times New Roman', serif",
  ]);
});

test("a stored font in double quotes is the same font: TSX prints it in single ones", () => {
  const stored = parseTsx(`<Text>Hi <span style="font-family: x">big</span></Text>`);
  const runs = (stored.blocks[0] as { content: { marks?: { fontFamily?: string } }[] }).content;
  runs[1]!.marks!.fontFamily = `"Open Sans", sans-serif`;
  const back = parseTsx(printTsx(stored));
  assert.deepEqual(
    documentFontStacks(withCanonicalFonts(back, stored)).filter((s) => /Open/.test(s)),
    ["'Open Sans', sans-serif"],
  );
});

test("documentFontNotes: only a font this write adds, and not one the email loads itself", () => {
  const doc = (tsx: string) => parseTsx(`<Email font-family="Gotham, Arial">${tsx}</Email>`);
  assert.match(documentFontNotes(doc("<Text>Hi</Text>")).join(), /^The font Gotham isn't loaded/);
  assert.deepEqual(documentFontNotes(doc("<Text>Hi</Text>"), doc("<Text>Before</Text>")), []);
  const own = `<Html><style>@font-face{src:url(https://x.test/g.woff2);font-family:"Gotham"}</style><p>Hi</p></Html>`;
  assert.deepEqual(documentFontNotes(doc(own)), []);
  assert.ok(
    documentFontNotes(parseTsx(`<Email font-family="${"Z".repeat(9_000)}"/>`))[0]!.length < 250,
  );
});

test("a stylesheet loaded from elsewhere is reported, wherever it stands", () => {
  const google = "https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap";
  for (const html of [
    `<link href="${google}" rel="stylesheet"><p>Hi</p>`,
    `<head><!--[if !mso]><!--><LINK rel='stylesheet' href='${google}'/><!--<![endif]--></head>`,
    `<style>@import url('${google}');p{color:red}</style>`,
    `<style>@import "${google}";</style>`,
    `<style>@import'${google}';</style>`,
  ]) {
    assert.match(removedStylesheetsNote(html) ?? "", /\(fonts\.googleapis\.com\)/, html);
    assert.doesNotMatch(sanitizeEmailHtml(html).html, /googleapis/, html);
  }
  assert.match(removedStylesheetsNote(`<link rel=stylesheet href=/a.css>`) ?? "", /was removed/);
  for (const html of [
    null,
    "",
    "<p>Write @import in your CSS, or a link.</p>",
    `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`,
    `<!-- <link rel="stylesheet" href="${google}"> --><p>Hi</p>`,
    `<style>@font-face{font-family:'X';src:url(https://x.test/x.woff2)}</style>`,
  ])
    assert.equal(removedStylesheetsNote(html), null, String(html));
  // What the note tells people to write instead is kept.
  const own = `<style>@font-face{font-family:'X';src:url(https://x.test/x.woff2) format('woff2');}</style><p>Hi</p>`;
  assert.match(sanitizeEmailHtml(own).html, /@font-face\{font-family:'X';src:url\(https:/);
});

test("the rule after a removed @import keeps working, whatever its address holds", () => {
  const google = "https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap";
  for (const target of [
    `url('${google}')`,
    `url(${google})`,
    `"${google}" screen`,
    `'${google}'`,
  ]) {
    const { html } = sanitizeEmailHtml(
      `<style>@import ${target}; .a{color:red} .b{color:blue}</style><p class="a">Hi</p>`,
    );
    assert.match(html, /<style[^>]*>\s*\.a\{color:red\}\s*\.b\{color:blue\}/, target);
  }
  // Unclosed ones still go, and quickly.
  assert.doesNotMatch(
    sanitizeEmailHtml(`<style>@import url('https://x.test/a.css</style>`).html,
    /x\.test/,
  );
  const started = performance.now();
  sanitizeEmailHtml(`<style>${"@import url(".repeat(20_000)}</style>`);
  assert.ok(performance.now() - started < 1_500);
});

test("a font on a word is read from a style as browsers write it", () => {
  const styleOf = (attr: string) =>
    (
      parseTsx(`<Text>Hi <span style=${attr}>you</span></Text>`).blocks[0] as {
        content: { marks?: { fontFamily?: string; color?: string } }[];
      }
    ).content[1]!.marks;
  const want = { fontFamily: `"Playfair Display", serif`, color: "red" };
  assert.equal(canonicalFontStack(want.fontFamily), PLAYFAIR);
  assert.deepEqual(styleOf(`"font-family: &quot;Playfair Display&quot;, serif; color: red"`), want);
  assert.deepEqual(styleOf(`'font-family: "Playfair Display", serif; color: red'`), want);
  // A decoded quote never gets out of its attribute.
  const out = renderToHtml(
    parseTsx(`<Text>Hi <span style="color: red&quot; onclick=&quot;x">you</span></Text>`),
  );
  assert.doesNotMatch(out, /<[^>]*" onclick="/);
});
