import { test } from "node:test";
import assert from "node:assert/strict";

import { compileTemplate, inferDataSchema, renderTemplate, type DataPath } from "./index";

// "What this template needs" (DYNAMIC_TEMPLATES.md §5): inferred from the
// template, so the API, the editor, MCP and Unit describe the same payload.

const needs = (...sources: string[]) => inferDataSchema(sources.map((s) => compileTemplate(s)));
const byPath = (paths: DataPath[]) =>
  Object.fromEntries(paths.map((p) => [p.path, { type: p.type, required: p.required }]));

test("a fallback path is optional: it is read only when the value before it is missing", () => {
  const paths = byPath(needs("Hi {{ first_name | default: nickname }}").paths);
  assert.equal(paths.first_name?.required, false);
  assert.equal(paths.nickname?.required, false);
  // An argument of any other filter is printed, so it stays required.
  assert.equal(byPath(needs("{{ a | append: b }}").paths).b?.required, true);
});

const ORDER = `Hi {{ customer.first_name | default: "there" }},
{% for item in order.items limit: 4 %}
  {{ item.quantity }} × {{ item.title }} {{ item.price | money }}
  {% if item.image_url %}<img src="{{ item.image_url }}">{% endif %}
{% endfor %}
{% if order.items.size > 4 %}and {{ order.items.size | minus: 4 }} more{% endif %}
{% if order.discount_code %}Code {{ order.discount_code }}: -{{ order.discount | money }}{% endif %}
Total {{ order.total | money }} · placed {{ order.created_at | date: "long" }}`;

test("an order confirmation: lists, item fields, guards and fallbacks", () => {
  const schema = needs(ORDER);
  assert.deepEqual(byPath(schema.paths), {
    "customer.first_name": { type: "text", required: false },
    "order.items": { type: "list", required: true },
    "order.items[].quantity": { type: "text", required: true },
    "order.items[].title": { type: "text", required: true },
    "order.items[].price": { type: "number", required: true },
    "order.items[].image_url": { type: "text", required: false },
    "order.discount_code": { type: "text", required: false },
    // Needed only when there's a code: optional at the top level.
    "order.discount": { type: "number", required: false },
    "order.total": { type: "number", required: true },
    "order.created_at": { type: "date", required: true },
  });
  assert.equal(schema.paths.find((p) => p.path === "customer.first_name")?.fallback, "there");
});

test("the JSON Schema says the same, with required lists per object", () => {
  const { jsonSchema } = needs(ORDER);
  assert.deepEqual(jsonSchema.required, ["order"]);
  const order = jsonSchema.properties!.order;
  assert.deepEqual(order.required, ["items", "total", "created_at"]);
  const item = order.properties!.items.items!;
  assert.deepEqual(item.required, ["quantity", "title", "price"]);
  assert.deepEqual(order.properties!.created_at, { type: "string", format: "date-time" });
  assert.match(
    jsonSchema.properties!.customer.properties!.first_name.description!,
    /Shows "there"/,
  );
});

test("the example payload renders the template without missing data", () => {
  const { example } = needs(ORDER);
  const r = renderTemplate(ORDER, example, { now: new Date("2026-12-08T10:00:00Z") });
  assert.equal(r.outcome, "rendered", JSON.stringify(r));
  assert.match(r.output!, /Merino sweater/);
  assert.match(r.output!, /\$19\.90/);
});

test("subject, body and SMS are read together", () => {
  const schema = needs("Order {{ order.id }}", "{{ order.total | money }}", "Hi {{ first_name }}");
  assert.deepEqual(
    schema.paths.map((p) => p.path),
    ["order.id", "order.total", "first_name"],
  );
});

test("unless guards its else; or proves nothing", () => {
  assert.equal(needs("{% unless a %}{% else %}{{ a }}{% endunless %}").paths[0].required, false);
  // `a or b` holds with only b, so a printed inside isn't needed on every send
  // (the render still reports it missing if it gets there without it).
  const s = needs("{% if a or b %}{{ a }}{% endif %}{{ c }}");
  assert.equal(s.paths.find((p) => p.path === "a")?.required, false);
  assert.equal(s.paths.find((p) => p.path === "c")?.required, true);
  assert.equal(
    renderTemplate("{% if a or b %}{{ a }}{% endif %}", { b: 1 }).outcome,
    "missing_data",
  );
  const t = needs("{% if a and b %}{{ a }}{{ b }}{% endif %}");
  assert.ok(t.paths.every((p) => !p.required));
});

test("a path inside a branch that doesn't test it is optional", () => {
  assert.equal(
    needs("{% if show %}{{ a }}{% endif %}").paths.find((p) => p.path === "a")?.required,
    false,
  );
  assert.equal(
    needs("{% if a %}{% else %}{{ b }}{% endif %}").paths.find((p) => p.path === "b")?.required,
    false,
  );
  assert.equal(
    needs("{% for i in l %}{% else %}{{ b }}{% endfor %}").paths.find((p) => p.path === "b")
      ?.required,
    false,
  );
});

