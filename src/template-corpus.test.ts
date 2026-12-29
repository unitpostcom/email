import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseTsxDocument, printTsx } from "./codec";
import { checkDocumentLogic } from "./document-logic";
import { CORPUS_RENDER, V1_CORPUS, type CorpusInputs } from "./fixtures/template-corpus";
import { parseDocument, type EmailDocument } from "./schema";
import { parseSimpleText, simpleDocumentText } from "./simple-text";
import { withMarkBeforeGuard } from "./fixtures/mark-before-guard";
import { renderTemplateForSend } from "./template-send";
import { hasLogicBlocks, hasNewLogic, readV1Content, upgradeToLogic } from "./upgrade";

// A corpus of real-shaped templates through the send renderer
// (DYNAMIC_TEMPLATES.md §8):
//
// A. Templates written before template logic (fixtures/template-corpus.ts):
//    each sends byte for byte what `dev` sent before M1, sends the same again
//    after the upgrade to v2, and holds nothing read as logic.
// B. Templates with logic, one per use case, built the way each editor stores
//    them (Design tsx, Simple text, Code HTML): what each renders, per spec.

const HERE = dirname(fileURLToPath(import.meta.url));
const DEV = JSON.parse(readFileSync(join(HERE, "fixtures", "template-corpus-v1-dev.json"), "utf8"))
  .cases as Record<string, Record<string, unknown>>;

const hash = (s: string | undefined) =>
  s === undefined ? null : createHash("sha256").update(s).digest("hex").slice(0, 24);

function send(
  doc: EmailDocument,
  subject: string,
  d: CorpusInputs,
  opts: { preview?: boolean; fromName?: string } = {},
) {
  return renderTemplateForSend({
    doc,
    subject,
    fromName: opts.fromName,
    provided: d.provided,
    contact: d.contact,
    defaults: d.defaults,
    html: CORPUS_RENDER.html,
    text: CORPUS_RENDER.text,
    preview: opts.preview,
  });
}

// ---- A. Templates written before template logic ------------------------------

// Changed on purpose since the golden was taken: an email with its own
// unsubscribe link no longer gets our footer under it (ADR-0269, owner
// 2026-12-22). Every other template still sends the same bytes.
const ONE_FOOTER = "marketing email linking unsubscribe in the body #0";

test("A1. every stored v1 template sends exactly what dev sent before M1", () => {
  let compared = 0;
  for (const c of V1_CORPUS) {
    c.data.forEach((d, i) => {
      if (!d.devData) return;
      const key = `${c.name} #${i}`;
      const expected = DEV[key];
      assert.ok(expected, `${key}: no dev render pinned (rerun the dev golden script)`);
      const r = send(c.doc, c.subject, d, { fromName: c.fromName });
      assert.equal(r.language, "v1", key);
      if (key === ONE_FOOTER) {
        const url = String(d.provided!.unsubscribe_url).replaceAll("&", "&amp;");
        assert.equal(r.outcome, "rendered", key);
        assert.equal(r.html!.split(`href="${url}"`).length - 1, 1, r.html);
        assert.equal(hash(r.subject), expected.subject, key);
        compared++;
        return;
      }
      if (r.outcome !== "rendered") {
        assert.deepEqual({ outcome: r.outcome, missing: [...r.missing].sort() }, expected, key);
      } else {
        assert.deepEqual(
          {
            outcome: r.outcome,
            html: hash(withMarkBeforeGuard(r.html ?? "")),
            text: hash(r.text),
            subject: hash(r.subject),
            fromName: c.fromName === undefined ? null : hash(r.fromName),
            missing: [],
          },
          expected,
          key,
        );
      }
      compared++;
    });
  }
  assert.equal(compared, Object.keys(DEV).length);
  assert.ok(compared >= 24, `compared ${compared}`);
});

// "items[0].title" (v2's display) and "items.0.title" (v1's name) are one path.
const samePath = (p: string) => p.replace(/\[(\d+)\]/g, ".$1").replace(/\["([^"]+)"\]/g, ".$1");

