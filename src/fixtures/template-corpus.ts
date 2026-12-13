import { parseTsxDocument } from "../codec";
import { parseDocument, type EmailDocument } from "../schema";
import { textToSimpleDocument } from "../simple-text";

// Templates as customers wrote them before template logic (language v1),
// built the way each editor stores them: Design (tsx), Simple (text) and Code
// (one HTML block). template-corpus.test.ts renders every one with the send
// renderer and checks three things (DYNAMIC_TEMPLATES.md §8.3):
//
// - a stored v1 template sends exactly what it sent before template logic
//   existed (template-corpus-v1-dev.json holds hashes rendered by the code on
//   `dev` before M1, with the same data),
// - upgrading it to v2 sends the same again,
// - and nothing in it is read as logic.
//
// `devData` marks the data sets the code before M1 could take (text and
// numbers only); the others pass JSON, which only v2 reads as lists and
// objects.

export type CorpusInputs = {
  provided?: Record<string, unknown>;
  contact?: Record<string, string | number>;
  defaults?: Record<string, string | number>;
  devData?: boolean;
};

export type V1CorpusCase = {
  name: string;
  editor: "design" | "simple" | "code";
  doc: EmailDocument;
  subject: string;
  fromName?: string;
  data: CorpusInputs[];
};

const BRANDING = { company_name: "Acme Goods", company_address: "1 Main St, Oslo" };

function tsx(code: string): EmailDocument {
  const { doc } = parseTsxDocument(code);
  if (doc.language !== undefined) throw new Error(`fixture is not v1: ${code.slice(0, 40)}`);
  return doc;
}

function simple(text: string): EmailDocument {
  return textToSimpleDocument(text);
}

function code(html: string, extra: Record<string, unknown> = {}): EmailDocument {
  return parseDocument({
    version: 1,
    category: "transactional",
    previewText: "",
    theme: {},
    variables: [],
    blocks: [{ type: "html", id: "code", html }],
    ...extra,
  });
}

