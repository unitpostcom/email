import assert from "node:assert/strict";
import { test } from "node:test";

import { SAMPLE_TEMPLATES } from "./samples";
import {
  STORE_BRAND_NAME_MAX,
  STORE_SAMPLE_BRAND,
  STORE_SAMPLE_CHECKOUT,
  STORE_SAMPLE_ORDER,
  STORE_SAMPLE_TEMPLATES,
  getStoreSampleTemplate,
  storeBrandText,
  withStoreBrand,
} from "./samples-store";
import type { EmailDocument } from "./schema";
import { EmailDocumentSchema } from "./schema";
import { renderTemplateForSend } from "./template-send";

// The "for your store" library designs (M3, T24 + T33): each one renders on
// the send path with its own sample data, and with 0, 1 and 25 line items,
// with the data an automation's send step gives it (the trigger event's data
// as `event`, the contact's fields at the top). The static designs they come
// from are pinned by golden.test.ts; these never change them.

const NOW = new Date("2026-12-09T10:00:00Z");
// What a design renders is under test here, not its speed: the render's own
// 100 ms budget mustn't fail a cold first render on a busy machine (CI on
// #1990), as in template-language/budget.test.ts.
const ROOMY = { maxRenderMs: 60_000 };

type Data = Record<string, unknown>;

function sent(key: string, data: Data) {
  const t = getStoreSampleTemplate(key);
  assert.ok(t, key);
  const r = renderTemplateForSend({
    doc: t.design,
    subject: t.subject,
    provided: data,
    html: {},
    text: {},
    logic: { now: NOW, limits: ROOMY },
  });
  assert.equal(
    r.outcome,
    "rendered",
    `${key}: ${JSON.stringify({ outcome: r.outcome, missing: r.missing, error: r.error })}`,
  );
  return { subject: r.subject!, html: r.html!, text: r.text! };
}

const has = (hay: string, ...needles: string[]) => {
  for (const n of needles) assert.ok(hay.includes(n), `expected ${JSON.stringify(n)}`);
};
const lacks = (hay: string, ...needles: string[]) => {
  for (const n of needles) assert.ok(!hay.includes(n), `did not expect ${JSON.stringify(n)}`);
};
/**
 * No tag or block syntax left in what the reader sees. The HTML keeps CSS
 * (`}}` closes a media query) and the unsubscribe placeholder the send fills.
 */
const finished = (out: { subject: string; html: string; text: string }) => {
  for (const part of [out.subject, out.text]) lacks(part, "{{", "}}", "{%", "%}");
  lacks(out.html.replaceAll("{{unsubscribe_url}}", ""), "{{", "{%", "%}");
};

/** `n` canonical line items (SPEC §3.2), every third one without a photo. */
const lineItems = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    product_id: `gid://shopify/Product/${9000 + i}`,
    variant_id: `gid://shopify/ProductVariant/${9500 + i}`,
    title: `Product ${i + 1}`,
    variant_title: i % 2 ? null : `Size ${i + 1}`,
    quantity: (i % 3) + 1,
    price: 10 + i,
    image_url: i % 3 === 2 ? null : `https://cdn.example/p${i + 1}.jpg`,
    sku: `SKU-${i + 1}`,
  }));

/** The template's own sample data with `n` line items in its event. */
function withItems(key: string, n: number): Data {
  const sample = getStoreSampleTemplate(key)!.design.sampleData as Data;
  const event = sample.event as Data;
  return { ...sample, event: { ...event, line_items: lineItems(n), item_count: n } };
}

const KEYS = STORE_SAMPLE_TEMPLATES.map((t) => t.key);

// ---- the registry -------------------------------------------------------------------

test("four store variants, each of a static sample, none in the static list", () => {
  assert.deepEqual(KEYS, [
    "order-confirmation-store",
    "shipping-confirmation-store",
    "review-request-store",
    "abandoned-cart-store",
  ]);
  const staticKeys = new Set(SAMPLE_TEMPLATES.map((t) => t.key));
  for (const t of STORE_SAMPLE_TEMPLATES) {
    assert.ok(staticKeys.has(t.baseKey), `${t.key}: base ${t.baseKey}`);
    assert.ok(!staticKeys.has(t.key), `${t.key} must not join SAMPLE_TEMPLATES`);
    assert.match(t.event, /^commerce\.(order|checkout)\.[a-z_]+$/);
    assert.equal(t.design.language, "v2");
    assert.equal(t.design.category, t.category);
    EmailDocumentSchema.parse(t.design);
  }
  for (const t of SAMPLE_TEMPLATES) assert.notEqual(t.design.language, "v2", t.key);
});

