import { test } from "node:test";
import assert from "node:assert/strict";

import { createBlock } from "./blocks";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";
import { hasNewLogic, isLogicUpgraded, readV1Content, upgradeToLogic } from "./upgrade";
import { cpuNow } from "./testing/cpu-now";

// The promise of DYNAMIC_TEMPLATES.md §8.3: a template that gets logic sends
// exactly what it sent before. Each test renders a v1 template and its
// upgraded v2 copy with the same data and compares everything a send uses.

type Inputs = {
  provided?: Record<string, unknown>;
  contact?: Record<string, string | number>;
  defaults?: Record<string, string | number>;
};

function v1(blocks: ReturnType<typeof createBlock>[], extra: Partial<EmailDocument> = {}) {
  return EmailDocumentSchema.parse({ blocks, ...extra });
}

// "items[0].title" (v2's display) and "items.0.title" (v1's name) are one path.
const samePath = (p: string) => p.replace(/\[(\d+)\]/g, ".$1").replace(/\["([^"]+)"\]/g, ".$1");

function render(doc: EmailDocument, subject: string, inputs: Inputs, preview = false) {
  const r = renderTemplateForSend({
    doc,
    subject,
    provided: inputs.provided,
    contact: inputs.contact,
    defaults: inputs.defaults,
    html: {},
    text: {},
    preview,
  });
  // A refused send's body isn't used by any caller (v2 returns a draft of it).
  // A line break a value puts in the subject is a space with logic on (header
  // safety, the one deliberate difference): compared that way.
  const sent = r.outcome === "rendered";
  return {
    outcome: r.outcome,
    html: sent ? r.html : undefined,
    text: sent ? r.text : undefined,
    subject: sent ? r.subject?.replace(/[\r\n]+/g, " ") : undefined,
    missing: [...new Set(r.missing.map(samePath))].sort(),
  };
}

function assertSame(doc: EmailDocument, subject: string, inputs: Inputs, label = "") {
  const up = upgradeToLogic({ doc, subject });
  assert.deepEqual(up.problems, [], `${label}: unexpected problems`);
  assert.equal(up.doc.language, "v2");
  for (const preview of [false, true]) {
    const before = render(doc, subject, inputs, preview);
    const after = render(up.doc, up.subject ?? "", inputs, preview);
    assert.deepEqual(after, before, `${label} (preview: ${preview})`);
  }
  return up;
}

test("an HTML block's value stays HTML, a text block's stays escaped", () => {
  const doc = v1([
    createBlock("text", { text: "Hi {{first_name}}, {{note}}" }),
    createBlock("html", { html: "<table>{{rows}}</table><p>{{note}}</p>" }),
  ]);
  const up = assertSame(doc, "Order {{order_id}}", {
    provided: { rows: "<tr><td>A</td></tr>", note: "<b>bold</b> & co", order_id: "1001" },
    contact: { first_name: "Ana" },
  });
  const html = up.doc.blocks.find((b) => b.type === "html") as { html: string };
  assert.equal(html.html, "<table>{{rows | raw}}</table><p>{{note | raw}}</p>");
});

test("text v1 printed as written is kept as written", () => {
  const written = [
    "{% if vip %}VIP{% endif %}",
    "{{ total | money }}",
    "{{#each items}}{{this}}{{/each}}",
    "{{{snippet}}}",
    "{{first-name}}",
    "{{}}",
    "{{ a b }}",
    "100% {off}",
    "{%",
    "}} and %}",
    "{{ 'it's' }}",
    "{% raw %}x",
    "{{ unclosed",
  ];
  for (const text of written) {
    const doc = v1([
      createBlock("text", { text: `A ${text} B {{name}}` }),
      createBlock("html", { html: `<p>${text}</p><p>{{name}}</p>` }),
      createBlock("button", { text: `Go ${text}`, href: "https://example.com/{{name}}" }),
    ]);
    assertSame(doc, `S ${text}`, { provided: { name: "Ana" } }, text);
  }
});

test("a '{' right before a variable stays a brace", () => {
  const doc = v1([
    createBlock("text", { text: "{{{name}}} and {{{name}}" }),
    createBlock("html", { html: "<i>{{{name}}}</i>" }),
  ]);
  assertSame(doc, "{{{name}}}", { provided: { name: "Ana" } });
});

