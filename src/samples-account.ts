// Account samples: the emails every product sends about a person's account and
// money (welcome, sign-in, receipt, invoice…), in the EMAIL_DESIGN.md house
// style. Each is one thought: what happened, the light card with what it is
// about, one button, then at most one list.
//
// Copy is sample copy for a fictional brand; {{variables}} mark the values a
// real send supplies. `sampleValues` fills them for previews.

import {
  bands,
  band,
  copy,
  FIRST_NAME,
  inputs,
  palette,
  sampleDocument,
  section,
  type SampleTemplate,
  type SampleVariable,
} from "./sample-kit";

const EX = "https://example.com";
const p = palette("ink");
const NORTHWIND = { name: "Northwind" };
const minutes: SampleVariable = { name: "expiry_minutes", type: "number", source: "input" };

type Account = Omit<SampleTemplate, "design" | "category"> & {
  /** Prefix of the block ids. */
  id: string;
  previewText: string;
  variables: SampleVariable[];
  blocks: ReturnType<typeof band>[];
};

const account = ({ id, previewText, variables, blocks, ...t }: Account): SampleTemplate => ({
  ...t,
  category: "transactional",
  design: sampleDocument({
    key: id,
    category: "transactional",
    previewText,
    palette: p,
    variables,
    blocks,
  }),
});

const welcome = account({
  key: "welcome",
  name: "Welcome",
  subject: "Welcome to {{product_name}}!",
  sampleValues: { first_name: "Kai", product_name: "Northwind", get_started_url: `${EX}/start` },
  id: "welcome",
  previewText: "Welcome aboard. Here's how to get started.",
  variables: [FIRST_NAME, ...inputs("product_name", "get_started_url")],
  blocks: [
    ...bands.headerWordmark(p, { name: "{{product_name}}" }),
    ...bands.heroHeadline(p, {
      title: "Welcome aboard, {{first_name}}",
      lead: "Your account is ready. Three short steps and you're set.",
      cta: { label: "Get started", href: "{{get_started_url}}" },
    }),
    ...bands.steps(p, {
      items: [
        { title: "Set up your profile", line: "Add the details that make it yours." },
        {
          title: "Connect your first integration",
          line: "Bring your data in, so things just work.",
        },
        { title: "Invite your team", line: "{{product_name}} is better together." },
      ],
    }),
    ...bands.signoff(p, { help: "Need a hand? Reply to this email and a person will answer." }),
  ],
});

const emailVerification = account({
  key: "email-verification",
  name: "Email verification",
  subject: "Confirm your email address",
  sampleValues: { first_name: "Kai", verify_url: `${EX}/verify`, verification_code: "482913" },
  id: "verify",
  previewText: "Confirm your email address to finish setting up your account.",
  variables: [FIRST_NAME, ...inputs("verify_url", "verification_code")],
  blocks: [
    ...bands.headerWordmark(p, NORTHWIND),
    ...bands.heroHeadline(p, {
      title: "Confirm your email",
      lead: "Hi {{first_name}}, one tap and your account is active.",
      cta: { label: "Confirm email", href: "{{verify_url}}" },
    }),
    ...bands.codeCard(p, { label: "Or type this code", code: "{{verification_code}}" }),
    ...bands.signoff(p, { help: "Didn't create an account? You can ignore this email." }),
  ],
});

const magicLink = account({
  key: "magic-link",
  name: "Magic sign-in link",
  subject: "Your sign-in link",
  sampleValues: { first_name: "Kai", login_url: `${EX}/login`, expiry_minutes: "15" },
  id: "magic",
  previewText: "Your sign-in link, valid for the next 15 minutes.",
  variables: [FIRST_NAME, ...inputs("login_url"), minutes],
  blocks: [
    ...bands.headerWordmark(p, NORTHWIND),
    ...bands.heroHeadline(p, {
      title: "Your sign-in link",
      lead: "Hi {{first_name}}, tap the button to sign in. You don't need a password.",
    }),
    ...bands.buttonBand(p, {
      cta: { label: "Sign in", href: "{{login_url}}" },
      note: "The link works once, for {{expiry_minutes}} minutes.",
    }),
    ...bands.signoff(p, { help: "Didn't try to sign in? You can ignore this email." }),
  ],
});

