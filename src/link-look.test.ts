// Is the email's own unsubscribe link there to see? The email's `<style>`
// rules and the colour behind the words (link-look.ts), from both sides: a
// link nobody can read keeps our footer, and one that reads never gets a
// second footer because the scan couldn't tell.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { buildMarketingFooterFragment } from "./index";
import { appendUnitpostFooter, renderToHtml } from "./render";
import { EmailDocumentSchema } from "./schema";
import {
  documentHasUnsubscribeLink,
  footerThatShows,
  hasUnsubscribeLink,
  scanAnchors,
} from "./unsubscribe-link";
import { cpuNow } from "./testing/cpu-now";

const URL = "https://u.example/x";
const link = (attrs = "", words = "Unsubscribe") => `<a href="${URL}" ${attrs}>${words}</a>`;
const shown = (html: string, behind?: string | null) =>
  hasUnsubscribeLink(html, URL, { shown: true, behind });

const UNSEEN: Record<string, string> = {
  "a class the email hides": `<style>.x{display:none}</style>${link('class="x"')}`,
  "a wrapper's class": `<style>.x{display:none!important}</style><div class="x">${link()}</div>`,
  "one of several classes": `<style>.a{color:red}.x{visibility:hidden}</style>${link('class="a x"')}`,
  "an id": `<style>#out{opacity:0}</style>${link('id="out"')}`,
  "every link": `<style>a{display:none!important}</style>${link()}`,
  "every link, over its inline style": `<style>a{display:none!important}</style>${link('style="display:block"')}`,
  "a later rule": `<style>.x{display:block}.x{display:none}</style>${link('class="x"')}`,
  "a stronger rule": `<style>a.x{display:none}.x{display:block}</style>${link('class="x"')}`,
  "a style in the head": `<head><style>.x{display:none}</style></head><body>${link('class="x"')}</body>`,
  "no size, from a class": `<style>.x{font-size:0}</style>${link('class="x"')}`,
  "inside what the rule names": `<style>.footer a{display:none}</style><div class="footer"><p>${link()}</p></div>`,
  "right inside it": `<style>.footer>a{display:none}</style><p class="footer">${link()}</p>`,
  "inside two of them": `<style>#end .legal a.x{visibility:hidden}</style><div id="end"><b><div class="legal">${link('class="x"')}</div></b></div>`,
  "a wrapper hidden by where it is": `<style>.footer td{display:none}</style><table class="footer"><tr><td>${link()}</td></tr></table>`,
  "under the body": `<style>body a{display:none}</style>${link()}`,
  "maybe hidden, by an attribute": `<style>a[href*="u.example"]{display:none}</style>${link()}`,
  "maybe hidden, by what is next to it": `<style>p + a{display:none}</style><p>Hi</p>${link()}`,
  "maybe shown again": `<style>.x{display:none}[data-a] .x{display:inline}</style>${link('class="x"')}`,
  "shown again only somewhere else": `<style>.x{display:none}.foot a{display:inline}</style>${link('class="x"')}`,
  "the last of the same rule": `<style>.x{display:block;display:none}</style>${link('class="x"')}`,
  "white from where it is": `<style>.legal a{color:#fff}</style><p class="legal">${link()}</p>`,
  "no size around it": `<div style="font-size:0"><p>${link()}</p></div>`,
  "no width": `<div style="width:0;overflow:hidden">${link()}</div>`,
  "pushed off by a margin": `<div style="margin-left:-9999px">${link()}</div>`,
  "pushed off where it stands": `<div style="position:relative;left:-9999px">${link()}</div>`,
  "clipped away": `<span style="position:absolute;clip:rect(0,0,0,0)">${link()}</span>`,
  "clipped by a path": `<div style="clip-path:inset(100%)">${link()}</div>`,
  "white on the white card": link('style="color:#fff"'),
  "nearly white on white": link('style="color:#f4f4f5"'),
  "white from a class": `<style>.x{color:#ffffff}</style>${link('class="x"')}`,
  "white words inside the link": link("", '<span style="color:white">Unsubscribe</span>'),
  "dark on a dark band": `<table bgcolor="#111111"><tr><td>${link('style="color:#121212"')}</td></tr></table>`,
  "back on white inside a dark band": `<div style="background:#111"><div style="background:#fff">${link('style="color:#fff"')}</div></div>`,
  "after a dark band closed": `<div style="background:#111"><p>Hi</div>${link('style="color:#fff"')}`,
  // The opt-out audit (2026-12-23).
  "a rule for every screen": `<style>@media screen{.x{display:none}}</style>${link('class="x"')}`,
  "a rule from 1px up": `<style>@media only screen and (min-width:1px){.x{display:none}}</style>${link('class="x"')}`,
  "no size, by an attribute": `<style>a[href*="u.example"]{font-size:0!important}</style>${link()}`,
  "see-through, by an attribute": `<style>a[href*="u.example"]{color:transparent}</style>${link()}`,
  "white in a <font>": `<font color="#ffffff">${link('style="color:inherit"')}</font>`,
  "white from around it": `<p style="color:#fff">${link('style="color:inherit"')}</p>`,
  "white fill": link('style="-webkit-text-fill-color:transparent"'),
  "see-through hex": link('style="color:#0000"'),
  "see-through long hex": link('style="color:#11111100"'),
  "see-through rgb with a slash": link('style="color:rgb(0 0 0 / 0)"'),
  "pushed off to the right": `<div style="position:absolute;right:-9999px">${link()}</div>`,
  "pushed off a little less": `<div style="position:absolute;left:-900px">${link()}</div>`,
  "pushed off by a move": `<div style="transform:translateX(-9999px)">${link()}</div>`,
  "pushed off by one of four margins": `<div style="margin:0 0 0 -9999px">${link()}</div>`,
  "five percent there": `<div style="opacity:5%">${link()}</div>`,
  "faded by a filter": `<div style="filter:opacity(0)">${link()}</div>`,
  "squeezed to no width": `<div style="transform:scaleX(0)">${link()}</div>`,
  "clipped with spaces": `<span style="position:absolute;clip:rect(0 0 0 0)">${link()}</span>`,
  "no height, clipped": `<div style="height:0;overflow:clip">${link()}</div>`,
  "nothing to click": link('style="pointer-events:none"'),
};

