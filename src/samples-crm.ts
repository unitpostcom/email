// The emails of the CRM automations (docs/product/integrations/HUBSPOT.md §6).
// DRAFTS, listed nowhere; samples-connected.ts says how they are built.

import { CONNECTED_SAMPLE_BRAND, letter, type ConnectedSampleTemplate } from "./samples-connected";

const OWNER = { owner_name: "Sam Rivera", owner_email: "sam@northwind.example" };
const PERSON = {
  contact_id: "501",
  first_name: "Mia",
  last_name: "Stone",
  company: "Acme",
  lifecycle_stage: "Lead",
  lead_status: "New",
  ...OWNER,
};
const DEAL = {
  deal_id: "9001",
  contact_id: "501",
  deal_name: "Acme, 20 seats",
  amount: 4800,
  currency: "USD",
  pipeline: "Sales",
  stage: "Closed won",
  stage_id: "closedwon",
  close_date: "2026-12-31T00:00:00.000Z",
  ...OWNER,
};

export const CRM_SAMPLE_TEMPLATES: readonly ConnectedSampleTemplate[] = [
  letter({
    key: "lead-welcome-crm",
    name: "New lead welcome",
    event: "crm.lifecycle.changed",
    category: "marketing",
    subject: "Good to meet you",
    preview: "A short hello, and how to reach us.",
    paragraphs: [
      `Thanks for your interest in ${CONNECTED_SAMPLE_BRAND}.`,
      "What would you like to get done? Reply with a line or two and we'll point you to the right place.",
    ],
    data: { event: { ...PERSON, from: null, to: "Lead", from_id: null, to_id: "lead" } },
  }),
  letter({
    key: "sales-intro-crm",
    name: "Introduction from sales",
    event: "crm.lifecycle.changed",
    category: "marketing",
    subject: `Your contact at ${CONNECTED_SAMPLE_BRAND}`,
    preview: "Who to write to from here on.",
    paragraphs: [
      `From here on you have one person to talk to at ${CONNECTED_SAMPLE_BRAND}{% if event.owner_name != blank %}: {{ event.owner_name }}{% endif %}.`,
      "{% if event.owner_email != blank %}Write to {{ event.owner_email }} with any question, or{% else %}Reply to this email with any question, or{% endif %} suggest a time for a short call.",
    ],
    data: {
      event: {
        ...PERSON,
        lifecycle_stage: "Sales Qualified Lead",
        from: "Lead",
        to: "Sales Qualified Lead",
        from_id: "lead",
        to_id: "salesqualifiedlead",
      },
    },
  }),
  letter({
    key: "customer-welcome-crm",
    name: "New customer welcome",
    event: "crm.deal.won",
    category: "transactional",
    subject: "Welcome aboard",
    preview: "What happens next.",
    paragraphs: [
      "Thank you for choosing us. We're glad to have you.",
      "In the next days we'll help you set things up. If there's a date you need to be ready by, reply and tell us.",
    ],
    data: { event: DEAL },
  }),
  letter({
    key: "check-in-crm",
    name: "Check-in after a lost deal",
    event: "crm.deal.lost",
    category: "marketing",
    subject: "Is now a better time?",
    preview: "A short check-in.",
    paragraphs: [
      "We spoke a while ago and the timing wasn't right.",
      "Has anything changed? If so, reply and we'll pick it up from there. If not, no need to answer.",
    ],
    data: { event: { ...DEAL, stage: "Closed lost", stage_id: "closedlost" } },
  }),
];
