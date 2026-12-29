// `unitpost_footer: "own"` is refused only when there is no doubt that nobody
// can click the link (owner 2026-12-23): a send with a real unsubscribe link
// we failed to read must never be blocked. So the "maybe" list below matters
// more than the "certain" one: each of those was, or could be, a working link.
import test from "node:test";
import assert from "node:assert/strict";

import { parseDocument, type EmailDocument } from "./schema";
import { prepareRawMarketing } from "./text";
import { renderToHtml } from "./render";
import {
  UNSUBSCRIBE_SEND_TEXT as TEXT,
  editorUnsubscribeMessage,
  ownLinkState,
  rawOwnFooterProblem,
  unitpostFooterProblem,
  withSettledUnitpostFooter,
} from "./unsubscribe-link";

const L = 'href="{{unsubscribe_url}}"';
const URL = "https://links.example.com/unsubscribe/abc";

/** Nobody can click any of these, in any mail app. */
const CERTAIN: [string, string, "empty" | "hidden"][] = [
  ["no words", `<p>Hi</p><a ${L}></a>`, "empty"],
  ["spaces", `<a ${L}>  \n </a>`, "empty"],
  ["a no-break space", `<a ${L}>&nbsp;</a>`, "empty"],
  ["zero-width characters", `<a ${L}>&#8203;&zwnj;</a>`, "empty"],
  ["an empty span", `<a ${L}><span style="color:#333"> </span></a>`, "empty"],
  ["a line break", `<a ${L}><br></a>`, "empty"],
  [
    "a coloured pill with no words",
    `<a ${L} style="background-color:#111;padding:8px"></a>`,
    "empty",
  ],
  ["no words, with a stylesheet and no class", `<style>p{color:red}</style><a ${L}></a>`, "empty"],
  ["not displayed", `<a ${L} style="display:none">Unsubscribe</a>`, "hidden"],
  [
    "not displayed, important",
    `<a ${L} style="DISPLAY : none !important">Unsubscribe</a>`,
    "hidden",
  ],
  [
    "in a div not displayed",
    `<div style="display:none"><p>Bye <a ${L}>Unsubscribe</a></p></div>`,
    "hidden",
  ],
  [
    "in a table row not displayed",
    `<table><tr style="display:none"><td><a ${L}>Unsubscribe</a></td></tr></table>`,
    "hidden",
  ],
  [
    "in a table not displayed",
    `<table style="display:none"><tbody><tr><td><a ${L}>Unsubscribe</a></td></tr></tbody></table>`,
    "hidden",
  ],
  [
    "both of them unseen",
    `<a ${L}></a><span style="display:none"><a ${L}>Unsubscribe</a></span>`,
    "empty",
  ],
];

