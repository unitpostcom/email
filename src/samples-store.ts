// "For your store" samples (M3, T24 + T33; docs/product/commerce SPEC §10): the
// library's order confirmation, shipping confirmation, review request and
// abandoned cart, bound to the canonical commerce events a connected store
// sends (SPEC §3.2, packages/contracts integrations-shopify.ts). Same visual
// design as the static samples they come from (same palette, same bands, same
// copy where the copy still fits); what changes is that the product lines are
// a Loop over `event.line_items`, and the totals, order number and links come
// from the event.
//
// Template language v2 (DYNAMIC_TEMPLATES.md): an automation's send step maps
// the trigger event's data whole (`{ event: "event.data" }`), so every tag
// reads `event.*`. Each design carries `sampleData` in the canonical shape,
// so the editor preview, thumbnails and test sends show a finished email.
//
// Kept OUT of SAMPLE_TEMPLATES on purpose: the static designs stay exactly as
// they are for everyone, and these show only where the workspace has the
// `commerce` capability (a connected store). Not part of the public npm
// surface (exported from index.ts, not public.ts).

import {
  BRAND,
  bands,
  band,
  column,
  divider,
  FIRST_NAME,
  FOOTER_VARS,
  h2,
  icon,
  image,
  palette,
  row,
  sampleDocument,
  section,
  spacer,
  starRow,
  stockSquare,
  text,
  type BandBlock,
  type BrandPalette,
  type SampleTemplate,
} from "./sample-kit";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { SAMPLE_TEMPLATES } from "./samples";

type B = BandBlock;

/**
 * The fictional brand every store design is written for (sample-kit.ts: a
 * sample is the start of a customer's email, never ours). A workspace's copy
 * carries its own store's name instead (withStoreBrand, O-4); the gallery's
 * preview keeps this one.
 */
export const STORE_SAMPLE_BRAND = "Alder & Finch";

const SHOP = "https://alderandfinch.example";
const ADDRESS = "14 Harbour Lane, Bristol BS1 4QA";
const COMPANY = { company_name: STORE_SAMPLE_BRAND, company_address: ADDRESS };

/** The greeting every store sample uses: the contact's first name, or "there". */
const FIRST = '{{ first_name | default: "there" }}';
/**
 * An amount in the event's own currency, the buyer's (S-16: a store selling in
 * several currencies charges each buyer in theirs; the workspace's when the
 * event has none).
 */
const money = (path: string) => `{{ ${path} | money: event.currency }}`;

// ---------------------------------------------------------------------------
// Canonical sample data (SPEC §3.2 shapes)
// ---------------------------------------------------------------------------

type LineItem = Record<string, unknown>;

