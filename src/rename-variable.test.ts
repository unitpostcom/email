import assert from "node:assert/strict";
import { test } from "node:test";

import { documentReadsVariable } from "./document-logic";
import { collectVariables } from "./render";
import { parseDocument, type EmailDocument } from "./schema";
import {
  documentRenameForms,
  renameDocumentVariable,
  renameVariableInExpression,
  renameVariableInSource,
} from "./rename-variable";

// A custom field's key change rewrites the templates that read it
// (VARIABLES-PARITY §7.2 item 8): only the name changes; filters, fallbacks
// and spacing stay byte for byte.

test("a source keeps its filters, fallbacks and spacing", () => {
  const cases: [string, string][] = [
    ["Hi {{plan}}!", "Hi {{tier}}!"],
    ['Hi {{ plan | default: "free" }}', 'Hi {{ tier | default: "free" }}'],
    ["{{-  contact.plan  -}}", "{{-  contact.tier  -}}"],
    ["{{ plan.name | upcase }} and {{ plan }}", "{{ tier.name | upcase }} and {{ tier }}"],
    ["{% if plan == 'pro' %}Pro{% endif %}", "{% if tier == 'pro' %}Pro{% endif %}"],
    [
      "{%- unless contact.plan -%}x{%- endunless -%}",
      "{%- unless contact.tier -%}x{%- endunless -%}",
    ],
    [
      "{% for i in plan.items limit: 2 %}{{ i }}{% endfor %}",
      "{% for i in tier.items limit: 2 %}{{ i }}{% endfor %}",
    ],
    ["{{ items[plan] }}", "{{ items[tier] }}"],
  ];
  for (const [before, after] of cases) {
    assert.equal(renameVariableInSource(before, "plan", "tier").source, after, before);
  }
});

test("only references change: keys, filters, strings and look-alikes stay", () => {
  const same = [
    "{{ order.plan }}",
    "{{ x | plan }}",
    '{{ "plan" }}',
    "{{ planner }}",
    "{{ customer.contact.plan }}",
    "plan {{ name }}",
    "{% raw %}{{ plan }}{% endraw %}",
    "{% comment %}{{ plan }}{% endcomment %}",
  ];
  for (const s of same) {
    const r = renameVariableInSource(s, "plan", "tier");
    assert.equal(r.source, s, s);
    assert.equal(r.changed, 0, s);
  }
});

test("a loop that declares the name blocks the rewrite", () => {
  const s = "{% for plan in plans %}{{ plan }}{% endfor %}";
  const r = renameVariableInSource(s, "plan", "tier");
  assert.equal(r.blocked, "shadowed");
  assert.equal(r.source, s);
});

test("a legacy source renames {{name}} only, never {% %} text", () => {
  const r = renameVariableInSource("{{plan}} {% if plan %}", "plan", "tier", { legacy: true });
  assert.equal(r.source, "{{tier}} {% if plan %}");
  assert.equal(r.changed, 1);
});

test("an HTML block's entity-quoted fallback stays as written", () => {
  const r = renameVariableInSource(
    "<b>{{ plan | default: &quot;plan&quot; }}</b>",
    "plan",
    "tier",
    { entities: true },
  );
  assert.equal(r.source, "<b>{{ tier | default: &quot;plan&quot; }}</b>");
});

test("an expression renames its path roots", () => {
  assert.equal(
    renameVariableInExpression("contact.plan == 'pro' and plan", "plan", "tier").source,
    "contact.tier == 'pro' and tier",
  );
});

function v2(blocks: unknown[], extra: Record<string, unknown> = {}): EmailDocument {
  return parseDocument({
    version: 5,
    category: "marketing",
    language: "v2",
    from: "a@acme.test",
    previewText: "Your {{ plan }} plan",
    theme: {},
    variables: [],
    blocks,
    ...extra,
  });
}

test("a document renames every place it reads the field, and nothing else", () => {
  const doc = v2(
    [
      { type: "heading", id: "h", text: "{{ contact.plan | capitalize }}" },
      { type: "button", id: "b", text: "Go", href: "https://acme.test/{{ plan }}" },
      {
        type: "condition",
        id: "c",
        branches: [
          { if: "plan == 'pro'", children: [{ type: "text", id: "t", text: "{{ plan.seats }}" }] },
        ],
      },
      { type: "html", id: "x", html: "<i>{{ plan | default: &quot;free&quot; }}</i>" },
    ],
    {
      variables: [{ name: "plan", source: "contact", contactField: "plan" }],
      sampleData: { plan: "pro", contact: { plan: "pro" }, other: 1 },
    },
  );
  const r = renameDocumentVariable(doc, "plan", "tier");
  assert.equal(r.blocked, undefined);
  assert.ok(r.changed >= 6);
  const reads = documentReadsVariable(r.doc);
  assert.equal(reads("plan"), false, "the old name is gone");
  assert.equal(reads("contact.plan"), false);
  assert.equal(reads("tier"), true);
  assert.equal(r.doc.previewText, "Your {{ tier }} plan");
  assert.deepEqual(r.doc.variables[0], { ...doc.variables[0], name: "tier", contactField: "tier" });
  assert.deepEqual(r.doc.sampleData, { tier: "pro", contact: { tier: "pro" }, other: 1 });
  // The original is untouched.
  assert.equal(doc.previewText, "Your {{ plan }} plan");
});

