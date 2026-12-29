import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkDocumentLogic,
  documentAsWritten,
  documentReadsVariable,
  renderDocumentMessage,
} from "./dynamic";
import { convertTemplateDocument } from "./modes";
import { renderToHtml } from "./render";
import { sanitizeDesignHtml } from "./sanitize";
import { renderSimpleHtml } from "./render-simple";
import { parseDocument, type EmailDocument } from "./schema";
import { renderToText } from "./text";
import { docToTiptap, tiptapToDoc } from "./tiptap";

// Template language v2 in whole documents (DYNAMIC_TEMPLATES.md §8): Loop
// and Condition blocks, tags in every text field, one session per message, and
// the guarantees around it: a v1 document renders exactly as before, the
// marketing footer never sees customer data, values are escaped.

const NOW = new Date("2026-12-08T10:00:00Z");

function doc(blocks: unknown[], extra: Record<string, unknown> = {}): EmailDocument {
  return parseDocument({
    version: 1,
    category: "transactional",
    from: "orders@acme.test",
    previewText: "",
    theme: {},
    variables: [],
    language: "v2",
    blocks,
    ...extra,
  });
}

const order = {
  customer: { first_name: "Ada" },
  order: {
    number: "1042",
    total: 129.5,
    discount_code: null as string | null,
    items: [
      { title: "Linen shirt", quantity: 2, price: 49.5, in_stock: true },
      { title: "Canvas tote <b>", quantity: 1, price: 30, in_stock: false },
    ],
  },
};

const orderDoc = () =>
  doc([
    { type: "heading", id: "h", text: "Thanks, {{ customer.first_name | default: 'there' }}!" },
    {
      type: "loop",
      id: "lines",
      each: "order.items",
      as: "item",
      children: [
        {
          type: "text",
          id: "line",
          text: "{{ item.quantity }} × {{ item.title }}: {{ item.price | times: item.quantity | money }}",
        },
        {
          type: "condition",
          id: "oos",
          branches: [
            {
              if: "item.in_stock == false",
              children: [{ type: "text", id: "stock", text: "{{ item.title }} ships later." }],
            },
          ],
        },
      ],
    },
    {
      type: "condition",
      id: "disc",
      branches: [
        {
          if: "order.discount_code",
          children: [{ type: "text", id: "dt", text: "Code {{ order.discount_code }} applied." }],
        },
      ],
    },
    {
      type: "text",
      id: "total",
      text: "Total {% if order.total > 100 %}(free shipping) {% endif %}{{ order.total | money }}",
    },
  ]);

test("v2: a Loop renders its blocks per item with the item in scope; a Condition inside filters per item", () => {
  const msg = renderDocumentMessage({
    doc: orderDoc(),
    subject: "Order #{{ order.number }} confirmed",
    data: order,
    logic: { now: NOW },
  });
  assert.equal(msg.outcome, "rendered", JSON.stringify(msg.error ?? msg.missing));
  assert.equal(msg.subject, "Order #1042 confirmed");
  const html = msg.html!;
  assert.match(html, /Thanks, Ada!/);
  assert.match(html, /2 × Linen shirt: \$99\.00/);
  // Data is escaped like any text: no markup from a product title.
  assert.match(html, /1 × Canvas tote &lt;b&gt;: \$30\.00/);
  assert.doesNotMatch(html, /Canvas tote <b>/);
  // The Condition per item: only the out-of-stock line, right after its item.
  assert.match(html, /Canvas tote &lt;b&gt; ships later\./);
  assert.doesNotMatch(html, /Linen shirt ships later/);
  assert.ok(html.indexOf("Canvas tote &lt;b&gt; ships later") > html.indexOf("1 × Canvas tote"));
  assert.ok(html.indexOf("1 × Canvas tote") > html.indexOf("2 × Linen shirt"));
  // A null discount hides its block.
  assert.doesNotMatch(html, /applied/);
  assert.match(html, /Total \(free shipping\) \$129\.50/);
  const text = msg.text!;
  assert.match(text, /2 × Linen shirt: \$99\.00/);
  assert.match(text, /1 × Canvas tote <b>: \$30\.00/);
  assert.doesNotMatch(text, /Linen shirt ships later/);
});

test("v2: the HTML and the text each get the loop budget, so a text part doesn't halve it", () => {
  // Verifier on #1955: one budget for both parts let a send use only half the
  // documented iterations, and a check that skips the text took a send the
  // engine then refused.
  const d = doc([
    {
      type: "loop",
      id: "l",
      each: "items",
      children: [{ type: "text", id: "t", text: "[{{ item }}]" }],
    },
  ]);
  const limits = { maxIterations: 4 };
  const three = renderDocumentMessage({
    doc: d,
    data: { items: [1, 2, 3] },
    logic: { now: NOW, limits },
  });
  assert.equal(three.outcome, "rendered", JSON.stringify(three.error));
  assert.match(three.html!, /\[3\]/);
  assert.match(three.text!, /\[3\]/);
  const five = renderDocumentMessage({
    doc: d,
    data: { items: [1, 2, 3, 4, 5] },
    logic: { now: NOW, limits },
  });
  assert.equal(five.outcome, "render_error");
});

