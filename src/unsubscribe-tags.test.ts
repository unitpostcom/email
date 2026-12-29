// A link written as another tool's unsubscribe tag, or as ours a little off
// (owner 2026-12-23: "custom code is where I've seen most things break cuz of
// wrong opt out link format"). In marketing email it works and the email keeps
// its one footer. Anywhere else it stays as written.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { checkDocumentLogic } from "./document-logic";
import { renderDocumentMessage } from "./dynamic";
import { printedTags } from "./printed-tags";
import { renderToHtml } from "./render";
import { sanitizeEmailHtml } from "./sanitize";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { cpuNow } from "./testing/cpu-now";
import { prepareRawMarketing } from "./text";
import {
  rawUnsubscribeLinkProblem,
  unsubscribeHints,
  transactionalOptOutNote,
  unsubscribeLinkProblem,
} from "./unsubscribe-link";
import { linkGoesTo, readAsUnsubscribeUrl, readsLikeOptOut } from "./unsubscribe-tags";

const URL = "https://www.unitpost.com/unsubscribe?t=abc";

// Ours, written a little off, and tags that only another tool has.
const WORK_EVERYWHERE = [
  "https://{{unsubscribe_url}}",
  "http://{{ unsubscribe_url }}",
  "{{- unsubscribe_url -}}",
  "{{ unsubscribe_url | default: '#' }}",
  "{{unsubscribe_url | strip}}",
  "{{unsubscribe_url | raw}}",
  "{{unsubscribe_url|raw}}",
  "*|UNSUB|*",
  "%unsubscribe_url%",
  "%tag_unsubscribe_url%",
  "%UNSUBSCRIBELINK%",
  "[unsubscribe]",
  "[Unsubscribe_Preferences]",
  "{unsubscribe_link}",
  "{unsubscribe_url}",
  "{$unsubscribe}",
  "<%asm_group_unsubscribe_raw_url%>",
  "{% unsubscribe_link %}",
  "{% unsubscribe_url %}",
  "{{{pm:unsubscribe}}}",
  "{{{RESEND_UNSUBSCRIBE_URL}}}",
  "{{amazonSESUnsubscribeUrl}}",
];
// In a template these can be the sender's own value.
const WORK_IN_RAW_HTML = [
  "{{unsubscribe}}",
  "{{ unsubscribe_link }}",
  "{{unsubscribeUrl}}",
  "{{UNSUBSCRIBE_URL}}",
  "{{ contact.unsubscribe_link }}",
  "{{opt_out_link}}",
];
const NOT_OURS = [
  "https://shop.example/unsubscribe",
  "https://shop.example/?u={{unsubscribe_url}}",
  "mailto:unsubscribe@shop.example",
  "#unsubscribe",
  "{{unsubscribe_url}}/more",
  "{{unsubscribe_url | upcase}}",
  "{{ first_name }}",
  "*|FNAME|*",
  "*|UPDATE_PROFILE|*",
  "%recipient.unsubscribed%",
  "",
];

const anchor = (href: string) => `<p>Hi</p><a href="${href}">Leave</a>`;
const doc = (blocks: unknown[], extra: object = {}): EmailDocument =>
  EmailDocumentSchema.parse({ category: "marketing", blocks, ...extra });
const render = (d: EmailDocument) => {
  let added: boolean | undefined;
  const html = renderToHtml(
    d,
    { unsubscribe_url: URL },
    { onUnitpostFooter: (a: boolean) => (added = a) },
  );
  return { html, added };
};

