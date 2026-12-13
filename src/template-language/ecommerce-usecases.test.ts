import { test } from "node:test";
import assert from "node:assert/strict";

import { renderTemplate } from "./index";

// 30+ ecommerce emails at the language level, over the data a store actually
// sends: Shopify webhook payloads (prices as text like "49.50", `name` "#1001",
// `line_items`, `fulfillments`, `refunds`, `note_attributes`) and our own event
// payloads. Each case pins the exact output, so a change to a filter or to
// loop / condition semantics that would alter a real email shows up here.
// The gaps these cases found are in .audit/dynamic-templates-2026-12-08/usecases-30.md.

const NOW = new Date("2026-12-08T15:00:00Z");

type Opts = Parameters<typeof renderTemplate>[2];

const render = (source: string, data: unknown, opts: Opts = {}) =>
  renderTemplate(source, data, { now: NOW, ...opts });

const out = (source: string, data: unknown, opts: Opts = {}) => {
  const r = render(source, data, opts);
  assert.equal(r.outcome, "rendered", JSON.stringify(r));
  return r.output;
};

const lines = (...parts: string[]) => parts.join("\n");

// ---- fixtures --------------------------------------------------------------------

// A Shopify orders/create webhook, trimmed to what emails read.
const shopifyOrder = () => ({
  order: {
    id: 5512345678,
    name: "#1001",
    order_number: 1001,
    currency: "USD",
    created_at: "2026-12-08T09:30:00-05:00",
    financial_status: "paid",
    subtotal_price: "119.00",
    total_discounts: "10.00",
    total_tax: "9.52",
    total_price: "129.50",
    total_shipping_price_set: { shop_money: { amount: "10.98", currency_code: "USD" } },
    discount_codes: [{ code: "WELCOME10", amount: "10.00", type: "fixed_amount" }],
    shipping_lines: [{ title: "Standard (3–5 days)", price: "10.98" }],
    tax_lines: [
      { title: "State tax", rate: 0.06, price: "7.14" },
      { title: "County tax", rate: 0.02, price: "2.38" },
    ],
    note: null,
    note_attributes: [
      { name: "gift_message", value: "Happy birthday, Ana! <3" },
      { name: "gift_wrap", value: "yes" },
    ],
    customer: {
      first_name: "Ana",
      last_name: "Silva",
      email: "ana@example.com",
      orders_count: 1,
    },
    line_items: [
      {
        title: "Linen shirt",
        variant_title: "M / Sand",
        quantity: 2,
        price: "24.75",
        sku: "LS-M-SND",
        fulfillment_status: "fulfilled",
        properties: [],
      },
      {
        title: "Canvas tote",
        variant_title: null,
        quantity: 1,
        price: "19.50",
        sku: "CT-01",
        fulfillment_status: null,
        properties: [
          { name: "Monogram", value: "AS" },
          { name: "_bundle_id", value: "b-77" },
        ],
      },
      {
        title: "Wool socks",
        variant_title: "One size",
        quantity: 5,
        price: "10.00",
        sku: "WS-OS",
        fulfillment_status: "fulfilled",
        properties: [],
      },
    ],
  },
});

// ---- 1. order confirmation ---------------------------------------------------------

test("1. order confirmation: lines with variants, discount, shipping, tax, total", () => {
  const t = lines(
    "Thanks, {{ order.customer.first_name }}! Order {{ order.name }} is confirmed.",
    "{% for item in order.line_items %}",
    "{{ item.quantity }} × {{ item.title }}{% if item.variant_title %} ({{ item.variant_title }}){% endif %}: {{ item.price | times: item.quantity | money: order.currency }}",
    "{%- endfor %}",
    "Subtotal: {{ order.subtotal_price | money: order.currency }}",
    "{% for d in order.discount_codes %}Discount {{ d.code }}: -{{ d.amount | money: order.currency }}",
    "{% endfor %}Shipping ({{ order.shipping_lines.first.title }}): {{ order.total_shipping_price_set.shop_money.amount | money: order.currency }}",
    "Tax: {{ order.total_tax | money: order.currency }}",
    "Total: {{ order.total_price | money: order.currency }}",
  );
  assert.equal(
    out(t, shopifyOrder()),
    lines(
      "Thanks, Ana! Order #1001 is confirmed.",
      "",
      "2 × Linen shirt (M / Sand): $49.50",
      "1 × Canvas tote: $19.50",
      "5 × Wool socks (One size): $50.00",
      "Subtotal: $119.00",
      "Discount WELCOME10: -$10.00",
      "Shipping (Standard (3–5 days)): $10.98",
      "Tax: $9.52",
      "Total: $129.50",
    ),
  );
});

