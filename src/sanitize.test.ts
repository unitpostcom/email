import assert from "node:assert/strict";
import { test } from "node:test";

import {
  sanitizeEmailHtml,
  hasForbiddenHtml,
  safeUrl,
  safeImageUrl,
  sanitizeDesignHtml,
} from "./sanitize";

test("strips <script> tags and their contents", () => {
  const { html, report, changed } = sanitizeEmailHtml("<p>Hi</p><script>alert(1)</script>");
  assert.equal(html.includes("script"), false);
  assert.equal(html.includes("alert(1)"), false);
  assert.equal(html.includes("Hi"), true);
  assert.equal(report.tags.has("script"), true);
  assert.equal(changed, true);
});

test("strips event-handler attributes", () => {
  const { html, report } = sanitizeEmailHtml('<img src="https://x.test/a.png" onerror="steal()">');
  assert.equal(/onerror/i.test(html), false);
  assert.equal(report.attributes.has("onerror"), true);
});

test("neutralizes javascript: links", () => {
  const { html } = sanitizeEmailHtml('<a href="javascript:alert(1)">x</a>');
  assert.equal(/javascript:/i.test(html), false);
});

test("removes iframe/object/embed and their contents", () => {
  const { html, report } = sanitizeEmailHtml(
    '<iframe src="https://evil.test"></iframe><object data="x"></object>',
  );
  assert.equal(/iframe|object/i.test(html), false);
  assert.equal(report.tags.has("iframe"), true);
});

test("keeps email-safe tags and attributes", () => {
  const input =
    '<table><tr><td style="color:#333"><a href="https://ok.test" title="t">Link</a></td></tr></table>';
  const { html, changed } = sanitizeEmailHtml(input);
  assert.equal(html.includes("<table>"), true);
  assert.equal(html.includes('href="https://ok.test"'), true);
  assert.equal(html.includes("color:#333"), true);
  assert.equal(changed, false);
});

test("cleans dangerous inline CSS but keeps safe declarations", () => {
  const { html } = sanitizeEmailHtml(
    '<div style="color:red;background:url(javascript:alert(1))">x</div>',
  );
  assert.equal(/javascript:/i.test(html), false);
  assert.equal(html.includes("color:red"), true);
});

test("idempotent on clean html (empty report)", () => {
  const input = "<p>Hello <strong>world</strong></p>";
  const { changed, report } = sanitizeEmailHtml(input);
  assert.equal(changed, false);
  assert.equal(report.tags.size, 0);
});

test("keeps <style> blocks with @media responsive CSS (M1)", () => {
  const input =
    "<style>@media (max-width:600px){.col{width:100%!important}} .btn{color:#fff}</style>" +
    '<table class="col"><tr><td class="btn">Hi</td></tr></table>';
  const { html, changed } = sanitizeEmailHtml(input);
  assert.equal(html.includes("<style>"), true);
  assert.equal(html.includes("@media (max-width:600px)"), true);
  assert.equal(html.includes("width:100%!important"), true);
  assert.equal(html.includes(".btn{color:#fff}"), true);
  assert.equal(changed, false);
});

test("sanitizes dangerous CSS inside <style> but keeps the block + safe rules", () => {
  const input =
    "<style>@import url('https://evil.test/x.css'); " +
    ".a{color:red;background:url(javascript:alert(1))} " +
    ".b{behavior:url(x.htc)} " +
    "@media print{.c{display:none}}</style><p>body</p>";
  const { html, report, changed } = sanitizeEmailHtml(input);
  assert.equal(html.includes("<style>"), true);
  // Dangerous bits gone.
  assert.equal(/@import/i.test(html), false);
  assert.equal(/javascript:/i.test(html), false);
  assert.equal(/behavior\s*:/i.test(html), false);
  // Safe rules kept.
  assert.equal(html.includes("color:red"), true);
  assert.equal(html.includes("@media print"), true);
  assert.equal(html.includes("display:none"), true);
  assert.equal(report.styles.size > 0, true);
  assert.equal(changed, true);
});