test("the sample data is the canonical event shape", () => {
  for (const ev of [STORE_SAMPLE_ORDER, STORE_SAMPLE_CHECKOUT]) {
    assert.equal(typeof ev.total, "number");
    assert.equal(ev.currency, "USD");
    assert.ok(Array.isArray(ev.line_items) && ev.line_items.length === 3);
    for (const li of ev.line_items as Data[]) {
      for (const k of ["product_id", "variant_id", "title", "quantity", "price"])
        assert.ok(k in li, k);
      assert.equal(typeof li.price, "number");
    }
  }
  assert.equal(STORE_SAMPLE_ORDER.order_number, "#1042");
  assert.match(String(STORE_SAMPLE_CHECKOUT.checkout_url), /^https:\/\//);
});

// ---- each design with its sample data -----------------------------------------------

test("each renders its sample data into a finished email", () => {
  for (const t of STORE_SAMPLE_TEMPLATES) {
    const out = sent(t.key, t.design.sampleData as Data);
    finished(out);
    const event = (t.design.sampleData as Data).event as Data;
    for (const li of event.line_items as Data[]) has(out.text, String(li.title));
  }
});

test("order confirmation: number, lines, totals in the event's currency", () => {
  const t = getStoreSampleTemplate("order-confirmation-store")!;
  const out = sent(t.key, t.design.sampleData as Data);
  assert.equal(out.subject, "Order #1042 confirmed");
  has(out.text, "What you ordered", "Court sneaker", "Tan / EU 42", "$84.00", "$488.16", "$36.16");
  has(out.text, "Free", "Bristol");
  lacks(out.text, "Discount");
  has(out.html, 'href="https://alderandfinch.example/orders/');

  // S-16: a buyer charged in EUR by a store that reports in USD reads euros
  // only; the store's own total never prints.
  const euro = {
    ...(t.design.sampleData as Data),
    event: {
      ...STORE_SAMPLE_ORDER,
      currency: "EUR",
      discounts: 20,
      shipping: 4.5,
      shop_total: 528.19,
      shop_currency: "USD",
    },
  };
  const eur = sent(t.key, euro);
  has(eur.text, "€488.16", "Discount", "€20.00", "€4.50");
  lacks(eur.text, "$", "528.19");
});

test("shipping confirmation: the parcel's contents and the order status link", () => {
  const t = getStoreSampleTemplate("shipping-confirmation-store")!;
  const out = sent(t.key, t.design.sampleData as Data);
  assert.equal(out.subject, "Your order #1042 has shipped");
  has(out.text, "IN THIS PARCEL", "2 × Linen crew tee (Sand / M)", "$488.16");
  // F4: the carrier and number, and the button opens the carrier's page.
  has(out.text, "TRACKING", "Royal Mail: RM123456785GB");
  has(out.html, "royalmail.com/track-your-item");
  lacks(out.html, "alderandfinch.example/orders/");
  // No tracking: no section, and the button falls back to the status page.
  const untracked = {
    ...(t.design.sampleData as Data),
    event: { ...STORE_SAMPLE_ORDER, tracking: null },
  };
  lacks(sent(t.key, untracked).text, "TRACKING");
  has(sent(t.key, untracked).html, "alderandfinch.example/orders/");
  const noLink = {
    ...(t.design.sampleData as Data),
    event: { ...STORE_SAMPLE_ORDER, tracking: null, order_status_url: null },
  };
  lacks(sent(t.key, noLink).html, "alderandfinch.example/orders/");
  lacks(sent(t.key, noLink).html, "royalmail.com");
});

test("review request: stars with a review link, a reply ask without one", () => {
  const t = getStoreSampleTemplate("review-request-store")!;
  const sample = t.design.sampleData as Data;
  const out = sent(t.key, sample);
  assert.equal(out.subject, "How was your order, Maya?");
  has(out.text, "How was your order?", "Tap a star");
  has(out.html, `href="${String(sample.review_url)}/5"`);

  const { review_url: _drop, ...noReviewPage } = sample;
  const reply = sent(t.key, noReviewPage);
  finished(reply);
  has(reply.text, "Hit reply");
  lacks(reply.text, "Tap a star");
  lacks(reply.html, "/reviews/");
});

test("abandoned cart: the cart's lines, its total and the checkout link", () => {
  const t = getStoreSampleTemplate("abandoned-cart-store")!;
  const out = sent(t.key, t.design.sampleData as Data);
  has(out.text, "Waxed field jacket", "$275.00", "3 items", "Finish checking out");
  has(out.html, `href="${String(STORE_SAMPLE_CHECKOUT.checkout_url)}"`);
});

test("abandoned cart with no checkout link: both buttons go to the store (F23)", () => {
  const t = getStoreSampleTemplate("abandoned-cart-store")!;
  const sample = t.design.sampleData as Data;
  const event = { ...(sample.event as Data), checkout_url: null };
  const out = sent(t.key, { ...sample, event });
  finished(out);
  has(out.html, `href="${String(STORE_SAMPLE_CHECKOUT.store_url)}"`);
  lacks(out.html, String(STORE_SAMPLE_CHECKOUT.checkout_url));
  has(out.text, "Finish checking out");
});

test("with no contact name the greeting falls back", () => {
  for (const t of STORE_SAMPLE_TEMPLATES) {
    const { first_name: _drop, ...rest } = t.design.sampleData as Data;
    const out = sent(t.key, rest);
    finished(out);
    lacks(out.text, "Maya");
  }
});

// ---- 0, 1 and 25 line items ---------------------------------------------------------

test("0 items: the product block is hidden and the rest still sends", () => {
  for (const t of STORE_SAMPLE_TEMPLATES) {
    const out = sent(t.key, withItems(t.key, 0));
    finished(out);
    lacks(out.text, "Product 1", "What you ordered", "IN THIS PARCEL", "…and");
    lacks(out.html, "cdn.example");
  }
  has(sent("order-confirmation-store", withItems("order-confirmation-store", 0)).text, "$488.16");
  has(
    sent("abandoned-cart-store", withItems("abandoned-cart-store", 0)).text,
    "Finish checking out",
  );
});

test("1 item: one line, no overflow note; the review names the product", () => {
  for (const t of STORE_SAMPLE_TEMPLATES) {
    const out = sent(t.key, withItems(t.key, 1));
    finished(out);
    has(out.text, "Product 1");
    lacks(out.text, "Product 2", "…and");
    // The shipping notice lists the parcel as text; the others show the photo.
    if (t.key !== "shipping-confirmation-store") has(out.html, "https://cdn.example/p1.jpg");
  }
  has(
    sent("review-request-store", withItems("review-request-store", 1)).text,
    "How's the Product 1?",
  );
  // Line total = price × quantity; variant falls back to "One size" only when missing.
  has(
    sent("order-confirmation-store", withItems("order-confirmation-store", 1)).text,
    "Size 1",
    "$10.00",
  );
});

test("25 items: each design shows its cap and counts the rest", () => {
  const caps: Record<string, number> = {
    "order-confirmation-store": 20,
    "shipping-confirmation-store": 20,
    "review-request-store": 3,
    "abandoned-cart-store": 10,
  };
  for (const t of STORE_SAMPLE_TEMPLATES) {
    const cap = caps[t.key]!;
    const out = sent(t.key, withItems(t.key, 25));
    finished(out);
    has(out.text, `Product ${cap}`, `…and ${25 - cap} more`);
    lacks(out.text, `Product ${cap + 1}\n`, `Product ${cap + 1} `, "Product 25");
  }
});

test("an item without a photo gets no image", () => {
  // Item 3 of lineItems() has image_url null; items 1 and 2 have one.
  for (const key of ["order-confirmation-store", "review-request-store", "abandoned-cart-store"]) {
    const out = sent(key, withItems(key, 3));
    has(out.html, "https://cdn.example/p1.jpg", "https://cdn.example/p2.jpg");
    has(out.text, "Product 3");
    lacks(out.html, "p3.jpg", 'src=""', 'src="null"');
  }
  // Variant missing → "One size".
  has(sent("order-confirmation-store", withItems("order-confirmation-store", 2)).text, "One size");
});

// ---- a workspace's copy carries its store's name (O-4) ------------------------------

/** Render a design (not the registry's) with its own sample data. */
function renderDoc(doc: EmailDocument, subject: string) {
  const r = renderTemplateForSend({
    doc,
    subject,
    provided: doc.sampleData as Data,
    html: {},
    text: {},
    logic: { now: NOW, limits: ROOMY },
  });
  assert.equal(r.outcome, "rendered", JSON.stringify({ outcome: r.outcome, error: r.error }));
  return { subject: r.subject!, html: r.html!, text: r.text! };
}

/** Every `text` field of a design's blocks. */
function blockTexts(doc: EmailDocument): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object")
      for (const [k, x] of Object.entries(v)) {
        if (k === "text" && typeof x === "string") out.push(x);
        else walk(x);
      }
  };
  walk(doc.blocks);
  return out;
}