test("numbers print as the data has them", () => {
  const doc = v1([createBlock("text", { text: "{{a}} {{b}} {{c}} {{d}} {{e}}" })]);
  assertSame(doc, "{{a}}", {
    provided: { a: 0.1 + 0.2, b: 3.14159265358979, c: 1e21, d: -0, e: 42 },
  });
});

test("null and missing values stop the send in both, and show as written in a preview", () => {
  const doc = v1([createBlock("text", { text: "Hi {{name}} {{other}}" })]);
  assertSame(doc, "Hi {{name}}", { provided: { name: null } });
  assertSame(doc, "Hi", { provided: {} });
  assertSame(doc, "Hi", { provided: { name: "", other: "" } });
});

test("dotted names read flat keys and nested JSON alike", () => {
  const doc = v1([
    createBlock("text", { text: "{{order.total}} {{items.0.title}} {{items.1.title}}" }),
  ]);
  assertSame(doc, "{{order.id}}", {
    provided: {
      "order.total": "9.99",
      "items.0.title": "Mug",
      "items.1.title": "Cap",
      "order.id": 7,
    },
  });
  assertSame(doc, "{{order.id}}", {
    provided: { order: { total: 9.99, id: 7 }, items: [{ title: "Mug" }, { title: "Cap" }] },
  });
});

test("contact fields, campaign fallbacks and declarations resolve as in v1", () => {
  const blocks = [
    createBlock("text", {
      text: "{{first_name}} {{plan}} {{company_name}} {{nick}} {{contact.plan}} {{email}}",
    }),
  ];
  const cases: Inputs[] = [
    // An undeclared custom name never read the contact in v1: the fallback wins.
    {
      contact: { first_name: "Ana", plan: "Pro", nick: "A" },
      defaults: { plan: "Free", company_name: "Acme", nick: "you", "contact.plan": "x" },
      provided: { email: "a@b.co" },
    },
    // The caller's `contact` object is what {{contact.plan}} read.
    {
      contact: { first_name: "Ana", plan: "Pro", email: "a@b.co" },
      provided: { contact: { plan: "Caller" }, plan: "P", company_name: "C", nick: "N" },
    },
    // The contact's empty value falls back.
    {
      contact: { first_name: "", email: "e@x.co" },
      defaults: {
        first_name: "there",
        plan: "Free",
        company_name: "Acme",
        nick: "you",
        "contact.plan": "d",
      },
    },
  ];
  for (const decl of [
    [],
    [{ name: "plan", source: "contact" }],
    [{ name: "nick", source: "contact", contactField: "plan" }],
    [{ name: "plan", source: "input" }],
  ]) {
    const doc = v1(blocks, { variables: decl } as Partial<EmailDocument>);
    cases.forEach((inputs, i) =>
      assertSame(doc, "{{first_name}}", inputs, `decl ${JSON.stringify(decl)} case ${i}`),
    );
  }
});

test("names v2 reads another way are problems, not silent changes", () => {
  for (const name of ["true", "nil", "blank", "empty", "0", "a..b", "a.", "0abc", "items.00"]) {
    const doc = v1([createBlock("text", { text: `x {{${name}}} y` })]);
    const up = upgradeToLogic({ doc, subject: "s" });
    assert.equal(up.problems.length, 1, name);
    assert.match(up.problems[0]!.message, /Rename the variable/);
  }
  const endraw = v1([createBlock("text", { text: "{% endraw %} {{x}}" })]);
  assert.match(upgradeToLogic({ doc: endraw }).problems[0]!.message, /endraw/);
});