test("neutralizes a premature </style> inside a style block", () => {
  const input = "<style>.x{color:red} </style><script>alert(1)</script>";
  const { html } = sanitizeEmailHtml(input);
  // The injected </style> + <script> must not survive as live markup.
  assert.equal(/<script/i.test(html), false);
  assert.equal(html.includes("alert(1)"), false);
});

test("hasForbiddenHtml ignores a clean <style> but flags dangerous CSS", () => {
  assert.equal(hasForbiddenHtml("<style>@media screen{.a{color:red}}</style><p>x</p>"), false);
  assert.equal(hasForbiddenHtml("<style>.a{background:url(javascript:alert(1))}</style>"), true);
});

test("hasForbiddenHtml detects scripts/handlers/unsafe urls", () => {
  assert.equal(hasForbiddenHtml("<script>x</script>"), true);
  assert.equal(hasForbiddenHtml('<a href="javascript:1">x</a>'), true);
  assert.equal(hasForbiddenHtml('<div onclick="x">y</div>'), true);
  assert.equal(hasForbiddenHtml("<p>clean</p>"), false);
});

test("safeUrl allows safe schemes, blocks javascript:", () => {
  assert.equal(safeUrl("https://x.test"), "https://x.test");
  // A browser removes tabs / newlines anywhere and C0 controls at the ends
  // before reading the scheme (verifier on #1090).
  assert.equal(safeUrl("java\tscript:alert(1)"), "#");
  assert.equal(safeUrl("java\nscr\ript:alert(1)"), "#");
  assert.equal(safeUrl("\u0001 javascript:alert(1)"), "#");
  assert.equal(safeUrl(" https://x.test/a\tb "), "https://x.test/ab");
  assert.equal(safeUrl("mailto:a@b.test"), "mailto:a@b.test");
  assert.equal(safeUrl("/relative/path"), "/relative/path");
  assert.equal(safeUrl("#anchor"), "#anchor");
  assert.equal(safeUrl("{{cta_url}}"), "{{cta_url}}");
  assert.equal(safeUrl("javascript:alert(1)"), "#");
  assert.equal(safeUrl("vbscript:msgbox(1)"), "#");
  assert.equal(safeUrl("data:text/html,<script>1</script>"), "#");
});

test("safeImageUrl permits data:image but not data:text/html", () => {
  assert.equal(safeImageUrl("data:image/png;base64,iVBOR"), "data:image/png;base64,iVBOR");
  assert.equal(safeImageUrl("data:text/html,<script>1</script>"), "#");
  assert.equal(safeImageUrl("https://x.test/a.png"), "https://x.test/a.png");
});

test("sanitizeDesignHtml cleans html blocks anywhere in the tree", () => {
  const design = {
    blocks: [
      { type: "html", id: "h1", html: "<p>ok</p><script>bad()</script>" },
      {
        type: "row",
        id: "r1",
        columns: [
          {
            type: "column",
            id: "c1",
            width: 100,
            children: [
              {
                type: "html",
                id: "h2",
                html: '<a href="javascript:x()">link</a>',
              },
            ],
          },
        ],
      },
      {
        type: "section",
        id: "s1",
        children: [{ type: "html", id: "h3", html: '<div onclick="x">nested</div>' }],
      },
    ],
  };
  const { design: clean, changed, report } = sanitizeDesignHtml(design);
  const json = JSON.stringify(clean);
  assert.equal(/script|javascript:|onclick/i.test(json), false);
  assert.equal(json.includes("ok"), true);
  assert.equal(json.includes("nested"), true);
  assert.equal(changed, true);
  assert.equal(report.tags.has("script"), true);
});

test("sanitizeDesignHtml leaves clean designs unchanged", () => {
  const design = {
    blocks: [{ type: "html", id: "h1", html: "<p>safe</p>" }],
  };
  const { changed } = sanitizeDesignHtml(design);
  assert.equal(changed, false);
});