const passwordReset = account({
  key: "password-reset",
  name: "Password reset",
  subject: "Reset your password",
  sampleValues: { first_name: "Kai", reset_url: `${EX}/reset`, expiry_minutes: "60" },
  id: "reset",
  previewText: "Reset your password. The link works for 60 minutes.",
  variables: [FIRST_NAME, ...inputs("reset_url"), minutes],
  blocks: [
    ...bands.headerWordmark(p, NORTHWIND),
    ...bands.heroHeadline(p, {
      title: "Reset your password",
      lead: "Hi {{first_name}}, tap the button to choose a new one.",
    }),
    ...bands.buttonBand(p, {
      cta: { label: "Reset password", href: "{{reset_url}}" },
      note: "The link works for {{expiry_minutes}} minutes.",
    }),
    ...bands.signoff(p, {
      help: "Didn't ask for this? Ignore this email and your password stays as it is.",
    }),
  ],
});

const receipt = account({
  key: "receipt",
  name: "Payment receipt",
  subject: "Your receipt from {{company_name}}",
  sampleValues: {
    first_name: "Eve",
    order_number: "#1042",
    item_name: "Studio plan",
    amount: "$84.00",
    receipt_url: `${EX}/receipt`,
  },
  id: "receipt",
  previewText: "Thanks for your purchase. Here's your receipt.",
  variables: [FIRST_NAME, ...inputs("order_number", "item_name", "amount", "receipt_url")],
  blocks: [
    ...bands.headerWordmark(p, { name: "Lumen" }),
    ...bands.heroHeadline(p, {
      title: "Thanks for your purchase",
      lead: "Hi {{first_name}}, we've received your payment.",
    }),
    ...bands.statusCard(p, {
      name: "{{item_name}}",
      state: "Paid",
      more: "order {{order_number}}",
    }),
    ...bands.buttonBand(p, { cta: { label: "View receipt", href: "{{receipt_url}}" } }),
    ...bands.summary(p, {
      lines: [
        { label: "{{item_name}}", value: "$49.00" },
        { label: "Additional seats × 3", value: "$27.00" },
        { label: "Tax", value: "$8.00" },
      ],
      total: { label: "Total paid", value: "{{amount}}" },
    }),
    ...bands.signoff(p, {
      help: "Questions about this charge? Reply to this email and we'll help.",
    }),
  ],
});

const invoice = account({
  key: "invoice",
  name: "Invoice",
  subject: "Invoice {{invoice_number}}",
  sampleValues: {
    first_name: "Kai",
    invoice_number: "INV-0231",
    amount_due: "$1,240.00",
    due_date: "Nov 30, 2026",
    pay_url: `${EX}/pay`,
  },
  id: "inv",
  previewText: "Invoice {{invoice_number}} is ready. It's due {{due_date}}.",
  variables: [FIRST_NAME, ...inputs("invoice_number", "amount_due", "due_date", "pay_url")],
  blocks: [
    ...bands.headerWordmark(p, NORTHWIND),
    ...bands.heroHeadline(p, {
      title: "Your invoice is ready",
      lead: "Hi {{first_name}}, you can review it and pay online.",
    }),
    ...bands.statusCard(p, {
      name: "Invoice {{invoice_number}}, {{amount_due}}",
      state: "Due {{due_date}}",
      tone: "warning",
    }),
    ...bands.buttonBand(p, { cta: { label: "Pay invoice", href: "{{pay_url}}" } }),
    ...bands.signoff(p, {
      help: "Prefer to pay another way? Reply to this email and we'll sort it out.",
    }),
  ],
});