test("1b. order confirmation in HTML escapes customer text and keeps our markup", () => {
  const data = shopifyOrder();
  data.order.line_items[0].title = 'Shirt <b>"Linen"</b> & co';
  const t =
    "<ul>{% for item in order.line_items limit: 1 %}<li>{{ item.title }}</li>{% endfor %}</ul>";
  assert.equal(
    out(t, data, { output: "html" }),
    "<ul><li>Shirt &lt;b&gt;&quot;Linen&quot;&lt;/b&gt; &amp; co</li></ul>",
  );
});

test("1c. line-item properties: hidden ones (leading _) are left out", () => {
  const t =
    '{% for item in order.line_items %}{% for p in item.properties %}{% unless p.name | first == "_" %}{{ item.title }}: {{ p.name }} {{ p.value }}{% endunless %}{% endfor %}{% endfor %}';
  assert.equal(out(t, shopifyOrder()), "Canvas tote: Monogram AS");
});

// ---- 2. split fulfillment (nested loops) ---------------------------------------------

test("2. split fulfillment: one block per shipment, items inside, joined with commas", () => {
  const data = {
    order: {
      name: "#1001",
      fulfillments: [
        {
          tracking_company: "UPS",
          tracking_number: "1Z999AA10123456784",
          line_items: [
            { title: "Linen shirt", quantity: 2 },
            { title: "Wool socks", quantity: 5 },
          ],
        },
        {
          tracking_company: "USPS",
          tracking_number: "9400111899223197428490",
          line_items: [{ title: "Canvas tote", quantity: 1 }],
        },
      ],
    },
  };
  const t = lines(
    "{% for f in order.fulfillments -%}",
    "Shipment {{ forloop.index }} of {{ forloop.length }} ({{ f.tracking_company }} {{ f.tracking_number }}): {% for li in f.line_items %}{{ li.quantity }}× {{ li.title }}{% unless forloop.last %}, {% endunless %}{% endfor %}",
    "{% endfor %}",
  );
  assert.equal(
    out(t, data),
    lines(
      "Shipment 1 of 2 (UPS 1Z999AA10123456784): 2× Linen shirt, 5× Wool socks",
      "Shipment 2 of 2 (USPS 9400111899223197428490): 1× Canvas tote",
      "",
    ),
  );
});

// ---- 3–4. shipping update, delivered -----------------------------------------------------

test("3. shipping update: the latest fulfillment's tracking link, in HTML", () => {
  const data = {
    order: {
      name: "#1001",
      fulfillments: [
        { tracking_company: "UPS", tracking_url: "https://ups.com/t?n=1Z1&lang=en" },
        {
          tracking_company: "DHL Express",
          tracking_url: "https://dhl.com/track?id=JD01&lang=en",
          tracking_number: "JD014600006652",
        },
      ],
    },
  };
  const t =
    'Order {{ order.name }} is on its way with {{ order.fulfillments.last.tracking_company }}. <a href="{{ order.fulfillments.last.tracking_url }}">Track {{ order.fulfillments.last.tracking_number }}</a>';
  assert.equal(
    out(t, data, { output: "html" }),
    'Order #1001 is on its way with DHL Express. <a href="https://dhl.com/track?id=JD01&amp;lang=en">Track JD014600006652</a>',
  );
});

test("4. delivered / out for delivery: case on shipment_status, date in the customer's zone", () => {
  const t =
    '{% case f.shipment_status %}{% when "delivered" %}Delivered {{ f.updated_at | date: "%A, %B %-d at %-I:%M %p", timezone: "America/New_York" }}.{% when "out_for_delivery" %}Out for delivery today.{% when "attempted_delivery", "failure" %}We missed you. {{ f.tracking_company }} will try again.{% else %}In transit.{% endcase %}';
  const f = (shipment_status: string) => ({
    f: { shipment_status, updated_at: "2026-12-08T19:05:00Z", tracking_company: "UPS" },
  });
  assert.equal(out(t, f("delivered")), "Delivered Tuesday, December 8 at 2:05 PM.");
  assert.equal(out(t, f("out_for_delivery")), "Out for delivery today.");
  assert.equal(out(t, f("failure")), "We missed you. UPS will try again.");
  assert.equal(out(t, f("in_transit")), "In transit.");
});

// ---- 5–8. carts and products ------------------------------------------------------------