describe("another tool's unsubscribe tag", () => {
  for (const tag of [...WORK_EVERYWHERE, ...WORK_IN_RAW_HTML])
    test(`raw HTML: ${tag}`, () => {
      // As the send does it: cleaned, stored, then filled.
      const html = sanitizeEmailHtml(anchor(tag), { keepColorScheme: true, keepBody: true }).html;
      const out = prepareRawMarketing({ html, unsubscribeUrl: URL });
      assert.equal(out.footerAdded, false);
      assert.match(out.html!, /<a href="https:\/\/www\.unitpost\.com\/unsubscribe\?t=abc"/);
      assert.equal(rawUnsubscribeLinkProblem({ html }), null);
    });

  for (const tag of WORK_EVERYWHERE)
    for (const language of [undefined, "v2"])
      test(`a template, ${language ?? "v1"}: ${tag}`, () => {
        for (const block of [
          { type: "button", id: "a", text: "Leave", href: tag },
          { type: "link", id: "a", text: "Leave", href: tag },
          {
            type: "text",
            id: "a",
            text: "Leave",
            content: [{ text: "Leave", marks: { link: tag } }],
          },
          { type: "html", id: "a", html: sanitizeEmailHtml(anchor(tag)).html },
          {
            type: "markdown",
            id: "a",
            markdown: `Hi\n\n[Leave](${tag}) or [read](https://x.example)`,
          },
        ]) {
          const d = doc([block], language ? { language } : {});
          const out = render(d);
          assert.equal(out.added, false, block.type);
          assert.ok(out.html!.includes(`href="${URL}"`), block.type);
          assert.equal(unsubscribeLinkProblem(d), null, block.type);
          assert.deepEqual(printedTags(d), [], block.type);
        }
      });

  for (const tag of WORK_IN_RAW_HTML.slice(0, 5))
    test(`a template keeps the sender's own value, and says what to write: ${tag}`, () => {
      const d = doc([{ type: "button", id: "a", text: "Unsubscribe", href: tag }]);
      assert.match(
        unsubscribeLinkProblem(d)!,
        /^"Unsubscribe" goes to \{\{[\w.]+\}\}, so our footer is added too .* Point it to \{\{unsubscribe_url\}\}\.$/,
      );
    });

  test("anything else stays as it is", () => {
    for (const href of NOT_OURS)
      for (const where of ["raw", "template"] as const)
        assert.equal(readAsUnsubscribeUrl(href, where), null, href);
  });

  test("a transactional email keeps every link as written", () => {
    for (const tag of ["*|UNSUB|*", "{unsubscribe_link}", "https://{{unsubscribe_url}}"]) {
      const d = EmailDocumentSchema.parse({
        category: "transactional",
        blocks: [{ type: "html", id: "a", html: anchor(tag) }],
      });
      assert.ok(!renderToHtml(d, { unsubscribe_url: URL }).includes(`href="${URL}"`), tag);
    }
  });

  test("long and hostile addresses stay fast", () => {
    const cases = [
      `<a href="{{unsub${" ".repeat(400_000)}">x</a>`,
      `<a href="*|UNSUB${"|".repeat(400_000)}">x</a>`,
      '<a href="*|UNSUB|*">x</a>'.repeat(20_000),
    ];
    for (const html of cases) {
      const t = cpuNow();
      prepareRawMarketing({ html, unsubscribeUrl: URL });
      const ms = cpuNow() - t;
      assert.ok(ms < 2_000, `${html.slice(0, 30)}… took ${Math.round(ms)} ms`);
    }
    const t = cpuNow();
    prepareRawMarketing({ text: `x=${URL}`.repeat(20_000), unsubscribeUrl: URL });
    assert.ok(cpuNow() - t < 1_000);
  });
});

describe("the text of a raw marketing send", () => {
  const send = (text: string) => prepareRawMarketing({ text, unsubscribeUrl: URL }).text!;

  test("our link inside another address opts nobody out: ours is added", () => {
    const out = send("Leave: https://shop.example/?u={{unsubscribe_url}}");
    assert.match(out, /^Leave: \S+\n\n[^]*Unsubscribe[^]*$/);
    assert.equal(out.split(URL).length - 1, 2);
  });
  test("the link on its own counts, whatever is around it", () => {
    for (const text of [
      "Leave: {{unsubscribe_url}}",
      "Leave ({{unsubscribe_url}}).",
      "<{{unsubscribe_url}}>",
      "Leave:{{unsubscribe_url}}",
    ])
      assert.equal(send(text), text.replace("{{unsubscribe_url}}", URL));
  });
  test("another tool's tag, and three braces, fill cleanly", () => {
    for (const tag of ["{{{unsubscribe_url}}}", "*|UNSUB|*", "%unsubscribe_url%"])
      assert.equal(send(`Leave: ${tag}`), `Leave: ${URL}`);
    assert.ok(send("Press [unsubscribe] to leave").startsWith("Press [unsubscribe] to leave\n"));
  });
});

describe("a Loop can't take the link's name", () => {
  const loop = (as: string, child: object) =>
    doc(
      [
        {
          type: "loop",
          id: "l",
          each: "items",
          as,
          children: [child],
        },
      ],
      { language: "v2" },
    );
  const button = { type: "button", id: "b", text: "Unsubscribe", href: "{{unsubscribe_url}}" };

  const textLink = {
    type: "text",
    id: "b",
    text: "Leave",
    content: [{ text: "Leave", marks: { link: "{{unsubscribe_url}}" } }],
  };

  test("it is refused, with a name to use", () => {
    const [problem] = checkDocumentLogic(loop("unsubscribe_url", button)).problems.filter(
      (p) => p.field === "as",
    );
    assert.match(problem!.error.message, /unsubscribe_url is the unsubscribe link/);
    assert.deepEqual(
      checkDocumentLogic(loop("item", button)).problems.filter((p) => p.field === "as"),
      [],
    );
  });

  test("one saved before gets our footer: its link goes to the item", () => {
    const data = { items: ["https://shop.example/a"], unsubscribe_url: URL };
    for (const child of [button, { ...button, type: "link" }, textLink]) {
      const out = renderDocumentMessage({
        doc: loop("unsubscribe_url", child),
        variables: { unsubscribe_url: URL },
        data,
      });
      assert.ok(out.html!.includes('href="https://shop.example/a"'), child.type);
      assert.ok(out.html!.includes(`href="${URL}"`), child.type);
    }
  });
});