const item = (
  n: number,
  title: string,
  variant: string | null,
  quantity: number,
  price: number,
  photo: Parameters<typeof stockSquare>[0],
  extra: Record<string, unknown> = {},
): LineItem => ({
  product_id: `gid://shopify/Product/70010${n}`,
  variant_id: `gid://shopify/ProductVariant/80010${n}`,
  title,
  variant_title: variant,
  quantity,
  price,
  image_url: stockSquare(photo),
  url: `${SHOP}/products/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
  sku: `AF-${n}${n}${n}`,
  vendor: STORE_SAMPLE_BRAND,
  ...extra,
});

/** The order the order and fulfilment samples show (commerce.order.placed / .fulfilled). */
export const STORE_SAMPLE_ORDER = {
  order_id: "gid://shopify/Order/5551234",
  order_number: "#1042",
  total: 488.16,
  subtotal: 452,
  discounts: 0,
  shipping: 0,
  tax: 36.16,
  // The buyer's currency, which every amount above is in; the store's own
  // total and currency (S-16) are what revenue counts, the same here.
  currency: "USD",
  shop_total: 488.16,
  shop_currency: "USD",
  item_count: 4,
  line_items: [
    item(1, "Court sneaker", "Tan / EU 42", 1, 128, "sneakerTan", {
      product_type: "Shoes",
      collections: ["autumn"],
    }),
    item(2, "Linen crew tee", "Sand / M", 2, 42, "tee", {
      product_type: "Shirts",
      collections: ["autumn", "basics"],
    }),
    item(3, "Field watch", "Steel / 38 mm", 1, 240, "watch", {
      product_type: "Watches",
      collections: ["accessories"],
    }),
  ],
  discount_codes: [],
  source: "web",
  is_first_order: true,
  order_status_url: `${SHOP}/orders/5551234/status`,
  admin_url: "https://admin.shopify.com/store/alder-and-finch/orders/5551234",
  shipping_country: "GB",
  shipping_city: "Bristol",
};

/** The order once it ships (commerce.order.fulfilled): its parcel's tracking (F4). */
export const STORE_SAMPLE_FULFILLED_ORDER = {
  ...STORE_SAMPLE_ORDER,
  tracking: [
    {
      company: "Royal Mail",
      number: "RM123456785GB",
      url: "https://www.royalmail.com/track-your-item#/tracking-results/RM123456785GB",
    },
  ],
};

/** The checkout the abandoned-cart sample shows (commerce.checkout.abandoned). */
export const STORE_SAMPLE_CHECKOUT = {
  checkout_token: "c1a2b3d4e5",
  checkout_url: `${SHOP}/checkouts/c1a2b3d4e5/recover?key=demo`,
  store_url: SHOP,
  total: 275,
  currency: "USD",
  item_count: 3,
  line_items: [
    item(4, "Linen crew tee", "Sand / M", 1, 38, "tee"),
    item(5, "Waxed field jacket", "Olive / M", 1, 165, "jacket"),
    item(6, "Canvas low-top", "Tan / 9", 1, 72, "sneakerTan"),
  ],
  discount_codes: [],
  accepts_marketing: true,
};

// ---------------------------------------------------------------------------
// Logic blocks (template language v2)
// ---------------------------------------------------------------------------

let seq = 0;
const lid = () => `store-logic-${++seq}`; // renumbered by withStableIds

const loop = (each: string, children: B[], max: number): B => ({
  type: "loop",
  id: lid(),
  each,
  as: "item",
  max,
  children,
});
const when = (...branches: Array<[string | null, B[]]>): B => ({
  type: "condition",
  id: lid(),
  branches: branches.map(([cond, children]) => (cond ? { if: cond, children } : { children })),
});

/** "…and 5 more": a Loop shows `max` items; the rest are counted. */
const andMore = (p: BrandPalette, max: number, align: "left" | "center" = "left"): B =>
  when([
    `event.line_items.size > ${max}`,
    [
      band(
        [
          text(`…and {{ event.line_items.size | minus: ${max} }} more`, {
            align,
            fontSize: 13,
            color: p.muted,
            marginBottom: 0,
          }),
        ],
        { paddingY: 6 },
      ),
    ],
  ]);

/** The line's variant (a default when it has none) and, over one, how many. */
const META =
  '{{ item.variant_title | default: "One size" }}{% if item.quantity > 1 %} · ×{{ item.quantity }}{% endif %}';

/**
 * One order line, data-bound: the static samples' productLine (thumbnail,
 * name and variant, price) with the image only when the item has one. A
 * Condition can't hold a column, so it chooses between the two rows.
 */
function productLines(p: BrandPalette, max: number, price: string): B[] {
  const name = text("{{ item.title }}", {
    fontSize: 15,
    fontWeight: "600",
    color: p.ink,
    marginBottom: 2,
  });
  const meta = text(META, { fontSize: 13, color: p.muted, marginBottom: 0 });
  const amount = text(price, {
    align: "right",
    fontSize: 15,
    fontWeight: "600",
    color: p.ink,
    marginBottom: 0,
  });
  const middle = { paddingX: 0, customCss: "vertical-align: middle" };
  const line = (withImage: boolean) =>
    row(
      [
        ...(withImage
          ? [
              column(
                [
                  image("{{ item.image_url }}", "{{ item.title }}", {
                    width: 64,
                    height: 64,
                    borderRadius: 10,
                    objectFit: "cover",
                  }),
                ],
                15,
                { paddingX: 0, customCss: "width: 76px; vertical-align: middle" },
              ),
            ]
          : []),
        column([{ ...name }, { ...meta }], withImage ? 60 : 75, middle),
        column([{ ...amount }], 25, middle),
      ],
      { paddingX: 32, paddingY: 10, columnGap: 0, stackOnMobile: false },
    );
  return [
    loop(
      "event.line_items",
      [when(["item.image_url != blank", [line(true)]], [null, [line(false)]])],
      max,
    ),
    andMore(p, max),
  ];
}

/**
 * bands.summary with conditional lines: a line's label and its value sit in
 * two columns, so the same condition wraps each half (keyed by the line's
 * label; its `value` in `c.lines` is a placeholder the rule replaces).
 */
function summaryWith(
  p: BrandPalette,
  c: Parameters<typeof bands.summary>[1],
  rules: Record<string, { if: string; value: string; otherwise?: string }>,
): B[] {
  const out = bands.summary(p, c);
  const [labels, values] = (out[0] as B).columns as [B, B];
  labels.children = (labels.children as B[]).map((cell) => {
    const rule = rules[String(cell.text)];
    // A line with an "otherwise" always shows its label.
    return rule && rule.otherwise === undefined ? when([rule.if, [cell]]) : cell;
  });
  values.children = (values.children as B[]).map((cell) => {
    const line = c.lines.find((l) => l.value === cell.text);
    const rule = line ? rules[line.label] : undefined;
    if (!rule) return cell;
    const shown = { ...cell, text: rule.value };
    return rule.otherwise === undefined
      ? when([rule.if, [shown]])
      : when([rule.if, [shown]], [null, [{ ...cell, text: rule.otherwise }]]);
  });
  return out;
}

// ---------------------------------------------------------------------------
// Order confirmation (transactional, terracotta) — commerce.order.placed
// ---------------------------------------------------------------------------

const orderConfirmation = ((): SampleTemplate => {
  const p = palette("terracotta");
  const brand = { name: STORE_SAMPLE_BRAND };
  return {
    key: "order-confirmation-store",
    name: "Order confirmation",
    category: "transactional",
    subject: "Order {{ event.order_number }} confirmed",
    sampleValues: {},
    design: storeDocument(
      sampleDocument({
        key: "order-store",
        category: "transactional",
        previewText:
          "Thanks, " +
          FIRST +
          '. Order {{ event.order_number }} is confirmed: {{ event.item_count }} {{ event.item_count | pluralize: "item", "items" }}, ' +
          money("event.total") +
          ".",
        palette: p,
        variables: [FIRST_NAME],
        blocks: [
          ...bands.headerWordmark(p, brand, { label: "Order {{ event.order_number }}" }),
          ...bands.heroStatus(p, {
            icon: "shopping-bag",
            overline: "Order confirmed",
            title: `Thanks for your order, ${FIRST}`,
            line: "We're getting it ready now. You'll get another email with tracking the moment it ships.",
          }),
          divider(p.border),
          // Nothing to list: the block goes, the rest of the email stays.
          when([
            "event.line_items != empty",
            [
              spacer(18),
              band([h2("What you ordered", p.ink, { marginBottom: 0 })], { paddingY: 0 }),
              spacer(6),
              ...productLines(
                p,
                20,
                "{{ item.price | times: item.quantity | money: event.currency }}",
              ),
            ],
          ]),
          spacer(12),
          ...summaryWith(
            p,
            {
              heading: "Order summary",
              meta: '{{ event.item_count }} {{ event.item_count | pluralize: "item", "items" }}',
              lines: [
                { label: "Subtotal", value: money("event.subtotal") },
                { label: "Discount", value: "discount" },
                { label: "Shipping", value: "shipping" },
                { label: "Tax", value: money("event.tax") },
              ],
              total: { label: "Total charged", value: money("event.total") },
            },
            {
              Discount: { if: "event.discounts > 0", value: `−${money("event.discounts")}` },
              Shipping: {
                if: "event.shipping > 0",
                value: money("event.shipping"),
                otherwise: "Free",
              },
            },
          ),
          when([
            "event.shipping_city != blank",
            bands.eventDetails(p, {
              title: "Delivery",
              rows: [
                {
                  icon: "map-pin",
                  label: "Ships to",
                  // An order can name a city without a country: printed
                  // only when it has one (verifier on #1990).
                  value:
                    "{{ event.shipping_city }}{% if event.shipping_country != blank %}, {{ event.shipping_country }}{% endif %}",
                },
              ],
            }),
          ]),
          when([
            "event.order_status_url != blank",
            bands.buttonBand(p, {
              cta: { label: "View your order", href: "{{ event.order_status_url }}" },
              note: "Need to change the address? You can until it ships.",
            }),
          ]),
          ...bands.signoff(p, {
            help: "Questions about your order? Reply to this email and a real person will help.",
            signature: `The ${STORE_SAMPLE_BRAND} team`,
          }),
        ],
      }),
      { first_name: "Maya", event: STORE_SAMPLE_ORDER },
    ),
  };
})();

// ---------------------------------------------------------------------------
// Shipping confirmation (transactional) — commerce.order.fulfilled
// The original-set design (samples.ts), with its rows bound to the order.
// ---------------------------------------------------------------------------

const shippingConfirmation = ((): SampleTemplate => {
  const base = SAMPLE_TEMPLATES.find((t) => t.key === "shipping-confirmation");
  if (!base) throw new Error('samples-store: no "shipping-confirmation" sample to bind');
  const doc = structuredClone(base.design) as EmailDocument;
  const blocks = doc.blocks as unknown as B[];
  const at = (id: string) => {
    const i = blocks.findIndex((b) => b.id === id);
    if (i < 0) throw new Error(`samples-store: shipping-confirmation has no block ${id}`);
    return i;
  };
  const body = blocks[at("ship-4")]!;
  body.text = `Good news, ${FIRST}: order {{ event.order_number }} is on its way. Here are the details.`;
  // The detail card: order, what's in it, the total (the last line is the bold one).
  const card = blocks[at("ship-kv-1")]!;
  const [labels, values] = card.columns as [B, B];
  const rows: Array<[string, string]> = [
    ["Order", "{{ event.order_number }}"],
    ["Items", '{{ event.item_count }} {{ event.item_count | pluralize: "item", "items" }}'],
    ["Total", money("event.total")],
  ];
  (labels.children as B[]).forEach((c, i) => (c.text = rows[i]![0]));
  (values.children as B[]).forEach((c, i) => (c.text = rows[i]![1]));
  // What's in the parcel, under the card; nothing when the order lists nothing.
  const muted = (t: string): B => ({
    type: "text",
    id: lid(),
    align: "center",
    fontSize: 14,
    color: BRAND.muted,
    text: t,
    marginBottom: 6,
  });
  const contents = when([
    "event.line_items != empty",
    [
      { type: "spacer", id: lid(), height: 16 },
      {
        type: "text",
        id: lid(),
        align: "center",
        fontSize: 13,
        color: BRAND.muted,
        letterSpacing: 1,
        fontWeight: "600",
        text: "IN THIS PARCEL",
        marginBottom: 8,
      },
      loop(
        "event.line_items",
        [
          muted(
            '{{ item.quantity }} × {{ item.title }} ({{ item.variant_title | default: "One size" }})',
          ),
        ],
        20,
      ),
      when([
        "event.line_items.size > 20",
        [muted("…and {{ event.line_items.size | minus: 20 }} more")],
      ]),
    ],
  ]);
  // The parcel's tracking, from the store's fulfillments (F4): the carrier and
  // number of each; nothing when the store added none.
  const tracking = when([
    "event.tracking.size > 0",
    [
      { type: "spacer", id: lid(), height: 16 },
      {
        type: "text",
        id: lid(),
        align: "center",
        fontSize: 13,
        color: BRAND.muted,
        letterSpacing: 1,
        fontWeight: "600",
        text: "TRACKING",
        marginBottom: 8,
      },
      loop(
        "event.tracking",
        [
          muted(
            '{{ item.company | default: "Carrier" }}: {{ item.number | default: "see the link" }}',
          ),
        ],
        10,
      ),
    ],
  ]);
  blocks.splice(at("ship-kv-1") + 1, 0, contents, tracking);
  // The button follows the parcel: the carrier's tracking page when the store
  // added one, else the store's order status page, which shows the shipment.
  const buttonAt = at("ship-7");
  const button = blocks[buttonAt]!;
  button.href = "{{ event.tracking.first.url | default: event.order_status_url }}";
  blocks[buttonAt] = when([
    "event.tracking.first.url != blank or event.order_status_url != blank",
    [button],
  ]);
  return {
    key: "shipping-confirmation-store",
    name: "Shipping confirmation",
    category: "transactional",
    subject: "Your order {{ event.order_number }} has shipped",
    sampleValues: {},
    design: storeDocument(
      EmailDocumentSchema.parse({
        ...doc,
        previewText: "Order {{ event.order_number }} is on the way. Track it any time.",
        // first_name is the contact's; the rest comes from the event.
        variables: doc.variables.filter((v) => v.name === "first_name"),
        blocks: renumber("ship-store", blocks),
      }),
      { first_name: "Maya", event: STORE_SAMPLE_FULFILLED_ORDER },
    ),
  };
})();

// ---------------------------------------------------------------------------
// Review request (marketing, rose) — commerce.order.fulfilled, a week later
// ---------------------------------------------------------------------------

const reviewRequest = ((): SampleTemplate => {
  const p = palette("rose");
  const product = (withImage: boolean): B =>
    band(
      [
        section(
          [
            withImage
              ? image("{{ item.image_url }}", "{{ item.title }}", {
                  width: 96,
                  height: 96,
                  borderRadius: 12,
                  objectFit: "cover",
                  align: "center",
                  marginBottom: 12,
                })
              : { ...icon("shirt", "soft", { align: "center", marginBottom: 12 }) },
            text("{{ item.title }}", {
              align: "center",
              fontSize: 17,
              fontWeight: "600",
              color: p.ink,
              marginBottom: 4,
            }),
            text(
              '{{ item.variant_title | default: "One size" }} · Order {{ event.order_number }}',
              {
                align: "center",
                fontSize: 13,
                color: p.muted,
                marginBottom: 0,
              },
            ),
          ],
          {
            backgroundColor: p.tint,
            paddingX: 24,
            paddingY: 22,
            border: { width: 1, style: "solid", color: p.border, radius: 14 },
          },
        ),
      ],
      { paddingY: 6 },
    );
  return {
    key: "review-request-store",
    name: "Review request",
    category: "marketing",
    subject: `How was your order, ${FIRST}?`,
    sampleValues: {},
    design: storeDocument(
      sampleDocument({
        key: "review-store",
        category: "marketing",
        previewText: "A quick word on your order {{ event.order_number }}? It takes ten seconds.",
        palette: p,
        variables: [FIRST_NAME, ...FOOTER_VARS],
        blocks: [
          ...bands.headerWordmark(
            p,
            { name: STORE_SAMPLE_BRAND },
            { label: "Order {{ event.order_number }}" },
          ),
          ...bands.heroHeadline(p, {
            overline: "A week in",
            title:
              "{% if event.line_items.size == 1 %}How's the {{ event.line_items.first.title }}?{% else %}How was your order?{% endif %}",
            lead: `Hi ${FIRST}, you've had it a week now. A quick rating helps the next person decide, and tells us what to make more of.`,
          }),
          when([
            "event.line_items != empty",
            [
              loop(
                "event.line_items",
                [when(["item.image_url != blank", [product(true)]], [null, [product(false)]])],
                3,
              ),
              andMore(p, 3, "center"),
            ],
          ]),
          spacer(24),
          // The rating links go to the store's review page, which the
          // automation's send step supplies as `review_url` (a review app's
          // page, or the store's own). Without one the email asks for a reply
          // instead, so it still sends: no store event carries a review link.
          when(
            [
              "review_url != blank",
              [
                band(
                  [
                    text("Tap a star to rate it", {
                      align: "center",
                      fontSize: 14,
                      fontWeight: "600",
                      color: p.ink,
                      marginBottom: 0,
                    }),
                  ],
                  { paddingY: 0 },
                ),
                spacer(12),
                // The rating is the last path segment of the review page's
                // link ({{ review_url }}/1 … /5), as in the static design.
                starRow("{{ review_url }}"),
                spacer(24),
                ...bands.buttonBand(p, {
                  cta: { label: "Write a short review", href: "{{ review_url }}" },
                  align: "center",
                  note: "Two sentences is plenty. Photos are welcome.",
                }),
              ],
            ],
            [
              null,
              [
                band(
                  [
                    text("Hit reply and tell us in a sentence or two. A person reads every one.", {
                      align: "center",
                      fontSize: 15,
                      color: p.ink,
                      marginBottom: 0,
                    }),
                  ],
                  { paddingY: 8 },
                ),
                spacer(24),
              ],
            ],
          ),
          ...bands.signoff(p, {
            help: "Something not right with it? Reply to this email first and we'll make it right.",
            signature: `The ${STORE_SAMPLE_BRAND} team`,
          }),
        ],
      }),
      {
        first_name: "Maya",
        review_url: `${SHOP}/reviews/5551234`,
        event: STORE_SAMPLE_ORDER,
        ...COMPANY,
      },
    ),
  };
})();

