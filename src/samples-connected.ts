// The two shapes of an email from a connected service that isn't a store: a
// notice (a billing tool, samples-billing.ts) and a letter (a CRM,
// samples-crm.ts). Each design is what one step of that domain's ready
// automations sends (packages/contracts integration-domains/offers), and reads
// the trigger's data as `event.*`, as the store designs do (samples-store.ts).
//
// DRAFTS: not exported from index.ts and listed nowhere. They join the store
// designs' registry when their domain launches.
//
// Written to survive missing data: a plan has no name until the billing tool
// sends one, a price by usage has no amount, a CRM contact may have no owner.
// They promise nothing we can't know (that access stops, that a card was
// declined by a bank); the customer adds that.

import {
  bands,
  copy,
  divider,
  FIRST_NAME,
  FOOTER_VARS,
  palette,
  sampleDocument,
  spacer,
  type ACCENTS,
  type BandBlock,
  type SampleTemplate,
} from "./sample-kit";
import type { EmailIconName } from "./email-assets";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { simplifyEmailDocument } from "./simple";

type B = BandBlock;

/** The made-up company every design is written for; a workspace's copy carries its own name. */
export const CONNECTED_SAMPLE_BRAND = "Northwind";
export const SITE = "https://northwind.example";
const COMPANY = {
  company_name: CONNECTED_SAMPLE_BRAND,
  company_address: "500 Market St, Suite 400, San Francisco, CA",
};
const TEAM = `The ${CONNECTED_SAMPLE_BRAND} team`;

export type ConnectedSampleTemplate = SampleTemplate & {
  /** The event whose data it reads as `event.*`. */
  event: string;
};

// ---- the pieces ---------------------------------------------------------------------

export const FIRST = '{{ first_name | default: "there" }}';
export const day = (path: string) => `{{ event.${path} | date: "long" }}`;
export const AMOUNT = "{{ event.amount | money: event.currency }}";
/** `your Pro plan`, or `your plan` when the tool sent no name. */
export const plan = (your: "your" | "Your") =>
  `${your} {% if event.plan_name != blank %}{{ event.plan_name }} {% endif %}plan`;
/** `$49.00 a month`, `$120.00 every 3 months`. */
export const PRICE = `${AMOUNT}{% if event.interval_count > 1 %} every {{ event.interval_count }} {{ event.interval }}s{% elsif event.interval != blank %} a {{ event.interval }}{% endif %}`;

let seq = 0;
const when = (condition: string, children: B[]): B => ({
  type: "condition",
  id: `connected-logic-${++seq}`, // renumbered by withStableIds
  branches: [{ if: condition, children }],
});

export type NoticeRow = { icon: EmailIconName; label: string; value: string; if: string };
type Notice = {
  key: string;
  name: string;
  event: string;
  category: "transactional" | "marketing";
  accent: keyof typeof ACCENTS;
  subject: string;
  preview: string;
  icon: EmailIconName;
  overline: string;
  title: string;
  line: string;
  rows?: NoticeRow[];
  /** The button, shown only when its link is there. */
  button?: { label: string; path: string; note?: string };
  help: string;
  data: Record<string, unknown>;
};

function design(
  c: Pick<Notice, "key" | "category" | "preview" | "accent" | "data">,
  blocks: (p: ReturnType<typeof palette>) => B[],
): EmailDocument {
  const p = palette(c.accent);
  const marketing = c.category === "marketing";
  return EmailDocumentSchema.parse({
    ...sampleDocument({
      key: c.key,
      category: c.category,
      previewText: c.preview,
      palette: p,
      variables: [FIRST_NAME, ...(marketing ? FOOTER_VARS : [])],
      blocks: blocks(p),
    }),
    language: "v2",
    sampleData: { first_name: "Leo", ...c.data, ...(marketing ? COMPANY : {}) },
  });
}

/** One fact, what it means for the person, and one thing to do about it. */
export function notice(c: Notice): ConnectedSampleTemplate {
  return {
    key: c.key,
    name: c.name,
    category: c.category,
    subject: c.subject,
    sampleValues: {},
    event: c.event,
    design: design(c, (p) => {
      const rows = (c.rows ?? []).flatMap((r) => {
        // Only the row of eventDetails, without its heading, under a rule of its own.
        const row = bands.eventDetails(p, { rows: [r] }).filter((b) => b.type === "row");
        return [when(r.if, row)];
      });
      return [
        ...bands.headerWordmark(p, { name: CONNECTED_SAMPLE_BRAND }),
        ...bands.heroStatus(p, {
          icon: c.icon,
          overline: c.overline,
          title: c.title,
          line: c.line,
          tone: "neutral",
        }),
        ...(rows.length ? [divider(p.border), spacer(14), ...rows] : []),
        ...(c.button
          ? [
              when(
                `${c.button.path} != blank`,
                bands.buttonBand(p, {
                  cta: { label: c.button.label, href: `{{ ${c.button.path} }}` },
                  note: c.button.note,
                  align: rows.length ? "left" : "center",
                }),
              ),
            ]
          : []),
        ...bands.signoff(p, { help: c.help, signature: TEAM }),
      ];
    }),
  };
}

type Letter = Pick<
  Notice,
  "key" | "name" | "event" | "category" | "subject" | "preview" | "data"
> & {
  paragraphs: string[];
};

/**
 * Plain, as a person writes: no picture and no button, signed by the owner if
 * there is one. A Simple email, so it arrives looking typed, opens in the
 * Simple editor, and the design advice (a heading, a button) isn't asked of it.
 */
export function letter(c: Letter): ConnectedSampleTemplate {
  return {
    key: c.key,
    name: c.name,
    category: c.category,
    subject: c.subject,
    sampleValues: {},
    event: c.event,
    design: simplifyEmailDocument(
      design({ ...c, accent: "ink" }, (p) =>
        [
          `Hi ${FIRST},`,
          ...c.paragraphs,
          `{% if event.owner_name != blank %}{{ event.owner_name }}, ${CONNECTED_SAMPLE_BRAND}{% else %}${TEAM}{% endif %}`,
        ].map((t) => copy(t, p.body)),
      ),
    ),
  };
}