test("withStoreBrand: the store's name in the header and sign-off of every store design", () => {
  const signatures: Record<string, string> = {
    "order-confirmation-store": "The Cleo & Co. team",
    "shipping-confirmation-store": "Cleo & Co.",
    "review-request-store": "The Cleo & Co. team",
    "abandoned-cart-store": "Cleo & Co.",
  };
  for (const t of STORE_SAMPLE_TEMPLATES) {
    const before = blockTexts(t.design).filter((x) => x.includes(STORE_SAMPLE_BRAND));
    assert.ok(before.length >= 1, `${t.key}: the sample brand is in the design`);
    const copy = withStoreBrand(t.design, "Cleo & Co.");
    assert.deepEqual(
      blockTexts(copy).filter((x) => x.includes(STORE_SAMPLE_BRAND)),
      [],
      `${t.key}: no sample brand left in a text`,
    );
    const out = renderDoc(copy, t.subject);
    finished(out);
    has(out.text, signatures[t.key]!);
    // Plain text: the renderer escapes it once.
    has(out.html, "Cleo &amp; Co.");
    lacks(out.html, "Cleo &amp;amp; Co.", "Alder &amp; Finch");
    lacks(out.text, STORE_SAMPLE_BRAND);
    // The gallery's design is untouched: its preview keeps the sample.
    assert.ok(
      blockTexts(t.design).some((x) => x.includes(STORE_SAMPLE_BRAND)),
      t.key,
    );
  }
});