test("comparing with nil does not guard", () => {
  const s = needs("{% if a == nil %}{% endif %}{% if a.b == nil %}{{ x.y }}{% endif %}");
  assert.ok(s.paths.every((p) => !p.required));
  assert.equal(needs("{% if a != blank %}{{ a }}{% endif %}").paths[0].required, false);
});

test("a guard on a parent makes the parent optional, not its fields", () => {
  const s = needs("{% if order.shipping %}{{ order.shipping.carrier }}{% endif %}");
  assert.deepEqual(byPath(s.paths), {
    "order.shipping": { type: "object", required: false },
    "order.shipping.carrier": { type: "text", required: true },
  });
});

test("types come from comparisons and filters", () => {
  const s = needs(
    "{% if n > 3 %}{% endif %}{% if vip == true %}{% endif %}{{ tags | join }}{{ d | date }}",
  );
  assert.deepEqual(
    s.paths.map((p) => [p.path, p.type]),
    [
      ["n", "number"],
      ["vip", "boolean"],
      ["tags", "list"],
      ["d", "date"],
    ],
  );
});

test("nested loops and loop variables", () => {
  const s = needs(
    "{% for s in shipments %}{{ s.carrier }}{% for i in s.items %}{{ i.title }}{{ forloop.index }}{% endfor %}{% endfor %}",
  );
  assert.deepEqual(
    s.paths.map((p) => p.path),
    ["shipments", "shipments[].carrier", "shipments[].items", "shipments[].items[].title"],
  );
});

test("lists of text and loops over filtered lists", () => {
  const s = needs(
    '{% for t in tags %}{{ t }}{% endfor %}{% for i in items | where: "on_sale", true %}{{ i.title }}{% endfor %}',
  );
  assert.deepEqual(byPath(s.paths), {
    tags: { type: "list", required: true },
    "tags[]": { type: "text", required: true },
    items: { type: "list", required: true },
    "items[].title": { type: "text", required: true },
  });
});

test("first and last of a known list read its items", () => {
  const s = needs("{% for i in items %}{% endfor %}{{ items.first.title }}");
  assert.ok(s.paths.some((p) => p.path === "items[].title"));
});

test("a template with no data needs nothing", () => {
  const s = needs("Hello");
  assert.deepEqual(s.paths, []);
  assert.deepEqual(s.jsonSchema, { type: "object", properties: {} });
  assert.deepEqual(s.example, {});
});

// Verifier on #1955: a branch that runs when a path is missing (`!= "x"`,
// `!= empty`, `unless`, the else of `== empty`) doesn't make printing that
// path optional. The schema says required exactly when leaving it out fails
// the render, and what lies below it stays optional (the branch may not run
// when it's there).
test("a path printed inside a branch that runs when it's missing is required", () => {
  const required = (src: string) =>
    Object.fromEntries(needs(src).paths.map((p) => [p.path, p.required]));
  const cases: [string, Record<string, boolean>][] = [
    [`{% if order.status != "cancelled" %}{{ order.status }}{% endif %}`, { "order.status": true }],
    [`{% if items != empty %}{{ items[0] }}{% endif %}`, { items: true }],
    [`{% unless vip %}{{ vip }}{% endunless %}`, { vip: true }],
    [`{% if items == empty %}none{% else %}{{ items[0].title }}{% endif %}`, { items: true }],
    [`{% if order != "x" %}{{ order.code }}{% endif %}`, { order: true, "order.code": false }],
    // Not when it may not run while missing.
    [`{% if vip %}{{ vip }}{% endif %}`, { vip: false }],
    [`{% if b and a != "x" %}{{ a }}{% endif %}`, { a: false }],
    [`{% if b %}B{% elsif a != "x" %}{{ a }}{% endif %}`, { a: false }],
    [`{% if a != "x" %}{{ a | default: "n/a" }}{% endif %}`, { a: false }],
    // `!= nil` and `!= blank` still prove it there.
    [
      `{% if order != blank and order.status != "x" %}{{ order.status }}{% endif %}`,
      { order: false, "order.status": true },
    ],
  ];
  for (const [src, want] of cases) {
    const got = required(src);
    for (const [path, req] of Object.entries(want))
      assert.equal(got[path], req, `${src} → ${path}`);
  }
});

test("each of those fails the render without the path, as the schema says", () => {
  for (const src of [
    `{% if order.status != "cancelled" %}{{ order.status }}{% endif %}`,
    `{% if items != empty %}{{ items[0] }}{% endif %}`,
    `{% unless vip %}{{ vip }}{% endunless %}`,
  ]) {
    assert.equal(renderTemplate(src, {}).outcome, "missing_data", src);
  }
});