test("5. abandoned cart: stock and price-drop notes per line, checkout link", () => {
  const data = {
    checkout: {
      abandoned_checkout_url: "https://shop.example.com/checkouts/abc?key=1",
      currency: "USD",
      customer: { first_name: "Sam" },
      line_items: [
        {
          title: "Trail runner",
          quantity: 1,
          price: "89.00",
          compare_at_price: "120.00",
          inventory_quantity: 3,
        },
        {
          title: "Running cap",
          quantity: 2,
          price: "15.00",
          compare_at_price: null,
          inventory_quantity: 40,
        },
      ],
    },
  };
  const t = lines(
    '{{ checkout.customer.first_name | default: "Hi" }}, you left {{ checkout.line_items | sum: "quantity" }} {{ checkout.line_items | sum: "quantity" | pluralize: "item", "items" }} behind.',
    "{% for item in checkout.line_items -%}",
    "{{ item.title }}: {{ item.price | money }}{% if item.compare_at_price > item.price %} (was {{ item.compare_at_price | money }}){% endif %}{% if item.inventory_quantity < 5 %} · only {{ item.inventory_quantity }} left{% endif %}",
    "{% endfor -%}",
    "Finish checking out: {{ checkout.abandoned_checkout_url }}",
  );
  assert.equal(
    out(t, data),
    lines(
      "Sam, you left 3 items behind.",
      "Trail runner: $89.00 (was $120.00) · only 3 left",
      "Running cap: $15.00",
      "Finish checking out: https://shop.example.com/checkouts/abc?key=1",
    ),
  );
});

test("6. browse abandonment: first three products viewed, and how many more", () => {
  const data = {
    event: {
      products_viewed: [
        { title: "Denim jacket" },
        { title: "Chelsea boots" },
        { title: "Wool scarf" },
        { title: "Leather belt" },
        { title: "Beanie" },
      ],
    },
  };
  const t =
    "Still thinking about {% for p in event.products_viewed limit: 3 %}{% if forloop.last %} and {% elsif forloop.index > 1 %}, {% endif %}{{ p.title }}{% endfor %}{% if event.products_viewed.size > 3 %} (+{{ event.products_viewed.size | minus: 3 }} more){% endif %}?";
  assert.equal(
    out(t, data),
    "Still thinking about Denim jacket, Chelsea boots and Wool scarf (+2 more)?",
  );
});

test("7. back in stock: variant, low-stock urgency, product link with an encoded query", () => {
  const t =
    '{{ product.title }} in {{ variant.title }} is back.{% if variant.inventory_quantity <= 10 %} Only {{ variant.inventory_quantity }} available.{% endif %} {{ shop.url }}/products/{{ product.handle }}?variant={{ variant.id }}&utm_campaign={{ "back in stock" | url_encode }}';
  assert.equal(
    out(t, {
      product: { title: "Trail runner", handle: "trail-runner" },
      variant: { id: 4455, title: "US 9 / Black", inventory_quantity: 6 },
      shop: { url: "https://shop.example.com" },
    }),
    "Trail runner in US 9 / Black is back. Only 6 available. https://shop.example.com/products/trail-runner?variant=4455&utm_campaign=back%20in%20stock",
  );
});

test("8. price drop: new price, old price and percent off computed from text prices", () => {
  const t =
    "{{ product.title }} is now {{ product.price | money }} (was {{ product.compare_at_price | money }}), {{ product.compare_at_price | minus: product.price | divided_by: product.compare_at_price | times: 100 | round }}% off.";
  assert.equal(
    out(t, { product: { title: "Wool coat", price: "179.00", compare_at_price: "239.00" } }),
    "Wool coat is now $179.00 (was $239.00), 25% off.",
  );
});

// ---- 9–10. merchant alerts ----------------------------------------------------------------

test("9. low-stock alert to the merchant: only variants under the threshold", () => {
  const data = {
    threshold: 5,
    variants: [
      { sku: "TR-9-BLK", title: "Trail runner US 9", inventory_quantity: 2 },
      { sku: "TR-10-BLK", title: "Trail runner US 10", inventory_quantity: 14 },
      { sku: "CAP-RED", title: "Running cap red", inventory_quantity: 0 },
    ],
  };
  // No "where less than": the loop walks every variant and skips the rest.
  const t =
    "{% for v in variants %}{% if v.inventory_quantity >= threshold %}{% continue %}{% endif %}{{ v.sku }} ({{ v.title }}): {% if v.inventory_quantity == 0 %}sold out{% else %}{{ v.inventory_quantity }} left{% endif %}\n{% endfor %}";
  assert.equal(
    out(t, data),
    "TR-9-BLK (Trail runner US 9): 2 left\nCAP-RED (Running cap red): sold out\n",
  );
});