test("withStoreBrand changes text only: every tag, condition, loop and link stays", () => {
  for (const t of STORE_SAMPLE_TEMPLATES) {
    const copy = withStoreBrand(t.design, "Cleo");
    // The copy is the design with the brand swapped in text, nothing else.
    const expected = JSON.parse(
      JSON.stringify(t.design.blocks).split(STORE_SAMPLE_BRAND).join("Cleo"),
    ) as unknown;
    assert.deepEqual(copy.blocks, expected, t.key);
    const { sampleData: a, ...restA } = copy;
    const { sampleData: b, ...restB } = t.design;
    assert.deepEqual({ ...restA, blocks: null }, { ...restB, blocks: null }, t.key);
    // Sample data: only the footer's company name follows; products and links stay samples.
    const event = (a as Data).event as Data;
    assert.deepEqual(event, (b as Data).event);
    if ((b as Data).company_name !== undefined) assert.equal((a as Data).company_name, "Cleo");
  }
});

test("withStoreBrand: a name with tag marks or markup prints as written", () => {
  const t = getStoreSampleTemplate("order-confirmation-store")!;
  const tagged = renderDoc(withStoreBrand(t.design, "{{ first_name }} {% if x %}Shop"), t.subject);
  has(tagged.text, "The {{ first_name }} {% if x %}Shop team");
  lacks(tagged.text, "The Maya");
  // Its own raw tags can't end the wrapper early.
  const sneaky = renderDoc(withStoreBrand(t.design, "A{% endraw %}{{ first_name }}"), t.subject);
  has(sneaky.text, "The A{{ first_name }} team");
  // Nor can raw tags nested so that removing one builds another (verifiers on #2058).
  for (const nested of [
    "A{% end{% raw %}raw %}{{ first_name }}{% ra{% raw %}w %}",
    "{%{% raw %} endraw %}{% skip 'x' %}{%{% raw %} raw %}",
    "B{% en{% end{% raw %}raw %}draw %}{{ first_name }}",
  ]) {
    const r = renderDoc(withStoreBrand(t.design, nested), t.subject);
    lacks(r.text, "The Maya", "endraw");
    assert.match(r.text, /The [^\n]*(\{\{ first_name \}\}|\{% skip 'x' %\})[^\n]* team/, nested);
  }
  const markup = renderDoc(withStoreBrand(t.design, "<b>Bold</b> & Co"), t.subject);
  has(markup.html, "&lt;b&gt;Bold&lt;/b&gt; &amp; Co");
  lacks(markup.html, "<b>Bold</b>");
});

test("withStoreBrand: no name keeps the design; a long one is cut", () => {
  const t = getStoreSampleTemplate("abandoned-cart-store")!;
  for (const none of [null, undefined, "", "   ", STORE_SAMPLE_BRAND]) {
    assert.equal(withStoreBrand(t.design, none), t.design, String(none));
  }
  assert.equal(storeBrandText("  Cleo \n &\tCo  "), "Cleo & Co");
  const long = "x".repeat(STORE_BRAND_NAME_MAX + 20);
  assert.equal(storeBrandText(long)!.length, STORE_BRAND_NAME_MAX);
  assert.ok(blockTexts(withStoreBrand(t.design, long)).includes("x".repeat(STORE_BRAND_NAME_MAX)));
});