test("sample values fit what they belong to", () => {
  const { example } = needs(
    "{{ first_name }} {{ customer_name }} {{ customer.name }} {{ store.name }} {{ product.title }} " +
      "{{ discount }} {{ total }} {{ shipping_address }} " +
      "{% for item in items %}{{ item.name }}{% endfor %}{% for tag in tags %}{{ tag }}{% endfor %}",
  );
  const { shipping_address, ...rest } = example as Record<string, unknown>;
  assert.deepEqual(rest, {
    first_name: "Eve",
    customer_name: "Eve Silva",
    customer: { name: "Eve" },
    store: { name: "Acme" },
    product: { title: "Merino sweater" },
    discount: "20%",
    total: "19.90",
    items: [{ name: "Merino sweater" }, { name: "Canvas tote" }],
    tags: ["Tag 1", "Tag 2"],
  });
  assert.equal(shipping_address, "Shipping address");
});

test("a loop's limit: and offset: are required numbers, so example_data renders", () => {
  // Verifier on #1955: they were optional and untyped, so the example gave
  // max_items a text and rendering it failed.
  const src = "{% for item in items limit: max_items offset: skip %}{{ item }}{% endfor %}";
  const schema = needs(src);
  const byPath = new Map(schema.paths.map((p) => [p.path, p]));
  assert.equal(byPath.get("max_items")?.type, "number");
  assert.equal(byPath.get("max_items")?.required, true);
  assert.equal(byPath.get("skip")?.type, "number");
  assert.equal(renderTemplate(src, schema.example).outcome, "rendered");
  // Guarded, it's optional.
  const guarded = needs(
    "{% if max_items %}{% for item in items limit: max_items %}{{ item }}{% endfor %}{% endif %}",
  );
  assert.equal(guarded.paths.find((p) => p.path === "max_items")?.required, false);
});

test("a loop over a text it splits needs the text, not a list", () => {
  const src = '{% for tag in tags | split: "," %}{{ tag }}{% endfor %}';
  const schema = needs(src);
  assert.deepEqual(byPath(schema.paths), { tags: { type: "text", required: true } });
  assert.equal(renderTemplate(src, schema.example).outcome, "rendered");
  // A filter on the items keeps it a list.
  const sorted = needs("{% for item in items | sort: 'n' %}{{ item.n }}{% endfor %}").paths;
  assert.equal(byPath(sorted).items?.type, "list");
});

// Whoever lacks a value gets no email, so what is said about it is held to the
// render itself: `plan` is needed, always or sometimes, exactly when some
// reader without it (and any `vip`) fails.
test("a path that can fail a send is told from one its own condition covers", () => {
  const cases: [source: string, says: "always" | "sometimes" | "never"][] = [
    ["{{ plan }}", "always"],
    ["{{ plan | upcase }}", "always"],
    ['{{ plan | default: "Free" }}', "never"],
    ["{% if plan %}{{ plan }}{% endif %}", "never"],
    ["{% if plan %}a{% endif %}", "never"],
    ["{% if vip %}{{ plan }}{% endif %}", "sometimes"],
    ["{% if vip %}{% if plan %}{{ plan }}{% endif %}{% endif %}", "never"],
    ["{% if plan and vip %}{{ plan }}{% endif %}", "never"],
    ["{% if plan or vip %}{{ plan }}{% endif %}", "sometimes"],
    ["{% if vip %}a{% else %}{{ plan }}{% endif %}", "sometimes"],
    ["{% if vip %}a{% elsif plan %}{{ plan }}{% endif %}", "never"],
    ["{% if plan == blank %}a{% else %}{{ plan }}{% endif %}", "never"],
    ["{% if plan == blank %}a{% elsif vip %}{{ plan }}{% endif %}", "never"],
    ["{% unless plan %}a{% else %}{{ plan }}{% endunless %}", "never"],
    ["{% unless vip %}{{ plan }}{% endunless %}", "sometimes"],
    ['{% if plan != "Pro" %}{{ plan }}{% endif %}', "always"],
    ['{% case plan %}{% when "Pro" %}{{ plan }}{% endcase %}', "never"],
    ["{% case vip %}{% when true %}{{ plan }}{% endcase %}", "sometimes"],
    ["{% if plan %}{{ plan }}{% endif %}{% if vip %}{{ plan }}{% endif %}", "sometimes"],
  ];
  for (const [source, says] of cases) {
    const path = needs(source).paths.find((p) => p.path === "plan");
    assert.equal(path?.required ? "always" : path?.mayFail ? "sometimes" : "never", says, source);
    const fails = [{}, { vip: true }, { vip: false }].some(
      (data) => renderTemplate(source, data).outcome !== "rendered",
    );
    assert.equal(fails, says !== "never", `${source}: as sent`);
  }
});
