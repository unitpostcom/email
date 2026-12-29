import assert from "node:assert/strict";
import { test } from "node:test";

import { withRequestTexts, type RequestTexts } from "./request-texts";
import { parseDocument, type EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";
import { proveLogicUpgrade } from "./upgrade-proof";

// A template saved before template logic: it fills {{name}} and prints every
// other tag as written, and it must go on doing so.
const OLD = (over: Partial<EmailDocument> = {}) =>
  parseDocument({
    category: "marketing",
    previewText: "Own preview {% if a %}",
    variables: [{ name: "plan", source: "contact", contactField: "plan" }],
    blocks: [
      { id: "t", type: "text", text: "Hi {{first_name}}, {{ x | upcase }} {{#each items}}" },
      { id: "h", type: "html", html: "<p>{% if vip %}{{plan}}{% endif %}</p>" },
      { id: "b", type: "button", text: "Go {{plan}}", href: "https://x.example/{{plan}}" },
    ],
    ...over,
  });
const OWN_SUBJECT = "Own {{first_name}} {% if vip %}";
const CONTACT = { email: "ada@example.com", first_name: "Ada", plan: "Pro", vip: true };

const render = (doc: EmailDocument, subject: string, fromName?: string, contact = CONTACT) =>
  renderTemplateForSend({ doc, subject, fromName, contact, html: {}, text: {} });
const plain = (texts: RequestTexts, doc = OLD()) => {
  const m = withRequestTexts({ doc, templateSubject: OWN_SUBJECT, texts });
  return { ...m, out: render(m.doc, m.subject, texts.fromName ?? undefined) };
};

const TAG = '{% if plan == "Pro" %}Pro{% else %}Free{% endif %}';
const FILTER = 'Hi {{ nickname | default: "you" }}';

test("a request with no logic of its own leaves an old template alone", () => {
  const doc = OLD();
  for (const texts of [
    {},
    { subject: null, previewText: null, fromName: null },
    { subject: "Hello {{first_name}}", previewText: " ", fromName: "Acme" },
    // The template's own texts, repeated by the request (a dialog that filled them in).
    { subject: OWN_SUBJECT, previewText: "Own preview {% if a %}" },
    // An API reply (`in_reply_to`) to a received email.
    { subject: `Re: ${OWN_SUBJECT}` },
    // Another tool's tags are text, not logic.
    { subject: "{{#if vip}} {{{x}}} *|FNAME|*" },
  ]) {
    const m = withRequestTexts({ doc, templateSubject: OWN_SUBJECT, texts });
    assert.equal(m.doc.language, undefined, JSON.stringify(texts));
    assert.deepEqual(m.unrunTags, []);
  }
  assert.equal(withRequestTexts({ doc, templateSubject: OWN_SUBJECT, texts: {} }).doc, doc);
});

test("a request's own tags run, and everything the template prints stays as it was", () => {
  const before = plain({});
  for (const [name, texts, want] of [
    ["subject tag", { subject: `${TAG} offer` }, { subject: "Pro offer" }],
    ["subject filter", { subject: FILTER }, { subject: "Hi you" }],
    ["From name", { fromName: TAG }, { fromName: "Pro" }],
    ["preview text", { previewText: TAG }, {}],
    ["all three", { subject: TAG, previewText: FILTER, fromName: TAG }, { subject: "Pro" }],
  ] as const) {
    const m = plain(texts);
    assert.equal(m.doc.language, "v2", name);
    assert.deepEqual(m.unrunTags, [], name);
    assert.equal(m.out.outcome, "rendered", `${name}: ${m.out.error?.message}`);
    for (const [k, v] of Object.entries(want)) assert.equal(m.out[k as "subject"], v, name);
    // A subject the request doesn't set is the template's own, printed as written.
    if (!("subject" in texts)) assert.equal(m.out.subject, before.out.subject, name);
    if ("previewText" in texts) {
      assert.match(m.out.html!, texts.previewText === TAG ? />Pro/ : />Hi you/, name);
      assert.doesNotMatch(m.out.html!, /Own preview/, name);
    } else {
      assert.equal(m.out.html, before.out.html, name);
      assert.equal(m.out.text, before.out.text, name);
    }
  }
});

test("the upgrade under a request's tags changes nothing else, whatever the data", () => {
  // The deploy step's own proof (upgrade-proof.ts), and the message itself:
  // old templates with fallbacks, values nobody has, and text like a tag.
  const subject = "{% if vip %}VIP{% else %}All{% endif %}";
  const olds: Record<string, EmailDocument> = {
    "tags as text": OLD(),
    "literal {% %}": OLD({
      blocks: parseDocument({
        category: "marketing",
        blocks: [
          { id: "a", type: "text", text: "{% if vip %} {{ x | y }} 20{% off %}" },
          { id: "b", type: "html", html: "<p>{% raw %} {{ plan }}</p>" },
        ],
      }).blocks,
    }),
    fallbacks: OLD({
      variables: [
        { name: "plan", source: "contact", contactField: "plan", fallback: "Free" },
        { name: "team", source: "input", fallback: "Sales" },
      ] as never,
      blocks: parseDocument({
        category: "marketing",
        blocks: [
          { id: "a", type: "text", text: "{{plan}} {{team}} {{ first_name }}" },
          { id: "b", type: "html", html: '<a href="https://x.example/{{plan}}">{{team}}</a>' },
        ],
      }).blocks,
    }),
  };
  const people = {
    full: { ...CONTACT, vip: true },
    "no plan": { email: "b@example.com", first_name: "Bob", vip: false },
    "no name": { email: "c@example.com", plan: "Pro", vip: false },
    "markup in a value": { ...CONTACT, plan: "<b>A & B</b> {% if x %} {{ y }}", vip: true },
    empty: { email: "d@example.com", first_name: "", plan: "", vip: false },
  };
  let rendered = 0;
  for (const [name, doc] of Object.entries(olds)) {
    const samples = Object.values(people).flatMap((contact) => [
      { contact },
      { contact, defaults: { plan: "Default", team: "Default team" } },
    ]);
    const proof = proveLogicUpgrade({ doc, subject: OWN_SUBJECT, samples });
    assert.deepEqual([proof.identical, proof.differs], [true, []], name);
    const upgraded = withRequestTexts({ doc, templateSubject: OWN_SUBJECT, texts: { subject } });
    assert.equal(upgraded.doc.language, "v2", name);
    for (const [who, contact] of Object.entries(people)) {
      for (const defaults of [{}, { plan: "Default", team: "Default team" }]) {
        const of = (d: EmailDocument, s: string) =>
          renderTemplateForSend({ doc: d, subject: s, contact, defaults, html: {}, text: {} });
        const [was, now] = [of(doc, "Hello"), of(upgraded.doc, upgraded.subject)];
        const label = `${name}, ${who}`;
        assert.equal(now.outcome, was.outcome, `${label}: ${now.error?.message}`);
        assert.deepEqual([...now.missing].sort(), [...was.missing].sort(), label);
        // Refused, nobody gets a body, whatever the render left behind.
        if (was.outcome !== "rendered") continue;
        rendered++;
        assert.equal(now.html, was.html, label);
        assert.equal(now.text, was.text, label);
      }
    }
  }
  assert.ok(rendered > 15, `${rendered} rendered`);
});

test("a reply's Re: stays before the template's own subject", () => {
  const m = plain({ subject: `Re: ${OWN_SUBJECT}`, fromName: TAG });
  assert.equal(m.doc.language, "v2");
  assert.equal(m.out.subject, "Re: Own Ada {% if vip %}");
});

test("the same tag in the old body and in the request: the body prints it, the request runs it", () => {
  const m = plain({ subject: "{% if vip %}VIP{% endif %}" });
  assert.equal(m.out.subject, "VIP");
  assert.match(m.out.html!, /\{% if vip %\}Pro\{% endif %\}/);
});

test("a recipient without a value takes the template's own rule: missing, or the fallback", () => {
  const { doc, subject } = withRequestTexts({
    doc: OLD(),
    templateSubject: OWN_SUBJECT,
    texts: { subject: "{% if plan %}{{ promo_code }}{% endif %}" },
  });
  const r = render(doc, subject);
  assert.equal(r.outcome, "missing_data");
  assert.deepEqual(r.missing, ["promo_code"]);
});

test("the message as it went out before its tags ran is there to fall back to", () => {
  const texts = {
    subject: "Re: how does {{ order | json }} work, {{first_name}}?",
    previewText: "New {% if vip %}",
    fromName: "{% if team %}The {% endif %}{{ order.id | upcase }}",
  };
  // Tags that parse, with a value nobody gave.
  const m = withRequestTexts({
    doc: OLD(),
    templateSubject: OWN_SUBJECT,
    texts: { ...texts, previewText: "New" },
  });
  assert.equal(m.doc.language, "v2");
  assert.equal(render(m.doc, m.subject, texts.fromName).outcome, "missing_data");
  // Exactly what the old path rendered: the request's plain texts over the stored template.
  assert.deepEqual(m.asWritten, {
    doc: { ...OLD(), previewText: "New" },
    subject: texts.subject,
  });
  const out = render(m.asWritten!.doc, m.asWritten!.subject, texts.fromName);
  assert.equal(out.outcome, "rendered");
  assert.equal(out.subject, "Re: how does {{ order | json }} work, Ada?");
  assert.equal(out.fromName, texts.fromName);
  assert.equal(out.html, render({ ...OLD(), previewText: "New" }, "x").html);
  // Nothing to fall back to where nothing changed: no tags, tags that can't
  // run, a template that already has logic.
  for (const [doc, subject] of [
    [OLD(), "Hello"],
    [OLD(), "Save 20{% off %}"],
    [OLD({ language: "v2" }), TAG],
  ] as const) {
    const same = withRequestTexts({ doc, templateSubject: OWN_SUBJECT, texts: { subject } });
    assert.equal(same.asWritten, undefined, subject);
  }
});

test("tags that can't run go out as they do today, and are named", () => {
  for (const subject of [
    "Save 20{% off %}",
    "{% if vip %}never closed",
    "{{ x | no_such_filter }}",
  ]) {
    const m = plain({ subject, previewText: "New", fromName: "Acme" });
    assert.equal(m.doc.language, undefined, subject);
    assert.equal(m.out.subject, subject);
    assert.equal(m.doc.previewText, "New");
    assert.equal(m.unrunTags.length, 1, subject);
  }
  // A name the upgrade can't carry ({{true}}): the template keeps its language.
  const doc = OLD({ blocks: [{ id: "t", type: "text", text: "{{true}}" }] as never });
  const m = withRequestTexts({ doc, templateSubject: "", texts: { subject: TAG } });
  assert.equal(m.doc.language, undefined);
  assert.equal(m.subject, TAG);
  assert.deepEqual(m.unrunTags.length > 0, true);
});

test("a template with logic is unchanged, whatever the request says", () => {
  const doc = OLD({ language: "v2" });
  const m = withRequestTexts({ doc, templateSubject: "a", texts: { subject: "{% off %}" } });
  assert.equal(m.doc, doc);
  assert.equal(m.subject, "{% off %}");
  assert.deepEqual(m.unrunTags, []);
});

test("neither the stored document nor its blocks are touched", () => {
  const doc = OLD();
  const copy = structuredClone(doc);
  withRequestTexts({
    doc,
    templateSubject: OWN_SUBJECT,
    texts: { subject: TAG, previewText: TAG, fromName: TAG },
  });
  assert.deepEqual(doc, copy);
});
