// Transactional samples, second set — the EMAIL_DESIGN.md house style (600px
// card, bands with their own gutters, black on white) composed from
// the themed band builders in bands.ts plus the extra bands in sample-kit.ts.
// Every one is a complete, sendable EmailDocument: the gallery previews it,
// "Add to workspace" clones it, and the codec round-trip test keeps it honest.
//
// Copy is sample copy for a fictional brand; {{variables}} mark the values a
// real send supplies. `sampleValues` fills them for previews.

import {
  bands,
  band,
  copy,
  FIRST_NAME,
  h2,
  inputs,
  linkBand,
  palette,
  personRow,
  productLines,
  progressBar,
  sampleDocument,
  section,
  spacer,
  starRow,
  stockAvatar,
  stockSquare,
  stockWide,
  timeline,
  type SampleTemplate,
} from "./sample-kit";

const EX = "https://northwind.example";

// ---------------------------------------------------------------------------
// Order confirmation — e-commerce, product lines + totals
// ---------------------------------------------------------------------------
const orderConfirmation = (() => {
  const p = palette("ink");
  const brand = { name: "Alder & Finch" };
  return {
    key: "order-confirmation",
    name: "Order confirmation",
    category: "transactional" as const,
    subject: "Order {{order_number}} confirmed",
    sampleValues: {
      first_name: "Noah",
      order_number: "#A-10482",
      order_date: "Nov 5, 2026",
      delivery_window: "Nov 9 to 11",
      shipping_address: "14 Harbour Lane, Apt 3, Bristol BS1 4QA",
      order_url: `${EX}/orders/A-10482`,
    },
    design: sampleDocument({
      key: "order",
      category: "transactional",
      previewText:
        "Thanks, {{first_name}}. Order {{order_number}} is confirmed and arrives {{delivery_window}}.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs("order_number", "order_date", "delivery_window", "shipping_address", "order_url"),
      ],
      blocks: [
        ...bands.headerWordmark(p, brand, { label: "Order {{order_number}}" }),
        ...bands.heroHeadline(p, {
          title: "Thanks for your order, {{first_name}}",
          lead: "We're getting it ready now. You'll get another email with tracking the moment it ships.",
        }),
        ...bands.statusCard(p, {
          name: "Order {{order_number}}",
          state: "Confirmed",
          more: "arrives {{delivery_window}}",
        }),
        ...bands.buttonBand(p, {
          cta: { label: "View your order", href: "{{order_url}}" },
          note: "Wrong address? You can change it there until the parcel ships.",
        }),
        spacer(20),
        band([h2("What you ordered", p.ink, { marginBottom: 0 })], { paddingY: 0 }),
        spacer(14),
        ...productLines(p, [
          {
            image: stockSquare("sneakerTan"),
            name: "Court sneaker",
            meta: "Tan · EU 42",
            price: "$128.00",
          },
          {
            image: stockSquare("tee"),
            name: "Linen crew tee",
            meta: "Sand · M · ×2",
            price: "$84.00",
          },
          {
            image: stockSquare("watch"),
            name: "Field watch",
            meta: "Steel · 38 mm",
            price: "$240.00",
          },
        ]),
        ...bands.summary(p, {
          lines: [
            { label: "Subtotal", value: "$452.00" },
            { label: "Shipping", value: "Free" },
            { label: "Tax", value: "$36.16" },
          ],
          total: { label: "Total charged", value: "$488.16" },
        }),
        ...bands.iconRows(p, {
          rows: [
            { icon: "map-pin", title: "Ships to", line: "{{shipping_address}}" },
            { icon: "credit-card", title: "Paid with", line: "Visa ending 4421" },
          ],
        }),
        ...bands.signoff(p, {
          help: "Questions about your order? Reply to this email and a real person will help.",
          signature: "The Alder & Finch team",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// One-time code — the code big in its card, nothing else to do
// ---------------------------------------------------------------------------
const oneTimeCode = (() => {
  const p = palette("ink");
  return {
    key: "one-time-code",
    name: "One-time code",
    category: "transactional" as const,
    subject: "{{code}} is your Northwind sign-in code",
    sampleValues: {
      code: "482 913",
      expiry_minutes: "10",
      device: "Chrome on macOS",
    },
    design: sampleDocument({
      key: "otp",
      category: "transactional",
      previewText: "Your code is {{code}}. It expires in {{expiry_minutes}} minutes.",
      palette: p,
      variables: inputs("code", "expiry_minutes", "device"),
      blocks: [
        ...bands.headerWordmark(p, { name: "Northwind" }),
        ...bands.heroHeadline(p, {
          title: "Your sign-in code",
          lead: "Enter it on the sign-in screen. It works once, for {{expiry_minutes}} minutes.",
        }),
        ...bands.codeCard(p, { code: "{{code}}" }),
        ...bands.iconRows(p, {
          rows: [
            {
              icon: "laptop",
              title: "Asked for on {{device}}",
              line: "Not you? Ignore this email. Nobody can sign in without the code.",
            },
          ],
        }),
        ...bands.signoff(p, {
          help: "Northwind will never ask you for this code by phone or chat.",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Delivery update — a timeline of the parcel's progress
// ---------------------------------------------------------------------------
const deliveryUpdate = (() => {
  const p = palette("ink");
  const brand = { name: "Alder & Finch" };
  return {
    key: "delivery-update",
    name: "Out for delivery",
    category: "transactional" as const,
    subject: "Your order {{order_number}} is out for delivery",
    sampleValues: {
      first_name: "Leo",
      order_number: "#A-10482",
      delivery_window: "today between 12 and 4 PM",
      shipping_address: "14 Harbour Lane, Apt 3, Bristol BS1 4QA",
      track_url: `${EX}/track/1Z999AA10123456784`,
    },
    design: sampleDocument({
      key: "delivery",
      category: "transactional",
      previewText: "Your parcel is on the van and arrives {{delivery_window}}.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs("order_number", "delivery_window", "shipping_address", "track_url"),
      ],
      blocks: [
        ...bands.headerWordmark(p, brand, { label: "Order {{order_number}}" }),
        ...bands.heroHeadline(p, {
          title: "It's on its way",
          lead: "Hi {{first_name}}, your order arrives {{delivery_window}}. Someone may need to sign for it.",
        }),
        ...bands.statusCard(p, {
          name: "Order {{order_number}}",
          state: "Out for delivery",
          more: "1 box",
        }),
        ...bands.buttonBand(p, { cta: { label: "Track your parcel", href: "{{track_url}}" } }),
        spacer(20),
        band([h2("Where it's been", p.ink, { marginBottom: 0 })], { paddingY: 0 }),
        spacer(14),
        ...timeline(p, [
          { title: "Order placed", line: "Thu, Nov 5, 2:20 PM", state: "done" },
          {
            title: "Packed and shipped",
            line: "Fri, Nov 6, 5:40 PM, Bristol depot",
            state: "done",
          },
          { title: "Out for delivery", line: "Today, on the van since 8:05 AM", state: "current" },
          { title: "Delivered", line: "We'll email you when it's at the door", state: "todo" },
        ]),
        spacer(14),
        ...bands.eventDetails(p, {
          title: "Delivery details",
          rows: [
            { icon: "map-pin", label: "Delivering to", value: "{{shipping_address}}" },
            {
              icon: "clock",
              label: "Can't be in?",
              value: "Leave a note for the driver or pick a safe place in tracking.",
            },
          ],
          link: { label: "Change delivery instructions →", href: "{{track_url}}" },
        }),
        ...bands.signoff(p, {
          help: "Problem with the delivery? Reply here and we'll chase it with the courier.",
          signature: "The Alder & Finch team",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Appointment reminder — the details rows + reschedule link
// ---------------------------------------------------------------------------
const appointmentReminder = (() => {
  const p = palette("ink");
  return {
    key: "appointment-reminder",
    name: "Appointment reminder",
    category: "transactional" as const,
    subject: "Reminder: your appointment on {{appointment_date}}",
    sampleValues: {
      first_name: "Jack",
      appointment_date: "Thursday, November 12",
      appointment_time: "10:30 to 11:00 AM",
      practitioner: "Dr Hannah Okafor",
      location: "Parkside Clinic, 22 Elm Row, Edinburgh EH7 4AA",
      calendar_url: `${EX}/appointments/88213/calendar.ics`,
      reschedule_url: `${EX}/appointments/88213`,
    },
    design: sampleDocument({
      key: "appt",
      category: "transactional",
      previewText:
        "{{appointment_date}} at {{appointment_time}} with {{practitioner}}. Reply or reschedule any time.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs(
          "appointment_date",
          "appointment_time",
          "practitioner",
          "location",
          "calendar_url",
          "reschedule_url",
        ),
      ],
      blocks: [
        ...bands.headerWordmark(p, { name: "Parkside Clinic" }),
        ...bands.heroHeadline(p, {
          title: "See you on {{appointment_date}}",
          lead: "Hi {{first_name}}, this is a reminder of your appointment. Please arrive five minutes early so we can check you in.",
        }),
        ...bands.statusCard(p, {
          name: "{{appointment_time}}",
          state: "Confirmed",
          more: "with {{practitioner}}",
        }),
        ...bands.buttonBand(p, { cta: { label: "Add to calendar", href: "{{calendar_url}}" } }),
        ...bands.eventDetails(p, {
          title: "Before you come",
          rows: [
            { icon: "map-pin", label: "Where", value: "{{location}}" },
            {
              icon: "clipboard-list",
              label: "What to bring",
              value: "A photo ID and any medication you're taking.",
            },
            {
              icon: "calendar-clock",
              label: "Feeling unwell?",
              value: "Reschedule online and we'll find you the next free slot.",
            },
          ],
          link: { label: "Reschedule or cancel →", href: "{{reschedule_url}}" },
        }),
        ...bands.signoff(p, {
          help: "Running late? Reply to this email or call the front desk on 0131 555 0147.",
          signature: "Parkside Clinic",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Payment failed — the facts, what happens next, one fix button
// ---------------------------------------------------------------------------
const paymentFailed = (() => {
  const p = palette("ink");
  return {
    key: "payment-failed",
    name: "Payment failed",
    category: "transactional" as const,
    subject: "Action needed: your payment for {{plan_name}} didn't go through",
    sampleValues: {
      first_name: "Luna",
      plan_name: "Pro",
      amount: "$29.00",
      card_last4: "4421",
      retry_date: "Nov 12, 2026",
      grace_end_date: "Nov 19, 2026",
      update_url: `${EX}/billing/payment-method`,
    },
    design: sampleDocument({
      key: "dunning",
      category: "transactional",
      previewText:
        "We couldn't charge the card ending {{card_last4}}. Update it by {{grace_end_date}} to keep your plan.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs(
          "plan_name",
          "amount",
          "card_last4",
          "retry_date",
          "grace_end_date",
          "update_url",
        ),
      ],
      blocks: [
        ...bands.headerWordmark(p, { name: "Lumen" }),
        ...bands.heroHeadline(p, {
          title: "Your card was declined",
          lead: "Hi {{first_name}}, we tried to charge {{amount}} for your {{plan_name}} plan and the bank said no. Nothing has changed yet.",
        }),
        ...bands.statusCard(p, {
          name: "{{plan_name}} plan, {{amount}}",
          state: "Declined",
          tone: "critical",
          more: "Visa ending {{card_last4}}",
        }),
        ...bands.buttonBand(p, {
          cta: { label: "Update payment method", href: "{{update_url}}" },
          note: "Takes a minute. We'll retry straight away once it's updated.",
        }),
        ...bands.iconRows(p, {
          title: "What happens next",
          rows: [
            {
              icon: "refresh-cw",
              title: "We'll try again on {{retry_date}}",
              line: "And once more two days later.",
            },
            {
              icon: "calendar-check",
              title: "Your plan stays on until {{grace_end_date}}",
              line: "Nothing is paused and nothing is deleted in the meantime.",
            },
            {
              icon: "circle-help",
              title: "Why it may have failed",
              line: "An expired card, a spending limit, or a bank that wants you to approve the charge.",
            },
          ],
        }),
        ...bands.signoff(p, {
          help: "Already fixed it, or think this is a mistake? Reply to this email and we'll sort it out.",
          signature: "The Lumen billing team",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Usage alert — a real progress bar and the numbers
// ---------------------------------------------------------------------------
const usageAlert = (() => {
  const p = palette("ink");
  return {
    key: "usage-alert",
    name: "Usage limit warning",
    category: "transactional" as const,
    subject: "You've used {{percent_used}}% of your {{plan_name}} plan",
    sampleValues: {
      first_name: "Max",
      workspace_name: "Northwind Labs",
      plan_name: "Starter",
      percent_used: "82",
      used: "41,200",
      limit: "50,000",
      reset_date: "Dec 1, 2026",
      upgrade_url: `${EX}/settings/billing`,
    },
    design: sampleDocument({
      key: "usage",
      category: "transactional",
      previewText: "{{used}} of {{limit}} sends used. Your allowance resets on {{reset_date}}.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs(
          "workspace_name",
          "plan_name",
          "percent_used",
          "used",
          "limit",
          "reset_date",
          "upgrade_url",
        ),
      ],
      blocks: [
        ...bands.headerWordmark(p, { name: "Northwind" }, { label: "{{workspace_name}}" }),
        ...bands.heroHeadline(p, {
          title: "You're at {{percent_used}}% of your plan",
          lead: "Hi {{first_name}}, at the current pace {{workspace_name}} reaches its limit before it resets on {{reset_date}}.",
        }),
        ...progressBar(p, 82, { label: "Sends this month", value: "{{used}} of {{limit}}" }),
        ...bands.buttonBand(p, {
          cta: { label: "Upgrade {{workspace_name}}", href: "{{upgrade_url}}" },
          note: "It applies at once. You pay only for the rest of the month.",
        }),
        ...bands.iconRows(p, {
          title: "What happens at 100%",
          rows: [
            {
              icon: "clock",
              title: "New sends wait",
              line: "They go out after the reset, or as soon as you upgrade.",
            },
            {
              icon: "shield-check",
              title: "Codes and receipts still go out",
              line: "A small reserve is kept for them.",
            },
          ],
        }),
        ...bands.signoff(p, {
          help: "Expecting a spike? Reply and we'll raise the limit temporarily.",
          signature: "The Northwind team",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Export ready — ink, a file to download before it expires
// ---------------------------------------------------------------------------
const exportReady = (() => {
  const p = palette("ink");
  return {
    key: "export-ready",
    name: "Export ready",
    category: "transactional" as const,
    subject: "Your {{export_name}} export is ready",
    sampleValues: {
      first_name: "Zoe",
      export_name: "Contacts",
      file_name: "contacts-2026-11-05.csv",
      row_count: "128,406",
      file_size: "18.2 MB",
      expires_at: "Nov 12, 2026",
      download_url: `${EX}/exports/9f2c1a/download`,
    },
    design: sampleDocument({
      key: "export",
      category: "transactional",
      previewText:
        "{{file_name}} ({{file_size}}) is ready to download. The link works until {{expires_at}}.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs(
          "export_name",
          "file_name",
          "row_count",
          "file_size",
          "expires_at",
          "download_url",
        ),
      ],
      blocks: [
        ...bands.headerWordmark(p, { name: "Northwind" }),
        ...bands.heroHeadline(p, {
          title: "Your {{export_name}} export is ready",
          lead: "Hi {{first_name}}, the file you asked for has finished building.",
        }),
        ...bands.statusCard(p, {
          name: "{{file_name}}",
          state: "Ready",
          more: "{{row_count}} rows, {{file_size}}",
        }),
        ...bands.buttonBand(p, {
          cta: { label: "Download the file", href: "{{download_url}}" },
          note: "The link works until {{expires_at}}, and only for you.",
        }),
        ...bands.signoff(p, {
          help: "Need it again later? Start a new export from the Contacts page any time.",
          signature: "The Northwind team",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Booking confirmation — a hotel photo, check-in details, total
// ---------------------------------------------------------------------------
const bookingConfirmation = (() => {
  const p = palette("ink");
  return {
    key: "booking-confirmation",
    name: "Booking confirmation",
    category: "transactional" as const,
    subject: "You're booked: {{property_name}}, {{check_in}}",
    sampleValues: {
      first_name: "Noah",
      property_name: "Crescent House, Lisbon",
      confirmation_code: "KL-7Q2M9",
      check_in: "Fri, Nov 20",
      check_out: "Mon, Nov 23",
      guests: "2 adults",
      total: "€612.00",
      manage_url: `${EX}/bookings/KL-7Q2M9`,
    },
    design: sampleDocument({
      key: "booking",
      category: "transactional",
      previewText: "Confirmation {{confirmation_code}}. {{check_in}} to {{check_out}}, {{guests}}.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs(
          "property_name",
          "confirmation_code",
          "check_in",
          "check_out",
          "guests",
          "total",
          "manage_url",
        ),
      ],
      blocks: [
        ...bands.headerWordmark(p, { name: "Keel" }, { label: "{{confirmation_code}}" }),
        ...bands.heroMedia(p, {
          image: stockWide("apartment"),
          alt: "{{property_name}}",
          title: "You're off to Lisbon, {{first_name}}",
          lead: "Your host has your arrival time and will send check-in instructions the day before.",
        }),
        ...bands.statusCard(p, {
          name: "{{property_name}}",
          state: "Booked",
          more: "{{check_in}} to {{check_out}}, {{guests}}",
        }),
        ...bands.buttonBand(p, {
          cta: { label: "Manage booking", href: "{{manage_url}}" },
          note: "Free cancellation until 48 hours before check-in.",
        }),
        ...bands.eventDetails(p, {
          title: "Your stay",
          rows: [
            { icon: "calendar-check", label: "Check-in", value: "{{check_in}}, from 3 PM" },
            { icon: "calendar-x", label: "Check-out", value: "{{check_out}}, by 11 AM" },
            { icon: "map-pin", label: "Address", value: "Rua da Prata 142, 1100-420 Lisboa" },
          ],
        }),
        ...bands.summary(p, {
          heading: "Payment",
          meta: "Paid in full",
          lines: [
            { label: "3 nights × €180", value: "€540.00" },
            { label: "Cleaning fee", value: "€45.00" },
            { label: "City tax", value: "€27.00" },
          ],
          total: { label: "Total", value: "{{total}}" },
        }),
        spacer(16),
        ...bands.signoff(p, {
          help: "Questions about the place? Message your host from the booking page and they'll reply within a few hours.",
          signature: "The Keel team",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Support reply — an agent's message quoted with their photo
// ---------------------------------------------------------------------------
const supportReply = (() => {
  const p = palette("ink");
  return {
    key: "support-reply",
    name: "Support reply",
    category: "transactional" as const,
    subject: "Re: {{ticket_subject}} [#{{ticket_id}}]",
    sampleValues: {
      first_name: "Leo",
      ticket_id: "4821",
      ticket_subject: "Webhook retries stopped overnight",
      agent_name: "Ivy Shah",
      agent_role: "Support engineer",
      reply_body:
        "Thanks for the detail. The retries stopped because your endpoint started answering 410 at 2:14 AM, which we treat as 'stop sending'. I've re-enabled the endpoint and replayed the 37 events from that window. Could you confirm they've arrived?",
      ticket_url: `${EX}/support/tickets/4821`,
    },
    design: sampleDocument({
      key: "support",
      category: "transactional",
      previewText: "{{agent_name}} replied to your request about {{ticket_subject}}.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs(
          "ticket_id",
          "ticket_subject",
          "agent_name",
          "agent_role",
          "reply_body",
          "ticket_url",
        ),
      ],
      blocks: [
        ...bands.headerWordmark(
          p,
          { name: "Northwind Support" },
          { label: "Ticket #{{ticket_id}}" },
        ),
        ...bands.heroHeadline(p, {
          title: "{{agent_name}} replied",
          lead: "Hi {{first_name}}, there's an update on your request: {{ticket_subject}}.",
        }),
        personRow(p, {
          image: stockAvatar("portraitWoman2"),
          name: "{{agent_name}}",
          meta: "{{agent_role}}",
        }),
        spacer(16),
        band(
          [
            section([copy("{{reply_body}}", p.ink, { marginBottom: 0 })], {
              backgroundColor: p.tint,
              paddingX: 24,
              paddingY: 24,
              border: { radius: bands.CARD_RADIUS },
            }),
          ],
          { paddingY: 0 },
        ),
        ...bands.buttonBand(p, {
          cta: { label: "Reply on the ticket", href: "{{ticket_url}}" },
          note: "Or reply to this email. Your answer lands on the same ticket.",
        }),
        ...bands.signoff(p, {
          help: "We're here Monday to Friday, 8 AM to 8 PM UTC. Urgent outage? Mark the ticket as urgent and we'll page someone.",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Weekly report — "your week in numbers" with stats and top items
// ---------------------------------------------------------------------------
const weeklyReport = (() => {
  const p = palette("ink");
  return {
    key: "weekly-report",
    name: "Weekly report",
    category: "transactional" as const,
    subject: "Your week in numbers: {{week_label}}",
    sampleValues: {
      first_name: "Jack",
      workspace_name: "Northwind Labs",
      week_label: "Oct 26 to Nov 1",
      sent: "24,180",
      delivery_rate: "99.2%",
      open_rate: "41.7%",
      dashboard_url: `${EX}/dashboard`,
    },
    design: sampleDocument({
      key: "weekly",
      category: "transactional",
      previewText:
        "{{sent}} sent, {{delivery_rate}} delivered, {{open_rate}} opened. Here's what moved.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs(
          "workspace_name",
          "week_label",
          "sent",
          "delivery_rate",
          "open_rate",
          "dashboard_url",
        ),
      ],
      blocks: [
        ...bands.headerWordmark(p, { name: "Northwind" }, { label: "{{week_label}}" }),
        ...bands.heroHeadline(p, {
          title: "Your week in numbers",
          lead: "Hi {{first_name}}, here's how {{workspace_name}} did last week.",
        }),
        ...bands.stats(p, {
          items: [
            { value: "{{sent}}", label: "emails sent" },
            { value: "{{delivery_rate}}", label: "delivered" },
            { value: "{{open_rate}}", label: "opened" },
          ],
        }),
        ...bands.buttonBand(p, { cta: { label: "Open the dashboard", href: "{{dashboard_url}}" } }),
        ...bands.iconRows(p, {
          title: "What moved",
          rows: [
            {
              icon: "trending-up",
              title: "Onboarding sequence",
              line: "Clicks up 18% after the new day-3 email went live on Tuesday.",
            },
            {
              icon: "mail-check",
              title: "Domain health",
              line: "All three sending domains verified. Bounces stayed under 0.4%.",
            },
            {
              icon: "triangle-alert",
              title: "One thing to look at",
              line: "The 'Invoice ready' template had 9 complaints. Check the subject line.",
            },
          ],
        }),
        ...bands.callout(p, {
          title: "Tip: send receipts from their own domain",
          body: "Then a marketing campaign can never drag down receipts and sign-in codes.",
          link: { label: "Read the guide →", href: `${EX}/guides/sending-domains` },
        }),
        ...bands.signoff(p, {
          help: "You get this every Monday. Change the schedule or turn it off in Settings.",
          signature: "The Northwind team",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Document to sign — who sent what and when it's due
// ---------------------------------------------------------------------------
const documentToSign = (() => {
  const p = palette("ink");
  return {
    key: "document-to-sign",
    name: "Document to sign",
    category: "transactional" as const,
    subject: "{{sender_name}} sent you {{document_name}} to sign",
    sampleValues: {
      first_name: "Luna",
      sender_name: "Eve Marsh",
      sender_company: "Harbor Design",
      document_name: "Master services agreement",
      due_date: "Fri, Nov 13",
      page_count: "12",
      sign_url: `${EX}/sign/8c1d2f`,
    },
    design: sampleDocument({
      key: "sign",
      category: "transactional",
      previewText:
        "{{document_name}} from {{sender_company}} is waiting for your signature. Due {{due_date}}.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs(
          "sender_name",
          "sender_company",
          "document_name",
          "due_date",
          "page_count",
          "sign_url",
        ),
      ],
      blocks: [
        ...bands.headerWordmark(p, { name: "Inkwell" }),
        ...bands.heroHeadline(p, {
          title: "{{sender_name}} needs your signature",
          lead: "Hi {{first_name}}, review the document and sign it in your browser. You don't need an account.",
        }),
        ...bands.statusCard(p, {
          name: "{{document_name}}",
          state: "Due {{due_date}}",
          tone: "warning",
          more: "{{page_count}} pages",
        }),
        ...bands.buttonBand(p, {
          cta: { label: "Review and sign", href: "{{sign_url}}" },
          note: "The link is only for you. Don't forward this email.",
        }),
        ...bands.iconRows(p, {
          rows: [
            { icon: "user", title: "From {{sender_name}}", line: "{{sender_company}}" },
            {
              icon: "circle-help",
              title: "Not expecting this?",
              line: "Decline from the document page and {{sender_name}} will be told. Nothing is signed until you confirm.",
            },
          ],
        }),
        ...bands.signoff(p, {
          help: "Questions about the contents? Reply to this email and it goes straight to {{sender_name}}.",
          small: "Sent via Inkwell on behalf of {{sender_company}}.",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Review request — the product, one-tap stars, a review button
// ---------------------------------------------------------------------------
const reviewRequest = (() => {
  const p = palette("ink");
  return {
    key: "review-request",
    name: "Review request",
    category: "transactional" as const,
    subject: "How's your {{product_name}}, {{first_name}}?",
    sampleValues: {
      first_name: "Max",
      product_name: "Court sneaker",
      order_number: "#A-10482",
      review_url: `${EX}/review/A-10482`,
    },
    design: sampleDocument({
      key: "review",
      category: "transactional",
      previewText: "Tap a star to rate your {{product_name}}. Takes ten seconds.",
      palette: p,
      variables: [FIRST_NAME, ...inputs("product_name", "order_number", "review_url")],
      blocks: [
        ...bands.headerWordmark(p, { name: "Alder & Finch" }, { label: "Order {{order_number}}" }),
        ...bands.heroHeadline(p, {
          title: "How's the {{product_name}}?",
          lead: "Hi {{first_name}}, you've had it a week now. Your rating helps the next person choose.",
        }),
        ...bands.statusCard(p, {
          name: "{{product_name}}",
          state: "Delivered",
          more: "Nov 9",
          image: { src: stockSquare("sneakerTan"), alt: "{{product_name}}" },
        }),
        spacer(28),
        band([h2("Tap a star to rate it", p.ink, { marginBottom: 0 })], { paddingY: 0 }),
        spacer(14),
        starRow("{{review_url}}"),
        ...bands.buttonBand(p, {
          cta: { label: "Write a short review", href: "{{review_url}}" },
          note: "Two sentences is plenty. Photos are welcome.",
        }),
        ...bands.signoff(p, {
          help: "Something not right with it? Reply to this email first and we'll make it right.",
          signature: "The Alder & Finch team",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Password changed — ink, the confirmation every account product sends
// ---------------------------------------------------------------------------
const passwordChanged = (() => {
  const p = palette("ink");
  return {
    key: "password-changed",
    name: "Password changed",
    category: "transactional" as const,
    subject: "Your Northwind password was changed",
    sampleValues: {
      first_name: "Zoe",
      changed_at: "Today at 9:41 AM UTC",
      device: "Chrome on macOS",
      location: "Lisbon, Portugal",
      secure_url: `${EX}/account/security`,
    },
    design: sampleDocument({
      key: "pwchanged",
      category: "transactional",
      previewText:
        "Changed {{changed_at}} from {{device}}. If that wasn't you, secure your account now.",
      palette: p,
      variables: [FIRST_NAME, ...inputs("changed_at", "device", "location", "secure_url")],
      blocks: [
        ...bands.headerWordmark(p, { name: "Northwind" }),
        ...bands.heroHeadline(p, {
          title: "Your password was changed",
          lead: "Hi {{first_name}}, if you did this, there's nothing else to do.",
        }),
        ...bands.eventDetails(p, {
          title: "The change",
          rows: [
            { icon: "clock", label: "When", value: "{{changed_at}}" },
            { icon: "laptop", label: "Device", value: "{{device}}" },
            { icon: "map-pin", label: "Approximate location", value: "{{location}}" },
          ],
        }),
        ...bands.callout(p, {
          title: "Wasn't you?",
          body: "Lock your account now. It resets the password, signs out every other session and shows you what happened.",
        }),
        ...bands.buttonBand(p, { cta: { label: "Secure my account", href: "{{secure_url}}" } }),
        ...bands.signoff(p, {
          help: "Northwind will never ask for your password by email, phone or chat.",
          small: "Security notices can't be turned off.",
        }),
      ],
    }),
  };
})();

// ---------------------------------------------------------------------------
// Subscription cancelled — ink, graceful exit, what they keep, one way back
// ---------------------------------------------------------------------------
const subscriptionCancelled = (() => {
  const p = palette("ink");
  return {
    key: "subscription-cancelled",
    name: "Subscription cancelled",
    category: "transactional" as const,
    subject: "Your {{plan_name}} plan is cancelled",
    sampleValues: {
      first_name: "Noah",
      plan_name: "Pro",
      access_until: "Dec 1, 2026",
      resubscribe_url: `${EX}/settings/billing`,
      export_url: `${EX}/settings/export`,
    },
    design: sampleDocument({
      key: "cancel",
      category: "transactional",
      previewText: "You keep {{plan_name}} until {{access_until}}. Nothing is deleted.",
      palette: p,
      variables: [
        FIRST_NAME,
        ...inputs("plan_name", "access_until", "resubscribe_url", "export_url"),
      ],
      blocks: [
        ...bands.headerWordmark(p, { name: "Northwind" }),
        ...bands.heroHeadline(p, {
          title: "Your plan is cancelled",
          lead: "Sorry to see you go, {{first_name}}. You won't be charged again.",
        }),
        ...bands.statusCard(p, {
          name: "{{plan_name}} plan",
          state: "Active until {{access_until}}",
          more: "every feature stays on",
        }),
        ...bands.buttonBand(p, {
          cta: { label: "Keep my {{plan_name}} plan", href: "{{resubscribe_url}}" },
          note: "Changed your mind? Your settings and history are exactly as you left them.",
        }),
        ...bands.iconRows(p, {
          title: "What happens after that",
          rows: [
            {
              icon: "package-open",
              title: "You move to the free plan",
              line: "Templates, contacts and history stay put.",
            },
            {
              icon: "download",
              title: "Your data is yours",
              line: "Export contacts, templates and sends at any time, on any plan.",
            },
          ],
        }),
        ...linkBand("Export my data →", "{{export_url}}", p.accentText),
        ...bands.signoff(p, {
          help: "If something didn't work for you, reply and tell us. We read every one.",
          signature: "The Northwind team",
        }),
      ],
    }),
  };
})();

export const TRANSACTIONAL_V2: readonly SampleTemplate[] = [
  orderConfirmation,
  oneTimeCode,
  deliveryUpdate,
  appointmentReminder,
  paymentFailed,
  usageAlert,
  exportReady,
  bookingConfirmation,
  supportReply,
  weeklyReport,
  documentToSign,
  reviewRequest,
  passwordChanged,
  subscriptionCancelled,
];
