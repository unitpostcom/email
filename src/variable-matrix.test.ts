import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  emptyDocument,
  parseDocument,
  renderTemplateForSend,
  renderTemplatePreview,
  type EmailDocument,
} from "./index";

// Every kind of value in every place a template can print one, read by the
// three readers that must agree: the send, the check before it, and the
// editor's Preview. The skill is .claude/skills/check-variables. Found a value
// or a place that went wrong? Add a line to KINDS or PLACES.

/** What the template is given, and what a reader must see (null: no value). */
const KINDS: Record<string, { value: unknown; shown: string | null }> = {
  text: { value: "Marisol", shown: "Marisol" },
  "text with spaces around it": { value: " Ann ", shown: " Ann " },
  "html in the text": { value: `<b>Tom</b> & "Jo's"`, shown: `<b>Tom</b> & "Jo's"` },
  "our own braces in the text": {
    value: "{{ email }} {% if x %}",
    shown: "{{ email }} {% if x %}",
  },
  "another alphabet and emoji": { value: "Zoë שלום 日本 👩‍👩‍👧", shown: "Zoë שלום 日本 👩‍👩‍👧" },
  "a long word": { value: "x".repeat(400), shown: "x".repeat(400) },
  zero: { value: 0, shown: "0" },
  "a negative number": { value: -12.5, shown: "-12.5" },
  "a big number": { value: 1234567.5, shown: "1234567.5" },
  yes: { value: true, shown: "true" },
  no: { value: false, shown: "false" },
  "a day": { value: "2026-12-22", shown: "2026-12-22" },
  "a null": { value: null, shown: null },
  nothing: { value: undefined, shown: null },
};

const text = (t: string) => ({ type: "text", id: "t", text: t });
const V = "[[{{ v }}]]";
/** Where the value sits, and where to find it again in the email. */
const PLACES: Record<string, { blocks?: unknown[]; subject?: string; in: "html" | "subject" }> = {
  text: { blocks: [text(V)], in: "html" },
  heading: { blocks: [{ type: "heading", id: "h", level: 1, text: V }], in: "html" },
  "bold text": {
    blocks: [{ type: "text", id: "t", text: V, content: [{ text: V, marks: { bold: true } }] }],
    in: "html",
  },
  "list item": { blocks: [{ type: "list", id: "l", items: [{ text: V }] }], in: "html" },
  "button label": {
    blocks: [{ type: "button", id: "b", text: V, href: "https://a.test" }],
    in: "html",
  },
  "link label": {
    blocks: [{ type: "link", id: "k", text: V, href: "https://a.test" }],
    in: "html",
  },
  "picture description": {
    blocks: [{ type: "image", id: "i", src: "https://a.test/i.png", alt: V }],
    in: "html",
  },
  "html block": { blocks: [{ type: "html", id: "r", html: `<p>${V}</p>` }], in: "html" },
  "html attribute": {
    blocks: [{ type: "html", id: "r", html: `<p title="${V}">x</p>` }],
    in: "html",
  },
  "inside a column": {
    blocks: [
      {
        type: "row",
        id: "w",
        columns: [{ type: "column", id: "c", width: 100, children: [text(V)] }],
      },
    ],
    in: "html",
  },
  "inside a condition": {
    blocks: [{ type: "condition", id: "c", branches: [{ if: "on", children: [text(V)] }] }],
    in: "html",
  },
  "inside a loop": {
    blocks: [
      { type: "loop", id: "o", each: "list", as: "item", children: [text("[[{{ item.v }}]]")] },
    ],
    in: "html",
  },
  subject: { blocks: [text("Hi")], subject: V, in: "subject" },
};

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, "\u00a0")
    .replace(/&amp;/g, "&");
const between = (s: string | undefined) => /\[\[([\s\S]*?)\]\]/.exec(s ?? "")?.[1];

function readers(place: (typeof PLACES)[string], value: unknown) {
  const doc: EmailDocument = parseDocument({
    ...emptyDocument(),
    category: "transactional",
    language: "v2",
    blocks: place.blocks,
  });
  const data = { on: true, v: value, list: [{ v: value }] };
  const subject = place.subject ?? "Hi";
  const ask = { doc, subject, provided: data, contact: {}, html: {}, text: {} };
  return {
    send: renderTemplateForSend(ask),
    check: renderTemplateForSend({ ...ask, checkOnly: true }),
    quickCheck: renderTemplateForSend({ ...ask, checkOnly: "logic" }),
    preview: renderTemplatePreview({ doc, subject, sample: data, html: {}, text: {} }),
  };
}

for (const [where, place] of Object.entries(PLACES)) {
  describe(`a value in: ${where}`, () => {
    for (const [kind, { value, shown }] of Object.entries(KINDS)) {
      test(kind, () => {
        const { send, check, quickCheck, preview } = readers(place, value);
        for (const [who, r] of Object.entries({ check, quickCheck })) {
          assert.equal(r.outcome, send.outcome, `${who} says what the send does`);
          assert.deepEqual(r.missing, send.missing, `${who} names what the send misses`);
        }
        if (shown === null) {
          assert.equal(send.outcome, "missing_data", "nobody is sent a hole");
          assert.ok(send.missing.length > 0, "and the gap has a name");
          assert.ok(preview.missing.length > 0, "the preview lists it too");
          return;
        }
        assert.equal(send.outcome, "rendered");
        const printed = between(place.in === "subject" ? send.subject : send.html);
        assert.ok(printed !== undefined, "the value's place is in the email");
        if (place.in === "html") {
          assert.ok(!printed.includes("<b>Tom"), "text never becomes markup");
          assert.equal(decode(printed), shown);
        } else assert.equal(printed, shown);
        assert.equal(preview.html, send.html, "the preview is the email");
        assert.equal(preview.subject, send.subject);
        // The plain text part says the same, where the block has text there.
        const plain = place.in === "html" ? between(send.text) : undefined;
        if (plain !== undefined) assert.equal(plain, shown, "the text part says the same");
      });
    }
  });
}

test("a value in a link's address can't end the address or change its host", () => {
  for (const [kind, { value, shown }] of Object.entries(KINDS)) {
    if (shown === null) continue;
    const { send } = readers(
      {
        blocks: [
          { type: "button", id: "b", text: "Go", href: "https://a.test/?q={{ v | url_encode }}" },
        ],
        in: "html",
      },
      value,
    );
    const href = decode(/href="(https:\/\/a\.test[^"]*)"/.exec(send.html ?? "")?.[1] ?? "");
    const url = new URL(href);
    assert.equal(url.host, "a.test", kind);
    assert.equal(url.searchParams.get("q"), shown, kind);
  }
});
