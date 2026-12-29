import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { contrastRatio } from "./color";
import { detectBodyBackground, detectHtmlBackground, fitImportedHtml } from "./html-import";
import { htmlBlockSurfaces } from "./html-surface";
import { buildMarketingFooterFragment } from "./marketing-footer-branding";
import { parseDocument, type EmailDocument } from "./index";
import { renderToHtml } from "./render";
import { sanitizeEmailHtml } from "./sanitize";
import { prepareRawMarketing } from "./text";

// Pasted HTML whose <body> sets a light text color for its own dark page. The
// color came along and the page didn't: white text on a white card (WYSIWYG
// review 2026-12-23).

type B = Record<string, unknown>;
const doc = (blocks: B[], theme: B = {}): EmailDocument =>
  parseDocument({ version: 1, blocks, theme }) as EmailDocument;
const html = (style: string, rest = ""): B => ({
  type: "html",
  id: "h",
  html: `${rest}<body style="${style}"><p>Sale</p></body>`,
});
/** The text color the block brings, or null when it takes the theme's. */
const bodyColor = (d: EmailDocument, data = {}) => {
  const tag = /<div[^>]*ee-body-style[^>]*>/.exec(renderToHtml(d, data, {}))?.[0] ?? "";
  return /[";]color:([^;"]+)/.exec(tag)?.[1] ?? null;
};

