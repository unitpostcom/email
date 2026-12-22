// A campaign's recipient check renders a v2 template once per member to find
// the data that member lacks. It lives here, beside the send render it calls,
// so the Main App and the engine run the same check (ADR-0273).

import type { ContactData } from "./render";
import type { EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";
import { BUILT_IN_VARIABLES } from "./variables/registry";

// Reserved system tokens the engine fills at send time (not "missing data").
// {{unsubscribe_url}} is minted per-recipient by the engine; never a blocker.
// Read from the built-in registry: an email's system links.
export const SYSTEM_TOKENS: ReadonlySet<string> = new Set(
  BUILT_IN_VARIABLES.filter((v) => v.kind === "system" && v.channels.includes("email")).map(
    (v) => v.name,
  ),
);

// A stand-in for the per-recipient link the engine mints, so a body that
// prints {{ unsubscribe_url }} isn't missing data here.
export const PREFLIGHT_UNSUBSCRIBE_URL = "https://unsubscribe.invalid/preflight";

// The data paths one recipient of a v2 template has no value for, rendered as
// the engine renders a campaign recipient: branding and the system's
// unsubscribe link provided, the contact at the top level and under
// `contact`, the campaign's fill-only fallbacks. The campaign's pre-send
// report and Send review count members by this. A render that fails or
// skips for another reason has no missing data.
export function dynamicTemplateMissingPaths(input: {
  doc: EmailDocument;
  subject: string;
  fromName?: string;
  branding: Record<string, string>;
  contact: ContactData;
  defaults: Record<string, string>;
  /** The send's own data (an automation step's mapped values; F123's dry run). */
  variables?: Record<string, unknown>;
  /** The recipient's tag names (`contact.tags`), as the engine loads them. */
  contactTags?: readonly string[];
  /** The recipient's shopping totals (`contact.commerce`), as the engine loads them. */
  contactCommerce?: Readonly<Record<string, unknown>>;
  /**
   * Run the tags only: no HTML clean-up, no text version (Fill.checkOnly;
   * `campaigns.preflight.logic-only-check`). The same paths are reported.
   */
  logicOnly?: boolean;
}): string[] {
  const result = renderTemplateForSend({
    doc: input.doc,
    subject: input.subject,
    fromName: input.fromName,
    provided: {
      ...input.branding,
      ...(input.variables ?? {}),
      unsubscribe_url: PREFLIGHT_UNSUBSCRIBE_URL,
    },
    contact: input.contact,
    contactTags: input.contactTags,
    contactCommerce: input.contactCommerce,
    defaults: input.defaults,
    html: { footerVars: { unsubscribe_url: PREFLIGHT_UNSUBSCRIBE_URL } },
    text: {},
    checkOnly: input.logicOnly ? "logic" : true,
  });
  return result.outcome === "missing_data" ? result.missing : [];
}
