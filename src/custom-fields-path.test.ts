// F-033: a custom field read under `contact.custom_fields` never has a value,
// so checkDocumentLogic reports it with the form that works. Only that path:
// `contact.<key>`, a bare key, other `custom_fields` paths and a declared
// input of that name are fine, and a legacy (v1) document isn't parsed here.

import assert from "node:assert/strict";
import { test } from "node:test";

import { checkDocumentLogic, customFieldsPathError } from "./document-logic";
import { compileExpression, compileTemplate } from "./template-language";
import { parseDocument } from "./schema";

const v2 = (text: string, extra: Record<string, unknown> = {}) =>
  parseDocument({ blocks: [{ type: "text", id: "t", text }], language: "v2", ...extra });

test("the path, its key and where it starts", () => {
  const e = customFieldsPathError(
    compileTemplate("Hi {{ contact.custom_fields.ltv | money }}").nodes,
  );
  assert.equal(e?.code, "syntax_error");
  assert.equal(e?.path, "contact.custom_fields.ltv");
  assert.match(e?.message ?? "", /\{\{ contact\.ltv \}\}/);
  assert.equal(
    customFieldsPathError(compileExpression("contact.custom_fields"))?.path,
    "contact.custom_fields",
  );
  for (const ok of [
    "{{ contact.ltv }}",
    "{{ ltv }}",
    "{{ order.custom_fields.x }}",
    "{{ custom_fields.x }}",
  ]) {
    assert.equal(customFieldsPathError(compileTemplate(ok).nodes), null, ok);
  }
});

test("checkDocumentLogic lists it, but not for a declared input or a legacy document", () => {
  const bad = checkDocumentLogic(v2("{% if contact.custom_fields.vip %}VIP{% endif %}"));
  assert.equal(bad.ok, false);
  assert.equal(bad.problems[0]?.blockId, "t");
  const declared = v2("{{ contact.custom_fields.vip }}", {
    variables: [{ name: "contact.custom_fields", type: "string", source: "input" }],
  });
  assert.equal(checkDocumentLogic(declared).ok, true);
  const legacy = parseDocument({
    blocks: [{ type: "text", id: "t", text: "{{contact.custom_fields.vip}}" }],
  });
  assert.equal(checkDocumentLogic(legacy).ok, true);
});

test("a loop whose items are named contact reads the item, not the recipient", () => {
  // An inline loop: only its body is the item's; the list is still checked.
  assert.equal(
    customFieldsPathError(
      compileTemplate("{% for contact in team %}{{ contact.custom_fields.role }}{% endfor %}")
        .nodes,
    ),
    null,
  );
  assert.equal(
    customFieldsPathError(
      compileTemplate("{% for contact in contact.custom_fields.team %}x{% endfor %}").nodes,
    )?.path,
    "contact.custom_fields.team",
  );
  // A Loop block named `contact`: its children are the item's; its list and
  // the blocks after it are not.
  const loop = (each: string, after = "") =>
    parseDocument({
      language: "v2",
      blocks: [
        {
          type: "loop",
          id: "l",
          each,
          as: "contact",
          children: [{ type: "text", id: "in", text: "{{ contact.custom_fields.role }}" }],
        },
        { type: "text", id: "after", text: after },
      ],
    });
  assert.equal(checkDocumentLogic(loop("team")).ok, true);
  assert.equal(checkDocumentLogic(loop("contact.custom_fields.team")).problems[0]?.field, "each");
  assert.equal(
    checkDocumentLogic(loop("team", "{{ contact.custom_fields.vip }}")).problems[0]?.blockId,
    "after",
  );
});

test("in a formatted text block it is still named, not blamed on the formatting", () => {
  // A Simple template's lines are runs, and one that parsed was told its tag
  // "opens and closes in text with different formatting" (prod E2E 2026-12-22).
  const runs = (content: unknown[]) =>
    checkDocumentLogic(
      parseDocument({ blocks: [{ type: "text", id: "t", text: "", content }], language: "v2" }),
    ).problems.map((p) => p.error.message);
  const [message] = runs([{ text: "Plan {{ contact.custom_fields.plan }}" }]);
  assert.match(message ?? "", /are read as \{\{ contact\.plan \}\}/);
  // An {% if %} may cross formatting (styled-tags.ts); a loop that does says so.
  assert.deepEqual(
    runs([{ text: "{% if vip %}VIP " }, { text: "yes{% endif %}", marks: { bold: true } }]),
    [],
  );
  const [crossing] = runs([
    { text: "{% for t in tags %}Tag " },
    { text: "{{ t }}{% endfor %}", marks: { bold: true } },
  ]);
  assert.match(crossing ?? "", /different formatting/);
});