/** Someone may see these, so they are sent (and warned about where it looks odd). */
const MAYBE: [string, string][] = [
  ["a plain link", `<a ${L}>Unsubscribe</a>`],
  ["one letter", `<a ${L}>x</a>`],
  ["an image", `<a ${L}><img src="https://x.example/u.png"></a>`],
  ["an image with no address", `<a ${L}><img alt="Unsubscribe"></a>`],
  ["a drawing", `<a ${L}><svg><path d="M0 0"/></svg></a>`],
  ["a table inside the link", `<a ${L}><table><tr><td></td></tr></table></a>`],
  ["words only Outlook reads", `<a ${L}><!--[if mso]>Unsubscribe<![endif]--></a>`],
  ["a value", `<a ${L}>{{label}}</a>`],
  ["template logic for words", `<a ${L}>{% if x %}Unsubscribe{% endif %}</a>`],
  [
    "a picture as its background",
    `<a ${L} style="background:url(https://x.example/u.png);width:90px"></a>`,
  ],
  ["a class that may draw it", `<style>.u{background:url(u.png)}</style><a ${L} class="u"></a>`],
  ["words from a stylesheet", `<style>a:after{content:"Unsubscribe"}</style><a ${L}></a>`],
  ["words for a screen reader", `<a ${L} aria-label="Unsubscribe"></a>`],
  ["a link nothing closes", `<a ${L}>`],
  ["words after a link nothing closes", `<a ${L}><p>Unsubscribe`],
  [
    "a stylesheet that may show it",
    `<style>@media (max-width:600px){.m{display:block!important}}</style><div class="m" style="display:none"><a ${L}>Unsubscribe</a></div>`,
  ],
  [
    "any stylesheet at all",
    `<style>p{color:red}</style><a ${L} style="display:none">Unsubscribe</a>`,
  ],
  [
    "a class on the hidden box",
    `<div class="m" style="display:none"><a ${L}>Unsubscribe</a></div>`,
  ],
  ["the hidden attribute, which some apps drop", `<a ${L} hidden>Unsubscribe</a>`],
  ["see-through", `<a ${L} style="opacity:0">Unsubscribe</a>`],
  ["text in the background's colour", `<a ${L} style="color:#fff">Unsubscribe</a>`],
  ["tiny", `<a ${L} style="font-size:0">Unsubscribe</a>`],
  [
    "display set by template logic",
    `<a ${L} style="display:none" {% if x %}title="a"{% endif %}>Unsubscribe</a>`,
  ],
  [
    "a paragraph a browser closes early",
    `<p style="display:none">x<div><a ${L}>Unsubscribe</a></div></p>`,
  ],
  [
    "straight in a hidden table, which moves it out",
    `<table style="display:none"><a ${L}>Unsubscribe</a></table>`,
  ],
  [
    "a list item a browser closes early",
    `<ul><li style="display:none">x<li><a ${L}>Unsubscribe</a></li></li></ul>`,
  ],
  ["after a hidden box", `<div style="display:none">Preview text</div><a ${L}>Unsubscribe</a>`],
  [
    "after a hidden box closed twice",
    `<div style="display:none">Hi</div></div><a ${L}>Unsubscribe</a>`,
  ],
  ["tags that don't match", `<div style="display:none"><span>Hi</div><a ${L}>Unsubscribe</a>`],
  ["one of two", `<a ${L}></a> <a ${L}>Unsubscribe</a>`],
  [
    "one of two, the other not displayed",
    `<a ${L} style="display:none">x</a> <a ${L}>Unsubscribe</a>`,
  ],
  ["display:none written in a comment", `<a ${L} style="/* display:none */">Unsubscribe</a>`],
  ["display:none, then shown", `<a ${L} style="display:none;display:block">Unsubscribe</a>`],
];

const marketing = (blocks: unknown[], over: Record<string, unknown> = {}): EmailDocument =>
  parseDocument({
    version: 1,
    theme: {},
    category: "marketing",
    unitpostFooter: "own",
    blocks,
    ...over,
  });
const htmlDoc = (html: string) => marketing([{ type: "html", id: "h", html }]);

test("own: a raw send is refused only for a link nobody can click, with the reason", () => {
  for (const [name, html, why] of CERTAIN)
    assert.equal(
      rawOwnFooterProblem(html),
      why === "empty" ? TEXT.ownLinkEmpty : TEXT.ownLinkHidden,
      name,
    );
  for (const [name, html] of MAYBE) assert.equal(rawOwnFooterProblem(html), null, name);
  for (const html of [undefined, "", "<p>Hi</p>", `<!-- <a ${L}>x</a> -->`])
    assert.equal(rawOwnFooterProblem(html), TEXT.ownLinkMissing);
});

test("own: what is sent agrees with what is refused", () => {
  const added = (html: string) =>
    prepareRawMarketing({ html, unsubscribeUrl: URL, unitpostFooter: "own" }).footerAdded;
  for (const [name, html] of CERTAIN) assert.equal(added(html), true, name);
  for (const [name, html] of MAYBE) assert.equal(added(html), false, name);
});

test("own: a template says the same as a raw send, and a send of one never goes out with no way out", () => {
  const added = (doc: EmailDocument) => {
    let out: boolean | undefined;
    renderToHtml(
      doc,
      { unsubscribe_url: URL },
      { onUnitpostFooter: (a: boolean) => void (out = a) },
    );
    return out;
  };
  for (const [name, html, why] of CERTAIN) {
    const doc = htmlDoc(html);
    assert.equal(ownLinkState(doc), why, name);
    assert.equal(
      unitpostFooterProblem(doc),
      why === "empty" ? TEXT.ownTemplateLinkEmpty : TEXT.ownTemplateLinkHidden,
      name,
    );
    assert.equal(added(doc), true, name);
    // The editor has no setting to change: our footer comes back instead.
    assert.equal(withSettledUnitpostFooter(doc).unitpostFooter, "auto", name);
  }
  for (const [name, html] of MAYBE) {
    const doc = htmlDoc(html);
    assert.equal(ownLinkState(doc), "ok", name);
    assert.equal(unitpostFooterProblem(doc), null, name);
    // As sent, these two hold nothing: a drawing is dropped, and an unclosed
    // link is closed. Not refused, and our footer is added.
    assert.equal(added(doc), ["a drawing", "a link nothing closes"].includes(name), name);
  }
});