test("10. new-order alert to the merchant: totals, first-order flag, note as HTML lines", () => {
  const data = shopifyOrder();
  (data.order as { note: string | null }).note = "Leave at the side door\nGate code 1234";
  const t =
    'New order {{ order.name }} from {{ order.customer.first_name }} {{ order.customer.last_name }}: {{ order.line_items | sum: "quantity" }} items, {{ order.total_price | money: order.currency }}.{% if order.customer.orders_count == 1 %} First order!{% endif %}{% if order.note %}<br>Note: {{ order.note | newline_to_br }}{% endif %}';
  assert.equal(
    out(t, data, { output: "html" }),
    "New order #1001 from Ana Silva: 8 items, $129.50. First order!<br>Note: Leave at the side door<br />Gate code 1234",
  );
});

// ---- 11. review request ---------------------------------------------------------------------

test("11. review request: one link per fulfilled item, nothing for the unfulfilled one", () => {
  const data = {
    ...shopifyOrder(),
    shop: { url: "https://shop.example.com" },
  };
  const t =
    '{% for item in order.line_items | where: "fulfillment_status", "fulfilled" %}Rate {{ item.title }}: {{ shop.url }}/reviews/new?sku={{ item.sku | url_encode }}&title={{ item.title | url_encode }}\n{% endfor %}';
  assert.equal(
    out(t, data),
    "Rate Linen shirt: https://shop.example.com/reviews/new?sku=LS-M-SND&title=Linen%20shirt\nRate Wool socks: https://shop.example.com/reviews/new?sku=WS-OS&title=Wool%20socks\n",
  );
});

// ---- 12–14. refunds, returns, cancellations ---------------------------------------------

test("12. refund: full or partial, comparing text amounts as numbers", () => {
  const t =
    "{% if refund.amount | plus: 0 == order.total_price | plus: 0 %}Your order {{ order.name }} was refunded in full: {{ refund.amount | money }}.{% else %}We refunded {{ refund.amount | money }} for: {% for r in refund.refund_line_items %}{{ r.quantity }}× {{ r.line_item.title }}{% unless forloop.last %}, {% endunless %}{% endfor %}.{% endif %}";
  const order = { name: "#1001", total_price: "129.50" };
  assert.equal(
    out(t, { order, refund: { amount: "129.5", refund_line_items: [] } }),
    "Your order #1001 was refunded in full: $129.50.",
  );
  assert.equal(
    out(t, {
      order,
      refund: {
        amount: "49.50",
        refund_line_items: [{ quantity: 2, line_item: { title: "Linen shirt" } }],
      },
    }),
    "We refunded $49.50 for: 2× Linen shirt.",
  );
  // Without `| plus: 0` two text amounts compare as text: "129.5" isn't "129.50".
  assert.equal(
    out("{% if a == b %}same{% else %}different{% endif %}", { a: "129.5", b: "129.50" }),
    "different",
  );
});

test("13. return label: drop-off or pickup, expiry date, items", () => {
  const t =
    '{% if return.method == "drop_off" %}Drop it at any {{ return.carrier }} location by {{ return.expires_at | date: "%b %-d" }}.{% else %}{{ return.carrier }} picks it up on {{ return.pickup_at | date: "%A" }}.{% endif %} Label: {{ return.label_url }} ({{ return.items | size }} {{ return.items | pluralize: "item", "items" }})';
  const base = {
    carrier: "UPS",
    label_url: "https://labels.example.com/r/77.pdf",
    expires_at: "2026-12-22T23:59:00Z",
    pickup_at: "2026-12-10",
    items: [{ title: "Linen shirt" }],
  };
  assert.equal(
    out(t, { return: { ...base, method: "drop_off" } }),
    "Drop it at any UPS location by Dec 22. Label: https://labels.example.com/r/77.pdf (1 item)",
  );
  assert.equal(
    out(t, { return: { ...base, method: "pickup" } }),
    "UPS picks it up on Thursday. Label: https://labels.example.com/r/77.pdf (1 item)",
  );
});

test("14. order cancelled: reason picks the copy, refund line only when refunded", () => {
  const t =
    '{% case order.cancel_reason %}{% when "customer" %}We cancelled {{ order.name }} as you asked.{% when "inventory" %}Sorry, an item in {{ order.name }} sold out.{% when "fraud", "declined" %}We couldn\'t process {{ order.name }}.{% else %}{{ order.name }} was cancelled.{% endcase %}{% if order.financial_status == "refunded" %} {{ order.total_price | money: order.currency }} is on its way back to you.{% endif %}';
  const o = (cancel_reason: string, financial_status: string) => ({
    order: {
      name: "#1001",
      cancel_reason,
      financial_status,
      total_price: "129.50",
      currency: "EUR",
    },
  });
  assert.equal(
    out(t, o("customer", "refunded")),
    "We cancelled #1001 as you asked. €129.50 is on its way back to you.",
  );
  assert.equal(out(t, o("declined", "voided")), "We couldn't process #1001.");
  assert.equal(out(t, o("other", "voided")), "#1001 was cancelled.");
});