test("v2: a preview keeps a missing tag as written everywhere it appears, not only the first time", () => {
  // The subject renders first; the same path missing again in the body was
  // listed once already, and used to print as nothing there.
  const msg = renderDocumentMessage({
    doc: doc([
      { type: "text", id: "t", text: "Order #{{ order.number }} for {{ order.number }}." },
    ]),
    subject: "Order #{{ order.number }}",
    data: { order: {} },
    text: {},
    logic: { onMissing: "keep" },
  });
  assert.equal(msg.outcome, "missing_data");
  assert.deepEqual(
    msg.missing.map((m) => m.path),
    ["order.number"],
  );
  assert.equal(msg.subject, "Order #{{ order.number }}");
  assert.match(msg.html!, /Order #\{\{ order\.number \}\} for \{\{ order\.number \}\}\./);
  assert.match(msg.text!, /Order #\{\{ order\.number \}\} for \{\{ order\.number \}\}\./);
});

test("v2: missing data is gathered across subject, HTML and text, once per path", () => {
  const msg = renderDocumentMessage({
    doc: orderDoc(),
    subject: "Order #{{ order.number }}",
    data: { customer: { first_name: "Ada" }, order: { total: 10, items: [] } },
  });
  assert.equal(msg.outcome, "missing_data");
  assert.deepEqual(
    msg.missing.map((m) => m.path),
    ["order.number"],
  );
});

test("v2: {% skip %} and a type error stop the message with an outcome, not a throw", () => {
  const skipped = renderDocumentMessage({
    doc: doc([
      {
        type: "text",
        id: "t",
        text: "{% if order.items.size == 0 %}{% skip 'empty cart' %}{% endif %}Hi",
      },
    ]),
    data: { order: { items: [] } },
  });
  assert.equal(skipped.outcome, "skipped");
  assert.equal(skipped.skipReason, "empty cart");
  assert.equal(skipped.html, undefined);

  const broken = renderDocumentMessage({
    doc: doc([{ type: "text", id: "t", text: "{{ order }}" }]),
    data: { order: { id: 1 } },
  });
  assert.equal(broken.outcome, "render_error");
  assert.equal(broken.error?.code, "type_error");
});

test("v2: a Loop over something that isn't a list fails with what it got", () => {
  const msg = renderDocumentMessage({
    doc: doc([
      {
        type: "loop",
        id: "l",
        each: "order.items",
        children: [{ type: "text", id: "t", text: "x" }],
      },
    ]),
    data: { order: { items: "shirt" } },
  });
  assert.equal(msg.outcome, "render_error");
  assert.match(msg.error!.message, /order\.items is text, but this loop needs a list/);
});

test("v2: Loop max caps the items; a Loop repeats sections and rows whole", () => {
  const d = doc([
    {
      type: "loop",
      id: "ls",
      each: "order.items",
      max: 1,
      children: [
        {
          type: "section",
          id: "s",
          children: [{ type: "text", id: "st", text: "[{{ item.title }}]" }],
        },
      ],
    },
    {
      type: "loop",
      id: "lr",
      each: "order.items",
      children: [
        {
          type: "row",
          id: "r",
          columns: [
            {
              type: "column",
              id: "c1",
              width: 50,
              children: [{ type: "text", id: "a", text: "L {{ item.title }}" }],
            },
            {
              type: "column",
              id: "c2",
              width: 50,
              children: [{ type: "text", id: "b", text: "R {{ item.price | money }}" }],
            },
          ],
        },
      ],
    },
  ]);
  const msg = renderDocumentMessage({ doc: d, data: order });
  assert.equal(msg.outcome, "rendered");
  assert.equal((msg.html!.match(/\[Linen shirt\]/g) ?? []).length, 1);
  assert.doesNotMatch(msg.html!, /\[Canvas tote/);
  assert.match(msg.html!, /L Canvas tote &lt;b&gt;/);
  assert.match(msg.html!, /R \$30\.00/);
});

test("v2: a Condition shows the first branch that holds; Otherwise when none does", () => {
  const tiers = doc([
    {
      type: "condition",
      id: "c",
      branches: [
        { if: "order.total >= 200", children: [{ type: "text", id: "a", text: "Gold" }] },
        { if: "order.total >= 100", children: [{ type: "text", id: "b", text: "Silver" }] },
        { children: [{ type: "text", id: "z", text: "Bronze" }] },
      ],
    },
  ]);
  const at = (total: number) =>
    renderDocumentMessage({ doc: tiers, data: { order: { total } }, text: {} }).text!.trim();
  assert.equal(at(250), "Gold");
  assert.equal(at(129.5), "Silver");
  assert.equal(at(10), "Bronze");
  // No Otherwise and nothing holds: nothing at all, not an empty line.
  const none = doc([
    {
      type: "condition",
      id: "c",
      branches: [{ if: "vip", children: [{ type: "text", id: "a", text: "VIP" }] }],
    },
    { type: "text", id: "t", text: "End" },
  ]);
  const msg = renderDocumentMessage({ doc: none, data: { vip: false } });
  assert.doesNotMatch(msg.html!, /VIP/);
  assert.match(msg.html!, /End/);
  // A condition with no if yet always shows (a new block in the editor).
  const unset = doc([
    {
      type: "condition",
      id: "c",
      branches: [{ children: [{ type: "text", id: "a", text: "On" }] }],
    },
  ]);
  assert.match(renderDocumentMessage({ doc: unset, data: {} }).html!, /On/);
});

test("v2: logic blocks nest inside sections, columns and each other", () => {
  const d = doc([
    {
      type: "section",
      id: "s",
      children: [
        {
          type: "loop",
          id: "groups",
          each: "shipments",
          as: "shipment",
          children: [
            {
              type: "heading",
              id: "h",
              text: "Package {{ forloop.index }} of {{ forloop.length }}",
            },
            {
              type: "loop",
              id: "items",
              each: "shipment.items",
              children: [{ type: "text", id: "i", text: "- {{ item }}" }],
            },
          ],
        },
      ],
    },
    {
      type: "row",
      id: "r",
      columns: [
        {
          type: "column",
          id: "c",
          width: 100,
          children: [
            {
              type: "condition",
              id: "cc",
              branches: [
                {
                  if: "tracking_url",
                  children: [
                    { type: "button", id: "b", text: "Track", href: "{{ tracking_url }}" },
                  ],
                },
                { children: [{ type: "text", id: "n", text: "No tracking yet" }] },
              ],
            },
          ],
        },
      ],
    },
  ]);
  const msg = renderDocumentMessage({
    doc: d,
    data: {
      shipments: [{ items: ["Mug", "Tote"] }, { items: ["Shirt"] }],
      tracking_url: "https://track.test/1",
    },
    text: {},
  });
  assert.equal(msg.outcome, "rendered", JSON.stringify(msg.error));
  assert.match(msg.text!, /Package 1 of 2\s+- Mug\s+- Tote\s+Package 2 of 2\s+- Shirt/);
  assert.match(msg.html!, /href="https:\/\/track\.test\/1"/);
  assert.doesNotMatch(msg.html!, /No tracking yet/);
});

test("the schema keeps a logic block's children to what its parent may hold", () => {
  const column = (children: unknown[]) =>
    doc([{ type: "row", id: "r", columns: [{ type: "column", id: "c", width: 100, children }] }]);
  // A Loop in a column can hold content, not a section.
  assert.doesNotThrow(() =>
    column([
      { type: "loop", id: "l", each: "x", children: [{ type: "text", id: "t", text: "a" }] },
    ]),
  );
  assert.throws(() =>
    column([
      {
        type: "loop",
        id: "l",
        each: "x",
        children: [{ type: "section", id: "s", children: [] }],
      },
    ]),
  );
  // A Condition in a section can't hold a row.
  assert.throws(() =>
    doc([
      {
        type: "section",
        id: "s",
        children: [
          {
            type: "condition",
            id: "c",
            branches: [{ if: "x", children: [{ type: "row", id: "r", columns: [] }] }],
          },
        ],
      },
    ]),
  );
  // Only the last branch can be Otherwise.
  assert.throws(() =>
    doc([
      {
        type: "condition",
        id: "c",
        branches: [{ children: [] }, { if: "x", children: [] }],
      },
    ]),
  );
});

test("v2: an href keeps the URL safety of v1 and a value can't break out of the attribute", () => {
  const d = doc([
    { type: "button", id: "b", text: "View {{ order.number }}", href: "{{ order.url }}" },
    { type: "button", id: "b2", text: "Bad", href: "{{ bad }}" },
  ]);
  const msg = renderDocumentMessage({
    doc: d,
    data: {
      order: { number: "1", url: 'https://shop.test/o?a=1&b="2"' },
      bad: "javascript:alert(1)",
    },
  });
  assert.equal(msg.outcome, "rendered");
  assert.match(msg.html!, /href="https:\/\/shop\.test\/o\?a=1&amp;b=&quot;2&quot;"/);
  assert.doesNotMatch(msg.html!, /javascript:/);
});

test("v2: an HTML block keeps the author's markup and escapes the data", () => {
  const d = doc([
    {
      type: "html",
      id: "x",
      html: '<p class="k">{{ note }}</p>{% for t in tags %}<span>{{ t }}</span>{% endfor %}',
    },
  ]);
  const msg = renderDocumentMessage({
    doc: d,
    data: { note: "<img src=x onerror=alert(1)>", tags: ["a", "b"] },
  });
  assert.equal(msg.outcome, "rendered");
  assert.match(msg.html!, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(msg.html!, /<span>a<\/span><span>b<\/span>/);
});

test("v2 marketing: the footer resolves our tokens only; customer data can't reach it", () => {
  const d = doc([{ type: "text", id: "t", text: "Hi {{ first_name }}" }], {
    category: "marketing",
  });
  const msg = renderDocumentMessage({
    doc: d,
    data: { first_name: "Ada", unsubscribe_url: "https://evil.test/u" },
    variables: {},
    html: {
      footerVars: {
        unsubscribe_url: "https://unitpost.test/u/abc",
        company_name: "Acme",
        company_address: "1 Main St",
      },
    },
    text: {
      footerVars: {
        unsubscribe_url: "https://unitpost.test/u/abc",
        company_name: "Acme",
        company_address: "1 Main St",
      },
    },
  });
  assert.equal(msg.outcome, "rendered");
  assert.match(msg.html!, /Hi Ada/);
  assert.match(msg.html!, /https:\/\/unitpost\.test\/u\/abc/);
  assert.doesNotMatch(msg.html!, /evil\.test/);
  assert.match(msg.text!, /https:\/\/unitpost\.test\/u\/abc/);
  assert.doesNotMatch(msg.text!, /evil\.test/);
});

test("v1: a document without language renders tags as text, exactly as before v2", () => {
  const blocks = [
    {
      type: "text",
      id: "t",
      text: "Hi {{first_name}} {% if vip %}VIP{% endif %} {{ order.total | money }}",
    },
    {
      type: "loop",
      id: "r",
      each: "items",
      children: [{ type: "text", id: "rt", text: "Rep {{item}}" }],
    },
  ];
  const v1 = parseDocument({
    version: 1,
    category: "transactional",
    from: "",
    previewText: "",
    theme: {},
    variables: [],
    blocks,
  });
  assert.equal(v1.language, undefined);
  const vars = { first_name: "Ada", item: "x" };
  const html = renderToHtml(v1, vars);
  assert.match(html, /Hi Ada \{% if vip %\}VIP\{% endif %\} \{\{ order\.total \| money \}\}/);
  // A Loop shows once on v1 (and is refused at save by checkDocumentLogic).
  assert.equal((html.match(/Rep x/g) ?? []).length, 1);
  const msg = renderDocumentMessage({ doc: v1, subject: "Hi {{first_name}}", variables: vars });
  assert.equal(msg.subject, "Hi Ada");
  assert.equal(msg.html, html);
  assert.equal(msg.text, renderToText(v1, vars));
  const check = checkDocumentLogic(v1);
  assert.equal(check.ok, false);
  assert.equal(check.problems[0].blockId, "r");
});

test("v2 without a session (thumbnails, galleries) renders leniently: unknown data shows as written", () => {
  const d = doc([
    { type: "text", id: "t", text: "Hi {{ first_name }}, {{ order.total | money }}" },
    { type: "text", id: "b", text: "{{ order }}" },
  ]);
  const html = renderToHtml(d, { first_name: "Ada" });
  assert.match(html, /Hi Ada, \{\{ order\.total \| money \}\}/);
  // A part that fails (printing an object) shows its source instead of throwing.
  assert.match(renderToHtml(d, { first_name: "Ada", "order.id": "1" }), /Hi Ada/);
});

test("v2 simple mode: lines repeat and hide like designed blocks", () => {
  const d = doc(
    [
      { type: "text", id: "t", text: "Hi {{ customer.first_name }}," },
      {
        type: "loop",
        id: "l",
        each: "order.items",
        children: [{ type: "text", id: "i", text: "- {{ item.title }}" }],
      },
      {
        type: "condition",
        id: "c",
        branches: [
          {
            if: "order.discount_code",
            children: [{ type: "text", id: "d", text: "Code: {{ order.discount_code }}" }],
          },
        ],
      },
    ],
    { compositionMode: "simple" },
  );
  const msg = renderDocumentMessage({ doc: d, data: order });
  assert.equal(msg.outcome, "rendered");
  assert.match(msg.html!, /<div>- Linen shirt<\/div><div>- Canvas tote &lt;b&gt;<\/div>/);
  assert.doesNotMatch(msg.html!, /Code:/);
  assert.match(msg.text!, /- Linen shirt\n/);
  assert.equal(typeof renderSimpleHtml(d, { variables: {} }), "string");
});

test("checkDocumentLogic: the schema sees item fields under the list, and a Condition keeps them optional", () => {
  const check = checkDocumentLogic(orderDoc(), { subject: "Order #{{ order.number }}" });
  assert.equal(check.ok, true, JSON.stringify(check.problems));
  const byPath = new Map(check.schema.paths.map((p) => [p.path, p]));
  assert.equal(byPath.get("order.items")?.type, "list");
  assert.ok(byPath.has("order.items[].title"));
  assert.ok(byPath.has("order.items[].in_stock"));
  assert.equal(byPath.get("order.number")?.required, true);
  assert.equal(byPath.get("order.discount_code")?.required, false);
  const example = check.schema.example as { order: { items: unknown[] } };
  assert.ok(Array.isArray(example.order.items));
});

test("checkDocumentLogic: problems point at the block and field", () => {
  const d = doc([
    { type: "text", id: "a", text: "{{ name | upcas }}" },
    {
      type: "condition",
      id: "b",
      branches: [{ if: "order.total >", children: [{ type: "text", id: "bt", text: "x" }] }],
    },
    { type: "button", id: "c", text: "Go", href: "{% if x %}" },
    {
      type: "loop",
      id: "s",
      each: "groups",
      as: "g",
      children: [
        {
          type: "loop",
          id: "s2",
          each: "g.items",
          as: "i",
          children: [
            { type: "text", id: "deep", text: "{% for t in i.tags %}{{ t }}{% endfor %}" },
          ],
        },
      ],
    },
    {
      type: "loop",
      id: "f",
      each: "items",
      as: "forloop",
      children: [{ type: "text", id: "ft", text: "x" }],
    },
  ]);
  const check = checkDocumentLogic(d);
  const where = check.problems.map((p) => `${p.blockId}:${p.field}`);
  assert.ok(where.includes("a:text"), where.join());
  assert.match(check.problems.find((p) => p.blockId === "a")!.error.message, /upcase/);
  assert.ok(where.includes("b:branches[0].if"), where.join());
  assert.ok(where.includes("c:href"), where.join());
  assert.ok(where.includes("deep:text"), where.join());
  assert.ok(where.includes("f:as"), where.join());
});

test("checkDocumentLogic: a loop split across formatting gets a message that says so", () => {
  // An {% if %} may split (styled-tags.test.ts); a loop's items can't.
  const d = doc([
    {
      type: "text",
      id: "t",
      text: "{% for t in tags %}Tag {{ t }}{% endfor %}",
      content: [
        { text: "{% for t in tags %}Tag " },
        { text: "{{ t }}", marks: { bold: true } },
        { text: "{% endfor %}" },
      ],
    },
  ]);
  const check = checkDocumentLogic(d);
  assert.equal(check.problems.length, 1);
  assert.match(check.problems[0].error.message, /in one formatting, or use a Loop block/);
});

test("v2: the preview text and subject go through the same session", () => {
  const d = doc([{ type: "text", id: "t", text: "Body" }], {
    previewText: "{{ order.items.size }} items for {{ customer.first_name }}",
  });
  const msg = renderDocumentMessage({
    doc: d,
    subject: "{{ customer.first_name | upcase }}\nBcc: x@y.z",
    data: order,
  });
  assert.equal(msg.subject, "ADA Bcc: x@y.z");
  assert.match(msg.html!, /2 items for Ada/);
});

test("TSX round-trip: <Loop> and <Condition> survive code mode; the marker stays off the TSX", async () => {
  const { printTsx, parseTsxDocument } = await import("./codec");
  const d = doc([
    {
      type: "loop",
      id: "l",
      each: 'order.items | where: "in_stock", true',
      as: "line",
      max: 3,
      children: [
        {
          type: "text",
          id: "a",
          text: "{{ line.title }} {% if line.qty > 1 %}×{{ line.qty }}{% endif %}",
        },
      ],
    },
    {
      type: "condition",
      id: "c1",
      branches: [
        {
          if: 'order.total > 50 and order.status == "paid"',
          children: [{ type: "text", id: "b", text: "x" }],
        },
      ],
    },
    {
      type: "condition",
      id: "c2",
      branches: [
        { if: "vip", children: [{ type: "text", id: "v", text: "VIP" }] },
        { if: "not member", children: [] },
        { children: [{ type: "text", id: "o", text: "Others" }] },
      ],
    },
  ]);
  const tsx = printTsx(d, { document: true });
  // The template-logic marker is internal (ADR-0245): never printed.
  assert.doesNotMatch(tsx, /language=/);
  assert.match(
    tsx,
    /<Loop each='order\.items \| where: "in_stock", true' as="line" max=\{3\} id="l">/,
  );
  assert.match(tsx, /<Condition if='order\.total > 50 and order\.status == "paid"' id="c1">/);
  assert.match(tsx, /<Branch if="vip">/);
  assert.match(tsx, /<Branch>/);
  // Parsed back onto the template's own document, it keeps the marker.
  const back = parseTsxDocument(tsx, d).doc;
  assert.equal(back.language, "v2");
  // A `language` attribute an older copy still carries is ignored, silently.
  for (const value of ["v1", "v2"]) {
    const old = parseTsxDocument(`<Email language="${value}"><Text>Hi</Text></Email>`);
    assert.equal(old.doc.language, undefined);
    assert.deepEqual(old.warnings, []);
    const onto = parseTsxDocument(`<Email language="${value}"><Text>Hi</Text></Email>`, d);
    assert.equal(onto.doc.language, "v2");
  }
  // Code mode prints a logic block's id (the inspector and the API address
  // it) but not a leaf's, so leaves come back with fresh ids.
  const leafIdsOff = (v: unknown): unknown =>
    JSON.parse(
      JSON.stringify(v, function (this: Record<string, unknown>, key, value) {
        return key === "id" && this.type !== "loop" && this.type !== "condition"
          ? undefined
          : value;
      }),
    );
  assert.deepEqual(leafIdsOff(back.blocks), leafIdsOff(d.blocks));
  assert.equal((back.blocks[1] as { id: string }).id, "c1");
  // The short form for one branch, written by hand.
  const short = parseTsxDocument(
    '<Condition if="order.discount_code != blank"><Text>Saved</Text></Condition>',
  ).doc.blocks[0] as { type: string; branches: { if?: string; children: unknown[] }[] };
  assert.equal(short.type, "condition");
  assert.equal(short.branches[0].if, "order.discount_code != blank");
  assert.equal(short.branches[0].children.length, 1);
});

test("TSX: a logic block holds what its parent may, with the parent's message", async () => {
  const { parseTsxDocument } = await import("./codec");
  assert.throws(
    () =>
      parseTsxDocument(
        '<Row><Column><Loop each="x"><Section><Text>a</Text></Section></Loop></Column></Row>',
      ),
    /can't go inside a <Column>/,
  );
  assert.throws(() => parseTsxDocument("<Loop><Text>a</Text></Loop>"), /needs each=/);
  assert.throws(
    () => parseTsxDocument('<Branch if="x"><Text>a</Text></Branch>'),
    /only valid inside a <Condition>/,
  );
});

// The publish screens read a v2 template as written (template.server.ts): a
// link behind a condition the screen's empty data would fail, or inside a loop
// over a list it doesn't have, must still be in the HTML they read.
test("documentAsWritten shows every branch, once, with its tags as written", () => {
  const d = doc([
    {
      type: "loop",
      id: "l",
      each: "order.items",
      children: [
        {
          type: "button",
          id: "b",
          text: "Track it",
          href: "https://hidden.example/{{ item.id }}",
        },
      ],
    },
    {
      type: "condition",
      id: "c",
      branches: [
        {
          if: "vip",
          children: [
            { type: "text", id: "t", text: "{% if vip %}Claim at https://vip.example{% endif %}" },
          ],
        },
        { children: [{ type: "text", id: "o", text: "Join at https://join.example" }] },
      ],
    },
  ]);
  const withData = renderToHtml(d);
  assert.doesNotMatch(withData, /hidden\.example/);
  const asWritten = renderToHtml(documentAsWritten(d));
  assert.match(asWritten, /https:\/\/hidden\.example\/\{\{ item\.id \}\}/);
  assert.match(asWritten, /\{% if vip %\}Claim at https:\/\/vip\.example\{% endif %\}/);
  assert.match(asWritten, /join\.example/);
  assert.equal(asWritten.match(/Track it/g)?.length, 1);
  // A v1 document is the same object.
  const v1 = doc([], { language: undefined });
  assert.equal(documentAsWritten(v1), v1);
});

// Design → Code on a v2 template keeps its tags (they still run: the language
// stays), and a Loop or Condition block becomes the tags it stands for.
test("converting a v2 design to Code keeps its tags and its logic blocks as tags", () => {
  const d = doc([
    {
      type: "text",
      id: "t",
      text: "Hi {{ customer.first_name | default: 'there' }} & {% if order.total > 5 %}big{% endif %}",
    },
    {
      type: "loop",
      id: "l",
      each: "order.items",
      children: [{ type: "text", id: "r", text: "{{ item.title }}" }],
    },
    {
      type: "condition",
      id: "c",
      branches: [
        { if: "order.discount_code", children: [{ type: "text", id: "d", text: "Saved" }] },
        { children: [{ type: "text", id: "n", text: "Full price" }] },
      ],
    },
  ]);
  const { doc: code, warnings } = convertTemplateDocument(d, "code");
  assert.equal(code.language, "v2");
  const html = (code.blocks[0] as { html: string }).html;
  assert.match(html, /\{\{ customer\.first_name \| default: 'there' \}\}/);
  // The converted body parses: what the renderer escaped inside tags is back.
  assert.deepEqual(checkDocumentLogic(code).problems, []);
  assert.match(
    html,
    /\{% for item in order\.items limit: 20 %\}[\s\S]*\{\{ item\.title \}\}[\s\S]*\{% endfor %\}/,
  );
  assert.match(
    html,
    /\{% if order\.discount_code %\}[\s\S]*Saved[\s\S]*\{% else %\}[\s\S]*Full price[\s\S]*\{% endif %\}/,
  );
  assert.equal(warnings.length, 1);
  // And it renders as the design did.
  const fromCode = renderDocumentMessage({ doc: code, data: order, text: {} });
  const fromDesign = renderDocumentMessage({ doc: d, data: order, text: {} });
  assert.equal(fromCode.outcome, "rendered", JSON.stringify(fromCode.error));
  assert.match(fromCode.html!, /Linen shirt[\s\S]*Canvas tote/);
  assert.match(fromCode.html!, /Full price/);
  assert.doesNotMatch(fromCode.html!, /Saved/);
  assert.match(fromDesign.html!, /Full price/);
});

// A Code template's tags survive the sanitizer on save: it writes `>` and
// quotes inside {% %} as entities, and the renderer and the check read them
// back as typed (decodeTagEntities).
test("v2 tags in an Html block still run after the sanitizer escapes them", () => {
  const typed = doc([
    {
      type: "html",
      id: "h",
      html: `<p>{% if order.total > 100 %}Free shipping{% else %}Shipping: {{ 5 | money }}{% endif %} for {{ customer.first_name | default: 'you' }}</p><a href="https://shop.test/o/{{ order.number }}?a=1&b=2">View</a>`,
    },
  ]);
  const stored = parseDocument(sanitizeDesignHtml(typed).design);
  const html = (stored.blocks[0] as { html: string }).html;
  assert.match(html, /&gt; 100/);
  assert.deepEqual(checkDocumentLogic(stored).problems, []);
  const out = renderDocumentMessage({
    doc: stored,
    subject: "Order",
    data: order,
    now: NOW,
  } as never);
  assert.equal(out.outcome, "rendered");
  assert.match(out.html ?? "", /Free shipping for Ada/);
  assert.match(out.html ?? "", /href="https:\/\/shop\.test\/o\/1042\?a=1&amp;b=2"/);
});

// The canvas (TipTap) round trip keeps a v2 template v2: the language and the
// sample data live on the document, and every Loop and Condition block comes
// back where it was, with its children. Before this, an edit on the canvas
// saved the template back as v1.
test("a canvas edit keeps the language, the sample data and each logic block", () => {
  const d = doc(
    [
      {
        type: "loop",
        id: "l",
        each: "order.items",
        as: "line",
        max: 5,
        children: [{ type: "text", id: "t", text: "{{ line.title }}" }],
      },
      {
        type: "condition",
        id: "c",
        branches: [
          { if: "customer.vip", children: [{ type: "heading", id: "h", level: 2, text: "VIP" }] },
          { if: "customer.member", children: [] },
          { children: [{ type: "text", id: "o", text: "Join" }] },
        ],
      },
      {
        type: "section",
        id: "s",
        children: [
          {
            type: "loop",
            id: "ls",
            each: "order.items",
            children: [
              {
                type: "condition",
                id: "cs",
                branches: [
                  {
                    if: "item.in_stock",
                    children: [{ type: "text", id: "st", text: "{{ item.title }}" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        type: "row",
        id: "r",
        columns: [
          {
            type: "column",
            id: "c1",
            width: 100,
            children: [
              {
                type: "condition",
                id: "ci",
                branches: [
                  {
                    if: "item.image",
                    children: [{ type: "image", id: "i", src: "https://x.test/a.png", alt: "" }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    { sampleData: { order: { items: [] } } },
  );
  const back = tiptapToDoc(docToTiptap(d), d);
  assert.equal(back.language, "v2");
  assert.deepEqual(back.sampleData, { order: { items: [] } });
  assert.deepEqual(back.blocks, d.blocks);
});

test("React: <Loop>, <Condition> and <Branch> build the same blocks as code mode", async () => {
  const { createElement: h } = await import("react");
  const { fromJsx, Loop, Condition, Branch, Text, Section, Row, Column, JsxRenderError } =
    await import("./react");
  const { parseTsxDocument } = await import("./codec");
  const d = fromJsx([
    h(Loop, { key: 1, each: "order.items", as: "line", max: 3 }, h(Text, null, "{{ line.title }}")),
    h(
      Condition,
      { key: 2 },
      h(Branch, { if: "order.total > 100" }, h(Text, null, "Free shipping")),
      h(Branch, null, h(Text, null, "Add more for free shipping")),
    ),
    h(Condition, { key: 3, if: "customer.vip" }, h(Text, null, "VIP")),
    h(
      Section,
      { key: 4 },
      h(Condition, { if: "a" }, h(Section, null, h(Text, null, "nested section ok"))),
    ),
    h(Row, { key: 5 }, h(Column, null, h(Loop, { each: "xs" }, h(Text, null, "{{ item }}")))),
  ]);
  const tsx = parseTsxDocument(
    [
      '<Loop each="order.items" as="line" max={3}><Text>{{ line.title }}</Text></Loop>',
      '<Condition><Branch if="order.total > 100"><Text>Free shipping</Text></Branch><Branch><Text>Add more for free shipping</Text></Branch></Condition>',
      '<Condition if="customer.vip"><Text>VIP</Text></Condition>',
      '<Section><Condition if="a"><Section><Text>nested section ok</Text></Section></Condition></Section>',
      '<Row><Column><Loop each="xs"><Text>{{ item }}</Text></Loop></Column></Row>',
    ].join("\n"),
  ).doc;
  const shape = (v: unknown) =>
    JSON.parse(JSON.stringify(v, (k, value) => (k === "id" ? undefined : value)));
  assert.deepEqual(shape(d.blocks), shape(tsx.blocks));
  // What a column can't hold is refused inside a logic block too.
  assert.throws(
    () => fromJsx(h(Row, null, h(Column, null, h(Condition, { if: "a" }, h(Section, null))))),
    JsxRenderError,
  );
  assert.throws(() => fromJsx(h(Branch, { if: "a" })), /inside a <Condition>/);
  assert.throws(() => fromJsx(h(Loop, { each: "" })), /needs each=/);
  assert.throws(
    () =>
      fromJsx(
        h(
          Condition,
          null,
          h(Branch, null, h(Text, null, "a")),
          h(Branch, { if: "b" }, h(Text, null, "b")),
        ),
      ),
    /last branch/,
  );
});

test("ops: find, update, remove and move reach blocks inside a Condition or a Loop", async () => {
  const { findBlock, updateBlock, removeBlock, moveNode } = await import("./ops");
  const d = doc([
    {
      type: "condition",
      id: "c",
      branches: [
        { if: "a", children: [{ type: "text", id: "t1", text: "one" }] },
        {
          children: [
            {
              type: "loop",
              id: "l",
              each: "xs",
              children: [{ type: "text", id: "t2", text: "two" }],
            },
          ],
        },
      ],
    },
    { type: "section", id: "s", children: [] },
    { type: "row", id: "r", columns: [{ type: "column", id: "col", children: [] }] },
  ]);
  assert.equal(findBlock(d, "t2")?.type, "text");
  const updated = updateBlock(d, "t2", { text: "TWO" });
  assert.equal((findBlock(updated, "t2") as { text: string }).text, "TWO");
  assert.equal(findBlock(removeBlock(d, "t1"), "t1"), null);
  assert.ok(findBlock(removeBlock(d, "t1"), "c"), "removing a child keeps the condition");
  // A Condition moves into a section and into a column (it holds only leaves).
  const intoSection = moveNode(d, "c", { containerId: "s", index: 0 });
  assert.equal(
    (findBlock(intoSection, "s") as { children: { id: string }[] }).children[0]!.id,
    "c",
  );
  const intoColumn = moveNode(d, "c", { containerId: "col", index: 0 });
  assert.equal(
    (findBlock(intoColumn, "col") as { children: { id: string }[] }).children[0]!.id,
    "c",
  );
  // One holding a section can't go into a column.
  const withSection = doc([
    {
      type: "condition",
      id: "c",
      branches: [{ children: [{ type: "section", id: "s2", children: [] }] }],
    },
    { type: "row", id: "r", columns: [{ type: "column", id: "col", children: [] }] },
  ]);
  assert.equal(moveNode(withSection, "c", { containerId: "col", index: 0 }), withSection);
});

test("sanitize cleans HTML inside a Condition's branches and a Loop's children", () => {
  const d = doc([
    {
      type: "condition",
      id: "c",
      branches: [
        {
          if: "a",
          children: [
            { type: "html", id: "h1", html: '<p onclick="x()">a</p><script>bad()</script>' },
          ],
        },
        {
          children: [
            {
              type: "loop",
              id: "l",
              each: "xs",
              children: [{ type: "html", id: "h2", html: "<iframe src=x></iframe><p>b</p>" }],
            },
          ],
        },
      ],
    },
  ]);
  const { design, changed } = sanitizeDesignHtml(d);
  assert.ok(changed);
  const json = JSON.stringify(design);
  assert.ok(
    !json.includes("<script") && !json.includes("onclick") && !json.includes("<iframe"),
    json,
  );
  assert.ok(json.includes("<p>b</p>"));
});

test("code mode reads a > inside a quoted condition, and prints conditions as written", async () => {
  const { parseTsxDocument, printTsx } = await import("./codec");
  const parsed = parseTsxDocument(
    '<Condition if="order.total > 100 and order.total <= 500"><Text>Mid</Text></Condition>\n<Text>after</Text>',
  ).doc;
  assert.equal(parsed.blocks.length, 2);
  const cond = parsed.blocks[0] as unknown as { branches: { if?: string }[] };
  assert.equal(cond.branches[0]!.if, "order.total > 100 and order.total <= 500");
  const printed = printTsx({ ...parsed, language: "v2" });
  assert.match(printed, /<Condition if="order\.total > 100 and order\.total <= 500"/);
  // Ordinary attributes and text still escape, and an unclosed quote falls back.
  const html = parseTsxDocument('<Html>{"<p title=\\"5 > 3\\">x</p>"}</Html>').doc;
  assert.equal(html.blocks.length, 1);
  assert.doesNotThrow(() => parseTsxDocument("<Text>it's < 5 and > 3</Text>"));
});

test("previewLogic: which branch shows and how many items repeat, for the canvas", async () => {
  const { previewLogic } = await import("./logic-preview");
  const d = doc([
    {
      type: "loop",
      id: "l",
      each: "order.items",
      max: 2,
      children: [
        {
          type: "condition",
          id: "stock",
          branches: [
            {
              if: "item.in_stock == false",
              children: [{ type: "text", id: "t", text: "Back soon" }],
            },
          ],
        },
      ],
    },
    {
      type: "condition",
      id: "tier",
      branches: [
        { if: "customer.tier == 'gold'", children: [] },
        { if: "customer.tier == 'silver'", children: [] },
        { children: [] },
      ],
    },
    { type: "condition", id: "bad", branches: [{ if: "order.total >", children: [] }] },
    {
      type: "section",
      id: "s",
      children: [{ type: "loop", id: "empty", each: "nothing", children: [] }],
    },
  ]);
  const p = previewLogic(d, {
    order: { items: [{ in_stock: false }, { in_stock: true }, { in_stock: true }] },
    customer: { tier: "silver" },
  });
  assert.equal(p.loops.l, 2, "max applies");
  assert.equal(p.conditions.stock, 0, "read with the first item");
  assert.equal(p.conditions.tier, 1);
  assert.equal(p.conditions.bad, "error");
  assert.equal(p.loops.empty, 0);
  assert.deepEqual(previewLogic({ ...d, language: undefined }, {}), { conditions: {}, loops: {} });
  // Nothing matches and there's no Otherwise: -1.
  const none = previewLogic(
    doc([{ type: "condition", id: "c", branches: [{ if: "x", children: [] }] }]),
    {},
  );
  assert.equal(none.conditions.c, -1);
});

test("documentReadsVariable: a declaration read in a condition, behind default or under contact. stays", () => {
  const d = doc(
    [
      {
        type: "text",
        id: "t",
        text: "{% if tier == 'gold' %}Gold{% endif %} {{ contact.plan | default: 'free' }}",
      },
    ],
    {
      variables: [
        { name: "tier", source: "contact", contactField: "plan_name" },
        { name: "contact.plan", source: "input" },
        { name: "gone", source: "input" },
      ],
    },
  );
  const reads = documentReadsVariable(d, ["{{ subj | default: 'x' }}"]);
  assert.equal(reads("tier"), true);
  assert.equal(reads("contact.plan"), true);
  assert.equal(reads("subj"), true, "read in the subject");
  assert.equal(reads("gone"), false);
});
