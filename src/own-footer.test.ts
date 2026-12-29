// The own-footer rule (ADR-0269; one footer, never two, owner 2026-12-22), as
// a matrix: three editors × auto/always/own × where the link sits, on the HTML
// and text parts, through the same calls the send paths make
// (renderTemplateForSend, renderToHtml/renderToText).
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { parseTsxDocument } from "./codec";
import { renderToHtml } from "./render";
import { prepareRawMarketing, renderToText } from "./text";
import { createElement } from "react";
import { Email, Link, Text, fromJsx, render } from "./react";
import { docToTiptap, tiptapToDoc } from "./tiptap";
import { renderTemplateForSend } from "./template-send";
import { lintEmailDesign } from "./design-lint";
import {
  addsUnitpostFooter,
  documentHasUnsubscribeLink,
  documentLinksToUnsubscribeUrl,
  documentMentionsUnsubscribeToken,
  editorUnsubscribeMessage,
  effectiveUnitpostFooter,
  hasUnsubscribeLink,
  isUnsubscribeToken,
  hrefMentionsUnsubscribeToken,
  mentionsUnsubscribeToken,
  normalizeDocumentHrefs,
  normalizeVariableHref,
  OWN_LINK_MISSING_IN_EDITOR,
  UNSUBSCRIBE_SEND_TEXT,
  unsubscribeHints,
  unsubscribeLinkBlockId,
  withPinnedUnitpostFooter,
  withSettledUnitpostFooter,
  visibleAnchors,
} from "./unsubscribe-link";
import { EmailDocumentSchema, type EmailDocument } from "./schema";

const URL = "https://app.unitpost.test/unsubscribe?token=abc.DEF_123";
// Our default footer's sentence (render.ts defaultFooterHtml / text.ts).
const OURS = "You are receiving this email because you opted in.";

type Mode = "designed" | "code" | "simple";
type Where =
  | "present"
  | "absent"
  | "hidden"
  | "comment"
  | "mso"
  | "text-only"
  | "image"
  | "button"
  | "in-url";

// The body for each case, written in each mode (a Code template is one Html
// block; comment and mso cases are Code-only, the designed rows are plain).
function body(mode: Mode, where: Where): string {
  if (mode === "code") {
    const html: Record<Where, string> = {
      present: '<p>Hi</p><p><a href="{{unsubscribe_url}}">Leave this list</a></p>',
      absent: "<p>Hi</p>",
      hidden:
        '<p>Hi</p>{% if contact.plan == "vip" %}<a href="{{ unsubscribe_url }}">Bye</a>{% endif %}',
      comment: '<p>Hi</p><!-- <a href="{{unsubscribe_url}}">Unsubscribe</a> -->',
      mso: '<p>Hi</p><!--[if mso]><a href="{{unsubscribe_url}}">Unsubscribe</a><![endif]-->',
      "text-only": "<p>Hi. To leave, go to {{unsubscribe_url}}</p>",
      image:
        '<p>Hi</p><a href="{{unsubscribe_url}}"><img src="https://x.test/u.png" alt="Bye"></a>',
      button:
        '<p>Hi</p><!--[if mso]><v:roundrect href="{{unsubscribe_url}}"></v:roundrect><![endif]--><!--[if !mso]><!--><a href="{{ unsubscribe_url }}" style="background:#000;color:#fff;padding:12px">Stop emails</a><!--<![endif]-->',
      "in-url": '<p>Hi</p><a href="https://mysite.test/out?u={{unsubscribe_url}}">Unsubscribe</a>',
    };
    return `CODE:${html[where]}`;
  }
  const blocks: Record<Where, string> = {
    present: '<Text>Hi</Text><Link href="{{unsubscribe_url}}">Leave this list</Link>',
    absent: "<Text>Hi</Text>",
    hidden: `<Text>Hi</Text><Condition if='contact.plan == "vip"'><Link href="{{unsubscribe_url}}">Bye</Link></Condition>`,
    comment: "<Text>Hi</Text><Text>No link</Text>",
    mso: "<Text>Hi</Text><Text>No link</Text>",
    "text-only": "<Text>To leave, go to {{unsubscribe_url}}</Text>",
    image:
      '<Text>Hi</Text><Image src="https://x.test/u.png" alt="Bye" href="{{unsubscribe_url}}" />',
    button: '<Text>Hi</Text><Button href="{{ unsubscribe_url }}">Stop emails</Button>',
    "in-url":
      '<Text>Hi</Text><Link href="https://mysite.test/out?u={{unsubscribe_url}}">Unsubscribe</Link>',
  };
  return blocks[where];
}

function doc(
  mode: Mode,
  where: Where,
  footer: "auto" | "always" | "own" | undefined,
): EmailDocument {
  const b = body(mode, where);
  if (b.startsWith("CODE:")) {
    return EmailDocumentSchema.parse({
      category: "marketing",
      language: "v2",
      ...(footer ? { unitpostFooter: footer } : {}),
      blocks: [{ type: "html", id: "h1", html: b.slice(5) }],
    });
  }
  const attr = footer ? ` unitpost-footer="${footer}"` : "";
  const { doc: d } = parseTsxDocument(
    `<Email category="marketing" language="v2"${attr}>${body(mode, where)}</Email>`,
  );
  // The template language marker isn't an <Email> attribute (ADR-0245).
  const v2 = { ...d, language: "v2" as const };
  return mode === "simple" ? { ...v2, compositionMode: "simple" } : v2;
}

// The cases where the body, as rendered for this recipient, has their link
// where they can see it. The same in every editor and under every setting.
const COUNTS: Record<Where, boolean> = {
  present: true,
  absent: false,
  hidden: false, // contact.plan is "free" for this recipient
  comment: false,
  mso: false,
  "text-only": false,
  image: true,
  button: true,
  "in-url": false,
};

function send(d: EmailDocument) {
  const r = renderTemplateForSend({
    doc: d,
    subject: "Hello",
    provided: { unsubscribe_url: URL },
    contact: { email: "a@b.test", plan: "free" },
    html: { footerVars: { unsubscribe_url: URL } },
    text: { footerVars: { unsubscribe_url: URL } },
  });
  assert.equal(r.outcome, "rendered", JSON.stringify(r.missing ?? r));
  return { html: r.html!, text: r.text! };
}

// Simple mode collapses the footer to one line with an "Unsubscribe" link.
function oursIn(mode: Mode, html: string): boolean {
  if (mode === "simple")
    return html.includes('font-size:12px">') && html.includes(">Unsubscribe</a>");
  return html.includes(OURS);
}
function oursInText(mode: Mode, text: string): boolean {
  if (mode === "simple") return text.includes(`Unsubscribe: ${URL}`);
  return text.includes(OURS);
}