// ---- 15–17. subscriptions, payments, invoices ------------------------------------------------

test("15. subscription renewal: Stripe-style cents, next billing date, items", () => {
  const t =
    'Your {{ subscription.plan | capitalize }} box renews on {{ subscription.next_billing_at | date: "long" }} for {{ subscription.amount | money_from_cents: subscription.currency }}: {{ subscription.items | map: "title" | join: ", " }}.';
  assert.equal(
    out(t, {
      subscription: {
        plan: "monthly",
        next_billing_at: 1797292800,
        amount: 3490,
        currency: "eur",
        items: [{ title: "Coffee 250g" }, { title: "Filters" }],
      },
    }),
    "Your Monthly box renews on December 15, 2026 for €34.90: Coffee 250g, Filters.",
  );
});

test("16. payment failed: retry date or final attempt, card brand and last four", () => {
  const t =
    '{{ payment.card.brand | capitalize }} ending {{ payment.card.last4 }} was declined. {% if payment.attempt_count >= 3 %}This was the final attempt: update your card to keep your subscription.{% else %}We\'ll try again on {{ payment.next_attempt_at | date: "%b %-d" }}.{% endif %}';
  const p = (attempt_count: number) => ({
    payment: {
      card: { brand: "visa", last4: "4242" },
      attempt_count,
      next_attempt_at: "2026-12-11T10:00:00Z",
    },
  });
  assert.equal(out(t, p(1)), "Visa ending 4242 was declined. We'll try again on Dec 11.");
  assert.equal(
    out(t, p(3)),
    "Visa ending 4242 was declined. This was the final attempt: update your card to keep your subscription.",
  );
});

test("17. invoice: one line per tax with its rate, and the tax total added up", () => {
  const t =
    '{% for t in order.tax_lines %}{{ t.title }} ({{ t.rate | times: 100 }}%): {{ t.price | money }}\n{% endfor %}Total tax: {{ order.tax_lines | sum: "price" | money }}';
  assert.equal(
    out(t, shopifyOrder()),
    "State tax (6%): $7.14\nCounty tax (2%): $2.38\nTotal tax: $9.52",
  );
});

// ---- 18–20. pre-orders, gifts, downloads -------------------------------------------------------

test("18. pre-order: ship month and days until it ships", () => {
  const t =
    '{% for item in order.line_items %}{% if item.preorder %}{{ item.title }} ships in {{ item.ships_at | date: "%B %Y" }} (in {{ item.ships_at | days_until }} days).{% endif %}{% endfor %}';
  assert.equal(
    out(t, {
      order: {
        line_items: [
          { title: "Field jacket", preorder: true, ships_at: "2027-01-15" },
          { title: "Wool socks", preorder: false },
        ],
      },
    }),
    "Field jacket ships in January 2027 (in 38 days).",
  );
});

test("19. gift message from note_attributes, escaped and with line breaks in HTML", () => {
  const t =
    '{% if order.note_attributes | where: "name", "gift_message" | size > 0 %}<p class="gift">{{ order.note_attributes | where: "name", "gift_message" | map: "value" | first }}</p>{% endif %}';
  assert.equal(
    out(t, shopifyOrder(), { output: "html" }),
    '<p class="gift">Happy birthday, Ana! &lt;3</p>',
  );
  assert.equal(
    out(
      t,
      { order: { note_attributes: [{ name: "gift_wrap", value: "yes" }] } },
      { output: "html" },
    ),
    "",
  );
});

test("20. digital downloads: links with sizes and expiry, names escaped", () => {
  const t =
    '{% for d in order.downloads %}<a href="{{ d.url }}">{{ d.name }}</a> ({{ d.size_mb | round: 1 }} MB, until {{ d.expires_at | date: "%b %-d" }}){% unless forloop.last %}<br>{% endunless %}{% endfor %}';
  assert.equal(
    out(
      t,
      {
        order: {
          downloads: [
            {
              name: "Sketchbook & tips.pdf",
              url: "https://dl.example.com/a?t=1&s=2",
              size_mb: 12.345,
              expires_at: "2027-01-07T00:00:00Z",
            },
            {
              name: "Bonus brushes.zip",
              url: "https://dl.example.com/b",
              size_mb: 3,
              expires_at: "2027-01-07T00:00:00Z",
            },
          ],
        },
      },
      { output: "html" },
    ),
    '<a href="https://dl.example.com/a?t=1&amp;s=2">Sketchbook &amp; tips.pdf</a> (12.3 MB, until Jan 7)<br><a href="https://dl.example.com/b">Bonus brushes.zip</a> (3 MB, until Jan 7)',
  );
});