// ---------------------------------------------------------------------------
// Abandoned cart (marketing, forest) — commerce.checkout.abandoned
// ---------------------------------------------------------------------------

const abandonedCart = ((): SampleTemplate => {
  const p = palette("forest");
  return {
    key: "abandoned-cart-store",
    name: "Abandoned cart",
    category: "marketing",
    subject: "You left something behind",
    sampleValues: {},
    design: storeDocument(
      sampleDocument({
        key: "cart-store",
        category: "marketing",
        previewText:
          '{{ event.item_count }} {{ event.item_count | pluralize: "item is", "items are" }} still in your cart.',
        palette: p,
        variables: [FIRST_NAME, ...FOOTER_VARS],
        blocks: [
          ...bands.headerCentered(p, { name: STORE_SAMPLE_BRAND }),
          ...bands.heroHeadline(p, {
            overline: "Still in your cart",
            title: "You left something behind",
            lead: `Hi ${FIRST}, your cart is waiting. We've held it for you, but popular sizes do sell out.`,
            // F23: a checkout from a draft-order invoice may have no cart link.
            cta: {
              label: "Back to my cart",
              href: "{{ event.checkout_url | default: event.store_url }}",
            },
          }),
          when([
            "event.line_items != empty",
            productLines(p, 10, "{{ item.price | times: item.quantity | money: event.currency }}"),
          ]),
          spacer(12),
          ...bands.summary(p, {
            heading: "Your cart",
            meta: '{{ event.item_count }} {{ event.item_count | pluralize: "item", "items" }}',
            lines: [],
            total: { label: "Total", value: money("event.total") },
          }),
          ...bands.buttonBand(p, {
            cta: {
              label: "Finish checking out",
              href: "{{ event.checkout_url | default: event.store_url }}",
            },
            note: "Free delivery and 30-day returns on everything.",
          }),
          ...bands.signoff(p, {
            help: "Size question? Reply and a person from the shop will answer.",
            signature: STORE_SAMPLE_BRAND,
          }),
        ],
      }),
      { first_name: "Maya", event: STORE_SAMPLE_CHECKOUT, ...COMPANY },
    ),
  };
})();

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

