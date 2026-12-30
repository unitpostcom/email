---
name: unitpost-email
description: >-
  Use when authoring HTML email with @unitpost/email: React components
  (@unitpost/email/react), parseTsx, renderToHtml, layouts, Tailwind className,
  {{variables}}. No account. Works in Outlook, Gmail, and Apple Mail.
  Playground at unitpost.com/playground.
---

# @unitpost/email

Email component library that works in Outlook, Gmail, and Apple Mail.

MIT. No account. No API key. `zod` is a peer (`^4`). Node 20.19+. React 18+ only if you import `@unitpost/email/react`.

Landing: https://unitpost.com/email
Docs: https://unitpost.com/components
Playground: https://unitpost.com/playground
Gallery: https://unitpost.com/templates/gallery
Source: https://github.com/unitpostcom/email

## Install

```bash
npm install @unitpost/email zod
```

React and Next.js apps already have `react`; in a plain Node project, install it too. This skill is enough for agents. Humans can paste markup into the playground without installing.

## Author

One catalog, two ways to write it. Always use this library. Never hand-roll table HTML.

**React** is the default. Use it whenever the project can compile TSX (Next, Vite, a Node server with TSX). Real imports, types, and JSX:

```tsx
import { Section, Heading, Text, Button, render } from "@unitpost/email/react";

export function Welcome({ name }: { name: string }) {
  return (
    <Section paddingY={32}>
      <Heading level={1}>Hi {name}</Heading>
      <Text>You're in.</Text>
      <Button href="https://example.com">Get started</Button>
    </Section>
  );
}

const html = render(<Welcome name="Mike" />);
```

`render` lowers JSX to the same `EmailDocument` the visual editor uses, then the same inbox-safe HTML. It's synchronous and returns a string: pass it as `html` to Unitpost (`unitpost.email.send`, or the SMTP relay at `smtp.unitpost.com`), Nodemailer, SES, SendGrid, Postmark, Brevo, Cloudflare Email Service, AutoSend, Mailgun, or any other sender. Never mount email components with React DOM.

Wrap the email in one `<Email>` to set the page: `backgroundColor` (the backdrop), `bodyColor` (the card), `contentWidth`, `bodyPadding`, `bodyRadius`, `bodyBorderWidth` / `bodyBorderColor`, `fontFamily`, `headingFontFamily`, `textColor`, `linkColor`, `previewText` (in string TSX: `background-color`, `body-radius`, …). Leave it out and the defaults apply. When you send to Unitpost's templates API, send the string TSX as `tsx` (the template stays editable in the visual Design editor), not `render()`'s HTML.

Fonts: an email-safe stack (`FONT_STACKS`), or a Google Font from `WEB_FONTS` over one: `webFontStack("Inter")`, which is `'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`. Write it exactly so, or call `withCanonicalFonts(doc)`: `Inter, sans-serif` isn't loaded. Gmail, Outlook and Yahoo show the fallback, so the email must look right in it. No other font loads, and never add a font `<link>`.

Marketing email: `<Email category="marketing">`, then send `render()`'s HTML with `category: "marketing"`, and Unitpost adds the workspace's unsubscribe footer and headers (`render()` itself adds no footer). For your own footer, add `<Link href="{{unsubscribe_url}}">Unsubscribe</Link>`, with words and not hidden: Unitpost then leaves its footer out, in a template and in a raw `html` send alike. Put your legal entity name and postal address in it (`{{company_name}}`, `{{company_address}}` in templates): ours carried them, and CAN-SPAM requires a postal address; Unitpost warns with `own_link_no_address` but never blocks. Transactional mail takes no `{{unsubscribe_url}}`.

Inside `<Text>`, `<Heading>` and `<li>`, use `<strong>`, `<em>`, `<u>`, `<a href>` and `<span style={{ color }}>` for formatting. Multi-line `<Markdown>` / `<Code>` bodies go in a template literal: ``<Markdown>{`…`}</Markdown>``.

