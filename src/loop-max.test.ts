import { test } from "node:test";
import assert from "node:assert/strict";

import { checkDocumentLogic } from "./document-logic";
import { convertTemplateDocument } from "./modes";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { printSimpleText } from "./simple-text";
import { LIMITS } from "./template-language";
import { renderTemplateForSend } from "./template-send";

// A Loop block without `max` shows LIMITS.defaultRepeatItems (20), as the
// docs, the editor and the `{% for … limit: 20 %}` it prints as in Code and
// Simple all say. Before the review of M1 (2026-12-08) the Design render
// showed up to 100 and the same template converted to Code showed 20.

const items = Array.from({ length: 50 }, (_, i) => i);

function loopDoc(): EmailDocument {
  return EmailDocumentSchema.parse({
    language: "v2",
    blocks: [
      {
        type: "loop",
        id: "L",
        each: "items",
        children: [{ type: "text", id: "t", text: "#{{ item }}" }],
      },
    ],
  });
}

// The render's clock is frozen: these tests are about which items show, and a
// busy machine mustn't turn a first render into a render_timeout.
function rendered(doc: EmailDocument): string[] {
  const r = renderTemplateForSend({
    doc,
    subject: "s",
    provided: { items },
    html: {},
    text: {},
    logic: { clock: () => 0 },
  });
  assert.equal(r.outcome, "rendered", r.error?.message);
  return r.text!.match(/#\d+/g) ?? [];
}

test("a Loop block with no max shows 20 of 50 items", () => {
  const shown = rendered(loopDoc());
  assert.equal(shown.length, LIMITS.defaultRepeatItems);
  assert.deepEqual(
    shown,
    items.slice(0, 20).map((i) => `#${i}`),
  );
});

test("Design → Code → Design shows the same items", () => {
  const design = loopDoc();
  const code = convertTemplateDocument(design, "code").doc;
  const back = convertTemplateDocument(code, "design").doc;
  assert.deepEqual(rendered(code), rendered(design));
  assert.deepEqual(rendered(back), rendered(design));
  // The Loop comes back a Loop block, with the max it printed as.
  const loop = back.blocks.find((b) => b.type === "loop");
  assert.ok(loop && loop.type === "loop");
  assert.equal(loop.max, LIMITS.defaultRepeatItems);
});

test("Simple prints the default and the logic check reads it", () => {
  const doc = EmailDocumentSchema.parse({ ...loopDoc(), compositionMode: "simple" });
  assert.match(printSimpleText(doc) ?? "", /\{% for item in items limit: 20 %\}/);
  assert.equal(checkDocumentLogic(doc).ok, true);
});

test("an explicit max still wins", () => {
  const doc = loopDoc();
  (doc.blocks[0] as { max?: number }).max = 30;
  assert.equal(rendered(doc).length, 30);
});