/** A sample's document as language v2 with its canonical sample data. */
function storeDocument(doc: EmailDocument, sampleData: Record<string, unknown>): EmailDocument {
  return EmailDocumentSchema.parse({ ...doc, language: "v2", sampleData });
}

/** Stable ids, `${prefix}-${n}`, through children, columns and branches. */
function renumber(prefix: string, list: B[]): EmailDocument["blocks"] {
  let n = 0;
  const walk = (xs: B[]): B[] =>
    xs.map((b) => {
      const out: B = { ...b, id: `${prefix}-${++n}` };
      if (Array.isArray(b.children)) out.children = walk(b.children as B[]);
      if (Array.isArray(b.columns)) out.columns = walk(b.columns as B[]);
      if (Array.isArray(b.branches))
        out.branches = (b.branches as { children: B[] }[]).map((br) => ({
          ...br,
          children: walk(br.children),
        }));
      return out;
    });
  return walk(list) as unknown as EmailDocument["blocks"];
}

// ---------------------------------------------------------------------------
// A workspace's copy carries its store's name (O-4, owner 2026-12-14)
// ---------------------------------------------------------------------------

/** At most this many characters of a store's name go into a design. */
export const STORE_BRAND_NAME_MAX = 80;

/** A name as it goes into a design: one line, trimmed, cut by code points; null when blank. */
export function storeBrandText(name: string | null | undefined): string | null {
  const clean = (name ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  const chars = Array.from(clean);
  return chars.length <= STORE_BRAND_NAME_MAX
    ? clean
    : chars.slice(0, STORE_BRAND_NAME_MAX).join("").trimEnd();
}

const TAG_MARK = /\{\{|\{%|%\}|\}\}/;
const RAW_TAG = /\{%-?\s*(?:end)?raw\s*-?%\}/g;

/**
 * The name as literal text in a text field. Text fields are plain text (the
 * renderer escapes them for HTML), so `&` and `<` stay as they are. In
 * template language v2 the field is read for tags, so a name that holds tag
 * marks is wrapped in `{% raw %}` (any raw tag of its own removed first) and
 * prints as written; in v1 its braces are dropped. The removal repeats until
 * none is left: one pass turned `{% end{% raw %}raw %}` into `{% endraw %}`,
 * which closed the wrapper early (both verifiers on #2058). A name is at most
 * STORE_BRAND_NAME_MAX characters and each pass removes a tag, so it stops.
 */
function literalName(name: string, language: EmailDocument["language"]): string {
  if (!TAG_MARK.test(name)) return name;
  if (language !== "v2") return name.replace(/[{}]/g, "");
  let literal = name;
  for (let prev = ""; literal !== prev;) {
    prev = literal;
    literal = literal.replace(RAW_TAG, "");
  }
  return `{% raw %}${literal}{% endraw %}`;
}

function replaceInTexts<T>(value: T, from: string, to: string): T {
  if (Array.isArray(value)) return value.map((v) => replaceInTexts(v, from, to)) as T;
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] =
      k === "text" && typeof v === "string" ? v.split(from).join(to) : replaceInTexts(v, from, to);
  }
  return out as T;
}