test("a Loop block whose item is the name leaves the document as it is", () => {
  const doc = v2([
    {
      type: "loop",
      id: "l",
      each: "plans",
      as: "plan",
      children: [{ type: "text", id: "t", text: "{{ plan.name }}" }],
    },
  ]);
  const r = renameDocumentVariable(doc, "plan", "tier");
  assert.equal(r.blocked, "shadowed");
  assert.equal(r.doc, doc);
});

test("a Simple email's variable runs follow the rename", () => {
  const simple = (variables: unknown[]) =>
    parseDocument({
      version: 5,
      category: "transactional",
      from: "a@acme.test",
      previewText: "",
      theme: {},
      variables,
      blocks: [
        {
          type: "text",
          id: "t",
          text: "",
          content: [{ text: "Hi " }, { text: "{{plan}}", variable: "plan" }],
        },
      ],
    });
  const doc = simple([{ name: "plan", source: "contact" }]);
  const r = renameDocumentVariable(doc, "plan", "tier");
  const block = r.doc.blocks[0] as { content: { text: string; variable?: string }[] };
  assert.deepEqual(block.content[1], { text: "{{tier}}", variable: "tier" });
  assert.deepEqual(collectVariables(r.doc), ["tier"]);
  // Legacy (v1): an undeclared {{plan}} never reads the contact, so it isn't
  // the field and stays (review R3, 2026-12-21).
  const undeclared = simple([]);
  const kept = renameDocumentVariable(undeclared, "plan", "tier");
  assert.equal(kept.changed, 0);
  assert.equal(kept.doc, undeclared);
  assert.deepEqual(documentRenameForms(undeclared, "plan"), { bare: false, contact: false });
});

test("a document that never reads the name comes back as it was", () => {
  const doc = v2([{ type: "text", id: "t", text: "Hello {{ first_name }}" }], {
    previewText: "",
  });
  const r = renameDocumentVariable(doc, "plan", "tier");
  assert.equal(r.changed, 0);
  assert.equal(r.doc, doc);
});

test("words the language reads as values or operators never move as a bare name", () => {
  // A field keyed `empty` is read only as `contact.empty`.
  assert.equal(
    renameVariableInSource("{% if x == empty %}{{ contact.empty }}{% endif %}", "empty", "gone")
      .source,
    "{% if x == empty %}{{ contact.gone }}{% endif %}",
  );
  assert.equal(renameVariableInExpression("a and b", "and", "x").changed, 0);
  // `reversed` in a for tag is the loop's own word.
  assert.equal(
    renameVariableInSource(
      "{% for i in list reversed %}{{ reversed }}{% endfor %}",
      "reversed",
      "r",
    ).source,
    "{% for i in list reversed %}{{ r }}{% endfor %}",
  );
});

test("a range's end is a path root", () => {
  assert.equal(
    renameVariableInSource("{% for i in (1..plan) %}{{ i }}{% endfor %}", "plan", "tier").source,
    "{% for i in (1..tier) %}{{ i }}{% endfor %}",
  );
});

test("bare: false moves only contact.<name>; a loop named contact blocks the contact form", () => {
  const src = "{{ plan }} / {{ contact.plan }}";
  assert.equal(
    renameVariableInSource(src, "plan", "tier", { bare: false }).source,
    "{{ plan }} / {{ contact.tier }}",
  );
  assert.equal(
    renameVariableInSource(
      "{% for contact in team %}{{ contact.plan }}{% endfor %}",
      "plan",
      "tier",
    ).blocked,
    "shadowed",
  );
  // A loop item named like the field doesn't shadow `contact.plan`.
  assert.equal(
    renameVariableInSource("{% for plan in x %}{{ contact.plan }}{% endfor %}", "plan", "tier", {
      bare: false,
    }).source,
    "{% for plan in x %}{{ contact.tier }}{% endfor %}",
  );
});

test("a name declared as the send's input is not the field and never moves", () => {
  const doc = v2([{ type: "text", id: "t", text: "{{ plan }} and {{ contact.plan }}" }], {
    previewText: "",
    variables: [{ name: "plan", source: "input" }],
    sampleData: { plan: "pro" },
  });
  assert.deepEqual(documentRenameForms(doc, "plan"), { bare: false, contact: true });
  const r = renameDocumentVariable(doc, "plan", "tier");
  const block = r.doc.blocks[0] as { text: string };
  assert.equal(block.text, "{{ plan }} and {{ contact.tier }}");
  assert.deepEqual(r.doc.variables, doc.variables);
  assert.deepEqual(r.doc.sampleData, { plan: "pro" });
});

test("bare: false keeps a declared contact name and points it at the new key", () => {
  const doc = v2([{ type: "text", id: "t", text: "Plan: {{ plan }}" }], {
    category: "transactional",
    previewText: "",
    variables: [{ name: "plan", source: "contact" }],
  });
  const r = renameDocumentVariable(doc, "plan", "tier", { bare: false });
  assert.equal((r.doc.blocks[0] as { text: string }).text, "Plan: {{ plan }}");
  assert.equal(r.doc.variables[0]?.name, "plan");
  assert.equal(r.doc.variables[0]?.contactField, "tier");
  // A declaration that reads another field is left alone.
  const other = v2([{ type: "text", id: "t", text: "{{ plan }}" }], {
    previewText: "",
    variables: [{ name: "plan", source: "contact", contactField: "level" }],
  });
  assert.equal(renameDocumentVariable(other, "plan", "tier").changed, 0);
});