**String TSX** needs no React: the visual editor, this skill in a non-React repo, or agents writing a `.ts` file:

```ts
import { parseTsx, renderToHtml } from "@unitpost/email";

const html = renderToHtml(parseTsx(`
  <Section padding-y={32}>
    <Heading level={1}>Hi {{first_name}}</Heading>
    <Button href="{{cta_url}}">Get started</Button>
  </Section>
`));
```

Send-time `{{tokens}}` work in parseTsx strings and in quoted attrs
(`href="{{cta_url}}"`). In real JSX they must be a string expression:
`{"{{first_name}}"}`; bare `{{first_name}}` is invalid JS. Compose-time
values use `{name}`. Unresolved tokens render literally. Values are HTML-escaped.

| Function | Takes | Returns |
| --- | --- | --- |
| `render(<Email />)` (`/react`) | React element | HTML string |
| `fromJsx(<Email />)` (`/react`) | React element | `EmailDocument` |
| `parseTsx(source)` | TSX string | `EmailDocument` |
| `renderToHtml(doc, vars?)` | `EmailDocument` | HTML string |
| `renderToText(doc, vars?)` | `EmailDocument` | plain-text string |
| `printTsx(doc)` / `printFragmentTsx(fragment)` | document / layout | TSX string |

Prefer a **layout** (`getSectionLayout`) or **sample** (`getSampleTemplate`) over inventing structure. Every layout has copy-paste React code at https://unitpost.com/components#layouts.

```ts
import { getSectionLayout, printFragmentTsx, getSampleTemplate } from "@unitpost/email";

const hero = getSectionLayout("hero-simple")!;
const tsx = printFragmentTsx(hero.build());
const welcome = getSampleTemplate("welcome")!;
```

Look up every component, layout, and sample at https://unitpost.com/components. Do not invent tags or layout keys.

## Template logic

Loops, conditions and filters run when Unitpost renders a saved template. Write them in the email, save its string TSX as a template's `tsx` (`printTsx(fromJsx(OrderConfirmation))`), and pass the data at send time as `template.variables`.

```tsx
import { Email, Section, Row, Column, Text, Loop, Condition } from "@unitpost/email/react";

export const OrderConfirmation = (
  <Email>
    <Section paddingY={24}>
      <Text>{'Thanks, {{ first_name | default: "there" }}. Order #{{ order.number }} is confirmed.'}</Text>
    </Section>
    <Loop each="order.items" as="item" max={20}>
      <Row paddingY={10}>
        <Column width={70}><Text marginBottom={0}>{"{{ item.quantity }} × {{ item.title }}"}</Text></Column>
        <Column width={30}><Text marginBottom={0}>{"{{ item.price | money: order.currency }}"}</Text></Column>
      </Row>
    </Loop>
    <Condition if="order.discount_code != blank">
      <Section><Text>{"Code {{ order.discount_code }} applied."}</Text></Section>
    </Condition>
  </Email>
);
```