test("logic the same write adds runs; what was there stays as written", () => {
  const before = v1([
    createBlock("text", { text: "{{#each items}} {{name}}" }),
    createBlock("html", { html: "<td>{{rows}}</td>" }),
  ]);
  const after = v1([
    createBlock("text", { text: "{{#each items}} {{name}} {% if vip %}VIP{% endif %}" }),
    createBlock("html", { html: "<td>{{rows}}</td><td>{{fresh}}</td>" }),
  ]);
  const up = upgradeToLogic({
    doc: after,
    subject: "Hi",
    previous: { doc: before, subject: "Hi" },
  });
  assert.deepEqual(up.problems, []);
  const text = (up.doc.blocks[0] as { text: string }).text;
  assert.equal(text, "{% raw %}{{#each items}}{% endraw %} {{name}} {% if vip %}VIP{% endif %}");
  const html = (up.doc.blocks[1] as { html: string }).html;
  // The old value stays HTML; the new one gets v2's escaping.
  assert.equal(html, "<td>{{rows | raw}}</td><td>{{fresh}}</td>");
  const r = render(up.doc, "Hi", {
    provided: { name: "N", vip: true, rows: "<b>r</b>", fresh: "<b>f</b>" },
  });
  assert.equal(r.outcome, "rendered");
  assert.match(r.html!, /\{\{#each items\}\} N VIP/);
  assert.match(r.html!, /<b>r<\/b>/);
  assert.match(r.html!, /&lt;b&gt;f&lt;\/b&gt;/);
});

test("a rewritten tag keeps its own else and end tags; the old ones elsewhere stay as written", () => {
  // Verifier on #1955: an old tag is known by its text, so rewriting an
  // imported `{% if %}` (the Kit migration) wrapped its unchanged `{% else %}`
  // and `{% endif %}` in raw, leaving the new `{% if %}` unclosed.
  const kit = "{% if subscriber %}Hi {{name}}{% else %}Hi there{% endif %}";
  const doc = (text: string, more = "") =>
    v1([
      createBlock("text", { text }),
      createBlock("text", { text: `Liquid: {% if x %}a{% else %}b{% endif %}${more}` }),
    ]);
  const up = upgradeToLogic({
    doc: doc(
      kit.replace("{% if subscriber %}", "{% if name != blank %}"),
      " {% for i in list %}{% if i %}{% break %}{% endif %}{% endfor %}",
    ),
    subject: "Hi",
    previous: { doc: doc(kit), subject: "Hi" },
  });
  assert.deepEqual(up.problems, []);
  const [first, second] = up.doc.blocks as { text: string }[];
  assert.equal(first!.text, "{% if name != blank %}Hi {{name}}{% else %}Hi there{% endif %}");
  // The old opener stays as written, and so do its tags; the new Loop added
  // after it runs, with its own `{% if %}`, `{% break %}` and end tags.
  assert.equal(
    second!.text,
    "Liquid: {% raw %}{% if x %}{% endraw %}a{% raw %}{% else %}{% endraw %}b{% raw %}{% endif %}{% endraw %}" +
      " {% for i in list %}{% if i %}{% break %}{% endif %}{% endfor %}",
  );
  const r = render(up.doc, "Hi", { provided: { name: "Ann", list: [1] } });
  assert.equal(r.outcome, "rendered", JSON.stringify(r));
  assert.match(r.html!, /Hi Ann/);
  assert.match(r.html!, /Liquid: \{% if x %\}a\{% else %\}b\{% endif %\}/);
  const blank = render(up.doc, "Hi", { provided: { name: "", list: [] } });
  assert.match(blank.html!, /Hi there/);
});

test("isLogicUpgraded: true for what the upgrade made, false for a body it would still rewrite", () => {
  // The server checks the editor's "already upgraded" this way (verifier on
  // #1955), including when the v1 text printed `{{name | raw}}` as written.
  const before = v1([
    createBlock("html", { html: "<p>Hi {{name}}</p><p>Write {{name | raw}} here</p>" }),
    createBlock("text", { text: "{% if x %}a{% endif %} {{plan}}" }),
  ]);
  const after = { ...before, language: "v2" as const };
  const previous = { doc: before, subject: "Hi" };
  const up = upgradeToLogic({ doc: after, subject: "Hi", previous });
  assert.deepEqual(up.problems, []);
  assert.equal(isLogicUpgraded({ doc: up.doc, subject: up.subject, previous }), true);
  // Not upgraded: the HTML value would be escaped and the printed tags run.
  assert.equal(isLogicUpgraded({ doc: after, subject: "Hi", previous }), false);
  // Upgraded, then new logic typed on top: still upgraded.
  const typed = {
    ...up.doc,
    blocks: [
      ...up.doc.blocks,
      createBlock("text", { text: "{% if vip %}VIP{% else %}-{% endif %}" }),
    ],
  };
  assert.equal(isLogicUpgraded({ doc: typed, subject: "Hi", previous }), true);
  // A v1 body is never an upgraded one.
  assert.equal(isLogicUpgraded({ doc: before, subject: "Hi", previous }), false);
});

test("a tag named like an Object.prototype key is text, not a crash", () => {
  // Verifier on #1955: CONTINUES["constructor"] read Object.prototype and
  // threw inside an open block.
  const before = v1([createBlock("text", { text: "{% constructor %} {% toString %}" })]);
  const after = v1([
    createBlock("text", {
      text: "{% if a %}{% constructor %}{% toString %}{% endif %} {% constructor %} {% toString %}",
    }),
  ]);
  const up = upgradeToLogic({
    doc: after,
    subject: "Hi",
    previous: { doc: before, subject: "Hi" },
  });
  assert.deepEqual(up.problems, []);
  assert.equal(
    (up.doc.blocks[0] as { text: string }).text,
    "{% if a %}{% raw %}{% constructor %}{% endraw %}{% raw %}{% toString %}{% endraw %}{% endif %} " +
      "{% raw %}{% constructor %}{% endraw %} {% raw %}{% toString %}{% endraw %}",
  );
});

test("running it again changes nothing", () => {
  const doc = v1([
    createBlock("text", { text: "{{#each x}} {{plan}} {% if a %}" }),
    createBlock("html", { html: "{{rows}} {{{x}}}" }),
  ]);
  const once = upgradeToLogic({ doc, subject: "{% s %} {{plan}}" });
  const twice = upgradeToLogic({
    doc: once.doc,
    subject: once.subject,
    previous: { doc, subject: "{% s %} {{plan}}" },
  });
  assert.deepEqual(twice.doc, once.doc);
  assert.equal(twice.subject, once.subject);
});

test("hasNewLogic: a Condition block or a typed tag is new logic; old text and Handlebars aren't", () => {
  const doc = v1([createBlock("text", { text: "{% old %} {{#each x}}" })]);
  const old = readV1Content(doc, "S");
  assert.equal(hasNewLogic(doc, "S", old), false);
  const typed = v1([createBlock("text", { text: "{% old %} {{#each x}} {{ total | money }}" })]);
  assert.equal(hasNewLogic(typed, "S", old), true);
  const handlebars = v1([createBlock("text", { text: "{% old %} {{#each x}} {{#if y}}" })]);
  assert.equal(hasNewLogic(handlebars, "S", old), false);
  const withBlock = EmailDocumentSchema.parse({
    blocks: [{ type: "condition", id: "c1", branches: [{ if: "vip", children: [] }] }],
  });
  assert.equal(hasNewLogic(withBlock, "S", old), true);
});

// ---- random templates ---------------------------------------------------------

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const TOKENS = [
  "{{first_name}}",
  "{{ last_name }}",
  "{{email}}",
  "{{name}}",
  "{{plan}}",
  "{{company_name}}",
  "{{order.total}}",
  "{{order.id}}",
  "{{items.0.title}}",
  "{{items.1.price}}",
  "{{contact.plan}}",
  "{{note}}",
  "{{n}}",
  "{{flag}}",
];
const LITERAL = [
  "{% if vip %}",
  "{% endif %}",
  "{{ name | upcase }}",
  "{{#each items}}",
  "{{/each}}",
  "{{{note}}}",
  "{{first-name}}",
  "{{}}",
  "{{ a b }}",
  "{",
  "}",
  "{%",
  "%}",
  "{{",
  "}}",
  "{{x}",
  "{% raw %}",
  "{% comment %}",
  "'",
  '"',
];
const PLAIN = ["Hi ", "<b>", "</b>", " & ", "<3", "O'Brien", '"q"', "\n", "100%", "café", " "];

function pick<T>(r: () => number, list: readonly T[]): T {
  return list[Math.floor(r() * list.length)]!;
}

function text(r: () => number, n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) {
    const x = r();
    s += x < 0.35 ? pick(r, TOKENS) : x < 0.55 ? pick(r, LITERAL) : pick(r, PLAIN);
  }
  return s;
}

const VALUES: unknown[] = [
  "Ana",
  "<b>x</b>",
  "O'Brien & <3",
  'say "hi"',
  "",
  0.1 + 0.2,
  3.14159265358979,
  42,
  true,
  false,
  null,
  "line\nbreak",
  "{{name}}",
  "{% if %}",
];

function inputs(r: () => number): Inputs {
  const provided: Record<string, unknown> = {};
  for (const key of ["name", "plan", "note", "n", "flag", "company_name", "email"]) {
    if (r() < 0.6) provided[key] = pick(r, VALUES);
  }
  const orderShape = r();
  if (orderShape < 0.5) provided.order = { total: pick(r, VALUES), id: 7 };
  else if (orderShape < 0.75) Object.assign(provided, { "order.total": "9.50", "order.id": "7" });
  const itemsShape = r();
  if (itemsShape < 0.5)
    provided.items = [
      { title: "Mug", price: 4.5 },
      { title: "Cap", price: pick(r, VALUES) },
    ];
  else if (itemsShape < 0.65)
    Object.assign(provided, { "items.0.title": "Mug", "items.1.price": "4.5" });
  if (r() < 0.3) provided.contact = { plan: pick(r, VALUES) };
  const contact: Record<string, string | number> = {};
  for (const key of ["first_name", "last_name", "email", "plan", "company_name", "name"]) {
    if (r() < 0.6) contact[key] = pick(r, ["Ana", "", "Pro", 5, "<i>c</i>"]);
  }
  const defaults: Record<string, string | number> = {};
  for (const key of ["first_name", "plan", "company_name", "name", "note", "contact.plan"]) {
    if (r() < 0.3) defaults[key] = pick(r, ["there", "Free", "Acme", 0]);
  }
  return { provided, contact, defaults };
}

test("random v1 templates send the same after the upgrade (3,000 templates)", () => {
  const r = rng(20261209);
  let compared = 0;
  for (let i = 0; i < 3000; i++) {
    const blocks = [
      createBlock("text", { text: text(r, 6) }),
      createBlock("html", { html: `<div>${text(r, 6)}</div>` }),
      createBlock("button", {
        text: text(r, 2),
        href: `https://shop.example.com/${pick(r, TOKENS)}?a=1&b=2`,
      }),
      createBlock("heading", { text: text(r, 3) }),
      createBlock("image", {
        src: `https://cdn.example.com/${pick(r, TOKENS)}.png`,
        alt: text(r, 2),
      }),
      createBlock("markdown", { markdown: text(r, 4) }),
      createBlock("code", { code: text(r, 2) }),
      createBlock("list", { items: [{ text: text(r, 2) }, { text: text(r, 2) }] }),
    ];
    const declarations = [
      [],
      [{ name: "plan", source: "contact" }],
      [{ name: "name", source: "input" }],
      [{ name: "note", source: "contact", contactField: "plan" }],
    ][i % 4];
    const doc = v1(blocks, {
      previewText: text(r, 2),
      variables: declarations,
    } as Partial<EmailDocument>);
    const subject = text(r, 3);
    const up = upgradeToLogic({ doc, subject });
    if (up.problems.length) {
      // Only text holding {% endraw %} can't be kept (raw closes early).
      for (const p of up.problems) assert.match(p.text, /endraw|comment/, p.message);
      continue;
    }
    const data = inputs(r);
    for (const preview of [false, true]) {
      const before = render(doc, subject, data, preview);
      const after = render(up.doc, up.subject ?? "", data, preview);
      assert.deepEqual(
        after,
        before,
        `template ${i} (preview: ${preview})\n${JSON.stringify({ doc: doc.blocks.map((b) => b), subject, data })}`,
      );
    }
    compared++;
  }
  assert.ok(compared > 2500, `compared ${compared}`);
});

test("long spacing in a token and a long unclosed tag stay linear (REDOS_SWEEP.md)", () => {
  const spaces = " ".repeat(200_000);
  const doc = v1([
    createBlock("html", { html: `<p>{{${spaces}name}}</p><p>{{a${"|".repeat(200_000)}</p>` }),
  ]);
  const t0 = cpuNow();
  const up = upgradeToLogic({ doc, subject: "Hi" });
  const previous = readV1Content(doc, "Hi");
  const typed = v1([createBlock("html", { html: `{{a${"|".repeat(200_000)}` })]);
  assert.equal(hasNewLogic(typed, "Hi", previous), false);
  const ms = cpuNow() - t0;
  assert.ok(ms < 2000, `took ${Math.round(ms)} ms`);
  const html = (up.doc.blocks[0] as { html: string }).html;
  assert.ok(html.startsWith(`<p>{{${spaces}name | raw}}</p>`));
});