export const V1_CORPUS: V1CorpusCase[] = [
  {
    name: "welcome (Simple)",
    editor: "simple",
    doc: simple(
      "Hi {{first_name}},\n\nWelcome to {{company_name}}! You're on the {{plan}} plan.\n\nReply to this email any time.\n\nThe {{company_name}} team",
    ),
    subject: "Welcome, {{first_name}}",
    data: [
      { provided: { ...BRANDING, plan: "Pro" }, contact: { first_name: "Ana" }, devData: true },
      {
        provided: { ...BRANDING, plan: "Free" },
        contact: {},
        defaults: { first_name: "there" },
        devData: true,
      },
    ],
  },
  {
    name: "password reset (Design: heading, code, button link)",
    editor: "design",
    doc: tsx(`<Email category="transactional"><Section padding-x={32} padding-y={32}>
<Heading level={1}>Reset your password</Heading>
<Text>Hi {{first_name}}, use this code or the button below. It expires in {{minutes}} minutes.</Text>
<Code>{{code}}</Code>
<Button href="{{reset_url}}">Reset password</Button>
</Section></Email>`),
    subject: "Your reset code: {{code}}",
    data: [
      {
        provided: {
          code: "482913",
          minutes: 15,
          reset_url: "https://app.acme.test/reset?t=abc&u=1",
        },
        contact: { first_name: "Ana" },
        devData: true,
      },
    ],
  },
  {
    name: "receipt with dotted names (Design)",
    editor: "design",
    doc: tsx(`<Email><Section padding-x={24} padding-y={24}>
<Heading level={2}>Order {{order.id}}</Heading>
<Text>First item: {{items.0.title}} at {{items.0.price}}</Text>
<Text>Second item: {{items.1.title}} at {{items.1.price}}</Text>
<Text><strong>Total: {{order.total}}</strong></Text>
</Section></Email>`),
    subject: "Receipt for order {{order.id}}",
    data: [
      {
        provided: {
          "order.id": "1042",
          "order.total": "$59.50",
          "items.0.title": "Mug",
          "items.0.price": "$18.00",
          "items.1.title": "Tote <b>",
          "items.1.price": "$23.50",
        },
        devData: true,
      },
      {
        provided: {
          order: { id: 1042, total: "$59.50" },
          items: [
            { title: "Mug", price: "$18.00" },
            { title: "Tote <b>", price: "$23.50" },
          ],
        },
      },
    ],
  },
  {
    name: "newsletter (Design: image, markdown, list)",
    editor: "design",
    doc: tsx(`<Email category="marketing"><Section padding-x={32} padding-y={24}>
<Image src="https://cdn.acme.test/{{hero}}.png" alt="{{hero_alt}}" />
<Markdown>**Hi {{first_name}}**, here's what's new. Read [the post]({{post_url}}).</Markdown>
<List><li>{{item_one}}</li><li>{{item_two}}</li></List>
</Section></Email>`),
    subject: "{{first_name}}, what's new at {{company_name}}",
    data: [
      {
        provided: {
          ...BRANDING,
          hero: "winter-sale",
          hero_alt: "Winter sale: 30% off",
          post_url: "https://blog.acme.test/winter?utm=email&x=1",
          item_one: "New boots",
          item_two: "Socks & scarves",
          unsubscribe_url: "https://u.acme.test/unsub/abc",
        },
        contact: { first_name: "Ana" },
        devData: true,
      },
    ],
  },
  {
    name: "Code template: values in HTML stay HTML",
    editor: "code",
    doc: code(
      `<table role="presentation" width="100%"><tr><td style="padding:24px"><p>Hi {{name}},</p><div>{{snippet}}</div><a href="{{url}}" style="color:#0a66c2">Open your account</a></td></tr></table>`,
    ),
    subject: "Hi {{name}}",
    data: [
      {
        provided: {
          name: "O'Brien & <3",
          snippet: "<b>Bold</b> offer",
          url: "https://app.acme.test/a?b=1&c=2",
        },
        devData: true,
      },
    ],
  },
  {
    name: "imported Handlebars (SendGrid) prints as written",
    editor: "code",
    doc: code(
      `<p>{{#if vip}}VIP member{{/if}}</p><p>{{{promo_html}}}</p><p>Hi {{first_name}}</p>{{#each items}}<span>item</span>{{/each}}<p>{{> footer}}</p>`,
    ),
    subject: "{{#if vip}}VIP{{/if}} news for {{first_name}}",
    data: [{ contact: { first_name: "Ana" }, provided: { vip: "true" }, devData: true }],
  },
  {
    name: "Mailchimp merge tags print as written (Simple)",
    editor: "simple",
    doc: simple("Hello *|FNAME|*,\n\nYour code is *|COUPON|*. Also {{first_name}}."),
    subject: "*|FNAME|*, a gift",
    data: [{ contact: { first_name: "Ana" }, devData: true }],
  },
  {
    name: "Liquid-looking text in a v1 template prints as written",
    editor: "simple",
    doc: simple(
      "Use {% if vip %}code VIP{% endif %} at checkout.\n\nType {{ name | upcase }} to shout, or {{name}} to say it.\n\n{% comment %}not a comment{% endcomment %} {%- tag -%} {{- name -}}",
    ),
    subject: "{{ name | upcase }}: {{name}}",
    data: [{ provided: { name: "ana" }, devData: true }],
  },
  {
    name: "contact fields with workspace defaults",
    editor: "design",
    doc: tsx(`<Email><Section padding-x={24} padding-y={24}>
<Text>Hi {{first_name}} {{last_name}},</Text>
<Text>Your company: {{company}}. Your email: {{email}}.</Text>
</Section></Email>`),
    subject: "For {{company}}",
    data: [
      {
        contact: {
          first_name: "Ana",
          last_name: "Lee",
          email: "ana@acme.test",
          company: "Lee & Co",
        },
        devData: true,
      },
      {
        contact: { first_name: "Ana", email: "ana@acme.test" },
        defaults: { company: "your team", last_name: "" },
        devData: true,
      },
    ],
  },
  {
    name: "campaign fallbacks fill only what the contact lacks",
    editor: "simple",
    doc: simple("Hey {{first_name}}, the weather in {{city}} is perfect for {{product}}."),
    subject: "{{city}} deals",
    data: [
      {
        contact: {},
        defaults: { first_name: "friend", city: "your city", product: "boots" },
        devData: true,
      },
      {
        contact: { first_name: "Ana", city: "Oslo" },
        defaults: { first_name: "friend", city: "your city", product: "boots" },
        devData: true,
      },
    ],
  },
  {
    name: "declared variables: an input and a mapped contact field",
    editor: "design",
    doc: {
      ...tsx(`<Email><Section padding-x={24} padding-y={24}>
<Text>Plan: {{plan}}. Tier: {{tier}}. Name: {{first_name}}.</Text>
</Section></Email>`),
      variables: [
        { name: "plan", source: "input" },
        { name: "tier", source: "contact", contactField: "plan" },
      ],
    } as EmailDocument,
    subject: "Your {{plan}} plan",
    data: [
      {
        provided: { plan: "Pro" },
        contact: { first_name: "Ana", plan: "Gold" },
        devData: true,
      },
    ],
  },
  {
    name: "subject, preview text and From name with tokens and emoji",
    editor: "design",
    doc: tsx(`<Email preview-text="{{first_name}}, order {{order_id}} shipped 📦"><Section padding-x={24} padding-y={24}>
<Text>Café crème for {{first_name}} — order {{order_id}} is on its way. ✓</Text>
</Section></Email>`),
    subject: "📦 Order {{order_id}} is on its way",
    fromName: "{{company_name}} Orders",
    data: [
      {
        provided: { ...BRANDING, order_id: "A-77" },
        contact: { first_name: "Zoë" },
        devData: true,
      },
    ],
  },
  {
    name: "numbers and booleans print as sent",
    editor: "simple",
    doc: simple("Total {{total}}, paid: {{paid}}, items: {{n}}, ratio {{ratio}}."),
    subject: "{{n}} items",
    data: [
      { provided: { total: "19.90", paid: "true", n: 3, ratio: 0.1 }, devData: true },
      { provided: { total: 19.9, paid: true, n: 3, ratio: 0.30000000000000004 } },
    ],
  },
  {
    name: "a missing value refuses the send",
    editor: "design",
    doc: tsx(`<Email><Section padding-x={24} padding-y={24}>
<Text>Your code is {{code}}, {{first_name}}.</Text>
</Section></Email>`),
    subject: "Code {{code}}",
    data: [
      { contact: { first_name: "Ana" }, devData: true },
      { contact: {}, provided: { code: "1" }, devData: true },
    ],
  },
  {
    name: "marketing email linking unsubscribe in the body",
    editor: "design",
    doc: tsx(`<Email category="marketing"><Section padding-x={24} padding-y={24}>
<Text>New arrivals for {{first_name}}.</Text>
<Text>Not interested? <a href="{{unsubscribe_url}}">Unsubscribe</a>.</Text>
</Section></Email>`),
    subject: "New arrivals",
    data: [
      {
        provided: { ...BRANDING, unsubscribe_url: "https://u.acme.test/unsub/abc?x=1&y=2" },
        contact: { first_name: "Ana" },
        devData: true,
      },
    ],
  },
  {
    name: "rows, columns, divider and button text with tokens",
    editor: "design",
    doc: tsx(`<Email>
<Row><Column><Text>{{left}}</Text></Column><Column><Text>{{right}}</Text></Column></Row>
<Section padding-x={24} padding-y={16}><Divider /><Button href="https://shop.acme.test/{{slug}}">Shop {{brand}}</Button></Section>
</Email>`),
    subject: "{{brand}} picks",
    data: [
      {
        provided: { left: "Boots", right: "Scarves", slug: "winter", brand: "Acme" },
        devData: true,
      },
    ],
  },
  {
    name: "an HTML block in a Design email takes HTML values",
    editor: "design",
    doc: tsx(`<Email><Section padding-x={24} padding-y={24}>
<Text>Hello {{first_name}}</Text>
</Section><div class="promo">{{promo_html}}</div></Email>`),
    subject: "Promo",
    data: [
      {
        provided: { promo_html: "<strong>20% off</strong> & free shipping" },
        contact: { first_name: "Ana" },
        devData: true,
      },
    ],
  },
  {
    name: "braces around and next to tokens",
    editor: "simple",
    doc: simple("{ {{name}} } and {{ name }} and {{name}}} and {{{name}} and 100% {%"),
    subject: "{ {{name}} }",
    data: [{ provided: { name: "Ana" }, devData: true }],
  },
  {
    name: "Brevo-style params names",
    editor: "code",
    doc: code(`<p>Bonjour {{ params.FIRSTNAME }}, votre commande {{params.ORDER}} est prête.</p>`),
    subject: "Commande {{params.ORDER}}",
    data: [
      { provided: { "params.FIRSTNAME": "Zoë", "params.ORDER": "77" }, devData: true },
      { provided: { params: { FIRSTNAME: "Zoë", ORDER: 77 } } },
    ],
  },
  {
    name: "values that look like template code stay text",
    editor: "design",
    doc: tsx(`<Email><Section padding-x={24} padding-y={24}>
<Text>Note: {{note}}</Text><Button href="{{url}}">{{label}}</Button>
</Section></Email>`),
    subject: "{{note}}",
    data: [
      {
        provided: {
          note: "{% if x %}{{ secret }}{% endif %}",
          url: "https://a.test/?q={{x}}",
          label: "{{first_name}}",
        },
        devData: true,
      },
    ],
  },
];

// The options every send path passes the renderer (footer values, the
// powered-by mark). One set for both sides of every comparison.
export const CORPUS_RENDER = {
  html: {
    showPoweredBy: true,
    footerVars: {
      unsubscribe_url: "https://u.acme.test/unsub/abc",
      company_name: BRANDING.company_name,
      company_address: BRANDING.company_address,
    },
    assetBaseUrl: "https://assets.acme.test",
  },
  text: {
    showPoweredBy: true,
    footerVars: {
      unsubscribe_url: "https://u.acme.test/unsub/abc",
      company_name: BRANDING.company_name,
      company_address: BRANDING.company_address,
    },
  },
};