test("A2. after the upgrade to v2, each sends the same, with every data set, sent and previewed", () => {
  for (const c of V1_CORPUS) {
    const up = upgradeToLogic({ doc: c.doc, subject: c.subject });
    assert.deepEqual(up.problems, [], `${c.name}: problems`);
    assert.equal(up.doc.language, "v2", c.name);
    const upSubject = up.subject ?? c.subject;
    // The From name isn't part of the document: logic reads it as written, so
    // it is compared only where it holds no tag a v1 template printed as text.
    c.data.forEach((d, i) => {
      for (const preview of [false, true]) {
        const before = send(c.doc, c.subject, d, { preview, fromName: c.fromName });
        const after = send(up.doc, upSubject, d, { preview, fromName: c.fromName });
        const label = `${c.name} #${i} (preview: ${preview})`;
        assert.equal(after.outcome, before.outcome, label);
        assert.deepEqual(
          [...new Set(after.missing.map(samePath))].sort(),
          [...new Set(before.missing.map(samePath))].sort(),
          label,
        );
        if (before.outcome !== "rendered") continue;
        assert.equal(after.html, before.html, `${label}: html`);
        assert.equal(after.text, before.text, `${label}: text`);
        // A line break a value puts in a subject is a space with logic on.
        assert.equal(after.subject, before.subject?.replace(/[\r\n]+/g, " "), `${label}: subject`);
        assert.equal(after.fromName, before.fromName, `${label}: from name`);
      }
    });
  }
});

test("A3. nothing in them is read as logic, and upgrading twice changes nothing", () => {
  for (const c of V1_CORPUS) {
    const previous = readV1Content(c.doc, c.subject);
    assert.equal(hasNewLogic(c.doc, c.subject, previous), false, c.name);
    const once = upgradeToLogic({ doc: c.doc, subject: c.subject });
    // The editor upgrades, then the server upgrades what it saved against the
    // stored v1 template: the second pass must change nothing.
    const twice = upgradeToLogic({
      doc: once.doc,
      subject: once.subject ?? c.subject,
      previous: { doc: c.doc, subject: c.subject },
    });
    assert.deepEqual(twice.doc, once.doc, c.name);
    assert.equal(twice.subject ?? c.subject, once.subject ?? c.subject, c.name);
    // An upgraded template is publishable: its logic parses.
    assert.equal(checkDocumentLogic(once.doc).ok, true, c.name);
  }
});

// ---- B. Templates with logic ----------------------------------------------------

type Run = {
  label: string;
  data: CorpusInputs;
  preview?: boolean;
  outcome?: "rendered" | "missing_data" | "skipped";
  text?: string[];
  notText?: string[];
  html?: string[];
  notHtml?: string[];
  subject?: string;
  missing?: string[];
  skipReason?: string;
};

type DynamicCase = { name: string; doc: EmailDocument; subject: string; runs: Run[] };

// The TSX carries no marker (ADR-0245): a template-logic document is marked
// on the document itself, as every save does.
function v2Tsx(body: string, attrs = ""): EmailDocument {
  const { doc } = parseTsxDocument(`<Email${attrs}>${body}</Email>`);
  return { ...doc, language: "v2" };
}

function v2Simple(text: string): EmailDocument {
  const { doc } = parseSimpleText(text, { logic: true });
  return { ...doc, language: "v2" };
}

function v2Code(html: string): EmailDocument {
  return parseDocument({
    version: 1,
    category: "transactional",
    previewText: "",
    theme: {},
    variables: [],
    language: "v2",
    blocks: [{ type: "html", id: "code", html }],
  });
}

const order = (over: Record<string, unknown> = {}) => ({
  number: "1042",
  currency: "USD",
  total: 117,
  discount_code: null,
  items: [
    { title: "Linen shirt", quantity: 2, price: 43.5 },
    { title: "Canvas tote", quantity: 1, price: 30 },
  ],
  ...over,
});