/**
 * A store design with the workspace's store name in place of the sample brand
 * (STORE_SAMPLE_BRAND): the header wordmark and the sign-off ("The Alder &
 * Finch team") in its blocks, and the sample footer's `company_name` in its
 * sample data. Only text fields change: no tag, condition, loop or link is
 * touched, and the sample products and links stay sample data (a send reads
 * the event's). The design itself is unchanged when there is no name.
 * Every path that copies a store design into a workspace (the template
 * gallery, a blueprint's templates, `/v1` from-library and so MCP, the CLI,
 * the SDKs and Ask Unit, the editor's picker) goes through this.
 */
export function withStoreBrand(doc: EmailDocument, name: string | null | undefined): EmailDocument {
  const plain = storeBrandText(name);
  if (!plain || plain === STORE_SAMPLE_BRAND) return doc;
  const blocks = replaceInTexts(doc.blocks, STORE_SAMPLE_BRAND, literalName(plain, doc.language));
  const sample = doc.sampleData;
  const sampleData =
    sample && sample.company_name === STORE_SAMPLE_BRAND
      ? { ...sample, company_name: plain }
      : sample;
  return EmailDocumentSchema.parse({ ...doc, blocks, ...(sampleData ? { sampleData } : {}) });
}

/**
 * The "for your store" samples, keyed `<static key>-store`. Each names the
 * static sample it is a variant of and the canonical event it reads.
 */
export type StoreSampleTemplate = SampleTemplate & {
  /** The static library sample this is the data-bound variant of. */
  baseKey: string;
  /** The canonical event whose data it reads as `event.*` (SPEC §3.2). */
  event: string;
};

export const STORE_SAMPLE_TEMPLATES: readonly StoreSampleTemplate[] = [
  { ...orderConfirmation, baseKey: "order-confirmation", event: "commerce.order.placed" },
  { ...shippingConfirmation, baseKey: "shipping-confirmation", event: "commerce.order.fulfilled" },
  { ...reviewRequest, baseKey: "review-request", event: "commerce.order.fulfilled" },
  { ...abandonedCart, baseKey: "abandoned-cart", event: "commerce.checkout.abandoned" },
];

export function getStoreSampleTemplate(key: string): StoreSampleTemplate | undefined {
  return STORE_SAMPLE_TEMPLATES.find((t) => t.key === key);
}
