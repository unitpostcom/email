import assert from "node:assert/strict";
import { test } from "node:test";

import { parseDocument, type EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";

// Real store emails as designed templates: Condition and Loop blocks mixed
// with tags and filters, inside sections and columns, rendered on the send
// path (renderTemplateForSend) with the data a store sends: a Shopify webhook
// (prices as text, `name` "#1001", line_items, fulfillments, refunds) or our
// own event payloads. Each template combines several kinds of logic; each is
// read twice, with data that takes different branches. The language-level
// cases are in template-language/ecommerce-usecases.test.ts.

const NOW = new Date("2026-12-08T15:00:00Z");

let ids = 0;
const id = () => `b${++ids}`;
const text = (t: string) => ({ type: "text", id: id(), text: t });
const heading = (t: string) => ({ type: "heading", id: id(), text: t });
const button = (label: string, href: string) => ({ type: "button", id: id(), text: label, href });
const loop = (each: string, children: unknown[], extra: Record<string, unknown> = {}) => ({
  type: "loop",
  id: id(),
  each,
  children,
  ...extra,
});
const when = (...branches: [string | undefined, unknown[]][]) => ({
  type: "condition",
  id: id(),
  branches: branches.map(([cond, children]) =>
    cond === undefined ? { children } : { if: cond, children },
  ),
});
const columns = (...cols: unknown[][]) => ({
  type: "row",
  id: id(),
  columns: cols.map((children) => ({
    type: "column",
    id: id(),
    width: Math.floor(100 / cols.length),
    children,
  })),
});

function doc(
  blocks: unknown[],
  category: "transactional" | "marketing" = "transactional",
): EmailDocument {
  return parseDocument({
    version: 1,
    category,
    from: "orders@shop.test",
    previewText: "",
    theme: {},
    variables: [],
    language: "v2",
    blocks,
  });
}

function send(d: EmailDocument, subject: string, data: unknown, contact = {}) {
  return renderTemplateForSend({
    doc: d,
    subject,
    provided: data as Record<string, unknown>,
    contact,
    html: {},
    text: {},
    logic: { now: NOW },
  });
}

function sent(d: EmailDocument, subject: string, data: unknown, contact = {}) {
  const r = send(d, subject, data, contact);
  assert.equal(
    r.outcome,
    "rendered",
    JSON.stringify({ outcome: r.outcome, missing: r.missing, error: r.error }),
  );
  return { subject: r.subject!, html: r.html!, text: r.text! };
}

const has = (hay: string, ...needles: string[]) => {
  for (const n of needles) assert.ok(hay.includes(n), `expected ${JSON.stringify(n)} in:\n${hay}`);
};
const lacks = (hay: string, ...needles: string[]) => {
  for (const n of needles)
    assert.ok(!hay.includes(n), `did not expect ${JSON.stringify(n)} in:\n${hay}`);
};

// ---- data -------------------------------------------------------------------------

const shopifyOrder = (over: Record<string, unknown> = {}) => ({
  order: {
    name: "#1001",
    currency: "USD",
    order_status_url: "https://shop.test/orders/abc?key=1&x=2",
    subtotal_price: "119.00",
    total_price: "129.50",
    total_tax: "9.52",
    discount_codes: [{ code: "WELCOME10", amount: "10.00" }],
    note_attributes: [{ name: "gift_message", value: "Happy birthday <3" }],
    customer: { first_name: "Ana", orders_count: 1 },
    line_items: [
      {
        title: "Linen shirt",
        variant_title: "M / Sand",
        quantity: 2,
        price: "24.75",
        fulfillment_status: "fulfilled",
      },
      {
        title: "Canvas <tote>",
        variant_title: null,
        quantity: 1,
        price: "19.50",
        fulfillment_status: null,
      },
      {
        title: "Wool socks",
        variant_title: "One size",
        quantity: 5,
        price: "10.00",
        fulfillment_status: "fulfilled",
      },
    ],
    ...over,
  },
});

// ---- 1. order confirmation --------------------------------------------------------

const orderConfirmation = () =>
  doc([
    heading("Thanks, {{ order.customer.first_name | default: 'there' }}!"),
    text("Order {{ order.name }} is confirmed."),
    // Rows sit at the top level or in a Loop (a section holds no rows).
    loop(
      "order.line_items",
      [
        columns(
          [
            text("{{ line.quantity }} × {{ line.title }}"),
            when(["line.variant_title", [text("{{ line.variant_title }}")]]),
          ],
          [text("{{ line.price | times: line.quantity | money: order.currency }}")],
        ),
      ],
      { as: "line" },
    ),
    when([
      "order.discount_codes != blank",
      [
        loop("order.discount_codes", [text("Code {{ code.code }}: -{{ code.amount | money }}")], {
          as: "code",
        }),
      ],
    ]),
    when(
      ["order.total_price >= 100", [text("Free shipping on this order.")]],
      [
        "order.total_price >= 50",
        [text("Add {{ 100 | minus: order.total_price | money }} for free shipping.")],
      ],
      [undefined, [text("Shipping is worked out at checkout.")]],
    ),
    // A gift message from note_attributes, found with a loop + condition.
    loop("order.note_attributes", [
      when(['item.name == "gift_message"', [text("Gift note: {{ item.value }}")]]),
    ]),
    text(
      "Total: {{ order.total_price | money: order.currency }}{% if order.customer.orders_count == 1 %} · welcome aboard{% endif %}",
    ),
    button("View your order", "{{ order.order_status_url }}"),
  ]);

test("1. order confirmation: lines in columns, codes, shipping tiers, gift note, first-order line", () => {
  const out = sent(orderConfirmation(), "Order {{ order.name }} confirmed", shopifyOrder());
  assert.equal(out.subject, "Order #1001 confirmed");
  has(out.text, "Thanks, Ana!", "2 × Linen shirt", "M / Sand", "$49.50", "$19.50", "$50.00");
  has(
    out.text,
    "Code WELCOME10: -$10.00",
    "Free shipping on this order.",
    "Gift note: Happy birthday <3",
  );
  has(out.text, "Total: $129.50 · welcome aboard");
  lacks(out.text, "Add ", "worked out at checkout");
  // Customer text is escaped in the HTML; our link keeps its query.
  has(
    out.html,
    "Canvas &lt;tote&gt;",
    "Happy birthday &lt;3",
    'href="https://shop.test/orders/abc?key=1&amp;x=2"',
  );
  lacks(out.html, "<tote>");

  const small = sent(
    orderConfirmation(),
    "x",
    shopifyOrder({
      total_price: "64.00",
      discount_codes: [],
      note_attributes: [],
      customer: { first_name: null, orders_count: 4 },
    }),
  );
  has(small.text, "Thanks, there!", "Add $36.00 for free shipping.", "Total: $64.00");
  lacks(small.text, "Code ", "Gift note", "welcome aboard", "Free shipping on this order.");
});

// ---- 2. shipping update: one block per fulfillment ----------------------------------

const shippingUpdate = () =>
  doc([
    heading(
      "{% if fulfillments.size > 1 %}Your order ships in {{ fulfillments.size }} packages{% else %}Your order is on its way{% endif %}",
    ),
    loop(
      "fulfillments",
      [
        when([
          "fulfillments.size > 1",
          [text("Package {{ forloop.index }} of {{ forloop.length }}")],
        ]),
        loop("shipment.line_items", [text("· {{ item.title }} × {{ item.quantity }}")]),
        when(
          [
            "shipment.tracking_url",
            [
              button(
                "Track with {{ shipment.tracking_company | default: 'the carrier' }}",
                "{{ shipment.tracking_url }}",
              ),
            ],
          ],
          [undefined, [text("Tracking comes when the carrier scans it.")]],
        ),
      ],
      { as: "shipment" },
    ),
  ]);

test("2. shipping update: packages, their items, a tracking button or a note", () => {
  const two = sent(shippingUpdate(), "Shipped", {
    fulfillments: [
      {
        tracking_company: "UPS",
        tracking_url: "https://ups.test/1Z",
        line_items: [{ title: "Linen shirt", quantity: 2 }],
      },
      {
        tracking_url: null,
        line_items: [
          { title: "Wool socks", quantity: 5 },
          { title: "Cap", quantity: 1 },
        ],
      },
    ],
  });
  has(
    two.text,
    "Your order ships in 2 packages",
    "Package 1 of 2",
    "Package 2 of 2",
    "· Linen shirt × 2",
    "· Cap × 1",
  );
  has(two.html, "Track with UPS", 'href="https://ups.test/1Z"');
  has(two.text, "Tracking comes when the carrier scans it.");

  const one = sent(shippingUpdate(), "Shipped", {
    fulfillments: [
      {
        tracking_company: null,
        tracking_url: "https://dhl.test/9",
        line_items: [{ title: "Mug", quantity: 1 }],
      },
    ],
  });
  has(one.text, "Your order is on its way", "· Mug × 1");
  has(one.html, "Track with the carrier");
  lacks(one.text, "Package 1", "Tracking comes");
});

// ---- 3. abandoned cart: skip when empty, first three, price drops -------------------

const abandonedCart = () =>
  doc(
    [
      // Nothing to remind about: the message is skipped, not sent empty.
      when(["cart.items == blank", [text("{% skip 'empty cart' %}")]]),
      heading("You left {{ cart.items.size | pluralize: 'something', 'a few things' }} behind"),
      loop(
        "cart.items",
        [
          columns(
            [text("{{ item.title }}")],
            [
              when(
                [
                  "item.compare_at_price and item.compare_at_price > item.price",
                  [text("Now {{ item.price | money }} (was {{ item.compare_at_price | money }})")],
                ],
                [undefined, [text("{{ item.price | money }}")]],
              ),
            ],
          ),
          when(["item.inventory_quantity < 3", [text("Only {{ item.inventory_quantity }} left")]]),
        ],
        { max: 3 },
      ),
      when([
        "cart.items.size > 3",
        [text("…and {{ cart.items.size | minus: 3 }} more in your cart.")],
      ]),
      button("Finish checking out", "{{ cart.abandoned_checkout_url }}"),
    ],
    "marketing",
  );

test("3. abandoned cart: three lines max, price drops, low stock, 'and N more', empty skips", () => {
  const items = [
    { title: "Linen shirt", price: "39.00", compare_at_price: "49.00", inventory_quantity: 2 },
    { title: "Tote", price: "19.50", compare_at_price: null, inventory_quantity: 40 },
    { title: "Socks", price: "10.00", compare_at_price: "10.00", inventory_quantity: 9 },
    { title: "Cap", price: "15.00", compare_at_price: null, inventory_quantity: 1 },
    { title: "Mug", price: "12.00", compare_at_price: null, inventory_quantity: 7 },
  ];
  const full = sent(abandonedCart(), "Still thinking?", {
    cart: { items, abandoned_checkout_url: "https://shop.test/c/1" },
  });
  has(
    full.text,
    "You left a few things behind",
    "Now $39.00 (was $49.00)",
    "Only 2 left",
    "$19.50",
    "$10.00",
  );
  has(full.text, "…and 2 more in your cart.");
  lacks(full.text, "Cap", "Mug", "was $10.00");

  const one = sent(abandonedCart(), "x", {
    cart: { items: items.slice(1, 2), abandoned_checkout_url: "https://shop.test/c/2" },
  });
  has(one.text, "You left something behind", "Tote");
  lacks(one.text, "more in your cart", "Only ");

  const empty = send(abandonedCart(), "x", { cart: { items: [], abandoned_checkout_url: "u" } });
  assert.equal(empty.outcome, "skipped");
  assert.equal(empty.skipReason, "empty cart");
});

// ---- 4. refund: full or partial, its lines ------------------------------------------

const refund = () =>
  doc([
    when(
      // Shopify amounts are text: `| plus: 0` compares them as numbers.
      [
        "refund.amount | plus: 0 == order.total_price | plus: 0",
        [heading("Your order {{ order.name }} is fully refunded")],
      ],
      [undefined, [heading("We refunded part of order {{ order.name }}")]],
    ),
    loop("refund.refund_line_items", [
      text("{{ item.line_item.title }} × {{ item.quantity }}: {{ item.subtotal | money }}"),
    ]),
    text(
      "{{ refund.amount | money }} goes back to your {{ refund.gateway | replace: '_', ' ' }} in 5–10 days.",
    ),
    when(["refund.note", [text("Note from the store: {{ refund.note }}")]]),
  ]);

test("4. refund: the heading picks full or partial, comparing text amounts as numbers", () => {
  const partial = sent(refund(), "Refund", {
    order: { name: "#1001", total_price: "129.50" },
    refund: {
      amount: "49.50",
      gateway: "shopify_payments",
      note: null,
      refund_line_items: [{ quantity: 2, subtotal: "49.50", line_item: { title: "Linen shirt" } }],
    },
  });
  has(
    partial.text,
    "We refunded part of order #1001",
    "Linen shirt × 2: $49.50",
    "$49.50 goes back to your shopify payments",
  );
  lacks(partial.text, "fully refunded", "Note from the store");

  const full = sent(refund(), "Refund", {
    order: { name: "#1002", total_price: "129.5" },
    refund: { amount: "129.50", gateway: "paypal", note: "Sorry!", refund_line_items: [] },
  });
  has(full.text, "Your order #1002 is fully refunded", "Note from the store: Sorry!");
});

// ---- 5. review request: per fulfilled item only ------------------------------------

const reviewRequest = () =>
  doc(
    [
      heading("How did we do, {{ order.customer.first_name | default: 'friend' }}?"),
      loop("order.line_items", [
        when([
          'item.fulfillment_status == "fulfilled"',
          [
            button(
              "Review {{ item.title }}",
              "https://shop.test/review?sku={{ item.title | url_encode }}",
            ),
          ],
        ]),
      ]),
    ],
    "marketing",
  );

test("5. review request: a button per fulfilled item, the title encoded in the link", () => {
  const out = sent(reviewRequest(), "Review", shopifyOrder());
  has(out.text, "How did we do, Ana?");
  has(out.html, "Review Linen shirt", "Review Wool socks", "sku=Linen%20shirt");
  lacks(out.html, "Review Canvas");
});

// ---- 6. win-back: contact data, VIP copy, a product grid two per row ---------------

const winBack = () =>
  doc(
    [
      heading(
        "It's been {{ customer.last_order_at | days_since }} days, {{ contact.first_name | default: 'friend' }}",
      ),
      when(
        [
          "customer.orders_count >= 5",
          [text("As one of our regulars, here's 20% off: {{ offer.vip_code }}")],
        ],
        [undefined, [text("Here's 10% off your next order: {{ offer.code }}")]],
      ),
      // Two products per row; an odd last row has one column filled.
      loop(
        "picks | batch: 2",
        [
          columns(
            [text("{{ pair[0].title }} — {{ pair[0].price | money }}")],
            [when(["pair.size > 1", [text("{{ pair[1].title }} — {{ pair[1].price | money }}")]])],
          ),
        ],
        { as: "pair" },
      ),
    ],
    "marketing",
  );

test("6. win-back: days since, VIP or not, products two per row with an odd last row", () => {
  const picks = [
    { title: "Linen shirt", price: 49 },
    { title: "Tote", price: 19.5 },
    { title: "Cap", price: 15 },
  ];
  const vip = sent(
    winBack(),
    "We miss you",
    {
      customer: { last_order_at: "2026-10-09T10:00:00Z", orders_count: 7 },
      offer: { vip_code: "VIP20", code: "BACK10" },
      picks,
    },
    { first_name: "Ana" },
  );
  has(
    vip.text,
    "It's been 60 days, Ana",
    "20% off: VIP20",
    "Linen shirt — $49.00",
    "Tote — $19.50",
    "Cap — $15.00",
  );
  lacks(vip.text, "BACK10");

  const regular = sent(winBack(), "x", {
    customer: { last_order_at: "2026-11-08", orders_count: 1 },
    offer: { code: "BACK10" },
    picks: picks.slice(0, 2),
  });
  has(regular.text, "It's been 30 days, friend", "10% off your next order: BACK10");
});

// ---- 7. subscription renewal and payment failed (Stripe-style cents) ---------------

const renewal = () =>
  doc([
    when(
      ["invoice.status == 'paid'", [heading("Thanks — your {{ subscription.plan }} plan renewed")]],
      [
        "invoice.attempt_count >= 3",
        [
          heading(
            "Last try: we couldn't charge your {{ card.brand | capitalize }} ending {{ card.last4 }}",
          ),
        ],
      ],
      [
        undefined,
        [
          heading(
            "We couldn't charge your card; we'll try again {{ invoice.next_payment_attempt | date: '%B %-d' }}",
          ),
        ],
      ],
    ),
    loop("invoice.lines", [
      text(
        "{{ item.description }}: {{ item.amount | divided_by: 100.0 | money: invoice.currency }}",
      ),
    ]),
    text(
      "Total {{ invoice.total | divided_by: 100.0 | money: invoice.currency }}{% if invoice.status == 'paid' %}, next on {{ subscription.current_period_end | date: '%b %-d, %Y' }}{% endif %}",
    ),
  ]);

test("7. subscription: paid, retrying and final attempt, amounts in cents", () => {
  const base = {
    subscription: { plan: "Pro", current_period_end: "2027-01-08T00:00:00Z" },
    card: { brand: "visa", last4: "4242" },
    invoice: {
      currency: "EUR",
      status: "paid",
      attempt_count: 1,
      next_payment_attempt: "2026-12-11T00:00:00Z",
      total: 2380,
      lines: [
        { description: "Pro (monthly)", amount: 1900 },
        { description: "VAT", amount: 480 },
      ],
    },
  };
  const paid = sent(renewal(), "Receipt", base);
  has(
    paid.text,
    "your Pro plan renewed",
    "Pro (monthly): €19.00",
    "VAT: €4.80",
    "Total €23.80, next on Jan 8, 2027",
  );

  const retry = sent(renewal(), "x", {
    ...base,
    invoice: { ...base.invoice, status: "open", attempt_count: 1 },
  });
  has(retry.text, "we'll try again December 11");
  lacks(retry.text, "next on");

  const last = sent(renewal(), "x", {
    ...base,
    invoice: { ...base.invoice, status: "open", attempt_count: 3 },
  });
  has(last.text, "Last try: we couldn't charge your Visa ending 4242");
});

// ---- 8. our own event: a merchant low-stock alert ----------------------------------

const lowStock = () =>
  doc([
    heading("Low stock in {{ store.name }}"),
    loop(
      "products",
      [
        loop(
          "product.variants",
          [
            when([
              "variant.inventory_quantity < store.threshold",
              [
                text(
                  "{{ product.title }}{% if variant.title != 'Default Title' %} ({{ variant.title }}){% endif %}: {{ variant.inventory_quantity }} {{ variant.inventory_quantity | pluralize: 'unit', 'units' }} left",
                ),
              ],
            ]),
          ],
          { as: "variant" },
        ),
      ],
      { as: "product" },
    ),
  ]);

test("8. low-stock alert: a loop in a loop, a condition per variant against a setting", () => {
  const out = sent(lowStock(), "Low stock", {
    store: { name: "Sand & Sea", threshold: 5 },
    products: [
      {
        title: "Linen shirt",
        variants: [
          { title: "S", inventory_quantity: 1 },
          { title: "M", inventory_quantity: 12 },
        ],
      },
      { title: "Tote", variants: [{ title: "Default Title", inventory_quantity: 3 }] },
    ],
  });
  has(out.text, "Low stock in Sand & Sea", "Linen shirt (S): 1 unit left", "Tote: 3 units left");
  lacks(out.text, "(M)", "Default Title");
});

// ---- what a send reports when the data is wrong ---------------------------------

test("a send without the data a template reads stops with the paths, a preview shows it as written", () => {
  const missing = send(orderConfirmation(), "Order {{ order.name }}", {});
  assert.equal(missing.outcome, "missing_data");
  assert.ok(missing.missing.includes("order.name"), missing.missing.join(","));
  assert.ok(missing.missing.includes("order.line_items"), missing.missing.join(","));

  const notAList = send(shippingUpdate(), "x", { fulfillments: "none" });
  assert.equal(notAList.outcome, "render_error");
  assert.match(JSON.stringify(notAList.error), /fulfillments/);
});