// ---- 21–25. loyalty and lifecycle ---------------------------------------------------------------

test("21. loyalty: points, tier upgrade, points to the next tier", () => {
  const t =
    "{% if loyalty.tier != loyalty.previous_tier %}You're now {{ loyalty.tier | capitalize }}! {% endif %}You have {{ loyalty.points | number }} points.{% if loyalty.next_tier %} {{ loyalty.next_tier_at | minus: loyalty.points | number }} more to reach {{ loyalty.next_tier | capitalize }}.{% endif %}";
  assert.equal(
    out(t, {
      loyalty: {
        tier: "gold",
        previous_tier: "silver",
        points: 12450,
        next_tier: "platinum",
        next_tier_at: 20000,
      },
    }),
    "You're now Gold! You have 12,450 points. 7,550 more to reach Platinum.",
  );
  assert.equal(
    out(t, {
      loyalty: { tier: "platinum", previous_tier: "platinum", points: 31000, next_tier: null },
    }),
    "You have 31,000 points.",
  );
});

test("22. free-shipping progress: the amount still to go, or unlocked", () => {
  const t =
    "{% if cart.total_price < shop.free_shipping_min %}You're {{ shop.free_shipping_min | minus: cart.total_price | money }} away from free shipping.{% else %}You've unlocked free shipping!{% endif %}";
  assert.equal(
    out(t, { cart: { total_price: "62.50" }, shop: { free_shipping_min: 75 } }),
    "You're $12.50 away from free shipping.",
  );
  assert.equal(
    out(t, { cart: { total_price: "80.00" }, shop: { free_shipping_min: 75 } }),
    "You've unlocked free shipping!",
  );
});

test("23. tiered discount: the tier by cart value and what it saves", () => {
  const t =
    "{% if cart.total >= 200 %}20{% elsif cart.total >= 100 %}10{% else %}5{% endif %}% off today{% if cart.total >= 100 %}: you save {% if cart.total >= 200 %}{{ cart.total | times: 0.2 | money }}{% else %}{{ cart.total | times: 0.1 | money }}{% endif %}{% endif %}.";
  assert.equal(out(t, { cart: { total: "250.00" } }), "20% off today: you save $50.00.");
  assert.equal(out(t, { cart: { total: "120.00" } }), "10% off today: you save $12.00.");
  assert.equal(out(t, { cart: { total: "40.00" } }), "5% off today.");
});

test("24. win-back: days since the last order, VIP copy for repeat buyers", () => {
  const t =
    "It's been {{ customer.last_order_at | days_since }} days, {{ customer.first_name | default: \"friend\" }}.{% if customer.orders_count > 5 %} As one of our regulars, here's 20% off: {{ offer.code }}{% else %} Here's 10% off: {{ offer.code }}{% endif %}";
  assert.equal(
    out(t, {
      customer: { first_name: "Ana", last_order_at: "2026-09-05T12:00:00Z", orders_count: 7 },
      offer: { code: "MISSYOU20" },
    }),
    "It's been 94 days, Ana. As one of our regulars, here's 20% off: MISSYOU20",
  );
});

test("25. birthday: month and day only, and a same-day check against now", () => {
  const t =
    '{% if customer.birthday | date: "%m-%d" == "now" | date: "%m-%d" %}Happy birthday, {{ customer.first_name }}!{% else %}Your birthday is {{ customer.birthday | date: "%B %-d" }}.{% endif %}';
  assert.equal(
    out(t, { customer: { first_name: "Ana", birthday: "1990-12-08" } }),
    "Happy birthday, Ana!",
  );
  assert.equal(
    out(t, { customer: { first_name: "Ana", birthday: "1990-03-14" } }),
    "Your birthday is March 14.",
  );
});

// ---- 26–27. recommendations, wishlists -----------------------------------------------------------

