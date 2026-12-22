import assert from "node:assert/strict";
import { test } from "node:test";

import { tokenizeTemplateText, writeVariable, type TemplateTextPart } from "./tokens";

const join = (parts: TemplateTextPart[]) => parts.map((p) => p.raw).join("");

const SAMPLES = [
  "",
  "No variables here",
  "Hi {{first_name}}!",
  'Hi {{ first_name | default: "you" }}, your {{ plan | capitalize }} plan',
  "{{- first_name -}} and {{  last_name  }}",
  "{% if plan == 'pro' %}Pro{% else %}Free{% endif %} for {{ contact.plan }}",
  "{% raw %}{{ not_a_var }}{% endraw %} after",
  "{% comment %}x {{ y }}{% endcomment %}",
  "Order {{ order.items[0].title }} × {{ order.items.size }}",
  "Total {{ total | money: 'USD' }} {{ 'x' }} {{ a == b }}",
  "Broken {{ first_name",
  "Broken {% if x",
  "Bad {{ first_name | nosuchfilter }} ok {{ email }}",
  "Lone }} and %} stay text",
  'Fallback with braces {{ x | default: "}}" }} end',
  "Emoji 🎉 {{first_name}} ünïcode",
];

test("joining the parts gives back the text byte for byte", () => {
  for (const s of SAMPLES) assert.equal(join(tokenizeTemplateText(s)), s, s);
});

test("plain names, fallbacks and filters come out as one variable", () => {
  const [, v] = tokenizeTemplateText("Hi {{first_name}}");
  assert.deepEqual(v, { kind: "variable", raw: "{{first_name}}", path: "first_name", filters: [] });

  const parts = tokenizeTemplateText('{{ plan | capitalize | default: "your" }}');
  assert.deepEqual(parts, [
    {
      kind: "variable",
      raw: '{{ plan | capitalize | default: "your" }}',
      path: "plan",
      fallback: "your",
      filters: ["capitalize"],
    },
  ]);

  const other = tokenizeTemplateText("{{ first_name | default: last_name }}")[0];
  assert.equal(other.kind === "variable" && other.fallbackPath, "last_name");

  const date = tokenizeTemplateText('{{ trial_ends_at | date: "medium" }}')[0];
  assert.equal(date.kind === "variable" && date.filters.join(), "date");

  const path = tokenizeTemplateText("{{ contact.plan }}")[0];
  assert.equal(path.kind === "variable" && path.path, "contact.plan");
});

test("anything fancier is an expression, with the values it reads", () => {
  const cmp = tokenizeTemplateText("{{ a == b }}")[0];
  assert.deepEqual(cmp, { kind: "expression", raw: "{{ a == b }}", paths: ["a", "b"] });
  const lit = tokenizeTemplateText("{{ 'x' }}")[0];
  assert.equal(lit.kind, "expression");
  const twoDefaults = tokenizeTemplateText('{{ a | default: "x" | upcase }}')[0];
  assert.equal(twoDefaults.kind, "expression", "fallback must be last to be offered as one");
});

test("tags keep their name; raw and comment keep their body", () => {
  const parts = tokenizeTemplateText("{% if x %}A{% endif %}");
  assert.deepEqual(
    parts.map((p) => [p.kind, p.kind === "tag" ? p.name : p.raw]),
    [
      ["tag", "if"],
      ["text", "A"],
      ["tag", "endif"],
    ],
  );
  const raw = tokenizeTemplateText("{% raw %}{{ y }}{% endraw %}!");
  assert.equal(raw[0].kind, "tag");
  assert.equal(raw[0].raw, "{% raw %}{{ y }}{% endraw %}");
  assert.deepEqual(raw[1], { kind: "text", raw: "!" });
});

test("broken parts say why", () => {
  const open = tokenizeTemplateText("Hi {{ first_name");
  assert.equal(open[1].kind, "broken");
  const bad = tokenizeTemplateText("{{ x | nosuchfilter }}")[0];
  assert.equal(bad.kind, "broken");
  assert.match(bad.kind === "broken" ? bad.message : "", /nosuchfilter/);
});

test("writeVariable writes what the picker inserts, and reads back the same", () => {
  assert.equal(writeVariable({ path: "first_name" }), "{{ first_name }}");
  const w = writeVariable({ path: "plan", filters: ["capitalize"], fallback: "your" });
  assert.equal(w, '{{ plan | capitalize | default: "your" }}');
  const back = tokenizeTemplateText(w!)[0];
  assert.equal(back.kind === "variable" && back.fallback, "your");
  assert.equal(
    writeVariable({ path: "a", fallback: 'say "hi"' }),
    "{{ a | default: 'say \"hi\"' }}",
  );
  assert.equal(writeVariable({ path: "a", fallback: `it's "x"` }), null);
  assert.equal(writeVariable({ path: "a", fallbackPath: "b" }), "{{ a | default: b }}");
});

test("a literal index stays in the path; a computed one reads []", () => {
  const [a] = tokenizeTemplateText("{{ items[0].name }}");
  assert.equal(a?.kind === "variable" ? a.path : null, "items[0].name");
  const [b] = tokenizeTemplateText('{{ data["full name"] }}');
  assert.equal(b?.kind === "variable" ? b.path : null, 'data["full name"]');
  const [c] = tokenizeTemplateText("{{ items[i].name }}");
  assert.equal(c?.kind === "variable" ? c.path : null, "items[].name");
});

test("many tokens in one long run still round-trip", () => {
  const text = Array.from(
    { length: 400 },
    (_, i) => `w${i} {{ v${i} }} {% if x %}y{% endif %}`,
  ).join(" ");
  const parts = tokenizeTemplateText(text);
  assert.equal(parts.map((p) => p.raw).join(""), text);
  assert.equal(parts.filter((p) => p.kind === "variable").length, 400);
});
