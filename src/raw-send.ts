// What the recipient of a raw-HTML send (API, SMTP, batch) got. The row keeps
// the body the sender passed; the send step fills the unsubscribe link, adds
// our footer to a marketing email and the "Sent with Unitpost" mark, and keeps
// no copy. Every page that shows such a send (the sent page, the inbox, the
// staff inspector) goes through here, so none shows less than was sent (render
// audit 2026-12-23: a marketing email showed no footer and a literal
// {{unsubscribe_url}} under the words "As sent").
//
// The same calls in the same order as the engine's raw step
// (apps/engine/src/inngest/functions.ts, "RAW HTML"; raw-send.test.ts reads
// it). The workspace's footer, address and plan are today's.

import { appendPoweredBy, appendPoweredByText } from "./brand-mark";
import {
  buildMarketingFooterFragment,
  type MarketingFooterBrandingInput,
} from "./marketing-footer-branding";
import type { ComponentFragment } from "./schema";
import { prepareRawMarketing } from "./text";

export type FooterWorkspace = MarketingFooterBrandingInput & {
  name?: string | null;
  companyName?: string | null;
  companyAddress?: string | null;
};

/** The footer a marketing send gets, and the values its tokens take. */
export function workspaceMarketingFooter(ws: FooterWorkspace): {
  marketingFooter: ComponentFragment;
  footerVars: Record<string, string>;
} {
  const footerVars: Record<string, string> = {};
  const company = ws.companyName ?? ws.name ?? null;
  if (company) footerVars.company_name = company;
  if (ws.companyAddress) footerVars.company_address = ws.companyAddress;
  return { marketingFooter: buildMarketingFooterFragment(ws, "tokens"), footerVars };
}

export type RawSendAsSent = {
  html: string | null;
  text: string | null;
  /** The send put our unsubscribe footer in. */
  footerAdded: boolean;
};

export function rawSendAsSent(
  body: { html: string | null; text: string | null },
  send: {
    /** The row's `dispatchEnvelope`. */
    envelope: unknown;
    /** The stored body is the finished email (a template test send). */
    storedAsSent?: boolean;
    /** The engine's rule (resolveShowPoweredBy) on the workspace's plan. */
    showPoweredBy: boolean;
    /** Our own workspace: its hand-written body can carry the mark already. */
    isProtected?: boolean;
    workspace: FooterWorkspace | null;
    /** A link that opts nobody out. */
    unsubscribeUrl: string;
  },
): RawSendAsSent {
  const envelope =
    send.envelope && typeof send.envelope === "object"
      ? (send.envelope as {
          category?: unknown;
          unitpostFooter?: unknown;
          brandingApplied?: unknown;
        })
      : {};
  let { html, text } = body;
  if (envelope.brandingApplied === true || send.storedAsSent)
    return { html, text, footerAdded: false };
  let footerAdded = false;
  if (envelope.category === "marketing" && (html || text)) {
    const prepared = prepareRawMarketing({
      html: html ?? undefined,
      text: text ?? undefined,
      unsubscribeUrl: send.unsubscribeUrl,
      ...(send.workspace ? workspaceMarketingFooter(send.workspace) : {}),
      unitpostFooter: envelope.unitpostFooter === "own" ? "own" : undefined,
    });
    html = prepared.html ?? null;
    text = prepared.text ?? null;
    footerAdded = prepared.footerAdded;
  }
  if (send.showPoweredBy) {
    const mark = { always: send.isProtected !== true };
    if (html) html = appendPoweredBy(html, undefined, mark);
    if (text) text = appendPoweredByText(text, mark);
  }
  return { html, text, footerAdded };
}