const SEEN: Record<string, string> = {
  plain: link(),
  "small grey print": link('style="color:#9ca3af;font-size:11px"'),
  "light grey, still there": link('style="color:#d4d4d8"'),
  "white on an inline dark band": `<div style="background:#111">${link('style="color:#fff"')}</div>`,
  "white on background-color": `<td style="background-color:rgb(17, 17, 17)">${link('style="color:#fff"')}</td>`,
  "white on bgcolor": `<table bgcolor="#111111"><tr><td>${link('style="color:#fff"')}</td></tr></table>`,
  "white on a dark class": `<style>.dark{background:#111}</style><div class="dark">${link('style="color:#fff"')}</div>`,
  "white on a dark tag rule": `<style>table{background-color:#111}</style><table><tr><td>${link('style="color:#fff"')}</td></tr></table>`,
  "white on a dark band, by where it is": `<style>.foot td{background:#111}</style><table class="foot"><tr><td>${link('style="color:#fff"')}</td></tr></table>`,
  "white on a picture": `<td background="https://x.com/a.png">${link('style="color:#fff"')}</td>`,
  "white on a CSS picture": `<td style="background:#fff url(a.png)">${link('style="color:#fff"')}</td>`,
  "white on a gradient": `<td style="background-image:linear-gradient(#111,#222)">${link('style="color:#fff"')}</td>`,
  "white on see-through black": `<td style="background:rgba(0,0,0,.8)">${link('style="color:#fff"')}</td>`,
  "a white button of its own": link('style="color:#fff;background:#111"'),
  "a white button from a class": `<style>.btn{background:#111;color:#fff}</style>${link('class="btn"')}`,
  "hidden on phones only": `<style>@media (max-width:600px){.x{display:none!important}}</style>${link('class="x"')}`,
  "hidden in dark mode only": `<style>@media (prefers-color-scheme:dark){.a .b{color:red}.x{display:none}}.y{color:red}</style>${link('class="x"')}`,
  "another class hidden": `<style>.x{display:none}</style>${link('class="xy"')}`,
  "the class with another": `<style>.x.y{display:none}</style>${link('class="x"')}`,
  "the class on another tag": `<style>td.x{display:none}</style>${link('class="x"')}`,
  "shown again, stronger": `<style>.x{display:none}a.x{display:inline}</style>${link('class="x"')}`,
  "shown again inline": `<style>.x{display:none}</style>${link('class="x" style="display:inline"')}`,
  "a size set back": `<div style="font-size:0"><div style="font-size:14px">${link()}</div></div>`,
  "in a table, no size around it": `<div style="font-size:0"><table><tr><td>${link()}</td></tr></table></div>`,
  "in a cell that cuts long words": `<table><tr><td style="max-width:0;overflow:hidden">${link()}</td></tr></table>`,
  "a small pull up": `<div style="margin-top:-12px;position:relative;left:-4px">${link()}</div>`,
  "shown inline, over any rule": `<style>a{display:none!important}</style>${link('style="display:inline ! important"')}`,
  "hidden only under .promo": `<style>.promo a{display:none}</style>${link()}`,
  "hidden right inside .promo, not deeper": `<style>.promo>a{display:none}</style><div class="promo"><p>${link()}</p></div>`,
  "hidden under .a .b, in the other order": `<style>.a .b a{display:none}</style><div class="b"><div class="a">${link()}</div></div>`,
  "hidden on hover": `<style>a:hover{display:none}</style>${link()}`,
  "hidden in one app only": `<style>[data-ogsc] a{display:none}u + .body a{display:none}</style><div class="body">${link()}</div>`,
  "shown again where it is": `<style>.x{display:none}.foot a.x{display:inline}</style><p class="foot">${link('class="x"')}</p>`,
  "a list with a blank selector": `<style>a,{display:none}</style>${link()}`,
  "a rule inside a comment": `<!--<style>a{display:none}</style>-->${link()}`,
  "hidden on big screens only": `<style>@media (min-width:600px){.x{display:none}}</style>${link('class="x"')}`,
  "hidden in print": `<style>@media print{a{display:none}}</style>${link()}`,
  "recoloured by an attribute, maybe": `<style>a[href*="u.example"]{color:#fff}</style>${link()}`,
  "a phone's own rule for dates": `<style>a[x-apple-data-detectors]{color:inherit!important;font-size:0}</style>${link()}`,
  "dark words in a <font>": `<font color="#333333">${link('style="color:inherit"')}</font>`,
  "white in a <font> on dark": `<div style="background:#111"><font color="#fff">${link('style="color:inherit"')}</font></div>`,
  "moved a little": `<div style="position:relative;left:-20px;transform:translateY(-50%)">${link()}</div>`,
  "overlapping by a margin": `<div style="margin:0 -300px 0 0">${link()}</div>`,
  "nearly solid": `<div style="opacity:90%;filter:opacity(0.9)">${link()}</div>`,
  "half see-through": link('style="color:rgb(0 0 0 / 0.6)"'),
  "a size in half": `<div style="transform:scale(0.5)">${link()}</div>`,
  "two links, one for phones": `<style>.m{display:none}</style>${link('class="m"')}${link('class="d"')}`,
};

