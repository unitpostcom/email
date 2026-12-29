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
import { cpuNow } from "./testing/cpu-now";
import { ownUnsubscribeLinkTracker } from "./unsubscribe-link";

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
    category: "marketing",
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
    const started = cpuNow();
    for (let i = 0; i < 10; i++) renderTemplateForSend({ ...input, checkOnly });
    return cpuNow() - started;
  };
  // The fastest of several turns: a pause of the machine lands in some of them,
  // and one in a single logic-only turn (about 1 ms) failed this on CI
  // (2026-12-22: 65 ms against the usual 3).
  let full = Infinity;
  let logic = Infinity;
  for (let turn = 0; turn < 10; turn++) {
    full = Math.min(full, time(true));
    logic = Math.min(logic, time("logic"));
  }
  assert.ok(logic * 5 < full, `full ${full.toFixed(1)} ms, logic-only ${logic.toFixed(1)} ms`);
});

// 2026-12-23: to see whether the email's own unsubscribe link shows, the check
// read the whole HTML block again for each person, and took 3 times as long.
// The guard above still passed: the full check was that much slower.
test("logic-only check: the email's own unsubscribe link costs next to nothing", () => {
  const own = '<a href="{{ unsubscribe_url }}">Unsubscribe</a>';
  const ask = (html: string) => ({
    doc: parseDocument({
      language: "v2",
      category: "marketing", // only marketing email gets our footer, or needs a link
      blocks: [{ type: "html", id: "h", html }],
    }),
    subject: "x",
    provided: { unsubscribe_url: "https://u.example/x" },
    contact: { first_name: "Ada" },
    html: {},
    text: {},
    checkOnly: "logic" as const,
  });
  const rows = '<tr><td class="p" style="margin:0"><b>Item</b> <i>one</i></td></tr>'.repeat(400);
  const [withLink, without] = [ask(`${HTML}${rows}`), ask(`${HTML.replaceAll(own, "")}${rows}`)];
  const time = (input: typeof withLink) => {
    const started = cpuNow();
    for (let i = 0; i < 20; i++) renderTemplateForSend(input);
    return cpuNow() - started;
  };
  let [a, b] = [Infinity, Infinity];
  for (let turn = 0; turn < 12; turn++) {
    a = Math.min(a, time(withLink));
    b = Math.min(b, time(without));
  }
  assert.ok(a < b * 2, `with the link ${a.toFixed(2)} ms, without ${b.toFixed(2)} ms`);
});

test("logic-only check: the tracker doesn't read the HTML, but a label's tags still run", () => {
  const url = "https://u.example/x";
  const doc = parseDocument({
    language: "v2",
    blocks: [
      { type: "html", id: "h", html: '<a href="{{unsubscribe_url}}">Unsubscribe</a>' },
      { type: "button", id: "b", text: "{{ stop_label }}", href: "{{unsubscribe_url}}" },
    ],
  });
  const [block, button] = doc.blocks;
  const ran: string[] = [];
  const visit = (checkOnly: boolean, b: unknown, html: string) => {
    const tracker = ownUnsubscribeLinkTracker(doc, url);
    tracker.visit(b, { text: (s) => (ran.push(s), "Stop"), checkOnly }, html);
    return tracker.shown;
  };
  // HTML with no link in it: a send sees that, a check doesn't look.
  assert.equal(visit(false, block, "<p>Hi</p>"), false);
  assert.equal(visit(true, block, "<p>Hi</p>"), true);
  assert.deepEqual(ran, []);
  assert.equal(visit(true, button, ""), true);
  assert.deepEqual(ran, ["{{ stop_label }}"]);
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