test("own: a stylesheet in one HTML block leaves a doubt about a link in another", () => {
  const css = { type: "html", id: "s", html: "<style>a{display:inline!important}</style>" };
  const link = (html: string) => ({ type: "html", id: "h", html });
  const off = link(`<a ${L} style="display:none">Unsubscribe</a>`);
  assert.equal(ownLinkState(marketing([off])), "hidden");
  assert.equal(ownLinkState(marketing([css, off])), "ok");
  assert.equal(ownLinkState(marketing([css, link(`<a ${L}></a>`)])), "empty");
});

test("own: our own blocks, by their words and Custom CSS", () => {
  const button = (text: string, over = {}) => ({
    type: "button",
    id: "b",
    text,
    href: "{{unsubscribe_url}}",
    ...over,
  });
  const cases: [string, unknown[], string][] = [
    ["a button", [button("Unsubscribe")], "ok"],
    ["a button with no words", [button(" ")], "empty"],
    ["a button whose words are a value", [button("{{label}}")], "ok"],
    [
      "a button in white on white",
      [button("Unsubscribe", { backgroundColor: "#ffffff", textColor: "#ffffff" })],
      "ok",
    ],
    ["a button not displayed", [button("Unsubscribe", { customCss: "display:none" })], "hidden"],
    [
      "a button with a class too",
      [button("Unsubscribe", { customCss: "display:none", className: "sm:block" })],
      "ok",
    ],
    [
      "a section not displayed",
      [{ type: "section", id: "s", customCss: "display:none", children: [button("Unsubscribe")] }],
      "hidden",
    ],
    [
      "linked words",
      [
        {
          type: "text",
          id: "t",
          text: "x",
          content: [{ text: "Leave", marks: { link: "{{unsubscribe_url}}" } }],
        },
      ],
      "ok",
    ],
    [
      "a linked space",
      [
        {
          type: "text",
          id: "t",
          text: "x",
          content: [{ text: " ", marks: { link: "{{unsubscribe_url}}" } }],
        },
      ],
      "empty",
    ],
    [
      "see-through words",
      [
        {
          type: "text",
          id: "t",
          text: "x",
          content: [
            { text: "Leave", marks: { link: "{{unsubscribe_url}}", color: "transparent" } },
          ],
        },
      ],
      "ok",
    ],
    [
      "an image",
      [{ type: "image", id: "i", src: "https://x.example/u.png", href: "{{unsubscribe_url}}" }],
      "ok",
    ],
    ["markdown", [{ type: "markdown", id: "m", markdown: "[Leave]({{unsubscribe_url}})" }], "ok"],
    [
      "markdown with no words",
      [{ type: "markdown", id: "m", markdown: "[ ]({{unsubscribe_url}})" }],
      "empty",
    ],
    ["no link", [button("Shop", { href: "https://x.example" })], "missing"],
  ];
  for (const [name, blocks, want] of cases)
    assert.equal(ownLinkState(marketing(blocks)), want, name);
});

test("own: the editor says the refusal in its own words", () => {
  for (const said of [TEXT.ownTemplateLinkEmpty, TEXT.ownTemplateLinkHidden]) {
    const shown = editorUnsubscribeMessage(said);
    assert.notEqual(shown, said);
    assert.doesNotMatch(shown, /"own"|"auto"|unitpost_footer/);
  }
});

test("own: the check is linear", () => {
  const big = `${"<div><span>x</span></div>".repeat(20_000)}<a ${L}></a>`;
  const open = `${"<a>".repeat(1)}${"<div>".repeat(50_000)}<a ${L}></a>`;
  for (const html of [big, open]) {
    const t = performance.now();
    rawOwnFooterProblem(html);
    assert.ok(performance.now() - t < 1500, `${Math.round(performance.now() - t)} ms`);
  }
});