describe("a link in HTML, as readers see it", () => {
  for (const [name, html] of Object.entries(UNSEEN))
    test(`not there: ${name}`, () => assert.equal(shown(html), false, html));
  for (const [name, html] of Object.entries(SEEN))
    test(`there: ${name}`, () => assert.equal(shown(html), true, html));

  test("on the colour the block stands on; an unknown one hides nothing", () => {
    const white = link('style="color:#fff"');
    assert.equal(shown(white, "#111111"), true);
    assert.equal(shown(white, null), true);
    assert.equal(shown(white, "#ffffff"), false);
    assert.equal(shown(link('style="color:#111"'), "#111111"), false);
  });

  test("hostile styles and markup stay fast", () => {
    const many = (n: number, f: (i: number) => string) =>
      Array.from({ length: n }, (_, i) => f(i)).join("");
    const cases = [
      `<style>${many(20_000, () => ".x{display:none}")}</style>${many(20_000, () => '<b class="x">')}${link()}`,
      `<style>${"a{".repeat(100_000)}</style>${link()}`,
      `<style>${"@media{".repeat(50_000)}</style>${link()}`,
      `<style>${",".repeat(200_000)}{color:red}</style>${link()}`,
      `<style>${"a,".repeat(100_000)}a{color:red}</style>${link()}`,
      // 45 KB took 0.9 s, four times that at twice the size (review of #2244).
      `<style>${"a,".repeat(20_000)}a{${"color:red;".repeat(20_000)}}</style>${link()}`,
      `<style>${"b ".repeat(20_000)}a{color:red}</style>${"<b>".repeat(20_000)}${link()}`,
      `<style>${many(2_000, () => "b b b b a{color:red}")}</style>${"<b>".repeat(5_000)}${link()}`,
      `<style>${"[".repeat(100_000)}{color:red}</style>${link()}`,
      "<style".repeat(50_000) + link(),
      "<div>".repeat(50_000) + "</p>".repeat(50_000) + link(),
      `<b class="${many(50_000, (i) => `c${i} `)}">${link()}</b>`,
    ];
    for (const html of cases) {
      const ms = Math.min(
        ...[1, 2, 3].map(() => {
          const t = cpuNow();
          scanAnchors(html, { at: () => true, behind: "#ffffff" });
          return cpuNow() - t;
        }),
      );
      assert.ok(ms < 1_500, `${html.slice(0, 40)}… took ${Math.round(ms)} ms`);
    }
  });
});