describe("a pasted <body> text color is used only where it reads", () => {
  test("a dark page, however its color is written: the card takes it, and light text reads", () => {
    for (const [css, card] of [
      ["background:#111", "#111"],
      ["background:navy", "#000080"],
      ["background-color:hsl(222,47%,11%)", "#0f1729"],
      ["background:rgb(20 20 20)", "#141414"],
    ] as const) {
      const d = fitImportedHtml(doc([html(`${css};color:#fff`)]), null);
      assert.equal(d.theme.bodyColor, card, css);
      assert.equal(bodyColor(d), "#fff", css);
    }
  });

  test("a page color we can't use: the theme's text color, on its white card", () => {
    for (const block of [
      html("background:linear-gradient(#111,#333);color:#fff"),
      html("background:url(https://x.test/dark.png);color:#fff"),
      html("color:#fff", "<style>body{background-color:#111}</style>"),
    ]) {
      const d = fitImportedHtml(doc([block]), null);
      assert.equal(d.theme.bodyColor, "#ffffff");
      assert.equal(bodyColor(d), null);
    }
  });

  test("beside other blocks, and on a card recolored by hand", () => {
    const dark = html("background:#111111;color:#eeeeee");
    assert.equal(bodyColor(doc([dark, { type: "text", id: "t", text: "Hi" }])), null);
    assert.equal(bodyColor(doc([dark], { bodyColor: "#fdf6e3" })), null);
    assert.equal(bodyColor(doc([dark], { bodyColor: "#222222" })), "#eeeeee");
    // An ordinary gray stays as the sender wrote it.
    assert.equal(bodyColor(doc([html("color:#555")])), "#555");
  });

  test("a Section, a Column or a Loop: the color right under the block counts", () => {
    const light = html("color:#eeeeee");
    const section = (backgroundColor: string | undefined, extra: B = {}): B => ({
      type: "section",
      id: "s",
      backgroundColor,
      children: [light],
      ...extra,
    });
    assert.equal(bodyColor(doc([section("#0b0b0b")])), "#eeeeee");
    assert.equal(bodyColor(doc([section("#ffffff")], { bodyColor: "#0b0b0b" })), null);
    assert.equal(bodyColor(doc([section(undefined)], { bodyColor: "#0b0b0b" })), "#eeeeee");
    assert.equal(bodyColor(doc([section(undefined, { customCss: "background:#000" })])), null);
    const row: B = {
      type: "row",
      id: "r",
      columns: [
        { type: "column", id: "c1", width: 50, backgroundColor: "#0b0b0b", children: [light] },
        { type: "column", id: "c2", width: 50, children: [{ ...light, id: "h2" }] },
      ],
    };
    assert.deepEqual(
      [...htmlBlockSurfaces(doc([row]))],
      [
        ["h", "#0b0b0b"],
        ["h2", "#ffffff"],
      ],
    );
  });

  test("inside a Loop in a Section, the Section's color still counts", () => {
    const d = parseDocument({
      version: 1,
      language: "v2",
      blocks: [
        {
          type: "section",
          id: "s",
          backgroundColor: "#0b0b0b",
          children: [
            {
              type: "loop",
              id: "l",
              each: "items",
              as: "item",
              children: [html("color:#eeeeee")],
            },
          ],
        },
      ],
    }) as EmailDocument;
    assert.deepEqual([...htmlBlockSurfaces(d)], [["h", "#0b0b0b"]]);
  });

  test("dark mode recolors the card, so its text color is the theme's; a Section keeps its own", () => {
    const gray = html("color:#333333");
    assert.equal(bodyColor(doc([gray], { darkMode: "auto" })), null);
    const inSection: B = {
      type: "section",
      id: "s",
      backgroundColor: "#ffffff",
      children: [gray],
    };
    assert.equal(bodyColor(doc([inSection], { darkMode: "auto" })), "#333333");
  });

  test("the color a template stores is kept, and only a readable one is ever sent", () => {
    const stored = sanitizeEmailHtml('<body style="color:#fff;font-family:Arial"><p>x</p></body>', {
      templateTags: true,
    }).html;
    assert.match(stored, /color:#fff/);
    for (const card of ["#ffffff", "#000000", "#777777", "#0b5fff"]) {
      const sent = bodyColor(doc([{ type: "html", id: "h", html: stored }], { bodyColor: card }));
      if (sent) assert.ok(contrastRatio(sent, card)! >= 3, card);
    }
    // The rest of the style stays either way.
    assert.match(
      renderToHtml(doc([{ type: "html", id: "h", html: stored }]), {}, {}),
      /<div style="font-family:Arial" class="ee-body-style">/,
    );
  });
});

describe("our footer under a raw HTML marketing email", () => {
  const send = (body: string, footer: Parameters<typeof buildMarketingFooterFragment>[0] = {}) =>
    prepareRawMarketing({
      html: body,
      unsubscribeUrl: "https://u.test/x",
      marketingFooter: buildMarketingFooterFragment(footer, "tokens"),
      footerVars: { company_name: "Acme", company_address: "1 Main St" },
    }).html!.slice(body.replace(/<\/body>$/, "").length);
  const colors = (footer: string) =>
    [...footer.matchAll(/background-color:([^;"]+)/g)].map((m) => m[1]);

  test("takes the page's own color, and stays white without one", () => {
    const dark = send('<body style="background:#0b0b0b;color:#fff"><p>Hello</p></body>');
    assert.deepEqual([...new Set(colors(dark))], ["#0b0b0b"]);
    assert.match(dark, /<p style="color:#ffffff/);
    assert.deepEqual([...new Set(colors(send("<body><p>Hello</p></body>")))], ["#ffffff"]);
    assert.deepEqual(
      [...new Set(colors(send('<body bgcolor="navy"><p>Hello</p></body>')))],
      ["#000080"],
    );
  });

  test("a full-width table's color isn't the page's: the footer sits outside that table", () => {
    const wrapped =
      '<body><table width="100%" bgcolor="#333333"><tr><td>Hello</td></tr></table></body>';
    assert.equal(detectBodyBackground(wrapped), null);
    assert.equal(detectHtmlBackground(wrapped), "#333333");
    assert.deepEqual([...new Set(colors(send(wrapped)))], ["#ffffff"]);
  });

  test("a color the customer picked wins", () => {
    const picked = send('<body style="background:#0b0b0b"><p>Hello</p></body>', {
      brandFooterBgColor: "#fff1e6",
    });
    assert.ok(colors(picked).includes("#fff1e6"));
  });

  test("the sender's <body> can't take it out of sight", () => {
    const kept = sanitizeEmailHtml(
      '<body style="visibility:hidden;display:none;height:0;max-height:0;overflow:hidden;opacity:0;position:absolute;left:-9999px;background:#eee;margin:0;color:#111"><p>x</p></body>',
      { keepBody: true },
    ).html;
    assert.equal(kept, '<body style="background:#eee;margin:0;color:#111"><p>x</p></body>');
  });
});