test("26. cross-sell: available items sorted by rank, top 3, purchased ones left out", () => {
  const data = {
    recommendations: [
      { id: 1, title: "Cap", rank: 3, available: true, in_order: false },
      { id: 2, title: "Tee", rank: 1, available: true, in_order: true },
      { id: 3, title: "Bag", rank: 2, available: false, in_order: false },
      { id: 4, title: "Mug", rank: 4, available: true, in_order: false },
      { id: 5, title: "Pin", rank: 5, available: true, in_order: false },
      { id: 6, title: "Hat", rank: 6, available: true, in_order: false },
    ],
  };
  const t =
    '{% for p in recommendations | where: "available", true | reject: "in_order", true | sort: "rank" limit: 3 %}{{ p.title }}{% unless forloop.last %}, {% endunless %}{% endfor %}';
  assert.equal(out(t, data), "Cap, Mug, Pin");
});

test("27. wishlist reminder: sale badges, days saved, pluralized count", () => {
  const t =
    '{{ wishlist.items | size }} {{ wishlist.items | pluralize: "item", "items" }} on your wishlist:\n{% for item in wishlist.items %}- {{ item.title }}{% if item.compare_at_price > item.price %} (on sale: {{ item.price | money }}){% endif %}, saved {{ item.added_at | days_since }} {{ item.added_at | days_since | pluralize: "day", "days" }} ago\n{% endfor %}';
  assert.equal(
    out(t, {
      wishlist: {
        items: [
          {
            title: "Wool coat",
            price: "179.00",
            compare_at_price: "239.00",
            added_at: "2026-12-07T10:00:00Z",
          },
          {
            title: "Scarf",
            price: "39.00",
            compare_at_price: null,
            added_at: "2026-11-18T10:00:00Z",
          },
        ],
      },
    }),
    "2 items on your wishlist:\n- Wool coat (on sale: $179.00), saved 1 day ago\n- Scarf, saved 20 days ago\n",
  );
});

// ---- 28–32. locale, joins, plurals, defaults, skips -------------------------------------------------

test("28. localized money and dates (de-DE, Europe/Berlin)", () => {
  const t =
    '{{ order.total_price | money: order.currency, locale: "de-DE" }} · {{ order.created_at | date: "long", locale: "de-DE", timezone: "Europe/Berlin" }}';
  assert.equal(
    out(t, {
      order: { total_price: "1129.50", currency: "EUR", created_at: "2026-12-08T23:30:00Z" },
    }),
    "1.129,50 € · 9. Dezember 2026",
  );
  // The render's locale and zone apply when the template doesn't name one
  // (no caller passes a workspace's yet: UTC, USD, en-US; §11.1).
  assert.equal(
    out(
      '{{ total | money }} · {{ at | date: "medium" }}',
      { total: 49.5, currency: "EUR", at: "2026-12-08T23:30:00Z" },
      {
        locale: "fr-FR",
        timeZone: "Europe/Paris",
      },
    ),
    "49,50 € · 9 déc. 2026",
  );
});

test("29. natural lists: 'A, B and C', and map + join", () => {
  const t =
    "{% for item in items %}{% if forloop.last and forloop.length > 1 %} and {% elsif forloop.index > 1 %}, {% endif %}{{ item.title }}{% endfor %}";
  const items = (...titles: string[]) => ({ items: titles.map((title) => ({ title })) });
  assert.equal(out(t, items("Cap")), "Cap");
  assert.equal(out(t, items("Cap", "Tee")), "Cap and Tee");
  assert.equal(out(t, items("Cap", "Tee", "Mug")), "Cap, Tee and Mug");
  assert.equal(out('{{ items | map: "title" | join: " · " }}', items("Cap", "Tee")), "Cap · Tee");
});

test("30. pluralization for 0, 1 and many, from numbers and lists", () => {
  const t = '{{ n }} {{ n | pluralize: "item", "items" }}';
  assert.equal(out(t, { n: 0 }), "0 items");
  assert.equal(out(t, { n: 1 }), "1 item");
  assert.equal(out(t, { n: "2" }), "2 items");
  assert.equal(out('{{ cart | pluralize: "item", "items" }}', { cart: [1] }), "item");
});

test("31. optional fields: defaults print, a required field missing fails with its path", () => {
  const t =
    'Hi {{ customer.first_name | default: "there" }}! {{ order.note | default: "No note." }}';
  assert.equal(out(t, { customer: {}, order: { note: "" } }), "Hi there! No note.");
  const r = render("Order {{ order.name }} for {{ customer.first_name }}", { order: {} });
  assert.equal(r.outcome, "missing_data");
  assert.deepEqual(
    r.missing.map((m) => m.path),
    ["order.name", "customer.first_name"],
  );
});

test("32. empty cart: the message is skipped, with the reason recorded", () => {
  const t =
    '{% if checkout.line_items == empty %}{% skip "Cart is empty" %}{% endif %}You left {{ checkout.line_items | size }} items.';
  const r = render(t, { checkout: { line_items: [] } });
  assert.equal(r.outcome, "skipped");
  assert.equal(r.skipReason, "Cart is empty");
  assert.equal(out(t, { checkout: { line_items: [{}, {}] } }), "You left 2 items.");
});