describe("a designed email's own link, on the colour behind it", () => {
  const LINK = { type: "link", id: "l", text: "Unsubscribe", href: "{{unsubscribe_url}}" };
  const run = (color: string) => ({
    type: "text",
    id: "t",
    text: "Leave",
    content: [{ text: "Leave", marks: { link: "{{unsubscribe_url}}", color } }],
  });
  const section = (children: unknown[], extra: object = {}) => ({
    type: "section",
    id: "s",
    children,
    ...extra,
  });
  const doc = (blocks: unknown[], theme: object = {}) =>
    EmailDocumentSchema.parse({ category: "marketing", blocks, theme });
  const html = {
    type: "html",
    id: "h",
    html: '<a href="{{unsubscribe_url}}" style="color:#fff">Leave</a>',
  };
  const row = (columnBg?: string) => ({
    type: "row",
    id: "r",
    backgroundColor: "#111111",
    columns: [
      {
        type: "column",
        id: "c",
        width: 100,
        backgroundColor: columnBg,
        children: [{ ...LINK, color: "#ffffff" }],
      },
    ],
  });
  const cases: [name: string, seen: boolean, blocks: unknown[], theme?: object][] = [
    ["white link on the white card", false, [{ ...LINK, color: "#ffffff" }]],
    ["white link on a dark card", true, [{ ...LINK, color: "#ffffff" }], { bodyColor: "#111111" }],
    [
      "white link in a dark section",
      true,
      [section([{ ...LINK, color: "#ffffff" }], { backgroundColor: "#111111" })],
    ],
    ["white link in a section with no colour", false, [section([{ ...LINK, color: "#ffffff" }])]],
    [
      "white link on a picture",
      true,
      [
        section([{ ...LINK, color: "#ffffff" }], {
          backgroundImage: { src: "https://x.com/a.png" },
        }),
      ],
    ],
    [
      "white link on a class's colour",
      true,
      [section([{ ...LINK, color: "#ffffff" }], { className: "bg-black" })],
    ],
    [
      "white link on Custom CSS",
      true,
      [section([{ ...LINK, color: "#ffffff" }], { customCss: "background: #111" })],
    ],
    ["white link in a dark row", true, [row()]],
    ["white link in a white column of a dark row", false, [row("#ffffff")]],
    ["white words on white", false, [run("#ffffff")]],
    [
      "white words in a dark section",
      true,
      [section([run("#ffffff")], { backgroundColor: "#111111" })],
    ],
    ["white HTML link on white", false, [html]],
    ["white HTML link in a dark section", true, [section([html], { backgroundColor: "#111111" })]],
    [
      "a button in its own colours",
      true,
      [
        {
          type: "button",
          id: "b",
          text: "Leave",
          href: "{{unsubscribe_url}}",
          backgroundColor: "#111111",
          textColor: "#ffffff",
        },
      ],
    ],
    [
      "a button nobody reads",
      false,
      [
        {
          type: "button",
          id: "b",
          text: "Leave",
          href: "{{unsubscribe_url}}",
          backgroundColor: "#ffffff",
          textColor: "#fefefe",
        },
      ],
    ],
  ];
  for (const [name, seen, blocks, theme] of cases)
    test(`${name}: ${seen ? "theirs only" : "our footer"}, in the editor and in the send`, () => {
      const d = doc(blocks, theme);
      assert.equal(documentHasUnsubscribeLink(d), seen, "the static answer");
      let added: boolean | undefined;
      renderToHtml(d, { unsubscribe_url: URL }, { onUnitpostFooter: (a) => (added = a) });
      assert.equal(added, !seen, "the send");
    });
});