// V140: the <style> placeholder must not be forgeable, and a <style> block can
// never be re-injected inside an attribute value.
test("a forged style placeholder in an attribute can't produce a live handler (V140)", () => {
  const input =
    '<style>" onerror="alert(1)" x="</style><img src=x alt="unitpoststyleblockplaceholderx7f3a0endx7f3a">';
  const { html } = sanitizeEmailHtml(input);
  // The CSS stays raw text inside its own <style>; the img attributes are intact.
  assert.equal(/<img[^>]*\sonerror=/i.test(html), false);
  assert.match(html, /<img src="x" alt="unitpoststyleblockplaceholderx7f3a0endx7f3a" \/>/);
  assert.equal(sanitizeEmailHtml(html).html, html);
});

test("a <style> block written inside an attribute value is dropped, not re-injected (V140)", () => {
  const input = '<img src=x alt="<style>" onerror="alert(1)" x="</style>">';
  const { html } = sanitizeEmailHtml(input);
  assert.equal(html.includes("onerror"), false);
  assert.equal(html, '<img src="x" alt="" />');
});

test("style blocks still come back at text positions, in order", () => {
  const input = "<p>a</p><style>.a{color:red}</style><p>b</p><style>.b{color:blue}</style>";
  const { html } = sanitizeEmailHtml(input);
  assert.equal(html, input);
});

