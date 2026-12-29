import assert from "node:assert/strict";
import { test } from "node:test";

import { emptyDocument, parseDocument, renderTemplatePreview, type EmailDocument } from "./index";

const doc = (html: string, category: "marketing" | "transactional" = "marketing"): EmailDocument =>
  parseDocument({
    ...emptyDocument(),
    category,
    language: "v2",
    blocks: [{ type: "html", id: "h", html }],
  });
const footerVars = { unsubscribe_url: "#unsubscribe", company_name: "Kettle Co" };
const show = (d: EmailDocument, sample: Record<string, unknown>) =>
  renderTemplatePreview({ doc: d, subject: "Hi", sample, html: { footerVars }, text: {} });
const missing = (r: ReturnType<typeof show>) => r.missing.map((m) => m.path);

test("the sample's contact is read as a recipient: by its own name and under contact.", () => {
  const r = show(doc("<p>{{ plan }} {{ contact.plan }}</p>"), { contact: { plan: "Pro" } });
  assert.match(r.text!, /^Pro Pro/);
  assert.deepEqual(missing(r), []);
});

test("an empty contact field has no value, as on a send", () => {
  assert.deepEqual(missing(show(doc("<p>{{ contact.plan }}</p>"), { contact: { plan: "" } })), [
    "contact.plan",
  ]);
});

test("a transactional email gets no unsubscribe link, as on a send", () => {
  const html = '<p>Hi</p><a href="{{unsubscribe_url}}">Stop</a>';
  assert.deepEqual(missing(show(doc(html, "transactional"), {})), ["unsubscribe_url"]);
  assert.deepEqual(missing(show(doc(html), {})), []);
});

test("a contact variable in the workspace's footer sentence fills", () => {
  const r = renderTemplatePreview({
    doc: doc("<p>Hi</p>"),
    sample: { contact: { first_name: "Ada" } },
    html: {
      footerVars,
      marketingFooter: {
        blocks: [{ type: "text", id: "t", text: "You get this, {{first_name}}." }],
      } as never,
    },
    text: {
      footerVars,
      marketingFooter: {
        blocks: [{ type: "text", id: "t", text: "You get this, {{first_name}}." }],
      } as never,
    },
  });
  assert.match(r.html!, /You get this, Ada\./);
});

test("a dotted field key typed as an object still reads", () => {
  const r = show(doc("<p>{{ contact.address.city }}</p>"), {
    contact: { address: { city: "Leeds" } },
  });
  assert.match(r.text!, /^Leeds/);
});

// Render audit 2026-12-23: a pause in the browser showed "Can't render" on an
// email that sends, because only the send tried a second time.
test("a preview that passes the clock gets the send's second try", (t) => {
  let reads = 0;
  // Every read is 200 ms later: the first try runs out, and a second one timed
  // by the same clock would too.
  t.mock.method(performance, "now", () => ++reads * 200);
  const items = Array.from({ length: 100 }, (_, i) => ({ name: `Item ${i}` }));
  const list = doc("<p>{% for i in items limit: 100 %}{{ i.name }} {% endfor %}</p>");
  const r = show(list, { items });
  assert.equal(r.outcome, "rendered");
  assert.match(r.text!, /Item 99/);
  assert.ok(reads >= 2, "the clock was read");
});