const DYNAMIC: DynamicCase[] = [
  {
    name: "B1. order confirmation: a Loop of line items, money and times",
    doc: v2Tsx(`<Section padding-x={24} padding-y={24}>
<Heading level={1}>Thanks for your order, {{ customer.first_name | default: "there" }}!</Heading>
<Text>Order #{{ order.number }}</Text>
</Section>
<Loop each="order.items" as="item"><Section padding-x={24} padding-y={8}><Text>{{ item.quantity }} × {{ item.title }}: {{ item.price | times: item.quantity | money: order.currency }}</Text></Section></Loop>
<Section padding-x={24} padding-y={16}><Text><strong>Total: {{ order.total | money: order.currency }}</strong></Text></Section>`),
    subject: "Order #{{ order.number }} confirmed",
    runs: [
      {
        label: "two lines",
        data: { provided: { customer: { first_name: "Ada" }, order: order() } },
        text: [
          "Thanks for your order, Ada!",
          "Order #1042",
          "2 × Linen shirt: $87.00",
          "1 × Canvas tote: $30.00",
          "Total: $117.00",
        ],
        subject: "Order #1042 confirmed",
      },
      {
        label: "no first name falls back",
        data: { provided: { customer: {}, order: order() } },
        text: ["Thanks for your order, there!"],
      },
    ],
  },
  {
    name: "B2. discount line: a Condition shows it only when there's a code",
    doc: v2Tsx(`<Section padding-x={24} padding-y={16}><Text>Order #{{ order.number }}</Text></Section>
<Condition if="order.discount_code != blank"><Section padding-x={24} padding-y={8}><Text>Code {{ order.discount_code | upcase }} saved you {{ order.discount | money }}.</Text></Section></Condition>`),
    subject: "Your order",
    runs: [
      {
        label: "with a code",
        data: { provided: { order: order({ discount_code: "welcome10", discount: 5 }) } },
        text: ["Code WELCOME10 saved you $5.00."],
      },
      {
        label: "without one (its fields aren't required)",
        data: { provided: { order: order() } },
        notText: ["saved you"],
        outcome: "rendered",
      },
    ],
  },
  {
    name: "B3. threshold chain: Branches top down, the first that holds wins",
    doc: v2Tsx(
      `<Condition><Branch if="order.total >= 1000"><Section><Text>Gold perks unlocked</Text></Section></Branch><Branch if="order.total >= 500"><Section><Text>Silver perks unlocked</Text></Section></Branch><Branch><Section><Text>Thanks for shopping</Text></Section></Branch></Condition>`,
    ),
    subject: "Perks",
    runs: [
      {
        label: "1500",
        data: { provided: { order: { total: 1500 } } },
        text: ["Gold perks unlocked"],
        notText: ["Silver", "Thanks for shopping"],
      },
      {
        label: "700",
        data: { provided: { order: { total: 700 } } },
        text: ["Silver perks unlocked"],
        notText: ["Gold", "Thanks for shopping"],
      },
      {
        label: "100",
        data: { provided: { order: { total: 100 } } },
        text: ["Thanks for shopping"],
        notText: ["Gold", "Silver"],
      },
    ],
  },
  {
    name: "B4. for … else: an empty list shows the else",
    doc: v2Tsx(
      `<Section><Text>In your cart: {% for item in cart.items %}{{ item.title }}{% unless forloop.last %}, {% endunless %}{% else %}nothing yet.{% endfor %}</Text></Section>`,
    ),
    subject: "Your cart",
    runs: [
      {
        label: "two items",
        data: { provided: { cart: { items: [{ title: "Mug" }, { title: "Cap" }] } } },
        text: ["In your cart: Mug, Cap"],
      },
      {
        label: "empty",
        data: { provided: { cart: { items: [] } } },
        text: ["In your cart: nothing yet."],
      },
    ],
  },
  {
    name: "B5. shipping update: tags in a button link and in image sources inside a Loop",
    doc: v2Tsx(`<Section padding-x={24} padding-y={16}><Text>Your order is on its way.</Text><Button href="{{ shipment.tracking_url }}">Track package</Button></Section>
<Loop each="shipment.items" as="item"><Section padding-x={24} padding-y={8}><Image src="{{ item.image_url }}" alt="{{ item.title }}" /><Text>{{ item.title }}</Text></Section></Loop>`),
    subject: "Shipped",
    runs: [
      {
        label: "two items",
        data: {
          provided: {
            shipment: {
              tracking_url: "https://track.test/1Z999?ref=email&id=7",
              items: [
                { title: "Mug", image_url: "https://cdn.test/mug.png" },
                { title: "Cap", image_url: "https://cdn.test/cap.png" },
              ],
            },
          },
        },
        html: [
          'href="https://track.test/1Z999?ref=email&amp;id=7"',
          'src="https://cdn.test/mug.png"',
          'src="https://cdn.test/cap.png"',
          'alt="Mug"',
        ],
        text: ["Track package", "Mug", "Cap"],
      },
    ],
  },
  {
    name: "B6. nested loops: shipments, then their items",
    doc: v2Tsx(
      `<Section><Text>{% for s in shipments %}Box {{ forloop.index }}: {% for i in s.items %}{{ i.title }}{% unless forloop.last %} + {% endunless %}{% endfor %}. {% endfor %}</Text></Section>`,
    ),
    subject: "Boxes",
    runs: [
      {
        label: "two boxes",
        data: {
          provided: {
            shipments: [
              { items: [{ title: "Mug" }, { title: "Cap" }] },
              { items: [{ title: "Tee" }] },
            ],
          },
        },
        text: ["Box 1: Mug + Cap. Box 2: Tee."],
      },
    ],
  },
  {
    name: "B7. forloop first/last/index/length, limit and offset",
    doc: v2Tsx(
      `<Section><Text>{% for t in tags %}{% if forloop.first %}[{% endif %}{{ forloop.index }}/{{ forloop.length }} {{ t }}{% if forloop.last %}]{% else %}, {% endif %}{% endfor %}</Text><Text>Picked: {% for t in tags limit: 2 offset: 1 %}{{ t }} {% endfor %}</Text></Section>`,
    ),
    subject: "Tags",
    runs: [
      {
        label: "three tags",
        data: { provided: { tags: ["a", "b", "c"] } },
        text: ["[1/3 a, 2/3 b, 3/3 c]", "Picked: b c"],
      },
    ],
  },
  {
    name: "B8. filters: text, numbers, money, dates, lists",
    doc: v2Tsx(
      `<Section><Text>{{ name | capitalize }} | {{ code | upcase }} | {{ title | truncate: 12 }} | {{ nickname | default: "friend" }} | {{ placed_at | date: "%b %-d, %Y" }} | {{ count }} {{ count | pluralize: "item", "items" }} | {{ tags | size }} | {{ tags | join: " / " }} | {{ items | sum: "quantity" }} | {{ amount | money_from_cents: "USD" }} | {{ items | map: "title" | join }} | {{ rating | round: 1 }}</Text></Section>`,
    ),
    subject: "Filters",
    runs: [
      {
        label: "all filters",
        data: {
          provided: {
            name: "ada",
            code: "save10",
            title: "Merino wool sweater",
            placed_at: "2026-12-08T10:00:00Z",
            count: 3,
            tags: ["a", "b", "c"],
            items: [
              { title: "Mug", quantity: 2 },
              { title: "Cap", quantity: 1 },
            ],
            amount: 1990,
            rating: 4.36,
          },
        },
        text: [
          "Ada | SAVE10 | Merino wool… | friend | Dec 8, 2026 | 3 items | 3 | a / b / c | 3 | $19.90 | Mug, Cap | 4.4",
        ],
      },
    ],
  },
  {
    name: "B9. case/when and unless",
    doc: v2Tsx(
      `<Section><Text>{% case shipment.status %}{% when "shipped" %}On its way.{% when "delivered", "picked_up" %}Delivered.{% else %}Being prepared.{% endcase %}{% unless customer.has_account %} Create an account to track orders.{% endunless %}</Text></Section>`,
    ),
    subject: "Status",
    runs: [
      {
        label: "shipped, has an account",
        data: { provided: { shipment: { status: "shipped" }, customer: { has_account: true } } },
        text: ["On its way."],
        notText: ["Create an account"],
      },
      {
        label: "picked up",
        data: { provided: { shipment: { status: "picked_up" }, customer: { has_account: true } } },
        text: ["Delivered."],
      },
      {
        label: "packing, no account",
        data: { provided: { shipment: { status: "packing" }, customer: { has_account: false } } },
        text: ["Being prepared. Create an account to track orders."],
      },
    ],
  },
  {
    name: "B10. contains, and, or, not",
    doc: v2Tsx(
      `<Section><Text>{% if tags contains "vip" and order.total > 100 %}VIP thanks{% elsif tags contains "new" or first_order %}Welcome aboard{% else %}Thanks{% endif %}{% if not gift %} (no gift wrap){% endif %}</Text></Section>`,
    ),
    subject: "Hi",
    runs: [
      {
        label: "vip over 100",
        data: { provided: { tags: ["vip"], order: { total: 150 }, gift: false } },
        text: ["VIP thanks (no gift wrap)"],
      },
      {
        label: "new",
        data: { provided: { tags: ["new"], order: { total: 50 }, gift: true } },
        text: ["Welcome aboard"],
        notText: ["no gift wrap"],
      },
      {
        label: "first order flag",
        data: { provided: { tags: [], order: { total: 10 }, first_order: true, gift: true } },
        text: ["Welcome aboard"],
      },
      {
        label: "none",
        data: { provided: { tags: [], order: { total: 10 }, gift: false } },
        text: ["Thanks (no gift wrap)"],
      },
    ],
  },
  {
    name: "B11. skip: an empty cart sends nothing and records why",
    doc: v2Tsx(
      `<Section><Text>{% if cart.items == empty %}{% skip "Cart is empty" %}{% endif %}You left {{ cart.items | size }} {{ cart.items | size | pluralize: "item", "items" }} behind.</Text></Section>`,
    ),
    subject: "Your cart",
    runs: [
      {
        label: "empty",
        data: { provided: { cart: { items: [] } } },
        outcome: "skipped",
        skipReason: "Cart is empty",
      },
      {
        label: "two items",
        data: { provided: { cart: { items: [{ title: "Mug" }, { title: "Cap" }] } } },
        text: ["You left 2 items behind."],
      },
    ],
  },
  {
    name: "B12. a Loop's max caps the items, and the rest are counted",
    doc: v2Tsx(`<Loop each="products" as="p" max={3}><Section><Text>• {{ p.title }}</Text></Section></Loop>
<Section><Text>{% if products.size > 3 %}and {{ products.size | minus: 3 }} more{% endif %}</Text></Section>`),
    subject: "Picks",
    runs: [
      {
        label: "five products",
        data: {
          provided: {
            products: ["Jacket", "Boots", "Scarf", "Belt", "Beanie"].map((title) => ({ title })),
          },
        },
        text: ["• Jacket", "• Boots", "• Scarf", "and 2 more"],
        notText: ["Belt", "Beanie"],
      },
    ],
  },
  {
    name: "B13. a Loop of Rows at the top level: one table row per item",
    doc: v2Tsx(
      `<Loop each="items" as="item"><Row><Column><Text>{{ item.title }}</Text></Column><Column><Text>{{ item.price | money }}</Text></Column></Row></Loop>`,
    ),
    subject: "Items",
    runs: [
      {
        label: "two rows",
        data: {
          provided: {
            items: [
              { title: "Mug", price: 18 },
              { title: "Cap", price: 12 },
            ],
          },
        },
        text: ["Mug", "$18.00", "Cap", "$12.00"],
      },
    ],
  },
  {
    name: "B14. raw prints tags as written; comments never print",
    doc: v2Tsx(
      `<Section><Text>{% raw %}Type {{ first_name }} to personalize.{% endraw %}{% comment %}internal note{% endcomment %}{% # another note %} Done.</Text></Section>`,
    ),
    subject: "Raw",
    runs: [
      {
        label: "as written",
        data: {},
        text: ["Type {{ first_name }} to personalize. Done."],
        notText: ["internal note", "another note"],
      },
    ],
  },
  {
    name: "B15. values are escaped in HTML; | raw only in an HTML block",
    doc: v2Tsx(
      `<Section><Text>Review: {{ review.title }}</Text></Section><div class="s">{{ snippet | raw }}</div><p class="e">{{ snippet }}</p>`,
    ),
    subject: "Review: {{ review.title }}",
    runs: [
      {
        label: "markup in data",
        data: {
          provided: { review: { title: '<script>alert(1)</script> & "q"' }, snippet: "<b>Hi</b>" },
        },
        html: [
          "&lt;script&gt;alert(1)&lt;/script&gt;",
          '<div class="s"><b>Hi</b></div>',
          '<p class="e">&lt;b&gt;Hi&lt;/b&gt;</p>',
        ],
        notHtml: ["<script>"],
        subject: 'Review: <script>alert(1)</script> & "q"',
      },
    ],
  },
  {
    name: "B16. the contact's fields, with fallbacks (a campaign has only these)",
    doc: v2Tsx(
      `<Section><Text>Hi {{ first_name | default: "there" }} ({{ contact.plan | default: "Free" }}){% if contact.plan == "Pro" %}, thanks for going Pro{% endif %}.</Text></Section>`,
    ),
    subject: "Hi {{ first_name | default: 'there' }}",
    runs: [
      {
        label: "a Pro contact",
        data: { contact: { first_name: "Ana", plan: "Pro" } },
        text: ["Hi Ana (Pro), thanks for going Pro."],
        subject: "Hi Ana",
      },
      {
        label: "no fields",
        data: { contact: {} },
        text: ["Hi there (Free)."],
        subject: "Hi there",
      },
    ],
  },
  {
    name: "B17. a required path with no data refuses the send; a preview shows it as written",
    doc: v2Tsx(`<Section><Text>Order #{{ order.number }} for {{ customer.name }}</Text></Section>`),
    subject: "Order #{{ order.number }}",
    runs: [
      {
        label: "send",
        data: { provided: { customer: { name: "Ada" } } },
        outcome: "missing_data",
        missing: ["order.number"],
      },
      {
        label: "preview",
        data: { provided: { customer: { name: "Ada" } } },
        preview: true,
        outcome: "rendered",
        text: ["Order #{{ order.number }} for Ada"],
      },
    ],
  },
  {
    name: "B18. Simple editor: tags alone on a line become a Loop and a Condition",
    doc: v2Simple(
      "Hi {{ customer.first_name }},\n\nYour order:\n{% for item in order.items %}\n{{ item.quantity }} × {{ item.title }}\n{% endfor %}\n{% if order.note != blank %}\nNote: {{ order.note }}\n{% endif %}\nThanks!",
    ),
    subject: "Your order",
    runs: [
      {
        label: "with a note",
        data: {
          provided: {
            customer: { first_name: "Ada" },
            order: order({ note: "Leave at the door" }),
          },
        },
        text: [
          "Hi Ada,",
          "2 × Linen shirt",
          "1 × Canvas tote",
          "Note: Leave at the door",
          "Thanks!",
        ],
      },
      {
        label: "no note",
        data: { provided: { customer: { first_name: "Ada" }, order: order({ note: "" }) } },
        notText: ["Note:"],
        text: ["Thanks!"],
      },
    ],
  },
  {
    name: "B19. logic in the subject and the preview text",
    doc: v2Tsx(
      `<Section><Text>Order #{{ order.number }}</Text></Section>`,
      ` preview-text="{{ order.items | size }} {{ order.items | size | pluralize: 'item', 'items' }} on the way"`,
    ),
    subject:
      "{% if order.discount_code %}You saved! {% endif %}Order #{{ order.number }} confirmed",
    runs: [
      {
        label: "with a code",
        data: { provided: { order: order({ discount_code: "X" }) } },
        subject: "You saved! Order #1042 confirmed",
        html: ["2 items on the way"],
      },
      {
        label: "without",
        data: { provided: { order: order() } },
        subject: "Order #1042 confirmed",
      },
    ],
  },
  {
    name: "B20. Code editor: tags in your own HTML, values escaped",
    doc: v2Code(
      `<ul>{% for i in items %}<li>{{ i.title }}</li>{% endfor %}</ul>{% if vip %}<p class="vip">VIP</p>{% endif %}`,
    ),
    subject: "Code",
    runs: [
      {
        label: "vip",
        data: { provided: { items: [{ title: "Mug & cup" }, { title: "Cap" }], vip: true } },
        html: ["<li>Mug &amp; cup</li>", "<li>Cap</li>", '<p class="vip">VIP</p>'],
      },
      {
        label: "not vip",
        data: { provided: { items: [], vip: false } },
        notHtml: ['class="vip"', "<li>"],
      },
    ],
  },
  {
    name: "B21. abandoned cart: blank checks, where, map and join, a checkout link",
    doc: v2Tsx(
      `<Section><Text>{% if cart.items != blank %}You left {{ cart.items | size }} {{ cart.items | size | pluralize: "item", "items" }}: {{ cart.items | map: "title" | join }}. {{ cart.items | where: "in_stock", false | size }} sold out.{% endif %}</Text><Button href="{{ cart.checkout_url }}">Finish checkout</Button></Section>`,
    ),
    subject: "You left something",
    runs: [
      {
        label: "three items",
        data: {
          provided: {
            cart: {
              checkout_url: "https://shop.test/checkout/abc",
              items: [
                { title: "Mug", in_stock: true },
                { title: "Cap", in_stock: false },
                { title: "Tee", in_stock: true },
              ],
            },
          },
        },
        text: ["You left 3 items: Mug, Cap, Tee. 1 sold out."],
        html: ['href="https://shop.test/checkout/abc"'],
      },
    ],
  },
  {
    name: "B22. money and dates in a locale and a time zone",
    doc: v2Tsx(
      `<Section><Text>{{ total | money: "EUR", locale: "de-DE" }} · {{ placed_at | date: "%d.%m.%Y %H:%M", timezone: "Europe/Berlin" }}</Text></Section>`,
    ),
    subject: "Bestellung",
    runs: [
      {
        label: "de-DE, Berlin",
        data: { provided: { total: 1234.5, placed_at: "2026-12-08T23:30:00Z" } },
        text: ["1.234,50", "09.12.2026 00:30"],
      },
    ],
  },
];

