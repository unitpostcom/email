import assert from "node:assert/strict";
import test from "node:test";

import { parseTsxDocument } from "./codec";
import { loopCutNotes } from "./logic-preview";
import type { EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";

const lines = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Line ${i + 1}` }));
const receipt = (loop: string, items: number): EmailDocument => ({
  ...parseTsxDocument(
    `<Email><Loop each="order.items" as="item"${loop}><Text>{{ item.title }}</Text></Loop></Email>`,
  ).doc,
  language: "v2",
  sampleData: { order: { items: lines(items) } },
});

test("a Loop with no max that leaves items out says so, by the sample data and in the render", () => {
  const doc = receipt("", 22);
  const note =
    "order.items has 22 items, and this Loop shows the first 20. Set Show at most (max) to show more.";
  assert.deepEqual(loopCutNotes(doc), [`In the sample data, ${note}`]);

  const sent = renderTemplateForSend({
    doc,
    subject: "Receipt",
    provided: doc.sampleData ?? {},
    contact: { email: "sam@example.com" } as never,
    defaults: {},
    html: {},
    text: {},
  });
  assert.deepEqual(sent.warnings, [note]);
  assert.ok(sent.html?.includes("Line 20"));
  assert.ok(!sent.html?.includes("Line 21"));
});

test("a list that fits, a max somebody chose and no sample data say nothing", () => {
  assert.deepEqual(loopCutNotes(receipt("", 20)), []);
  assert.deepEqual(loopCutNotes(receipt(" max={5}", 22)), []);
  assert.deepEqual(loopCutNotes({ ...receipt("", 22), sampleData: undefined }), []);
});