// One block's `<style>` holds for the whole email (review of #2244).
describe("rules from another block", () => {
  const FOOTER = {
    marketingFooter: buildMarketingFooterFragment({}, "tokens"),
    footerVars: { unsubscribe_url: URL, company_name: "Acme", company_address: "1 Main St" },
  };
  const css = (rules: string) => ({
    type: "html",
    id: "css",
    html: `<style>${rules}</style><p>Hi</p>`,
  });
  const own = {
    html: {
      type: "html",
      id: "o",
      html: '<p class="u"><a href="{{unsubscribe_url}}">Leave</a></p>',
    },
    link: { type: "link", id: "o", text: "Leave", href: "{{unsubscribe_url}}" },
    button: { type: "button", id: "o", text: "Leave", href: "{{unsubscribe_url}}" },
  };
  const added = (blocks: unknown[]) => {
    let out = false;
    const html = renderToHtml(
      EmailDocumentSchema.parse({ category: "marketing", blocks }),
      { unsubscribe_url: URL },
      { ...FOOTER, onUnitpostFooter: (x) => (out = x) },
    );
    return { out, html };
  };
  for (const [name, block] of Object.entries(own)) {
    test(`${name}: hidden from another block keeps our footer, before or after it`, () => {
      for (const rules of ["a{display:none!important}", "p a,td a{visibility:hidden!important}"]) {
        assert.equal(added([css(rules), block]).out, true, rules);
        assert.equal(added([block, css(rules)]).out, true, rules);
      }
    });
    test(`${name}: rules that hide something else, or on phones only, take ours off`, () => {
      const rules =
        ".promo{display:none}.x a{display:none}a{color:#333}@media (max-width:600px){a{display:none}}";
      assert.equal(added([css(rules), block]).out, false);
    });
  }

  const visible = (html: string) => hasUnsubscribeLink(html, URL, { shown: true, behind: null });
  const HIDE = [
    "table{display:none!important}",
    "tr,td{display:none!important}",
    "tbody{display:none!important}",
    "a{visibility:hidden!important}",
    "p,a{font-size:0!important}",
    "td{position:absolute!important;left:-9999px!important}",
    "@media all{a{display:none!important}}",
    "table,p{height:0!important;overflow:hidden!important}",
    "td,p{transform:scale(0)!important}",
    "td,p{position:absolute!important;clip:rect(0,0,0,0)!important}",
    'a[href*="u.example"]{font-size:0!important}',
    'a[href*="u.example"]{color:#fff!important}',
    "body a{color:#fff!important}",
  ];
  test("the email's own CSS can't hide our footer, in a design or in raw HTML", () => {
    const lastLink = (html: string) => html.slice(html.lastIndexOf(`<a href="${URL}"`));
    for (const rules of HIDE) {
      const raw = appendUnitpostFooter(`<style>${rules}</style><div>Hi</div>`, FOOTER);
      assert.equal(visible(raw), true, `raw: ${rules}`);
      assert.match(lastLink(raw), /^[^>]*display:inline!important/, `raw: ${rules}`);
      // In a design a rule on `table` hides the card the footer is in, words and all.
      const designed = added([css(rules)]).html;
      assert.match(lastLink(designed), /^[^>]*display:inline!important/, `designed: ${rules}`);
      if (!rules.startsWith("t")) assert.equal(visible(designed), true, `designed: ${rules}`);
    }
  });
  test("a footer table that has its own <tbody>, or a <thead>, isn't closed twice", () => {
    const link = `<p><a href="${URL}">Unsubscribe</a></p>`;
    for (const table of [
      `<table><tbody><tr><td>${link}</td></tr></tbody></table>`,
      `<table><thead><tr><th>Us</th></tr></thead><tr><td>${link}</td></tr></table>`,
      `<table><tr><td><table><tbody><tr><td>${link}</td></tr></tbody></table></td></tr></table>`,
    ]) {
      const html = footerThatShows(table, "<style>a{display:none!important}</style>", URL);
      assert.notEqual(html, table);
      assert.equal(html.match(/<tbody/g)?.length, html.match(/<\/tbody>/g)?.length, html);
      assert.equal(visible(`<style>a{display:none!important}</style>${html}`), true);
    }
  });
  test("any other email keeps the footer as it was, to the byte", () => {
    const plain = appendUnitpostFooter("<div>Hi</div>", FOOTER).replace("<div>Hi</div>", "");
    for (const rules of [
      "a{color:#06c}",
      ".x a{display:none}",
      "@media (max-width:600px){.m{display:none!important}}",
    ]) {
      const body = `<style>${rules}</style><div>Hi</div>`;
      assert.equal(appendUnitpostFooter(body, FOOTER), body + plain, rules);
    }
  });
});