describe("own footer matrix (ADR-0269)", () => {
  for (const mode of ["designed", "code", "simple"] as Mode[]) {
    // Simple can't hold an Html block or a Condition (it expands them to
    // lines); the remaining cases cover it.
    const wheres: Where[] =
      mode === "simple"
        ? ["present", "absent", "text-only", "button", "in-url"]
        : (Object.keys(COUNTS) as Where[]);
    for (const where of wheres) {
      for (const footer of ["auto", "always", "own"] as const) {
        const expectOurs = !COUNTS[where];
        test(`${mode} · ${footer} · link ${where} → ${expectOurs ? "our footer" : "theirs only"}`, () => {
          const { html, text } = send(doc(mode, where, footer));
          assert.equal(oursIn(mode, html), expectOurs, html);
          // Simple's text line is the same "Unsubscribe: <url>" either way;
          // what matters there is that the URL is in it (below).
          if (mode !== "simple") assert.equal(oursInText(mode, text), expectOurs, text);
          // The text part always carries the URL, one way or the other.
          assert.ok(text.includes(URL), text);
          // Never a literal token in a send.
          assert.ok(!/\{\{\s*unsubscribe_url/.test(html.replace(/<!--[\s\S]*?-->/g, "")), html);
          if (!expectOurs) {
            // Their link resolved to this recipient's URL.
            assert.ok(hasUnsubscribeLink(html, URL));
            assert.ok(!text.includes(OURS));
          }
        });
      }
    }
  }

  test("a v1 (no logic) template follows the same rule", () => {
    const v1 = { ...doc("designed", "present", "auto"), language: undefined };
    const r = renderTemplateForSend({
      doc: v1,
      subject: "Hi",
      provided: { unsubscribe_url: URL },
      html: { footerVars: { unsubscribe_url: URL } },
      text: { footerVars: { unsubscribe_url: URL } },
    });
    assert.ok(!r.html!.includes(OURS));
    assert.ok(!r.text!.includes(OURS));
    assert.ok(hasUnsubscribeLink(r.html!, URL));
    const none = { ...doc("designed", "absent", "auto"), language: undefined };
    assert.ok(renderToHtml(none, { unsubscribe_url: URL }).includes(OURS));
  });

  test("simple: the one-line footer is what the link replaces", () => {
    const theirs = send(doc("simple", "present", "auto")).html;
    assert.ok(!theirs.includes("Sent by"), theirs);
    assert.equal(theirs.split(URL).length - 1, 1, theirs);
    const ours = send(doc("simple", "absent", "auto")).html;
    assert.ok(ours.includes(`>Unsubscribe</a>`), ours);
    // "always" (kept for older API calls) never adds a second one.
    const always = send(doc("simple", "present", "always")).html;
    assert.equal(always.split(URL).length - 1, 1, always);
  });

  test("text part: one Unsubscribe line when the text has no URL (links off)", () => {
    const d = doc("designed", "present", "auto");
    const html = renderToHtml(d, { unsubscribe_url: URL });
    assert.ok(!html.includes(OURS));
    const text = renderToText(d, { unsubscribe_url: URL }, { links: false, unitpostFooter: false });
    assert.match(text, new RegExp(`Unsubscribe: ${URL.replace(/[.?]/g, "\\$&")}$`));
  });

  test("renderToText alone decides like the HTML", () => {
    const d = doc("designed", "present", "auto");
    assert.ok(!renderToText(d, { unsubscribe_url: URL }).includes(OURS));
    assert.ok(
      renderToText(doc("designed", "absent", "auto"), { unsubscribe_url: URL }).includes(OURS),
    );
  });

  test("a hidden-by-logic link counts for the recipient who sees it", () => {
    const d = doc("designed", "hidden", "auto");
    const r = renderTemplateForSend({
      doc: d,
      subject: "Hi",
      provided: { unsubscribe_url: URL },
      contact: { email: "a@b.test", plan: "vip" },
      html: { footerVars: { unsubscribe_url: URL } },
      text: { footerVars: { unsubscribe_url: URL } },
    });
    assert.ok(!r.html!.includes(OURS));
    assert.ok(!r.text!.includes(OURS));
  });

  test("transactional never gets the footer, token or not", () => {
    const { doc: d } = parseTsxDocument('<Email category="transactional"><Text>Hi</Text></Email>');
    assert.ok(!renderToHtml(d, { unsubscribe_url: URL }).includes(OURS));
    assert.equal(addsUnitpostFooter(d, false, "", URL), false);
  });

  test("a document saved before the setting follows the same rule", () => {
    const legacy = doc("designed", "present", undefined);
    assert.equal(legacy.unitpostFooter, undefined);
    assert.equal(effectiveUnitpostFooter(legacy), "auto");
    assert.ok(!send(legacy).html.includes(OURS));
    assert.equal(effectiveUnitpostFooter(doc("designed", "absent", undefined)), "auto");
  });

  test("the workspace footer (Settings) is our footer: the body link replaces it too", () => {
    const d = doc("designed", "present", "auto");
    const fragment = {
      version: 5 as const,
      blocks: [{ type: "text" as const, id: "f", text: "WORKSPACE FOOTER", fontSize: 12 }],
    };
    const html = renderToHtml(d, { unsubscribe_url: URL }, { marketingFooter: fragment as never });
    assert.ok(!html.includes("WORKSPACE FOOTER"));
    const none = renderToHtml(
      doc("designed", "absent", "auto"),
      { unsubscribe_url: URL },
      { marketingFooter: fragment as never },
    );
    assert.ok(none.includes("WORKSPACE FOOTER"));
  });

  test("the preview (no recipient) decides on the unfilled token", () => {
    const preview = { footerVars: { unsubscribe_url: "#unsubscribe" } };
    assert.ok(!renderToHtml(doc("code", "present", "own"), {}, preview).includes(OURS));
    assert.ok(!renderToHtml(doc("code", "present", "auto"), {}, preview).includes(OURS));
    assert.ok(renderToHtml(doc("code", "absent", "auto"), {}, preview).includes(OURS));
    assert.ok(!renderToHtml(doc("designed", "button", "auto"), {}, preview).includes(OURS));
  });

  // F7-3: the library's own render() has no recipient link, so it adds no
  // fallback footer (whose unfilled token read as the email's own link).
  // F7-3: the library's React render() has no recipient link to fill, so it
  // adds no built-in footer of ours: a raw marketing send of its output gets
  // the workspace's footer, never a second, address-less one. Template reads
  // and previews (renderToHtml) still show where the footer goes.
  test("React render(): no recipient link, no built-in fallback footer", () => {
    const el = createElement(Email, { category: "marketing" }, createElement(Text, null, "Hello"));
    assert.ok(!render(el).includes(OURS));
    assert.ok(!render(el).includes("unsubscribe_url"));
    assert.ok(render(el, { unsubscribe_url: URL }).includes(OURS));
    const d = doc("designed", "absent", "auto");
    assert.ok(renderToHtml(d, {}).includes(OURS));
  });

  // The same email from React (sent raw) and as a Design template gets the
  // same footer outcome (F7-3 parity): its own link, so never ours.
  test("React render() sent raw vs the Design template: same footer outcome", () => {
    const withLink = (footer: "auto" | "own") =>
      createElement(
        Email,
        { category: "marketing", unitpostFooter: footer },
        createElement(Text, null, "Hello"),
        createElement(Link, { href: "{{unsubscribe_url}}" }, "Unsubscribe"),
      );
    for (const footer of ["auto", "own"] as const) {
      const el = withLink(footer);
      const html = render(el);
      const raw = prepareRawMarketing({
        html,
        unsubscribeUrl: URL,
        ...(footer === "own" ? { unitpostFooter: "own" as const } : {}),
      });
      let templateAdds: boolean | undefined;
      renderToHtml(
        fromJsx(el),
        { unsubscribe_url: URL },
        {
          footerVars: { unsubscribe_url: URL },
          onUnitpostFooter: (a) => (templateAdds = a),
        },
      );
      assert.equal(templateAdds, false, footer);
      assert.equal(raw.footerAdded, false, footer);
    }
  });
});

describe("hasUnsubscribeLink", () => {
  test("exact href only; quotes, entities and spacing", () => {
    assert.ok(hasUnsubscribeLink(`<a href="${URL}">x</a>`, URL));
    assert.ok(hasUnsubscribeLink(`<a class=b href='${URL}'>x</a>`, URL));
    assert.ok(hasUnsubscribeLink(`<a href=${URL}>x</a>`, URL));
    assert.ok(hasUnsubscribeLink(`<A HREF="{{ unsubscribe_url }}">x</A>`));
    assert.ok(
      hasUnsubscribeLink(
        `<a href="https://x.test/u?a=1&amp;b=2">x</a>`,
        "https://x.test/u?a=1&b=2",
      ),
    );
    assert.ok(!hasUnsubscribeLink(`<a data-href="${URL}" href="#">x</a>`, URL));
    assert.ok(!hasUnsubscribeLink(`<a href="${URL}&x=1">x</a>`, URL));
    assert.ok(!hasUnsubscribeLink(`<a href="https://mysite.test/out?u=${URL}">x</a>`, URL));
    assert.ok(!hasUnsubscribeLink(`<p>${URL}</p>`, URL));
    assert.ok(!hasUnsubscribeLink(`<abbr href="${URL}">x</abbr>`, URL));
    assert.ok(!hasUnsubscribeLink(`<!-- <a href="${URL}">x</a> -->`, URL));
  });

  test("linear on long hostile input", () => {
    const evil = "<a " + " ".repeat(200_000) + "href" + " ".repeat(200_000);
    const t = Date.now();
    assert.equal(hasUnsubscribeLink(evil + "<!--".repeat(50_000), URL), false);
    assert.ok(Date.now() - t < 2000);
  });

  // `own`: the sender vouches for the link, so any real <a href> counts; what
  // doesn't is markup no client shows as a link. (`auto` asks for `shown`,
  // below.)
  test("HTML: any real <a href> counts, hidden or not; comments, style, script don't", () => {
    for (const real of [
      `<a href="${URL}"></a>`,
      `<a href="${URL}" style="display:none">Unsubscribe</a>`,
      `<div style="display:none"><a href="${URL}">Unsubscribe</a></div>`,
      `<a href="${URL}"><img src="x.png"></a>`,
      `<!--[if !mso]><!--><a href="${URL}">Leave</a><!--<![endif]-->`,
      `<a title="a>b" href="${URL}">Leave</a>`,
      `<a href="${URL}" href="https://x.test">Leave</a>`,
      // Downlevel-revealed: a bogus comment to every client but Outlook.
      `<![if mso]><a href="${URL}">x</a><![endif]>`,
    ])
      assert.equal(hasUnsubscribeLink(real, URL), true, real);
    for (const none of [
      `<!-- <a href="${URL}">x</a> -->`,
      `<!--[if mso]><a href="${URL}">x</a><![endif]-->`,
      `<style><a href="${URL}">x</a></style>`,
      `<script>var s='<a href="${URL}">x</a>'</script>`,
      `<template><a href="${URL}">x</a></template>`,
      `<textarea><a href="${URL}">x</a></textarea>`,
      `<title><a href="${URL}">x</a></title>`,
      `<noscript><a href="${URL}">x</a></noscript>`,
      `<![CDATA[<a href="${URL}">x</a>]]>`,
      `<a title=" href='${URL}'" href="https://x.test">x</a>`,
      `<a href="https://x.test" href="${URL}">x</a>`,
      `<a xlink:href="${URL}">x</a>`,
      `<form action="${URL}"><button>x</button></form>`,
    ])
      assert.equal(hasUnsubscribeLink(none, URL), false, none);
  });

  // `auto`: a link readers can't see doesn't take our footer away
  // (unsubscribe-rule.test.ts holds the full list of shapes).
  test("HTML, `shown`: hidden and empty links don't count, styled ones do", () => {
    const shown = (html: string) => hasUnsubscribeLink(html, URL, { shown: true });
    for (const seen of [
      `<a href="${URL}">Leave</a>`,
      `<a href="${URL}" style="color:#999;font-size:10px">Leave</a>`,
      `<a href="${URL}"><img src="x.png" alt="Leave" width="80"></a>`,
      `<div style="font-size:0"><a href="${URL}" style="font-size:14px">Leave</a></div>`,
      `<!--[if !mso]><!--><a href="${URL}">Leave</a><!--<![endif]-->`,
    ])
      assert.equal(shown(seen), true, seen);
    for (const unseen of [
      `<a href="${URL}"></a>`,
      `<a href="${URL}">&nbsp;</a>`,
      `<a href="${URL}" hidden>Leave</a>`,
      `<a href="${URL}" style="display:none">Leave</a>`,
      `<div style="display:none"><p><a href="${URL}">Leave</a></p></div>`,
      `<a href="${URL}" style="font-size:0">Leave</a>`,
      `<a href="${URL}"><img src="x.gif" width="1" height="1"></a>`,
    ])
      assert.equal(shown(unseen), false, unseen);
  });

  test("on a send only the recipient's URL counts, never the unfilled token (E-07)", () => {
    assert.equal(hasUnsubscribeLink('<a href="{{unsubscribe_url}}">x</a>', URL), false);
    assert.equal(hasUnsubscribeLink('<a href="{{unsubscribe_url}}">x</a>'), true);
  });

  test("the editor's check finds the link in an Html block", () => {
    const d = (html: string) =>
      EmailDocumentSchema.parse({
        category: "marketing",
        unitpostFooter: "auto",
        blocks: [{ type: "html", id: "h", html }],
      });
    assert.equal(documentHasUnsubscribeLink(d('<a href="{{unsubscribe_url}}">Leave</a>')), true);
    assert.equal(
      documentHasUnsubscribeLink(d('<a href="{{unsubscribe_url}}" style="display:none">x</a>')),
      false,
    );
    assert.equal(documentLinksToUnsubscribeUrl(d('<a href="{{unsubscribe_url}}">Leave</a>')), true);
    assert.equal(
      documentLinksToUnsubscribeUrl(d('<!-- <a href="{{unsubscribe_url}}">x</a> -->')),
      false,
    );
  });

  test("an empty link at send: our footer is added", () => {
    const empty = EmailDocumentSchema.parse({
      category: "marketing",
      language: "v2",
      unitpostFooter: "auto",
      blocks: [{ type: "html", id: "h", html: '<p>Hi</p><a href="{{unsubscribe_url}}"></a>' }],
    });
    assert.ok(send(empty).html.includes(OURS));
  });

  // Code can give words a size (`style="font-size: 1px"`), so a link in a line
  // has the limits a Button, a Link block and raw HTML have.
  test("a link too small to read, in a line: our footer is added", () => {
    const link = (style = "") => `<a href="{{unsubscribe_url}}"${style}>Unsubscribe</a>`;
    const ours = (tsx: string) => {
      const { doc: d } = parseTsxDocument(
        `<Email category="marketing" language="v2" unitpost-footer="auto">${tsx}</Email>`,
      );
      const added = send(d).html.includes(OURS);
      assert.equal(documentHasUnsubscribeLink(d), !added, `the editor says the same: ${tsx}`);
      return added;
    };
    for (const tiny of [
      `<Text>${link(' style="font-size: 1px"')}</Text>`,
      `<Text>Bye <span style="font-size: 2px">${link()}</span></Text>`,
      `<Heading level={2}>${link(' style="font-size: 1px"')}</Heading>`,
      `<List><li>${link(' style="font-size: 1px"')}</li></List>`,
      `<Text font-size={1}>${link()}</Text>`,
      `<Heading level={2} font-size={2}>${link()}</Heading>`,
    ])
      assert.equal(ours(tiny), true, tiny);
    for (const fine of [
      `<Text>${link()}</Text>`,
      `<Text>${link(' style="font-size: 9px"')}</Text>`,
      `<Text font-size={1}>${link(' style="font-size: 12px"')}</Text>`,
      `<Heading level={2}>${link()}</Heading>`,
      `<List><li>${link()}</li></List>`,
    ])
      assert.equal(ours(fine), false, fine);
  });

  test("visibleAnchors reads the label", () => {
    assert.deepEqual(visibleAnchors('<a href="x"><b>Opt</b> out</a>'), [
      { href: "x", text: "Opt out" },
    ]);
  });
});

describe("static check and warnings", () => {
  const marketing = (tsx: string) =>
    parseTsxDocument(`<Email category="marketing" unitpost-footer="auto">${tsx}</Email>`).doc;

  test("documentHasUnsubscribeLink: a component, an image or HTML, in any branch", () => {
    assert.ok(documentHasUnsubscribeLink(doc("designed", "button", "auto")));
    assert.ok(documentHasUnsubscribeLink(doc("designed", "image", "auto")));
    assert.ok(documentLinksToUnsubscribeUrl(doc("designed", "image", "auto")));
    assert.ok(documentHasUnsubscribeLink(doc("designed", "hidden", "auto")));
    assert.ok(documentHasUnsubscribeLink(doc("code", "present", "auto")));
    assert.ok(documentLinksToUnsubscribeUrl(doc("code", "present", "auto")));
    assert.ok(!documentHasUnsubscribeLink(doc("code", "comment", "auto")));
    assert.ok(!documentHasUnsubscribeLink(doc("designed", "text-only", "auto")));
    assert.ok(!documentHasUnsubscribeLink(doc("designed", "in-url", "auto")));
  });

  const rules = (d: EmailDocument, addr?: string) =>
    unsubscribeHints(d, { companyAddress: addr }).map((h) => h.rule);

  test("token as text → make it a link", () => {
    assert.deepEqual(rules(doc("designed", "text-only", "auto")), ["unsubscribe-token-as-text"]);
  });
  test("token inside another URL → doesn't count", () => {
    assert.ok(rules(doc("designed", "in-url", "auto")).includes("unsubscribe-token-in-url"));
    assert.ok(!rules(doc("designed", "in-url", "auto")).includes("own-unsubscribe-link"));
  });
  test("their own opt-out link → opt-outs don't reach us", () => {
    const d = marketing(
      '<Text>Hi</Text><Link href="https://mysite.test/optout">Unsubscribe</Link>',
    );
    assert.deepEqual(rules(d), ["own-unsubscribe-link"]);
    const html = EmailDocumentSchema.parse({
      category: "marketing",
      unitpostFooter: "auto",
      blocks: [
        { type: "html", id: "h", html: '<a href="https://x.test/p">Manage preferences</a>' },
      ],
    });
    assert.deepEqual(rules(html), ["own-unsubscribe-link"]);
  });
  test("our footer off and no address → address warning; the address or its token silences it", () => {
    assert.deepEqual(rules(doc("designed", "present", "auto")), ["no-postal-address"]);
    const withToken = marketing(
      '<Text>{{company_address}}</Text><Link href="{{unsubscribe_url}}">Bye</Link>',
    );
    assert.deepEqual(rules(withToken), []);
    const written = marketing(
      '<Text>1 Main St, Springfield</Text><Link href="{{unsubscribe_url}}">Bye</Link>',
    );
    assert.deepEqual(rules(written, "1 Main St, Springfield"), []);
  });
  test("an own link reads the same under every setting, in HTML too", () => {
    for (const mode of ["auto", "always", "own"] as const)
      for (const editor of ["designed", "code"] as const)
        assert.deepEqual(rules(doc(editor, "present", mode)), ["no-postal-address"], mode);
  });
  test("transactional: no warnings", () => {
    const { doc: d } = parseTsxDocument(
      '<Email category="transactional"><Text>{{unsubscribe_url}}</Text></Email>',
    );
    assert.deepEqual(rules(d), []);
  });
  test("lintEmailDesign carries them for designed emails", () => {
    const hints = lintEmailDesign(doc("designed", "text-only", "auto")).map((h) => h.rule);
    assert.ok(hints.includes("unsubscribe-token-as-text"));
  });
});

describe("codec", () => {
  test("unitpost-footer round-trips and is printed only when set", async () => {
    const { printTsx } = await import("./codec");
    const d = doc("designed", "present", "always");
    assert.equal(d.unitpostFooter, "always");
    const printed = printTsx(d, { document: true });
    assert.match(printed, /unitpost-footer="always"/);
    assert.equal(parseTsxDocument(printed).doc.unitpostFooter, "always");
    const plain = EmailDocumentSchema.parse({ category: "marketing" });
    assert.doesNotMatch(printTsx(plain, { document: true }), /unitpost-footer/);
    const bad = parseTsxDocument('<Email unitpost-footer="never"><Text>x</Text></Email>');
    assert.equal(bad.doc.unitpostFooter, undefined);
    assert.equal(bad.warnings.length, 1);
  });
});

// Owner's component matrix (2026-12-18): the token link inside every
// component and nesting level, on the final per-recipient HTML, Designed and
// Code. Each case: is our footer there, and is no `{{` left in html or text.
describe("the link inside every component and nesting level", () => {
  const counts: [string, string][] = [
    ["a button", '<Button href="{{unsubscribe_url}}">Stop emails</Button>'],
    ["a text link", '<Text>Had enough? <a href="{{unsubscribe_url}}">Leave</a></Text>'],
    [
      "a link in a heading",
      '<Heading level={2}>Bye <a href="{{ unsubscribe_url }}">here</a></Heading>',
    ],
    [
      "columns in a row",
      '<Row><Column><Text>Left</Text></Column><Column><Button href="{{unsubscribe_url}}">Stop</Button></Column></Row>',
    ],
    [
      "3 levels of nested sections",
      '<Section><Section><Section><Link href="{{unsubscribe_url}}">Leave</Link></Section></Section></Section>',
    ],
    [
      "the template's own footer/social block",
      '<Row><Column><Image src="https://x.test/x.png" alt="X" href="https://x.com/acme" /></Column><Column><Image src="https://x.test/i.png" alt="Instagram" href="https://instagram.com/acme" /></Column></Row><Section background-color="#111111"><Text color="#ffffff">Acme, 1 Main St · <a href="{{unsubscribe_url}}">Unsubscribe</a> · <a href="https://acme.test/prefs">Preferences</a></Text></Section>',
    ],
    [
      "a loop (every copy resolves)",
      '<Loop each="items" as="item"><Link href="{{unsubscribe_url}}">Leave {{ item.title }}</Link></Loop>',
    ],
  ];
  const added: [string, string, Record<string, string>?][] = [
    [
      "only in a condition false for this recipient",
      `<Text>Hi</Text><Condition if='contact.plan == "vip"'><Button href="{{unsubscribe_url}}">Stop</Button></Condition>`,
    ],
    ["as plain text", "<Text>To leave: {{unsubscribe_url}}</Text>"],
    [
      "inside another URL's query",
      '<Link href="https://mysite.test/out?u={{unsubscribe_url}}">Unsubscribe</Link>',
    ],
  ];

  function run(tsx: string, contact: Record<string, string> = { plan: "free" }) {
    const { doc: d } = parseTsxDocument(
      `<Email category="marketing" unitpost-footer="auto"><Text>Hello</Text>${tsx}</Email>`,
    );
    const r = renderTemplateForSend({
      doc: { ...d, language: "v2" },
      subject: "Hi",
      provided: { unsubscribe_url: URL, items: [{ title: "A" }, { title: "B" }] } as never,
      contact: { email: "a@b.test", ...contact },
      html: { footerVars: { unsubscribe_url: URL } },
      text: { footerVars: { unsubscribe_url: URL } },
    });
    assert.equal(r.outcome, "rendered", JSON.stringify(r));
    return { html: r.html!, text: r.text! };
  }
  const noBraces = (s: string) => assert.ok(!s.includes("{{"), s);
  // The link is in the text part once, never twice (the footer's own link
  // included).
  const onceInText = (text: string, times = 1) => {
    assert.equal(text.split(URL).length - 1, times, text);
  };

  for (const [name, tsx] of counts) {
    test(`designed · ${name} → no Unitpost footer`, () => {
      const { html, text } = run(tsx);
      assert.ok(!html.includes(OURS), html);
      assert.ok(hasUnsubscribeLink(html, URL));
      assert.ok(!text.includes(OURS), text);
      noBraces(html);
      noBraces(text);
      onceInText(text, name.startsWith("a loop") ? 2 : 1);
    });
  }
  test("a loop: every copy carries the recipient's URL", () => {
    const { html } = run(counts[6]![1]);
    assert.equal(visibleAnchors(html).filter((a) => a.href === URL).length, 2);
  });
  for (const [name, tsx] of added) {
    test(`designed · ${name} → Unitpost footer added`, () => {
      const { html, text } = run(tsx);
      assert.ok(html.includes(OURS), html);
      assert.ok(text.includes(OURS), text);
      noBraces(html.replace(/https:\/\/mysite\.test\/out\?u=[^"]*/g, ""));
      assert.ok(!/\{\{\s*unsubscribe_url/.test(text), text);
    });
  }
  test("the condition is per recipient: true for this one → no footer", () => {
    const { html } = run(added[0]![1], { plan: "vip" });
    assert.ok(!html.includes(OURS));
  });

  // Code mode: the same cases written as HTML in one Html block, with the
  // same outcomes.
  const code = (body: string, footer: "auto" | "own" = "own") =>
    EmailDocumentSchema.parse({
      category: "marketing",
      unitpostFooter: footer,
      language: "v2",
      blocks: [{ type: "html", id: "h", html: body }],
    });
  const codeCounts: [string, string][] = [
    [
      "a button",
      '<table><tr><td style="background:#000"><a href="{{unsubscribe_url}}" style="color:#fff">Stop</a></td></tr></table>',
    ],
    ["a heading link", '<h2>Bye <a href="{{ unsubscribe_url }}">here</a></h2>'],
    [
      "nested tables",
      '<table><tr><td><table><tr><td><table><tr><td><a href="{{unsubscribe_url}}">x</a></td></tr></table></td></tr></table></td></tr></table>',
    ],
    [
      "a loop",
      '{% for item in items %}<a href="{{ unsubscribe_url }}">{{ item.title }}</a>{% endfor %}',
    ],
  ];
  const codeAdded: [string, string][] = [
    [
      "a false condition",
      '{% if contact.plan == "vip" %}<a href="{{unsubscribe_url}}">x</a>{% endif %}',
    ],
    ["plain text", "<p>Leave: {{unsubscribe_url}}</p>"],
    ["an HTML comment", '<!-- <a href="{{unsubscribe_url}}">x</a> --><p>Hi</p>'],
    ["an mso block", '<!--[if mso]><a href="{{unsubscribe_url}}">x</a><![endif]--><p>Hi</p>'],
    [
      "another URL's query",
      '<a href="https://mysite.test/out?u={{unsubscribe_url}}">Unsubscribe</a>',
    ],
  ];
  function runCode(body: string, footer: "auto" | "own" = "own") {
    const r = renderTemplateForSend({
      doc: code(body, footer),
      subject: "Hi",
      provided: { unsubscribe_url: URL, items: [{ title: "A" }, { title: "B" }] } as never,
      contact: { email: "a@b.test", plan: "free" },
      html: { footerVars: { unsubscribe_url: URL } },
      text: { footerVars: { unsubscribe_url: URL } },
    });
    assert.equal(r.outcome, "rendered", JSON.stringify(r));
    return { html: r.html!, text: r.text! };
  }
  for (const [name, body] of codeCounts) {
    for (const footer of ["auto", "own"] as const)
      test(`code · ${footer} · ${name} → no Unitpost footer`, () => {
        const { html, text } = runCode(body, footer);
        assert.ok(!html.includes(OURS), html);
        assert.ok(!text.includes(OURS), text);
        onceInText(text, name === "a loop" ? 2 : 1);
      });
  }
  for (const [name, body] of codeAdded) {
    for (const footer of ["auto", "own"] as const)
      test(`code · ${footer} · ${name} → Unitpost footer added (no link for this recipient)`, () => {
        const { html, text } = runCode(body, footer);
        assert.ok(html.includes(OURS), html);
        assert.ok(text.includes(OURS), text);
        assert.ok(!/\{\{\s*unsubscribe_url/.test(text), text);
      });
  }
});

describe("raw-HTML marketing (prepareRawMarketing)", () => {
  test("own link without a setting: filled, and ours steps aside", async () => {
    const { prepareRawMarketing } = await import("./text");
    const out = prepareRawMarketing({
      html: '<p>Hi</p><a href="{{ unsubscribe_url }}">Leave</a>',
      unsubscribeUrl: URL,
    });
    assert.equal(out.footerAdded, false);
    assert.ok(out.html!.includes(`href="${URL}"`));
    assert.ok(!out.html!.includes(OURS));
  });
  test("own link with `own`: filled, no footer, text gets the line once", async () => {
    const { prepareRawMarketing } = await import("./text");
    const out = prepareRawMarketing({
      html: '<html><body><p>Hi</p><a href="{{ unsubscribe_url }}">Leave</a></body></html>',
      text: "Hi",
      unsubscribeUrl: URL,
      unitpostFooter: "own",
    });
    assert.equal(out.footerAdded, false);
    assert.ok(out.html!.includes(`href="${URL}"`));
    assert.ok(!out.html!.includes(OURS));
    assert.equal(out.text!.split(URL).length - 1, 1);
    assert.match(out.text!, /Unsubscribe: /);
  });
  for (const [name, html] of [
    ["no link", "<html><body><p>Hi</p></body></html>"],
    ["own minted link", '<p><a href="https://acme.test/unsub?id=1">Unsubscribe</a></p>'],
    [
      "token in another URL",
      '<p><a href="https://acme.test/o?u={{unsubscribe_url}}">Unsubscribe</a></p>',
    ],
    ["token as text", "<p>Leave: {{unsubscribe_url}}</p>"],
    ["comment", '<!-- <a href="{{unsubscribe_url}}">x</a> --><p>Hi</p>'],
    ["mso", '<!--[if mso]><a href="{{unsubscribe_url}}">x</a><![endif]--><p>Hi</p>'],
  ] as const) {
    test(`${name}: our footer added before </body>, even with \`own\``, async () => {
      const { prepareRawMarketing } = await import("./text");
      const out = prepareRawMarketing({ html, unsubscribeUrl: URL, unitpostFooter: "own" });
      assert.equal(out.footerAdded, true);
      assert.ok(out.html!.includes(OURS), out.html);
      assert.ok(hasUnsubscribeLink(out.html!, URL));
      if (html.includes("</body>"))
        assert.ok(out.html!.indexOf(OURS) < out.html!.indexOf("</body>"));
    });
  }
  test("text only: the footer text, link once", async () => {
    const { prepareRawMarketing } = await import("./text");
    const out = prepareRawMarketing({ text: "Hi there", unsubscribeUrl: URL });
    assert.ok(out.text!.startsWith("Hi there"));
    assert.equal(out.text!.split(URL).length - 1, 1);
  });
  test("the workspace footer is used when given", async () => {
    const { prepareRawMarketing } = await import("./text");
    const fragment = {
      version: 5 as const,
      blocks: [{ type: "text" as const, id: "f", text: "ACME FOOTER", fontSize: 12 }],
    };
    const out = prepareRawMarketing({
      html: "<p>x</p>",
      unsubscribeUrl: URL,
      marketingFooter: fragment as never,
    });
    assert.ok(out.html!.includes("ACME FOOTER"));
  });
});

describe("editor helpers", () => {
  test("unsubscribeLinkBlockId finds the block, nested; null without a link", () => {
    const d = EmailDocumentSchema.parse({
      category: "marketing",
      blocks: [
        { type: "text", id: "a", text: "Hi" },
        {
          type: "section",
          id: "s",
          children: [{ type: "button", id: "b", text: "Leave", href: "{{ unsubscribe_url }}" }],
        },
      ],
    });
    assert.equal(unsubscribeLinkBlockId(d), "b");
    assert.equal(unsubscribeLinkBlockId(EmailDocumentSchema.parse({ blocks: [] })), null);
  });
  test("withPinnedUnitpostFooter writes the effective rule, keeps a set one", () => {
    const legacy = EmailDocumentSchema.parse({
      category: "marketing",
      blocks: [{ type: "html", id: "h", html: '<a href="{{unsubscribe_url}}">x</a>' }],
    });
    assert.equal(withPinnedUnitpostFooter(legacy).unitpostFooter, "auto");
    // "always" no longer means a second footer, so the editor writes the rule.
    for (const [stored, pinned] of [
      ["auto", "auto"],
      ["always", "auto"],
      ["own", "own"],
    ] as const)
      assert.equal(
        withPinnedUnitpostFooter({ ...legacy, unitpostFooter: stored }).unitpostFooter,
        pinned,
      );
    assert.equal(
      withPinnedUnitpostFooter(EmailDocumentSchema.parse({ blocks: [] })).unitpostFooter,
      "auto",
    );
  });
});

describe("the editor settles `own`", () => {
  test("an `own` email whose link was deleted goes back to our footer; one with a link stays", () => {
    const own = (html: string) =>
      EmailDocumentSchema.parse({
        category: "marketing",
        unitpostFooter: "own",
        blocks: [{ type: "html", id: "h", html }],
      });
    assert.equal(withSettledUnitpostFooter(own("<p>Hi</p>")).unitpostFooter, "auto");
    const kept = own('<a href="{{unsubscribe_url}}">x</a>');
    assert.equal(withSettledUnitpostFooter(kept), kept);
    const auto = { ...own("<p>Hi</p>"), unitpostFooter: "auto" as const };
    assert.equal(withSettledUnitpostFooter(auto), auto);
  });
});

describe("the canvas round-trip", () => {
  test("tiptapToDoc keeps unitpostFooter", () => {
    const d = EmailDocumentSchema.parse({
      category: "marketing",
      unitpostFooter: "auto",
      blocks: [{ type: "button", id: "b", text: "Leave", href: "{{unsubscribe_url}}" }],
    });
    const back = tiptapToDoc(docToTiptap(d), d);
    assert.equal(back.unitpostFooter, "auto");
    assert.equal(effectiveUnitpostFooter(back), "auto");
  });
});

// Coordinator 2026-12-18: {{unsubscribe_url}} must survive every way people
// supply it — API raw HTML, a Code template, a Designed link or button.
describe("every way the link is written", () => {
  const FORMS: [string, string][] = [
    ["plain", '<a href="{{unsubscribe_url}}">Leave</a>'],
    ["spaced", '<a href="{{ unsubscribe_url }}">Leave</a>'],
    ["single quotes", "<a href='{{unsubscribe_url}}'>Leave</a>"],
    ["unquoted", "<a href={{unsubscribe_url}}>Leave</a>"],
    ["newline + spaces", '<a href="\n  {{unsubscribe_url}} ">Leave</a>'],
    ["entities", '<a href="&#123;&#123;unsubscribe_url&#125;&#125;">Leave</a>'],
    ["hex entities", '<a href="&#x7B;&#x7B;unsubscribe_url&#x7D;&#x7D;">Leave</a>'],
    ["percent-encoded", '<a href="%7B%7Bunsubscribe_url%7D%7D">Leave</a>'],
    ["percent, lower case + %20", '<a href="%7b%7b%20unsubscribe_url%20%7d%7d">Leave</a>'],
    ["percent, unquoted", "<a href=%7B%7Bunsubscribe_url%7D%7D>Leave</a>"],
    ["triple braces", '<a href="{{{unsubscribe_url}}}">Leave</a>'],
    [
      "in a button table",
      '<table><tr><td style="background:#000"><a href="{{unsubscribe_url}}" style="color:#fff">Leave</a></td></tr></table>',
    ],
  ];

  function codeDoc(html: string, language?: "v2"): EmailDocument {
    return EmailDocumentSchema.parse({
      category: "marketing",
      unitpostFooter: "own",
      ...(language ? { language } : {}),
      blocks: [{ type: "html", id: "h", html: `<p>Hi</p>${html}` }],
    });
  }

  function assertResolved(html: string, text: string) {
    assert.ok(html.includes(`href="${URL}"`), html);
    assert.ok(!html.includes(OURS), "no Unitpost footer");
    assert.ok(!html.includes("{{") && !html.includes("%7B%7B") && !/%7b%7b/.test(html), html);
    assert.ok(!text.includes("{{"), text);
    assert.ok(text.includes(URL), text);
    assert.ok(!html.includes(`href="\n`) && !html.includes(`${URL} "`), "href trimmed");
  }

  for (const [name, html] of FORMS) {
    for (const language of [undefined, "v2"] as const) {
      test(`Code template, own, ${language ?? "v1"}: ${name} → the recipient's link, no footer`, () => {
        const d = codeDoc(html, language);
        assert.equal(documentLinksToUnsubscribeUrl(d), true);
        const out = send(d);
        assertResolved(out.html, out.text);
      });
    }
    test(`raw API HTML, own: ${name} → the recipient's link, no footer`, async () => {
      const { prepareRawMarketing } = await import("./text");
      const out = prepareRawMarketing({
        html: `<p>Hi</p>${html}`,
        text: "Hi",
        unsubscribeUrl: URL,
        unitpostFooter: "own",
      });
      assert.equal(out.footerAdded, false);
      assert.ok(out.html!.includes(URL));
      assert.ok(!out.html!.includes(OURS));
      assert.ok(!/\{\{|%7b%7b/i.test(out.html!), out.html);
      assert.equal(out.text!.split(URL).length - 1, 1);
    });
    test(`a transactional send sees the token: ${name}`, () => {
      assert.equal(mentionsUnsubscribeToken(html), true);
      assert.equal(hrefMentionsUnsubscribeToken(html), true);
    });
  }

  // Promotion audit F2-4: the v2 upgrade writes a Code template's link as
  // `{{unsubscribe_url | raw}}` (11 prod templates). It is the token.
  for (const [name, html] of [
    ["raw filter", '<a href="{{unsubscribe_url | raw}}">Leave</a>'],
    ["raw filter, tight", '<a href="{{unsubscribe_url|raw}}">Leave</a>'],
    ["raw filter, spaced", '<a href="{{  unsubscribe_url  |  raw  }}">Leave</a>'],
  ] as const) {
    test(`Code template, own, v2: ${name} → the recipient's link, no footer`, () => {
      const d = codeDoc(html, "v2");
      assert.equal(documentLinksToUnsubscribeUrl(d), true);
      assert.equal(documentMentionsUnsubscribeToken(d), true);
      assert.ok(!send({ ...d, unitpostFooter: "auto" }).html.includes(OURS));
      const out = send(d);
      assertResolved(out.html, out.text);
    });
    test(`raw API HTML, own: ${name} → filled, no footer`, async () => {
      const { prepareRawMarketing } = await import("./text");
      const out = prepareRawMarketing({
        html: `<p>Hi</p>${html}`,
        text: "Hi",
        unsubscribeUrl: URL,
        unitpostFooter: "own",
      });
      assert.equal(out.footerAdded, false);
      assert.ok(out.html!.includes(`href="${URL}"`), out.html);
      assert.ok(!out.html!.includes("{{"), out.html);
    });
    test(`a transactional send sees the token: ${name}`, () => {
      assert.equal(mentionsUnsubscribeToken(html), true);
      assert.equal(hrefMentionsUnsubscribeToken(html), true);
      assert.equal(isUnsubscribeToken(/href="([^"]*)"/.exec(html)![1]), true);
    });
  }

  // Verifier #2142 (2026-12-18): a raw transactional send is refused only
  // for a real link carrying the token; a mention in prose is sent as written.
  test("hrefMentionsUnsubscribeToken: links only, inside a longer URL too", () => {
    for (const html of [
      "<p>Use {{unsubscribe_url}} in marketing email.</p>",
      "<p><code>{{ unsubscribe_url }}</code></p>",
      '<!-- <a href="{{unsubscribe_url}}">x</a> -->',
      '<style>a[href="{{unsubscribe_url}}"]{color:red}</style>',
      '<img alt="{{unsubscribe_url}}" src="https://example.com/x.png">',
      "",
    ]) {
      assert.equal(hrefMentionsUnsubscribeToken(html), false, html);
    }
    for (const html of [
      '<a href="{{unsubscribe_url}}">Leave</a>',
      '<a href="{{unsubscribe_url}}?src=footer">Leave</a>',
      "<a href='%7B%7Bunsubscribe_url%7D%7D'>Leave</a>",
      '<a href="&#123;&#123;unsubscribe_url&#125;&#125;">Leave</a>',
    ]) {
      assert.equal(hrefMentionsUnsubscribeToken(html), true, html);
    }
  });

  test("a `| raw` left unfilled in a rendered body is no working link: our footer", () => {
    assert.equal(hasUnsubscribeLink('<a href="{{unsubscribe_url | raw}}">Leave</a>', URL), false);
    assert.equal(hasUnsubscribeLink('<a href="{{unsubscribe_url | raw}}">Leave</a>'), false);
    assert.equal(hasUnsubscribeLink('<a href="{{unsubscribe_url}}">Leave</a>'), true);
  });

  test("normalizeVariableHref keeps the raw filter in one spelling", () => {
    assert.equal(
      normalizeVariableHref("%7B%7Bunsubscribe_url%7Craw%7D%7D"),
      "%7B%7Bunsubscribe_url%7Craw%7D%7D",
    );
    assert.equal(
      normalizeVariableHref("&#123;&#123; unsubscribe_url | raw &#125;&#125;"),
      "{{unsubscribe_url | raw}}",
    );
    assert.equal(normalizeVariableHref("{{ unsubscribe_url|raw }}"), "{{unsubscribe_url | raw}}");
    assert.equal(
      normalizeVariableHref("{{ unsubscribe_url | upcase }}"),
      "{{ unsubscribe_url | upcase }}",
    );
  });

  test("an Outlook VML button alone (dropped by the sanitizer) gets our footer", async () => {
    const vml =
      '<!--[if mso]><v:roundrect href="{{unsubscribe_url}}" style="width:200px"><center>Leave</center></v:roundrect><![endif]-->';
    const bare = '<v:roundrect href="{{unsubscribe_url}}"><center>Leave</center></v:roundrect>';
    for (const html of [vml, bare]) {
      const out = send(codeDoc(html));
      assert.ok(out.html.includes(OURS), html);
      assert.ok(hasUnsubscribeLink(out.html, URL));
      const { prepareRawMarketing } = await import("./text");
      assert.equal(
        prepareRawMarketing({ html, unsubscribeUrl: URL, unitpostFooter: "own" }).footerAdded,
        true,
      );
    }
  });

  for (const [name, href] of [
    ["padded", "  {{unsubscribe_url}} "],
    ["percent-encoded", "%7B%7Bunsubscribe_url%7D%7D"],
    ["triple braces", "{{{unsubscribe_url}}}"],
    ["entities", "&#123;&#123;unsubscribe_url&#125;&#125;"],
  ] as const) {
    for (const language of [undefined, "v2"] as const) {
      test(`Designed, ${language ?? "v1"}: a button, link, image and text link ${name}`, () => {
        for (const block of [
          { type: "button", id: "b", text: "Leave", href },
          { type: "link", id: "l", text: "Leave", href },
          { type: "image", id: "i", src: "https://x.test/u.png", alt: "Leave", href },
          {
            type: "text",
            id: "t",
            text: "Leave",
            content: [{ text: "Leave", marks: { link: href } }],
          },
        ]) {
          const d = EmailDocumentSchema.parse({
            category: "marketing",
            unitpostFooter: "auto",
            ...(language ? { language } : {}),
            blocks: [block],
          });
          assert.equal(documentLinksToUnsubscribeUrl(d), true, block.type);
          assert.equal(documentHasUnsubscribeLink(d), true, block.type);
          const out = send(d);
          assertResolved(out.html, out.text);
        }
      });
    }
  }

  test("normalizeVariableHref: any {{variable}} href, never a longer URL or a filter", () => {
    assert.equal(normalizeVariableHref("%7B%7Bproduct.url%7D%7D"), "{{product.url}}");
    assert.equal(normalizeVariableHref(" {{ shop_url }}\n"), "{{shop_url}}");
    for (const keep of [
      "https://x.test/?u={{unsubscribe_url}}",
      '{{ url | default: "https://x.test" }}',
      "https://x.test/%7B%7Bnot%7D%7D/path",
      "{{{unsubscribe_url}}",
    ])
      assert.equal(normalizeVariableHref(keep), keep);
  });

  test("normalizeDocumentHrefs: the same object when nothing changes", () => {
    const d = codeDoc('<a href="{{unsubscribe_url}}">Leave</a>');
    assert.equal(normalizeDocumentHrefs(d), d);
  });
});

// Owner 2026-12-18: the link and the button are ordinary components, styled
// any way; only the address marks them.
describe("the unsubscribe link and button take any style", () => {
  test("a styled link inside a sentence counts and keeps its styles", () => {
    const d = EmailDocumentSchema.parse({
      category: "marketing",
      unitpostFooter: "auto",
      blocks: [
        {
          type: "text",
          id: "t",
          text: "Don't want these? Opt out here",
          align: "center",
          fontFamily: "Georgia, serif",
          content: [
            { text: "Don't want these? " },
            {
              text: "Opt out here",
              marks: {
                link: "{{unsubscribe_url}}",
                color: "#b45309",
                bold: true,
                underline: false,
                fontSize: 13,
              },
            },
          ],
        },
      ],
    });
    assert.equal(documentHasUnsubscribeLink(d), true);
    const { html } = send(d);
    assert.ok(!html.includes(OURS));
    const a = html.match(/<a href="([^"]*)"[^>]*style="([^"]*)"[^>]*><strong>Opt out here/);
    assert.ok(a, html);
    assert.equal(a![1], URL);
    assert.match(a![2], /color:\s*#b45309/);
    assert.match(a![2], /text-decoration:\s*none/);
    assert.match(a![2], /font-size:\s*13px/);
    assert.ok(html.includes("Don&#39;t want these? ") || html.includes("Don't want these? "));
  });

  test("underline off survives the canvas and Code mode", async () => {
    const d = EmailDocumentSchema.parse({
      category: "marketing",
      unitpostFooter: "auto",
      blocks: [
        {
          type: "text",
          id: "t",
          text: "Opt out",
          content: [{ text: "Opt out", marks: { link: "{{unsubscribe_url}}", underline: false } }],
        },
      ],
    });
    const viaCanvas = tiptapToDoc(docToTiptap(d), d);
    const run = (viaCanvas.blocks[0] as { content: { marks?: { underline?: boolean } }[] })
      .content[0];
    assert.equal(run.marks?.underline, false);
    const { printTsx } = await import("./codec");
    const back = parseTsxDocument(printTsx(d, { document: true })).doc;
    const run2 = (back.blocks[0] as { content: { marks?: { underline?: boolean } }[] }).content[0];
    assert.equal(run2.marks?.underline, false);
  });

  test("a restyled, full-width button counts and renders its styles", () => {
    const d = EmailDocumentSchema.parse({
      category: "marketing",
      unitpostFooter: "auto",
      blocks: [
        {
          type: "button",
          id: "b",
          text: "Stop these emails",
          href: "{{unsubscribe_url}}",
          backgroundColor: "#7c3aed",
          textColor: "#fefce8",
          borderRadius: 999,
          innerPaddingX: 40,
          innerPaddingY: 18,
          fontFamily: "Georgia, serif",
          fontSize: 18,
          fontWeight: 700,
          border: { width: 2, style: "dashed", color: "#111111" },
          fullWidth: true,
          align: "center",
        },
      ],
    });
    assert.equal(documentHasUnsubscribeLink(d), true);
    const { html } = send(d);
    assert.ok(!html.includes(OURS));
    assert.match(html, /<table role="presentation" width="100%"[^>]*style="width:100%;?"/);
    assert.match(html, /border:\s*2px dashed #111111/);
    assert.match(html, /border-radius:\s*999px/);
    const a = html.match(/<a href="([^"]*)"[^>]*style="([^"]*)"[^>]*>Stop these emails/);
    assert.ok(a, html);
    assert.equal(a![1], URL);
    for (const want of [
      /display:\s*block/,
      /font-family:\s*Georgia, serif/,
      /font-size:\s*18px/,
      /font-weight:\s*700/,
      /color:\s*#fefce8/,
      /padding:\s*18px 40px/,
    ])
      assert.match(a![2], want);
  });

  test("a button with none of the new fields renders as before", () => {
    const d = EmailDocumentSchema.parse({
      category: "marketing",
      unitpostFooter: "auto",
      blocks: [{ type: "button", id: "b", text: "Leave", href: "{{unsubscribe_url}}" }],
    });
    const { html } = send(d);
    assert.ok(
      html.includes(
        '<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="display:inline-table;">',
      ),
    );
    const a = html.match(/<a href="[^"]*"[^>]*style="([^"]*)"[^>]*>Leave/)!;
    assert.ok(!/font-family|text-align|border:/.test(a[1]), a[1]);
    assert.match(a[1], /display:\s*inline-block/);
  });

  test("the button's new fields round-trip through Code mode", async () => {
    const { printTsx } = await import("./codec");
    const d = EmailDocumentSchema.parse({
      category: "marketing",
      blocks: [
        {
          type: "button",
          id: "b",
          text: "Leave",
          href: "{{unsubscribe_url}}",
          fontFamily: "Georgia, serif",
          fontSize: 18,
          fontWeight: "700",
          border: { width: 2, style: "solid", color: "#111111" },
          fullWidth: true,
        },
      ],
    });
    const back = parseTsxDocument(printTsx(d, { document: true })).doc;
    const b = back.blocks[0] as Record<string, unknown>;
    assert.equal(b.fontFamily, "Georgia, serif");
    assert.equal(b.fontSize, 18);
    assert.equal(b.fontWeight, "700");
    assert.deepEqual(b.border, { width: 2, style: "solid", color: "#111111" });
    assert.equal(b.fullWidth, true);
  });

  test("change the address and it no longer counts: our footer is back", () => {
    const d = EmailDocumentSchema.parse({
      category: "marketing",
      unitpostFooter: "auto",
      blocks: [
        {
          type: "button",
          id: "b",
          text: "Leave",
          href: "https://acme.test/prefs",
          fullWidth: true,
        },
      ],
    });
    assert.equal(documentHasUnsubscribeLink(d), false);
    assert.ok(send(d).html.includes(OURS));
  });
});

// Core E2E 2026-12-18, F2: a raw marketing send whose own `text` already
// printed {{unsubscribe_url}} got NO footer text, so a text-only send had no
// postal address anywhere. The text now follows the HTML decision: with no
// HTML to find the link in, it adds the address line, never a second link.
describe("raw marketing text that already has the unsubscribe link (F2)", () => {
  const VARS = { company_name: "Acme Inc", company_address: "1 Main St, Springfield" };
  const TEXT = "Hello\n\nUnsubscribe: {{unsubscribe_url}}";
  const ADDRESS_LINE = "Sent by Acme Inc, 1 Main St, Springfield";
  const links = (t: string) => t.split(URL).length - 1;

  for (const mode of [undefined, "auto", "always", "own"] as const) {
    test(`text only, ${mode ?? "default (auto)"}: the address line, no second link`, () => {
      const out = prepareRawMarketing({
        text: TEXT,
        unsubscribeUrl: URL,
        footerVars: VARS,
        unitpostFooter: mode,
      });
      assert.equal(out.footerAdded, true);
      assert.equal(out.text, `Hello\n\nUnsubscribe: ${URL}\n\n${ADDRESS_LINE}`);
      assert.equal(links(out.text!), 1);
      assert.ok(!out.text!.includes(OURS), "no footer sentence beside the sender's own link");
    });
  }

  for (const mode of [undefined, "auto", "always", "own"] as const)
    test(`html with the link + text, ${mode ?? "default (auto)"}: no footer, the text left as written`, () => {
      const out = prepareRawMarketing({
        html: '<html><body><p>Hi</p><a href="{{unsubscribe_url}}">Leave</a></body></html>',
        text: TEXT,
        unsubscribeUrl: URL,
        footerVars: VARS,
        unitpostFooter: mode,
      });
      assert.equal(out.footerAdded, false);
      assert.ok(!out.html!.includes(OURS));
      assert.equal(out.text, `Hello\n\nUnsubscribe: ${URL}`);
    });

  test("html without a link + text with one: the HTML gets our footer, the text the address", () => {
    const out = prepareRawMarketing({
      html: "<p>Hi</p>",
      text: TEXT,
      unsubscribeUrl: URL,
      footerVars: VARS,
    });
    assert.equal(out.footerAdded, true);
    assert.ok(out.html!.includes(OURS));
    assert.ok(out.text!.endsWith(ADDRESS_LINE), out.text);
    assert.equal(links(out.text!), 1);
  });

  test("the address is not printed twice when the text has it (any spacing or case)", () => {
    const out = prepareRawMarketing({
      text: "Hello\n\nACME INC\n1 Main St,\n  Springfield\n\n{{unsubscribe_url}}",
      unsubscribeUrl: URL,
      footerVars: VARS,
      unitpostFooter: "auto",
    });
    assert.ok(!out.text!.includes("Sent by"), out.text);
  });

  // Gemini on #2154: a multi-line address was compared as "1 Main St,
  // Springfield", so a text that printed it without the comma (or on two
  // lines with a trailing period) got a second "Sent by" line.
  for (const printed of [
    "1 Main St Springfield IL",
    "1 Main St.\nSpringfield IL",
    "1 MAIN ST; SPRINGFIELD, IL",
  ])
    test(`a multi-line address the text already prints, punctuated differently: ${JSON.stringify(printed)}`, () => {
      const out = prepareRawMarketing({
        text: `Hello\n\n${printed}\n\n{{unsubscribe_url}}`,
        unsubscribeUrl: URL,
        footerVars: { company_name: "Acme Inc", company_address: "1 Main St\nSpringfield, IL" },
        unitpostFooter: "auto",
      });
      assert.ok(!out.text!.includes("Sent by"), out.text);
    });

  test("a short street line: the whole address, punctuation ignored, still counts", () => {
    const out = prepareRawMarketing({
      text: "Hello\n\nPO 9, Oslo\n\n{{unsubscribe_url}}",
      unsubscribeUrl: URL,
      footerVars: { company_name: "Acme Inc", company_address: "PO 9\nOslo" },
      unitpostFooter: "auto",
    });
    assert.ok(!out.text!.includes("Sent by"), out.text);
  });

  test("a multi-line workspace address prints on one line", () => {
    const out = prepareRawMarketing({
      text: TEXT,
      unsubscribeUrl: URL,
      footerVars: { company_name: "Acme Inc", company_address: "1 Main St\nSpringfield, IL" },
    });
    assert.ok(out.text!.endsWith("Sent by Acme Inc, 1 Main St, Springfield, IL"), out.text);
  });

  test("no address on the workspace: nothing to add, nothing invented", () => {
    const out = prepareRawMarketing({
      text: TEXT,
      unsubscribeUrl: URL,
      footerVars: { company_name: "Acme Inc" },
    });
    assert.equal(out.text, `Hello\n\nUnsubscribe: ${URL}`);
  });

  test("the address line prints no link of its own", () => {
    const out = prepareRawMarketing({ text: TEXT, unsubscribeUrl: URL, footerVars: VARS });
    const tail = out.text!.slice(out.text!.indexOf("Sent by"));
    assert.doesNotMatch(tail, /https?:\/\//);
  });

  test("a text without the link is unchanged: our footer text, the link once", () => {
    const out = prepareRawMarketing({
      text: "Hello",
      unsubscribeUrl: URL,
      footerVars: VARS,
      unitpostFooter: "auto",
    });
    assert.ok(out.text!.includes(OURS));
    assert.ok(out.text!.includes("1 Main St, Springfield"));
    assert.equal(links(out.text!), 1);
  });
});

describe("the editor's own-footer words (core E2E 2026-12-18, UI-FOOT1 / U-4)", () => {
  test("a publish refused under own is said with the editor's labels, not own / auto", () => {
    const api = `Fix the template before publishing it. ${UNSUBSCRIBE_SEND_TEXT.ownTemplateLinkMissing}`;
    const shown = editorUnsubscribeMessage(api);
    assert.equal(shown, `Fix the template before publishing it. ${OWN_LINK_MISSING_IN_EDITOR}`);
    assert.match(shown, /Insert → Unsubscribe link/);
    assert.doesNotMatch(shown, /"own"|"auto"|`/);
    // Any other message passes through.
    assert.equal(editorUnsubscribeMessage("Couldn't save."), "Couldn't save.");
  });
});