describe("a link that opts out somewhere else", () => {
  test("in the words of many languages, and by its address", () => {
    for (const text of [
      "Unsubscribe",
      "Click here to unsubscribe",
      "Opt out",
      "Update your email preferences",
      "Abmelden",
      "Hier vom Newsletter abmelden",
      "Se désinscrire",
      "Darse de baja",
      "Cancelar inscrição",
      "Disiscriviti",
      "Afmelden",
      "Отписаться",
      "配信停止",
      "退订",
      "수신거부",
      "إلغاء الاشتراك",
    ])
      assert.equal(readsLikeOptOut({ href: "https://shop.example/p", text }), true, text);
    for (const href of [
      "https://shop.example/unsubscribe?u=1",
      "https://unsubscribe.shop.example/",
      "https://shop.example/a/opt-out",
      "mailto:unsubscribe@shop.example",
    ])
      assert.equal(readsLikeOptOut({ href, text: "here" }), true, href);
    for (const link of [
      { href: "https://shop.example/sale", text: "Shop now" },
      { href: "https://shop.example/how-to-unsubscribe-from-spam", text: "Read the guide" },
      { href: "https://shop.example/", text: "Unsubscribed by mistake? Come back" },
      { href: "mailto:hi@shop.example", text: "Write to us" },
    ])
      assert.equal(readsLikeOptOut(link), false, link.text);
  });

  test("it says where the link goes and what to write", () => {
    const say = (href: string, text = "Unsubscribe") =>
      unsubscribeLinkProblem(doc([{ type: "link", id: "a", text, href }]));
    assert.equal(
      say("https://www.shop.example/leave?u=1"),
      '"Unsubscribe" goes to shop.example, so our footer is added too and readers see two ways out. Point it to {{unsubscribe_url}}.',
    );
    assert.match(say("mailto:unsubscribe@shop.example")!, /goes to an email address, so/);
    assert.equal(say("https://shop.example/sale", "Shop now"), null);
    assert.match(
      unsubscribeLinkProblem(
        doc([{ type: "markdown", id: "a", markdown: "[Opt out](https://shop.example/x)" }]),
      )!,
      /^"Opt out" goes to shop\.example/,
    );
    assert.equal(
      rawUnsubscribeLinkProblem({ html: anchor("https://shop.example/unsubscribe") }),
      "Our unsubscribe footer was added: your unsubscribe link goes to shop.example, so readers see two ways out. Point it to `{{unsubscribe_url}}` and ours steps aside.",
    );
    assert.match(
      rawUnsubscribeLinkProblem({ text: "Leave: https://shop.example/unsubscribe?u=1" })!,
      /goes to shop\.example/,
    );
    assert.equal(rawUnsubscribeLinkProblem({ text: "Hi" }), null);
    assert.equal(linkGoesTo("/leave"), "another address");
  });

  test("beside our own link it is a tip in the editor, not a warning before a send", () => {
    const d = doc([
      { type: "link", id: "a", text: "Unsubscribe", href: "{{unsubscribe_url}}" },
      { type: "link", id: "b", text: "Email preferences", href: "https://shop.example/prefs" },
    ]);
    assert.equal(unsubscribeLinkProblem(d), null);
    assert.match(
      unsubscribeHints(d).find((h) => h.rule === "own-unsubscribe-link")!.message,
      /so opt-outs there don't reach Unitpost/,
    );
  });

  test("a transactional send with an unsubscribe link is told once, a preferences page isn't", () => {
    const said = (html: string) => transactionalOptOutNote({ html }) !== null;
    for (const html of [
      '<a href="https://shop.example/unsubscribe?u=1">here</a>',
      '<a href="https://shop.example/u/1">Unsubscribe</a>',
      '<a href="https://shop.example/u/1">Manage preferences or unsubscribe</a>',
      '<a href="mailto:unsubscribe@shop.example">Stop these</a>',
      '<a href="https://shop.example/u/1">Se désabonner</a>',
    ])
      assert.equal(said(html), true, html);
    for (const html of [
      "<p>Your order shipped. To unsubscribe, reply STOP.</p>",
      '<a href="https://shop.example/account">Email preferences</a>',
      '<a href="https://shop.example/account">Manage your email preferences</a>',
      '<a href="https://shop.example/orders/1">View order</a>',
      '<!-- <a href="https://shop.example/unsubscribe">Unsubscribe</a> -->',
    ])
      assert.equal(said(html), false, html);
    assert.match(
      transactionalOptOutNote({ text: "Bye: https://shop.example/unsubscribe/1" })!,
      /category/,
    );
    assert.equal(transactionalOptOutNote({ text: "Track it: https://shop.example/t/1" }), null);
    assert.equal(transactionalOptOutNote({}), null);
  });

  test("a link nobody can see, under `own` too", () => {
    // One we can't be sure of: a certain one is refused (own-link-certain.test.ts).
    const hidden = '<div style="opacity:0"><a href="{{unsubscribe_url}}">Leave</a></div>';
    assert.match(rawUnsubscribeLinkProblem({ html: hidden }, "own")!, /Readers can't see/);
    assert.match(
      unsubscribeLinkProblem(doc([{ type: "html", id: "a", html: hidden }]))!,
      /Readers can't see/,
    );
  });
});
