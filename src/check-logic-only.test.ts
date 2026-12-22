// The pre-send recipient check in "logic" mode (renderTemplateForSend
// `checkOnly: "logic"`, Fill.checkOnly): it must report exactly what the full
// check reports, and it must not pay for output nobody reads. On 2026-12-21 a
// 5 KB HTML block cost 1.7 ms a member to sanitize and turn into text, four
// times per member, to learn which values were missing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderDocumentMessage } from "./dynamic";
import { createTemplateLogic } from "./fill";
import { renderToHtml } from "./render";
import { parseDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";
import { renderToText } from "./text";

const HTML = `<html><body>
<style>.a{color:red}</style>
<table><tr><td>
  <p>Hi {{ first_name }},</p>
  {% if contact.plan == "pro" %}<p>Your code: {{ code }}</p>{% else %}<p>Upgrade, {{ contact.city }}</p>{% endif %}
  <a href="{{ unsubscribe_url }}">Unsubscribe</a>
  <script>alert(1)</script>
</td></tr></table>
</body></html>`;

const htmlDoc = () =>
  parseDocument({
    language: "v2",
    blocks: [{ type: "html", id: "h", html: HTML }],
  });

const mixedDoc = () =>
  parseDocument({
    language: "v2",
    blocks: [
      { type: "text", id: "t", text: "Hello {{ first_name }} from {{ company }}" },
      {
        type: "loop",
        id: "l",
        each: "items",
        children: [{ type: "html", id: "lh", html: "<b>{{ item.name }}</b> {{ item.price }}" }],
      },
      { type: "html", id: "h", html: HTML },
    ],
  });

const CONTACTS: Array<Record<string, string>> = [
  {},
  { first_name: "Ada" },
  { first_name: "Ada", plan: "pro" },
  { plan: "pro" },
  { first_name: "Ada", city: "Paris" },
  { first_name: "", plan: "free", city: "" },
];
const DEFAULTS: Array<Record<string, string>> = [{}, { first_name: "there" }, { code: "X1" }];

function both(input: Omit<Parameters<typeof renderTemplateForSend>[0], "checkOnly">) {
  const full = renderTemplateForSend({ ...input, checkOnly: true });
  const logic = renderTemplateForSend({ ...input, checkOnly: "logic" });
  return { full, logic };
}

test("logic-only check: the same outcome and missing data as the full check", () => {
  let compared = 0;
  for (const doc of [htmlDoc(), mixedDoc()]) {
    for (const contact of CONTACTS) {
      for (const defaults of DEFAULTS) {
        for (const provided of [
          { unsubscribe_url: "https://u.example/x" },
          { unsubscribe_url: "https://u.example/x", items: [{ name: "Mug" }, { price: 3 }] },
        ]) {
          const { full, logic } = both({
            doc,
            subject: "For {{ first_name }}",
            fromName: "{{ company }} team",
            provided,
            contact,
            defaults,
            html: {},
            text: {},
          });
          assert.equal(logic.outcome, full.outcome);
          assert.deepEqual(logic.missing, full.missing);
          assert.deepEqual(logic.error, full.error);
          assert.equal(logic.subject, full.subject);
          assert.equal(logic.fromName, full.fromName);
          compared += 1;
        }
      }
    }
  }
  assert.equal(compared, 72);
});

test("logic-only check: a template error is reported as the full check reports it", () => {
  const doc = parseDocument({
    language: "v2",
    blocks: [{ type: "html", id: "h", html: "<p>{% if first_name %}never closed</p>" }],
  });
  const { full, logic } = both({ doc, subject: "x", provided: {}, html: {}, text: {} });
  assert.equal(full.outcome, "render_error");
  assert.equal(logic.outcome, full.outcome);
  assert.deepEqual(logic.error, full.error);
});

test("logic-only check: never hands back a body (its HTML was not sanitized)", () => {
  const r = renderTemplateForSend({
    doc: htmlDoc(),
    subject: "x",
    provided: { first_name: "Ada", unsubscribe_url: "https://u.example/x" },
    contact: { city: "Paris" },
    html: {},
    text: {},
    checkOnly: "logic",
  });
  assert.equal(r.outcome, "rendered");
  assert.equal(r.html, undefined);
  assert.equal(r.text, undefined);
});

test("renderDocumentMessage with checkOnly: the outcome, never the unsanitized body", () => {
  const r = renderDocumentMessage({
    doc: htmlDoc(),
    subject: "x",
    data: { first_name: "Ada", contact: { plan: "free", city: "Paris" }, unsubscribe_url: "#" },
    html: {},
    text: {},
    logic: { checkOnly: true },
  });
  assert.equal(r.outcome, "rendered");
  assert.equal(r.html, undefined);
  assert.equal(r.text, undefined);
});

// What the mode saves, seen in what the renderers produce: with Fill.checkOnly
// an HTML block's markup comes out as filled, so the sanitizer and the
// HTML-to-text pass did not run on it. Without it they did.
test("Fill.checkOnly: an HTML block is filled but not sanitized or turned into text", () => {
  const doc = htmlDoc();
  const data = { first_name: "Ada", contact: { plan: "pro" }, code: "X1", unsubscribe_url: "#" };

  const check = createTemplateLogic(data, { checkOnly: true });
  const html = renderToHtml(doc, {}, { logic: check });
  assert.match(html, /Hi Ada,/);
  assert.match(html, /<script>alert\(1\)<\/script>/);
  check.session.startPart();
  const text = renderToText(doc, {}, { logic: check });
  assert.match(text, /<p>Hi Ada,<\/p>/);
  assert.deepEqual(check.session.missing, []);

  const send = createTemplateLogic(data);
  const sentHtml = renderToHtml(doc, {}, { logic: send });
  assert.doesNotMatch(sentHtml, /<script>/);
  send.session.startPart();
  const sentText = renderToText(doc, {}, { logic: send });
  assert.doesNotMatch(sentText, /<p>/);
  assert.match(sentText, /Hi Ada,/);
});

// A guard on the cost itself, loose enough for a busy CI machine: the full
// check of this block is tens of times slower than the logic-only one.
test("logic-only check: at least 5 times cheaper than the full check on an HTML block", () => {
  const big = parseDocument({
    language: "v2",
    blocks: [{ type: "html", id: "h", html: HTML.repeat(20) }],
  });
  const input = {
    doc: big,
    subject: "x",
    provided: { unsubscribe_url: "#" },
    contact: { first_name: "Ada" },
    html: {},
    text: {},
  };
  const time = (checkOnly: true | "logic") => {
    for (let i = 0; i < 5; i++) renderTemplateForSend({ ...input, checkOnly });
    const started = performance.now();
    for (let i = 0; i < 40; i++) renderTemplateForSend({ ...input, checkOnly });
    return performance.now() - started;
  };
  const full = time(true);
  const logic = time("logic");
  assert.ok(logic * 5 < full, `full ${full.toFixed(1)} ms, logic-only ${logic.toFixed(1)} ms`);
});

// ---------------------------------------------------------------------------
// What a campaign's check repeats for every member though the template never
// changes (2026-12-21, after the tags-only check): the href clean-up of each
// HTML block's source, and tidying the lines of a text part nobody reads.
// ---------------------------------------------------------------------------

test("href clean-up: one answer per source, the same string handed back each time", async () => {
  const { normalizeVariableHrefs, variableHrefsCacheStats } = await import("./unsubscribe-link");
  const pad = "<p>row</p>".repeat(40);
  const mangled = `${pad}<a href="%7B%7Bunsubscribe_url%7D%7D">x</a><a href='{{{ shop_url }}}'>y</a>`;
  const clean = `${pad}<a href="{{unsubscribe_url}}">x</a><a href='{{shop_url}}'>y</a>`;

  const first = normalizeVariableHrefs(mangled);
  assert.equal(first, clean);
  // The same object, not an equal copy: the parser's cache is keyed by it.
  assert.ok(Object.is(normalizeVariableHrefs(mangled), first));
  // An equal source built separately gets the same answer.
  assert.equal(normalizeVariableHrefs(`${pad}${mangled.slice(pad.length)}`), clean);

  // Nothing to clean: the caller's own string comes back, first time and after.
  const plain = `${pad}<a href="https://example.com/a">a</a>`;
  assert.ok(Object.is(normalizeVariableHrefs(plain), plain));
  assert.ok(Object.is(normalizeVariableHrefs(plain), plain));

  // Short strings and strings with no link are answered without an entry.
  const before = variableHrefsCacheStats().entries;
  assert.equal(normalizeVariableHrefs(`<a href="%7B%7Bu%7D%7D">x</a>`), `<a href="{{u}}">x</a>`);
  assert.equal(normalizeVariableHrefs(pad), pad);
  assert.equal(normalizeVariableHrefs(""), "");
  assert.equal(variableHrefsCacheStats().entries, before);
});

test("href clean-up: the cache is bounded by count and by size", async () => {
  const { normalizeVariableHrefs, variableHrefsCacheStats } = await import("./unsubscribe-link");
  for (let i = 0; i < 450; i++) {
    normalizeVariableHrefs(`<a href="https://example.com/${i}">x</a>${"y".repeat(300)}`);
  }
  assert.ok(variableHrefsCacheStats().entries <= 200);

  // 30 sources of 300 KB are 9 MB of keys: over the 4 MB the cache may hold.
  for (let i = 0; i < 30; i++) {
    normalizeVariableHrefs(`<a href="https://example.com/big/${i}">x</a>${"z".repeat(300_000)}`);
  }
  assert.ok(variableHrefsCacheStats().chars <= 4 * 1024 * 1024);

  // A source too large to keep is still cleaned.
  const huge = `<a href="%7B%7Bu%7D%7D">x</a>${"w".repeat(1_100_000)}`;
  const entries = variableHrefsCacheStats().entries;
  assert.ok(normalizeVariableHrefs(huge).startsWith(`<a href="{{u}}">x</a>`));
  assert.equal(variableHrefsCacheStats().entries, entries);
});

test("logic-only check: a text part's lines are left untidied, and the report is the full check's", () => {
  // Blank-line runs, tabs and trailing spaces are what the text tidy rewrites.
  const messy = `<p>Hi {{ first_name }},</p>\n\n\n\n<p>\t\tCode: {{ code }}   </p>\r\n<a href="{{ unsubscribe_url }}">u</a>`;
  const doc = parseDocument({
    language: "v2",
    blocks: [
      { type: "text", id: "t", text: "Hello   {{ first_name }}\t{{ company }}" },
      { type: "html", id: "h", html: messy },
    ],
  });
  for (const contact of CONTACTS) {
    const { full, logic } = both({
      doc,
      subject: "Hi {{ first_name }}",
      provided: { unsubscribe_url: "https://u.example/x" },
      contact,
      defaults: {},
      html: {},
      text: {},
    });
    assert.equal(logic.outcome, full.outcome);
    assert.deepEqual(logic.missing, full.missing);
    assert.deepEqual(logic.missingPaths, full.missingPaths);
    assert.deepEqual(logic.warnings, full.warnings);
  }
});