for (const c of DYNAMIC) {
  test(c.name, () => {
    assert.equal(c.doc.language, "v2");
    const check = checkDocumentLogic(c.doc);
    assert.deepEqual(check.problems, [], "publishable: its logic parses");
    for (const run of c.runs) {
      const label = `${c.name} / ${run.label}`;
      const r = send(c.doc, c.subject, run.data, { preview: run.preview });
      assert.equal(r.language, "v2", label);
      assert.equal(
        r.outcome,
        run.outcome ?? "rendered",
        `${label}: ${JSON.stringify(r.error ?? r.missing)}`,
      );
      if (run.missing) assert.deepEqual([...r.missing].sort(), run.missing, label);
      if (run.skipReason) assert.equal(r.skipReason, run.skipReason, label);
      if (r.outcome !== "rendered") continue;
      // Plain text collapses whitespace runs so a line reads as one string.
      const text = (r.text ?? "").replace(/[ \t]+/g, " ");
      for (const s of run.text ?? [])
        assert.ok(text.includes(s), `${label}: text lacks ${JSON.stringify(s)}\n${text}`);
      for (const s of run.notText ?? [])
        assert.ok(!text.includes(s), `${label}: text has ${JSON.stringify(s)}`);
      for (const s of run.html ?? [])
        assert.ok(r.html?.includes(s), `${label}: html lacks ${JSON.stringify(s)}`);
      for (const s of run.notHtml ?? [])
        assert.ok(!r.html?.includes(s), `${label}: html has ${JSON.stringify(s)}`);
      if (run.subject !== undefined) assert.equal(r.subject, run.subject, label);
    }
  });
}