// Verifier on #1381: adjacent placeholders ran together under a greedy nonce
// pattern, so neither stylesheet came back and placeholder text leaked.
test("adjacent <style> blocks both survive, and no placeholder text is left", () => {
  const { html } = sanitizeEmailHtml(
    "<style>.a{color:red}</style><style>.b{color:blue}</style><p>x</p>",
  );
  assert.match(html, /\.a\s*\{\s*color:\s*red/);
  assert.match(html, /\.b\s*\{\s*color:\s*blue/);
  assert.equal(html.includes("unitpoststyle"), false);
});

// --- keepColorScheme (0.7.0): a raw email keeps its light/dark declaration ---

const RAW_DOC = `<!DOCTYPE html>
<html><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width" />
<meta name="color-scheme" content="light only" />
<meta name="supported-color-schemes" content="light only" />
<style>:root{color-scheme:light only;}</style>
</head><body><p>Hi</p></body></html>`;

test("keepColorScheme: the two declarations survive, first, and nothing else from <head>", () => {
  const { html } = sanitizeEmailHtml(RAW_DOC, { keepColorScheme: true });
  assert.ok(
    html.startsWith(
      '<meta name="color-scheme" content="light only" />\n<meta name="supported-color-schemes" content="light only" />\n',
    ),
  );
  assert.equal((html.match(/<meta/g) ?? []).length, 2, "charset and viewport are still dropped");
  assert.match(html, /<style>:root\{color-scheme:light only;\}<\/style>/);
  assert.match(html, /<p>Hi<\/p>/);
});

test("keepColorScheme: without the option, or without a declaration, output is unchanged", () => {
  assert.equal(sanitizeEmailHtml(RAW_DOC).html.includes("<meta"), false, "off by default");
  const plain = '<html><head><meta charset="utf-8"></head><body><p>Hi</p></body></html>';
  assert.equal(
    sanitizeEmailHtml(plain, { keepColorScheme: true }).html,
    sanitizeEmailHtml(plain).html,
  );
  const body = sanitizeEmailHtml(RAW_DOC.replace(/<meta name="(?:color|supported)[^>]*>\n/g, ""));
  assert.equal(
    sanitizeEmailHtml(RAW_DOC, { keepColorScheme: true }).html,
    '<meta name="color-scheme" content="light only" />\n<meta name="supported-color-schemes" content="light only" />\n' +
      body.html,
    "the body is exactly what it was without the declarations",
  );
});

test("keepColorScheme: idempotent", () => {
  const once = sanitizeEmailHtml(RAW_DOC, { keepColorScheme: true }).html;
  const twice = sanitizeEmailHtml(once, { keepColorScheme: true });
  assert.equal(twice.html, once);
});

test("keepColorScheme: values are rebuilt from CSS keywords, never echoed", () => {
  const keep = (content: string, name = "color-scheme") =>
    sanitizeEmailHtml(`<meta name="${name}" content="${content}"><p>x</p>`, {
      keepColorScheme: true,
    }).html;
  for (const [content, want] of [
    ["light only", "light only"],
    ["only light", "only light"],
    ["LIGHT   Dark", "light dark"],
    ["dark light only", "dark light only"],
    ["normal", "normal"],
    [" light ", "light"],
  ]) {
    assert.ok(keep(content).startsWith(`<meta name="color-scheme" content="${want}" />`), content);
  }
  for (const content of [
    "",
    "light light",
    "only",
    "light only only",
    "light only dark",
    "normal light",
    "sepia",
    "light;x",
    "light dark only extra",
  ]) {
    assert.equal(keep(content).includes("<meta"), false, content);
  }
  const extra = keep('light" onload="x');
  assert.ok(extra.startsWith('<meta name="color-scheme" content="light" />\n'), "rebuilt");
  assert.equal(/onload/i.test(extra), false, "nothing else from the tag comes along");
  assert.equal(keep("light", "viewport").includes("<meta"), false, "other names still go");
  assert.equal(keep("light", "theme-color").includes("<meta"), false);
});

test("keepColorScheme: attributes are read like a parser reads them", () => {
  const keep = (tag: string) => sanitizeEmailHtml(`${tag}<p>x</p>`, { keepColorScheme: true }).html;
  assert.ok(
    keep("<META NAME='Color-Scheme' CONTENT=light>").startsWith(
      '<meta name="color-scheme" content="light" />',
    ),
  );
  assert.ok(
    keep('<meta content="dark" name="color-scheme"/>').startsWith(
      '<meta name="color-scheme" content="dark" />',
    ),
  );
  // `name=` inside another attribute's quotes is not the name.
  assert.equal(
    keep('<meta content="light" data-x=" name=color-scheme" name="viewport">').includes("<meta"),
    false,
  );
  // http-equiv is not a name.
  assert.equal(keep('<meta http-equiv="color-scheme" content="light">').includes("<meta"), false);
  // A commented-out declaration doesn't count.
  assert.equal(
    keep('<!-- <meta name="color-scheme" content="light only"> -->').includes("<meta"),
    false,
  );
  // The first valid declaration of each name wins.
  assert.ok(
    keep(
      '<meta name="color-scheme" content="nope"><meta name="color-scheme" content="dark"><meta name="color-scheme" content="light">',
    ).startsWith('<meta name="color-scheme" content="dark" />\n<p>'),
  );
});

test("keepColorScheme: an html block in a Design email never keeps one (default off)", () => {
  const { design } = sanitizeDesignHtml({
    blocks: [{ type: "html", html: '<meta name="color-scheme" content="dark only"><p>x</p>' }],
  });
  const block = (design as { blocks: { html: string }[] }).blocks[0]!;
  assert.equal(block.html.includes("<meta"), false);
});

// Link-safety audit 2026-12-15 (A1/A2/A3).
test("upper- and mixed-case HTML keeps its links, tables and images (A1)", () => {
  assert.equal(
    sanitizeEmailHtml('<A HREF="https://acme.com/a?x=1&amp;y=2">Shop</A>').html,
    '<a href="https://acme.com/a?x=1&amp;y=2">Shop</a>',
  );
  assert.equal(
    sanitizeEmailHtml(
      '<TABLE><TR><TD BGCOLOR="#fff"><IMG SRC="https://acme.com/i.png" ALT="x"></TD></TR></TABLE>',
    ).html,
    '<table><tr><td bgcolor="#fff"><img src="https://acme.com/i.png" alt="x" /></td></tr></table>',
  );
});

test("a scripting scheme is stripped whatever the attribute name's case (A2)", () => {
  for (const html of [
    '<a HREF="javascript:alert(1)">x</a>',
    '<a hReF="data:text/html,<script>alert(1)</script>">x</a>',
    '<a href="JaVaScRiPt:alert(1)">x</a>',
    '<a href="vbscript:x">x</a>',
  ]) {
    assert.equal(sanitizeEmailHtml(html).html, "<a>x</a>", html);
  }
});

test("text, calendar, chat and call links keep their href (A3)", () => {
  for (const href of [
    "sms:+15551234567?body=hi",
    "webcal://acme.com/cal.ics",
    "whatsapp://send?text=hi",
    "facetime:+15551234567",
    "zoommtg://zoom.us/join?confno=1",
    "msteams:/l/meetup-join/x",
    "geo:37.78,-122.4",
  ]) {
    assert.equal(sanitizeEmailHtml(`<a href="${href}">x</a>`).html, `<a href="${href}">x</a>`);
    assert.equal(safeUrl(href), href);
  }
});

// Link-safety audit 2026-12-15 (A6): Outlook conditional blocks.
const VML_BUTTON =
  '<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="https://acme.com/sale?a=1&amp;b=2" ' +
  'arcsize="10%" fill="t"><v:fill type="tile" color="#556270" /><w:anchorlock /><center style="color:#ffffff">Shop</center>' +
  "</v:roundrect><![endif]-->";

test("an Outlook VML button is kept byte for byte, its link as written (A6)", () => {
  const html = `<div>${VML_BUTTON}<a href="https://acme.com/sale?a=1&amp;b=2" style="mso-hide:all">Shop</a></div>`;
  const out = sanitizeEmailHtml(html);
  assert.ok(out.html.includes(VML_BUTTON), out.html);
  assert.equal(sanitizeEmailHtml(out.html).html, out.html, "idempotent");
  assert.equal(hasForbiddenHtml(html), false);
});

test("a ghost table split across two Outlook blocks is kept; one left open keeps none (A6)", () => {
  const ghost =
    '<!--[if mso | IE]><table role="presentation" width="600"><tr><td><![endif]--><div>Body</div><!--[if mso | IE]></td></tr></table><![endif]-->';
  assert.equal(sanitizeEmailHtml(ghost).html, ghost);
  assert.equal(
    sanitizeEmailHtml(`<!--[if mso]><table><tr><td><![endif]--><p>x</p>${VML_BUTTON}`).html,
    "<p>x</p>",
  );
});

test("Outlook-only CSS stays inside its block, sanitized (A6)", () => {
  const out = sanitizeEmailHtml(
    "<!--[if mso]><style>td{mso-line-height-rule:exactly;} a{behavior:url(x.htc)}</style><![endif]--><p>x</p>",
  ).html;
  assert.ok(
    out.startsWith("<!--[if mso]><style>td{mso-line-height-rule:exactly;} a{}</style><![endif]-->"),
    out,
  );
});

test("an Outlook block is cleaned like the rest: scripts, handlers, script links (A6)", () => {
  assert.equal(
    sanitizeEmailHtml(
      '<!--[if mso]><v:roundrect href="javascript:alert(1)"><center>x</center></v:roundrect><![endif]-->',
    ).html,
    '<!--[if mso]><v:roundrect href="#"><center>x</center></v:roundrect><![endif]-->',
  );
  assert.equal(
    sanitizeEmailHtml(
      '<!--[if mso]><v:roundrect href="java&#115;cript:x"><center>x</center></v:roundrect><![endif]-->',
    ).html,
    '<!--[if mso]><v:roundrect href="#"><center>x</center></v:roundrect><![endif]-->',
  );
  assert.equal(
    sanitizeEmailHtml('<!--[if mso]><table onclick="x()"><tr><td>x</td></tr></table><![endif]-->')
      .html,
    "<!--[if mso]><table><tr><td>x</td></tr></table><![endif]-->",
  );
  // A tag outside the allow-list drops the whole block, as before.
  assert.equal(
    sanitizeEmailHtml("<!--[if mso]><script>alert(1)</script><![endif]--><p>a</p>").html,
    "<p>a</p>",
  );
  assert.equal(hasForbiddenHtml("<!--[if mso]><script>alert(1)</script><![endif]-->"), true);
});

test("a block the parser reads elsewhere, or one that can end early, is never kept (A6)", () => {
  // Inside an attribute: the email sanitizes exactly as before.
  assert.equal(
    sanitizeEmailHtml('<a title="<!--[if mso]>">x</a> <b>keep</b> <![endif]--><p>after</p>').html,
    '<a title="&lt;!--[if mso]&gt;">x</a> <b>keep</b> <p>after</p>',
  );
  // Inside another comment.
  assert.equal(
    sanitizeEmailHtml("<!-- n <!--[if mso]><b>x</b><![endif]--> <p>after</p>").html,
    " <p>after</p>",
  );
  // `--!>` ends a comment in a browser: the block is not kept.
  assert.ok(!sanitizeEmailHtml("<!--[if mso]> --!><b>x</b> <![endif]-->").html.includes("<!--"));
  // The down-level-revealed form shows its content to everyone, as before.
  assert.equal(
    sanitizeEmailHtml('<!--[if !mso]><!--><a href="https://a.com/x">x</a><!--<![endif]-->').html,
    '<a href="https://a.com/x">x</a>',
  );
});

// Verifier on #2075: character references our decoder doesn't read, and a
// self-closing <style>, must not get through an Outlook block.
test("an Outlook link whose scheme hides behind any character reference becomes # (A6)", () => {
  for (const href of [
    "javascript&#00000058;alert(1)",
    "javascript&#x000003a;alert(1)",
    "javascript&#58alert(1)",
    "javascript&colon;alert(1)",
    "java&#115;cript:alert(1)",
    "java&Tab;script:alert(1)",
    " javascript\u0009:alert(1)",
  ]) {
    const out = sanitizeEmailHtml(
      `<!--[if mso]><v:roundrect href="${href}"><center>x</center></v:roundrect><![endif]-->`,
    );
    assert.ok(out.html.includes('href="#"'), `${JSON.stringify(href)} → ${out.html}`);
    assert.ok(!/javascript/i.test(out.html), out.html);
  }
  // A real link keeps its query string's & as written.
  assert.ok(
    sanitizeEmailHtml(VML_BUTTON).html.includes('href="https://acme.com/sale?a=1&amp;b=2"'),
  );
});

test("an Outlook inline style an undecoded reference or CSS escape could spell expression( is dropped (A6)", () => {
  for (const style of ["x:&#00000101;xpression(alert(1))", "width:\\65 xpression(alert(1))"]) {
    const html = `<!--[if mso]><table style="${style}"><tr><td>x</td></tr></table><![endif]-->`;
    const out = sanitizeEmailHtml(html);
    assert.ok(!out.html.includes("style="), out.html);
    assert.ok(!/xpression/i.test(out.html), out.html);
    assert.equal(hasForbiddenHtml(html), true);
  }
  // An ordinary Outlook style is kept.
  assert.ok(
    sanitizeEmailHtml(
      '<!--[if mso]><table style="mso-table-lspace:0pt;font-family:&quot;Segoe UI&quot;"><tr><td>x</td></tr></table><![endif]-->',
    ).html.includes("mso-table-lspace:0pt"),
  );
});

test("a self-closing <style /> drops its Outlook block (A6)", () => {
  const html =
    "<!--[if mso]><style />@import url(https://evil.test/x.css); a{behavior:url(x.htc)}<![endif]--><p>after</p>";
  const out = sanitizeEmailHtml(html);
  assert.ok(!out.html.includes("@import"), out.html);
  assert.ok(!out.html.includes("behavior"), out.html);
  assert.ok(out.html.includes("<p>after</p>"));
  assert.equal(hasForbiddenHtml(html), true);
});

// Verifier on #2075 (round 2): a nested close tag rebuilt by a single-pass
// strip must not end a <style> early, in an Outlook block or at the top level.
test("a nested </style rebuilt by stripping can't escape a style block (A6)", () => {
  const payloads = [
    "<!--[if mso]><style></sty</stylele><script>alert(1)</script><style></style><![endif]--><p>after</p>",
    "<!--[if IE]><style></sty</stylele><img src=x onerror=alert(1)></style><![endif]--><p>after</p>",
    "<style></sty</stylele><img src=x onerror=alert(1)></style><p>after</p>",
    "<style></st</stylyle>le><script>alert(1)</script></style><p>after</p>",
    "<style>@imp/**/ort url(https://evil.test/x.css); p{color:red}</style><p>after</p>",
  ];
  for (const html of payloads) {
    const out = sanitizeEmailHtml(html).html;
    // No live tag survives: what's left of one inside the CSS is escaped text.
    assert.ok(!/<script|<img/i.test(out), out);
    const css = /<style>([\s\S]*?)<\/style>/.exec(out)?.[1] ?? "";
    assert.ok(!css.includes("<"), out);
    assert.ok(!/@import/i.test(out), out);
    assert.ok(out.includes("<p>after</p>"), out);
    assert.equal(hasForbiddenHtml(html), true, html);
  }
  // Ordinary Outlook CSS is still kept.
  assert.ok(
    sanitizeEmailHtml(
      "<!--[if mso]><style>td{mso-line-height-rule:exactly;}</style><![endif]--><p>x</p>",
    ).html.includes("mso-line-height-rule:exactly"),
  );
});

// Verifier on #2075 (Gemini round 3): comments and CSS escapes that spell a
// dangerous construct only once read the way a CSS engine reads them.
test("an Outlook inline style split by a comment is dropped (A6)", () => {
  for (const style of [
    "behavior/**/:url(x.htc)",
    "width:expression/**/(alert(1))",
    "background:url(/**/javascript:alert(1))",
  ]) {
    const html = `<!--[if mso]><table style="${style}"><tr><td>x</td></tr></table><![endif]-->`;
    const out = sanitizeEmailHtml(html).html;
    assert.ok(!out.includes("style="), out);
    assert.equal(hasForbiddenHtml(html), true);
  }
});

test("a stylesheet whose CSS escapes spell @import, expression( or behavior: is dropped (A6)", () => {
  for (const css of [
    "@\\69 mport url(https://evil.test/x.css); p{color:red}",
    "p{width:\\65 xpression(alert(1))}",
    "a{\\62 ehavior:url(x.htc)}",
    "a{background:url(\\6a avascript:alert(1))}",
  ]) {
    for (const html of [
      `<!--[if IE]><style>${css}</style><![endif]--><p>after</p>`,
      `<style>${css}</style><p>after</p>`,
    ]) {
      const out = sanitizeEmailHtml(html).html;
      assert.ok(
        !out.includes("\\69") &&
          !out.includes("\\65") &&
          !out.includes("\\62") &&
          !out.includes("\\6a"),
        out,
      );
      assert.ok(out.includes("<p>after</p>"), out);
      assert.equal(hasForbiddenHtml(html), true, html);
    }
  }
  // Escaped class names and escaped characters in strings are kept as written.
  const kept = sanitizeEmailHtml(
    '<style>.md\\:flex{display:flex} .w-1\\/2{width:50%} q::before{content:"\\201C"}</style><p>x</p>',
  ).html;
  assert.ok(kept.includes(".md\\:flex{display:flex}"), kept);
  assert.ok(kept.includes(".w-1\\/2{width:50%}"), kept);
  assert.ok(kept.includes('content:"\\201C"'), kept);
});

test("a CSS escape followed by CRLF, CR or FF, or split by a line continuation, is read as a CSS engine reads it (A6)", () => {
  for (const css of [
    "@\\69\r\nmport url(https://evil.test/x.css); p{color:red}",
    "@\\69\rmport url(https://evil.test/x.css);",
    "@\\69\fmport url(https://evil.test/x.css);",
    "p{width:\\65\r\nxpression(alert(1))}",
    "a{\\62\r\nehavior:url(x.htc)}",
    'a{background:url("java\\\nscript:alert(1)")}',
  ]) {
    for (const html of [
      `<!--[if IE]><style>${css}</style><![endif]--><p>after</p>`,
      `<style>${css}</style><p>after</p>`,
    ]) {
      const out = sanitizeEmailHtml(html).html;
      assert.ok(!/mport|xpression|ehavior|script:/i.test(out), JSON.stringify(out));
      assert.ok(out.includes("<p>after</p>"), out);
    }
  }
  // CRLF line breaks in an ordinary stylesheet are fine.
  assert.ok(
    sanitizeEmailHtml("<style>p{color:red}\r\n.x{margin:0}</style><p>x</p>").html.includes(
      "p{color:red}",
    ),
  );
});