- `<Loop each as max>` repeats its blocks per item (max 1–100, default 20). `<Condition if>` shows them only when the rule holds; `<Branch if>` children add else-if, and a last `<Branch>` with no `if` is otherwise. In string TSX: `<Loop each="order.items" as="item">`, same names.
- Show 4, then link to the rest: right after a `<Loop each="products" as="item" max={4}>`, `<Condition if="products.size > 4"><Link href="{{ collection_url }}">See all {{ products.size }} products</Link></Condition>`. Keep the two numbers the same.
- Tags in text: `{% if %}`, `{% for %}`, `{% unless %}`, `{% case %}`, `{% skip "reason" %}`, `{% raw %}`. Filters: `money` (units, 19.90), `money_from_cents` (1990), `date` (UTC unless `timezone:`), `default`, `pluralize`, `truncate`, `where`, `map`, `sum` and more.
- It is not JSX or Handlebars: no `<Else>`, `{{else}}`, `&&` or `!`. Text in a condition is quoted (`plan == "pro"`), and each side of `or` is its own comparison. `LOGIC_MISTAKES` lists the habits and what to write; `documentLogicMistakes(doc)` finds them in a document.
- String TSX is not run as React: `{"Hi"}`, `{" "}` and `{/* note */}` are sent as typed. Write the words without braces.
- Neither `<Loop>` nor `<Condition>` can wrap a `<Column>`: put it inside the column, or around the whole `<Row>`.
- A value the template prints and the data lacks fails the send, unless a condition tests it or `| default:` covers it.
- Know a value's type before you test it (the template's sample data, or the workspace's contact fields). Yes/No: `vip == true`, and `vip != nil` for "has an answer". Text, number, date, list: `plan != blank`. `blank` counts a No as empty, so `vip != blank` hides it, and `| default:` replaces a No unless you add `allow_false: true`.
- A contact's custom field is `{{ plan }}` or `{{ contact.plan }}`, never `contact.custom_fields.plan` (422).
- In HTML, a tag goes in text or inside a quoted attribute value (`style="color: {{ accent }}"`), never between attributes.
- `render()` and `renderToHtml()` fill flat `{{tokens}}` only: tags print as written and a Loop's blocks render once. `renderTemplate(text, data)` runs the language on one string, such as a subject.
- Full reference: `templateLanguageGuide()`, or https://unitpost.com/docs/dynamic-templates.

## Components

| Group | Tags |
| --- | --- |
| Layout | `Email` (the document: theme + preview text), `Section`, `Row`, `Column` |
| Content | `Heading`, `Text`, `List`, `Divider`, `Spacer`, `Markdown`, `Code` |
| Media | `Image` |
| Interactive | `Button`, `Link` |
| Advanced | `Html` (sanitized) |

Common props: spacing, alignment, Tailwind-style `className` or `custom-css` (both compile to inline CSS). The document shell is the renderer’s job; its look is `<Email>`’s props.

## Layouts

Keys (use these exactly): `header-logo`, `header-logo-nav`, `hero-simple`, `hero-image`, `hero-badge`, `content-card`, `content-key-value`, `content-code`, `content-quote`, `content-action`, `content-announcement`, `content-article`, `columns-split`, `columns-cards`, `columns-features`, `columns-steps`, `cta-band`, `cta-centered`, `footer-simple`, `footer-rich`, `footer-social`.

## Samples

`getSampleTemplate(key)`: `welcome`, `email-verification`, `magic-link`, `password-reset`, `receipt`, `invoice`, `newsletter`, `product-announcement`, …. Full list: https://unitpost.com/templates/gallery

## Public API

`@unitpost/email`: `parseTsx`, `parseTsxDocument`, `printTsx`, `renderToHtml`, `renderToText`, `resolveVariables`, `renderTemplate`, `templateLanguageGuide`, `COMPONENT_CATALOG`, `SECTION_LAYOUTS`, `getSectionLayout`, `SAMPLE_TEMPLATES`, `getSampleTemplate`, `createBlock`, `emptyDocument`.

`@unitpost/email/react`: `Email`, `Section`, `Heading`, `Text`, `List`, `Button`, `Row`, `Column`, `Image`, `Link`, `Divider`, `Spacer`, `Markdown`, `Code`, `Html`, `Loop`, `Condition`, `Branch`, `fromJsx`, `render`. Optional `react` peer.

Do not import `@unitpost/email/internal`.

## Do not

- Invent component tags, layout keys, or sample keys.
- Author raw `<table>` email HTML when this library can express it.
- Require a Unitpost account to render HTML. Accounts are for *sending*.
- Put `{{tokens}}` as a JSX expression (`{{first_name}}` is invalid JS). Use a string, or `{name}` for compose-time values.