// What an agent or the CLI reads back (get → tsx) and sends again (update)
// is the same email: the Loop, Condition and Branch blocks survive the trip.
const withoutIds = (v: unknown): unknown =>
  JSON.parse(JSON.stringify(v, (k, x) => (k === "id" ? undefined : x)));

test("B23. every case reads back in its editor's format and parses to the same email", () => {
  for (const c of DYNAMIC) {
    if (c.doc.blocks.length === 1 && c.doc.blocks[0]?.type === "html") continue;
    if (c.name.includes("Simple editor")) {
      // A Simple template reads back as `text`, its Loop and Condition as tag lines.
      assert.ok(hasLogicBlocks(c.doc), c.name);
      const text = simpleDocumentText(c.doc);
      assert.ok(text, `${c.name}: no text read-back`);
      assert.match(text, /^\{% for item in order\.items %\}$/m, c.name);
      const back = { ...parseSimpleText(text, { logic: true }).doc, language: "v2" as const };
      assert.deepEqual(withoutIds(back.blocks), withoutIds(c.doc.blocks), c.name);
      continue;
    }
    const printed = printTsx(c.doc, { document: true, meta: true });
    // An update parses the body onto the stored template, which keeps the
    // template-logic marker (the TSX never carries it, ADR-0245).
    const again = parseTsxDocument(printed, c.doc).doc;
    assert.equal(again.language, "v2", c.name);
    assert.deepEqual(withoutIds(again.blocks), withoutIds(c.doc.blocks), c.name);
  }
});

