// Codec reading of the logic tags (review of M1, 2026-12-08): <Condition>,
// <Loop> and <Branch> match only as written, so a lowercase `<loop>` in an
// older template stays raw HTML; and a `>` inside a quoted attribute value
// belongs to the value (tagEnd), as in JSX.
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseTsxDocument } from "./codec";

test("a lowercase <loop> in a v1 TSX body stays raw HTML", () => {
  const { doc } = parseTsxDocument(
    '<Email><loop each="items" as="item"><p>hi</p></loop><condition if="x">y</condition></Email>',
  );
  assert.equal(doc.language ?? "v1", "v1");
  const types = doc.blocks.map((b) => b.type);
  assert.ok(!types.includes("loop"), JSON.stringify(types));
  assert.ok(!types.includes("condition"), JSON.stringify(types));
  const html = JSON.stringify(doc.blocks);
  assert.match(html, /<loop each=\\"items\\"/);
  assert.match(html, /<condition if=\\"x\\">/);
});

test("other known tags still match in any case", () => {
  const { doc } = parseTsxDocument("<Email><text>Hello</text></Email>");
  assert.equal(doc.blocks[0]?.type, "text");
});

test("a quoted > belongs to the attribute value", () => {
  const { doc } = parseTsxDocument(
    '<Email language="v2"><Condition if="order.total > 100"><Text>Big order</Text></Condition></Email>',
  );
  const block = doc.blocks[0] as { type: string; branches: { if?: string }[] };
  assert.equal(block.type, "condition");
  assert.equal(block.branches[0]?.if, "order.total > 100");
});

test("an unclosed quote falls back to the first >", () => {
  const { doc } = parseTsxDocument("<Email><Text>Ann's \"order</Text><Text>Next</Text></Email>");
  assert.equal(doc.blocks.length, 2);
  assert.equal((doc.blocks[1] as { text?: string }).text, "Next");
});