// ---- 33. product grid (batch) -------------------------------------------------------------------------

test("33. product grid: two products per row with batch", () => {
  const t =
    "{% for row in products | batch: 2 %}[{% for p in row %}{{ p.title }}{% unless forloop.last %} | {% endunless %}{% endfor %}]{% endfor %}";
  assert.equal(
    out(t, { products: [{ title: "Cap" }, { title: "Tee" }, { title: "Mug" }] }),
    "[Cap | Tee][Mug]",
  );
});

// ---- money on Shopify text prices ----------------------------------------------------------------------

test("money on a Shopify text price over 1,000 doesn't warn about cents", () => {
  const r = render("{{ p | money }}", { p: "1000.00" });
  assert.equal(r.output, "$1,000.00");
  assert.deepEqual(r.warnings, []);
  // A bare whole number still might be cents.
  assert.equal(render("{{ p | money }}", { p: 1990 }).warnings.length, 1);
});

// ---- the filters these cases added: edges ------------------------------------------------------------

test("days_until / days_since count calendar days in the zone, signed, null prints nothing", () => {
  // NOW is 15:00 UTC on Dec 8: 22:00 in Jakarta, 10:00 in New York.
  assert.equal(out("{{ d | days_until }}", { d: "2026-12-08T23:59:00Z" }), "0");
  assert.equal(out("{{ d | days_until }}", { d: "2026-12-09T00:10:00Z" }), "1");
  // 2026-12-09T01:00+07:00 is still Dec 8 in UTC, but already tomorrow in Jakarta.
  assert.equal(
    out('{{ d | days_until: timezone: "Asia/Jakarta" }}', { d: "2026-12-09T01:00:00+07:00" }),
    "1",
  );
  assert.equal(out("{{ d | days_until }}", { d: "2026-12-01" }), "-7");
  assert.equal(out("{{ d | days_since }}", { d: "2026-12-08T00:00:00Z" }), "0");
  assert.equal(out("{{ d | days_since }}", { d: "2026-12-10" }), "-2");
  assert.equal(out("{{ d | days_since }}", { d: 1796083200 }), "7");
  assert.equal(out("[{{ d | days_since }}]", { d: null }), "[]");
  const bad = render("{{ d | days_until }}", { d: "soon" });
  assert.equal(bad.outcome, "render_error");
  assert.match(JSON.stringify(bad), /days_until needs a date/);
  const zone = render('{{ d | days_until: timezone: "Mars/Olympus" }}', { d: "2026-12-09" });
  assert.match(JSON.stringify(zone), /isn't a time zone/);
});

test('date "%s" prints epoch seconds, for date math', () => {
  assert.equal(out('{{ d | date: "%s" }}', { d: "2026-12-08T15:00:00Z" }), "1796742000");
  assert.equal(
    out('{{ d | date: "%s" | minus: start | divided_by: 3600 }}', {
      d: "2026-12-08T15:00:00Z",
      start: 1796734800,
    }),
    "2",
  );
});

test("reject and has: with and without a value", () => {
  const items = [{ tag: "sale" }, { tag: null }, { tag: "new" }];
  assert.equal(out('{{ items | reject: "tag", "sale" | size }}', { items }), "2");
  assert.equal(out('{{ items | reject: "tag" | size }}', { items }), "1");
  assert.equal(out('{% if items | has: "tag", "new" %}yes{% endif %}', { items }), "yes");
  assert.equal(
    out('{% if items | has: "tag", "old" %}yes{% else %}no{% endif %}', { items }),
    "no",
  );
  assert.equal(out('{% if items | has: "missing" %}yes{% else %}no{% endif %}', { items }), "no");
  assert.equal(out('{{ none | reject: "tag" | size }}', { none: null }), "0");
});

test("batch: groups of a size, the last one shorter; size checked", () => {
  assert.equal(out("{{ xs | batch: 2 | size }}", { xs: [1, 2, 3, 4, 5] }), "3");
  assert.equal(out("{{ xs | batch: 5 | first | size }}", { xs: [1, 2] }), "2");
  assert.equal(out("{{ xs | batch: 2 | size }}", { xs: [] }), "0");
  assert.match(JSON.stringify(render("{{ xs | batch: 0 }}", { xs: [1] })), /from 1 to 100/);
  assert.match(JSON.stringify(render("{{ xs | batch: 1.5 }}", { xs: [1] })), /whole number/);
});