test("A4. text a v1 template printed that holds {% endraw %} can't be kept: a problem, never a silent change", () => {
  const doc = parseTsxDocument(
    `<Email><Section><Text>Write {% raw %}{{x}}{% endraw %} to show a tag.</Text></Section></Email>`,
  ).doc;
  const up = upgradeToLogic({ doc, subject: "Hi" });
  assert.ok(up.problems.length > 0);
  assert.match(up.problems[0]!.message, /holds \{% endraw %\}/);
  // The stored v1 template still sends as it did.
  const r = send(doc, "Hi", { provided: { x: "X" } });
  assert.equal(r.language, "v1");
  assert.ok(r.text?.includes("Write {% raw %}X{% endraw %} to show a tag."), r.text);
});

test("B24. an old template that gets a Loop keeps its text as written and runs the Loop", () => {
  const old = V1_CORPUS.find((c) => c.name.startsWith("Liquid-looking"))!;
  const previous = readV1Content(old.doc, old.subject);
  const loop = parseTsxDocument(
    `<Email language="v2"><Loop each="items" as="item"><Section><Text>• {{ item.title }}</Text></Section></Loop></Email>`,
  ).doc.blocks;
  const next = { ...old.doc, blocks: [...old.doc.blocks, ...loop] };
  assert.equal(hasNewLogic(next, old.subject, previous), true);
  const up = upgradeToLogic({
    doc: next,
    subject: old.subject,
    previous: { doc: old.doc, subject: old.subject },
  });
  assert.deepEqual(up.problems, []);
  const data = { provided: { name: "ana", items: [{ title: "Mug" }, { title: "Cap" }] } };
  const before = send(old.doc, old.subject, data);
  const after = send(up.doc, up.subject ?? old.subject, data);
  assert.equal(after.outcome, "rendered");
  assert.equal(after.subject, before.subject);
  const text = after.text ?? "";
  assert.ok(text.includes("Use {% if vip %}code VIP{% endif %} at checkout."), text);
  assert.ok(text.includes("Type {{ name | upcase }} to shout, or ana to say it."), text);
  assert.ok(text.includes("• Mug") && text.includes("• Cap"), text);
});