const teamInvite = account({
  key: "team-invite",
  name: "Team invitation",
  subject: "You've been invited to {{team_name}}",
  sampleValues: {
    inviter_name: "Max Reed",
    team_name: "Harbor Design",
    accept_url: `${EX}/invite`,
  },
  id: "invite",
  previewText: "{{inviter_name}} invited you to join {{team_name}}.",
  variables: inputs("inviter_name", "team_name", "accept_url"),
  blocks: [
    ...bands.headerWordmark(p, NORTHWIND),
    ...bands.heroHeadline(p, {
      title: "Join {{team_name}}",
      lead: "{{inviter_name}} invited you to work together in {{team_name}}.",
      cta: { label: "Accept invitation", href: "{{accept_url}}" },
    }),
    ...bands.signoff(p, { help: "Weren't expecting it? You can ignore this email." }),
  ],
});

const shippingConfirmation = account({
  key: "shipping-confirmation",
  name: "Shipping confirmation",
  subject: "Your order {{order_number}} has shipped",
  sampleValues: {
    first_name: "Eve",
    order_number: "#1042",
    carrier: "Express Post",
    tracking_number: "1Z 999 AA1 0123",
    estimated_delivery: "Thu, Nov 12",
    track_url: `${EX}/track`,
  },
  id: "ship",
  previewText: "Your order is on the way. Track it any time.",
  variables: [
    FIRST_NAME,
    ...inputs("order_number", "carrier", "tracking_number", "estimated_delivery", "track_url"),
  ],
  blocks: [
    ...bands.headerWordmark(p, { name: "Alder & Finch" }),
    ...bands.heroHeadline(p, {
      title: "Your order has shipped",
      lead: "Good news, {{first_name}}. It has left our warehouse.",
    }),
    ...bands.statusCard(p, {
      name: "Order {{order_number}}",
      state: "Shipped",
      more: "arrives {{estimated_delivery}}",
    }),
    ...bands.buttonBand(p, {
      cta: { label: "Track your parcel", href: "{{track_url}}" },
      note: "Tracking can take a few hours to update.",
    }),
    ...bands.summary(p, {
      lines: [
        { label: "Carrier", value: "{{carrier}}" },
        { label: "Tracking number", value: "{{tracking_number}}" },
      ],
    }),
    ...bands.signoff(p, { help: "Something wrong with the order? Reply to this email." }),
  ],
});

const subscriptionRenewal = account({
  key: "subscription-renewal",
  name: "Subscription renewal",
  subject: "Your {{plan_name}} plan renews soon",
  sampleValues: {
    first_name: "Kai",
    plan_name: "Pro",
    renewal_amount: "$29.00",
    renewal_date: "Dec 1, 2026",
    manage_url: `${EX}/billing`,
  },
  id: "renew",
  previewText: "Your {{plan_name}} plan renews on {{renewal_date}}.",
  variables: [FIRST_NAME, ...inputs("plan_name", "renewal_amount", "renewal_date", "manage_url")],
  blocks: [
    ...bands.headerWordmark(p, NORTHWIND),
    ...bands.heroHeadline(p, {
      title: "Your plan renews soon",
      lead: "Hi {{first_name}}, there's nothing to do if you want to keep it.",
    }),
    ...bands.statusCard(p, {
      name: "{{plan_name}} plan, {{renewal_amount}}",
      state: "Active",
      more: "renews {{renewal_date}}",
    }),
    ...bands.buttonBand(p, {
      cta: { label: "Manage subscription", href: "{{manage_url}}" },
      note: "You can change or cancel it any time before {{renewal_date}}.",
    }),
    ...bands.signoff(p, { help: "Questions about your plan? Reply to this email." }),
  ],
});

const trialEnding = account({
  key: "trial-ending",
  name: "Trial ending",
  subject: "Your trial ends in {{days_left}} days",
  sampleValues: {
    first_name: "Kai",
    product_name: "Northwind",
    days_left: "3",
    upgrade_url: `${EX}/upgrade`,
  },
  id: "trial",
  previewText: "Your {{product_name}} trial ends in {{days_left}} days.",
  variables: [FIRST_NAME, ...inputs("product_name", "days_left", "upgrade_url")],
  blocks: [
    ...bands.headerWordmark(p, { name: "{{product_name}}" }),
    ...bands.heroHeadline(p, {
      title: "{{days_left}} days left in your trial",
      lead: "Hi {{first_name}}, pick a plan to keep everything you've set up in {{product_name}}.",
      cta: { label: "Choose a plan", href: "{{upgrade_url}}" },
    }),
    ...bands.iconRows(p, {
      title: "If the trial ends first",
      rows: [
        { icon: "clock", title: "Your account pauses", line: "Sending and sign-ins wait for you." },
        {
          icon: "shield-check",
          title: "Nothing is deleted",
          line: "Choose a plan any time and carry on where you left off.",
        },
      ],
    }),
    ...bands.signoff(p, { help: "Not sure which plan fits? Reply and we'll help you choose." }),
  ],
});

const securityAlert = account({
  key: "security-alert",
  name: "Security alert",
  subject: "New sign-in to your account",
  sampleValues: {
    first_name: "Kai",
    device: "Chrome on macOS",
    location: "Lisbon, Portugal",
    sign_in_time: "Today at 9:41 AM",
    secure_url: `${EX}/security`,
  },
  id: "sec",
  previewText: "New sign-in to your account. Was this you?",
  variables: [FIRST_NAME, ...inputs("device", "location", "sign_in_time", "secure_url")],
  blocks: [
    ...bands.headerWordmark(p, NORTHWIND),
    ...bands.heroHeadline(p, {
      title: "New sign-in to your account",
      lead: "Hi {{first_name}}, if this was you, there's nothing to do.",
    }),
    ...bands.statusCard(p, { name: "{{device}}", more: "{{location}}, {{sign_in_time}}" }),
    ...bands.buttonBand(p, {
      cta: { label: "Secure my account", href: "{{secure_url}}" },
      note: "Not you? This changes your password and signs out every other session.",
    }),
    ...bands.signoff(p, { help: "We'll never ask for your password by email." }),
  ],
});

const commentMention = account({
  key: "comment-mention",
  name: "Comment mention",
  subject: "{{actor_name}} mentioned you",
  sampleValues: {
    first_name: "Kai",
    actor_name: "Ivy Shah",
    context_name: "Q4 launch plan",
    comment_body:
      "Can you take a look at the pricing section before Thursday? I think we're underselling the free plan.",
    thread_url: `${EX}/thread`,
  },
  id: "mention",
  previewText: "{{actor_name}} mentioned you in {{context_name}}.",
  variables: [FIRST_NAME, ...inputs("actor_name", "context_name", "comment_body", "thread_url")],
  blocks: [
    ...bands.headerWordmark(p, NORTHWIND),
    ...bands.heroHeadline(p, {
      title: "{{actor_name}} mentioned you",
      lead: "Hi {{first_name}}, it's in {{context_name}}.",
    }),
    band(
      [
        section(
          [copy("{{comment_body}}", p.ink, { fontSize: 17, lineHeight: "1.5", marginBottom: 0 })],
          {
            backgroundColor: p.tint,
            paddingX: 24,
            paddingY: 24,
            border: { radius: bands.CARD_RADIUS },
          },
        ),
      ],
      { paddingY: 0 },
    ),
    ...bands.buttonBand(p, { cta: { label: "Open the thread", href: "{{thread_url}}" } }),
    ...bands.signoff(p, { help: "You get this because you follow {{context_name}}." }),
  ],
});

export const ACCOUNT: readonly SampleTemplate[] = [
  welcome,
  emailVerification,
  magicLink,
  passwordReset,
  receipt,
  invoice,
  teamInvite,
  shippingConfirmation,
  subscriptionRenewal,
  trialEnding,
  securityAlert,
  commentMention,
];
