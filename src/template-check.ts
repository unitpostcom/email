// A campaign's recipient check renders a v2 template once per member to find
// the data that member lacks. It lives here, beside the send render it calls,
// so the Main App and the engine run the same check (ADR-0273).

import type { ContactData, RenderOptions } from "./render";
import type { EmailDocument } from "./schema";
import { showsNothing } from "./shows-nothing";
import { LIMITS, type TemplateErrorJSON } from "./template-language";
import { renderTemplateForSend, type TemplateSendRender } from "./template-send";
import type { TextRenderOptions } from "./text";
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
// prints {{ unsubscribe_url }} isn't missing data here. The default when a
// caller has no address of its own: a check of a real send passes
// `standInUnsubscribeUrl(app)` (contracts), which has the real link's address
// and length, so a template that tests the link takes the send's branch.
export const PREFLIGHT_UNSUBSCRIBE_URL =
  "https://unsubscribe.invalid/unsubscribe?token=preflight.preflight";

/** What a send renders around the template: the footer, the mark, link modes, the image host. */
export type SendRendering = {
  html?: Omit<RenderOptions, "logic" | "annotate" | "footerVars">;
  text?: Omit<TextRenderOptions, "logic" | "footerVars">;
};

export type DynamicTemplateCheckInput = {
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
  /** The link the check renders with (PREFLIGHT_UNSUBSCRIBE_URL when left out). */
  unsubscribeUrl?: string;
  /** When the email will go out, for a template that reads the time. Now when left out. */
  now?: Date;
  /** What the send renders around the template, so the check measures the same email. */
  rendering?: SendRendering;
};

export type DynamicTemplateCheck = {
  /** The data paths this recipient has no value for: the send leaves them out. */
  missing: string[];
  /**
   * The values are there but the template can't use them (text piped through
   * `money`, a loop over text): the send fails for this recipient with this
   * error. So does an email over the 1 MB limit, or one that takes more CPU time
   * than LIMITS.retryRenderMs: the send counts the same time.
   */
  renderError: TemplateErrorJSON | null;
  /**
   * With a `renderError`, the paths found without a value before the render
   * stopped. Kept apart from `missing`: the failure is what this recipient is
   * counted under.
   */
  missingBeforeError: string[];
  /**
   * What this recipient would get blank: every value is there and the email
   * builds, but the subject has no words, or the body shows nothing (a
   * condition that is false for them, `default: ""`). It still sends.
   */
  empty: { subject: boolean; body: boolean };
};

// What one recipient of a v2 template would get, rendered as the engine
// renders a campaign recipient: branding and the system's unsubscribe link
// provided, the contact at the top level and under `contact`, the campaign's
// fill-only fallbacks. The campaign's pre-send report and Send review count
// members by this. A template that skips a recipient on purpose
// (`{% skip %}`) has nothing missing and no error.
export function checkDynamicTemplate(input: DynamicTemplateCheckInput): DynamicTemplateCheck {
  const unsubscribeUrl = input.unsubscribeUrl ?? PREFLIGHT_UNSUBSCRIBE_URL;
  const footerVars = { ...input.branding, unsubscribe_url: unsubscribeUrl };
  let bodyEmpty = false;
  const onBody = (body: string) => {
    bodyEmpty = showsNothing(body);
  };
  const render = (checkOnly: true | "logic") =>
    renderTemplateForSend({
      doc: input.doc,
      subject: input.subject,
      fromName: input.fromName,
      provided: {
        ...input.branding,
        ...(input.variables ?? {}),
        unsubscribe_url: unsubscribeUrl,
      },
      contact: input.contact,
      contactTags: input.contactTags,
      contactCommerce: input.contactCommerce,
      defaults: input.defaults,
      html: { ...input.rendering?.html, footerVars, onBody },
      text: { ...input.rendering?.text, footerVars },
      checkOnly,
      logic: input.now ? { now: input.now } : undefined,
    });
  let result = render(input.logicOnly ? "logic" : true);
  if (input.logicOnly && nearSizeLimit(result)) result = render(true);
  const failed = result.outcome === "render_error" || result.outcome === "render_timeout";
  // A template without the language isn't rendered by a check.
  const judged = result.outcome === "rendered" && result.language === "v2";
  return {
    missing: result.outcome === "missing_data" ? result.missing : [],
    renderError: failed ? (result.error ?? null) : null,
    missingBeforeError: failed ? result.missing : [],
    empty: {
      subject: judged && !result.subject?.trim(),
      body: judged && bodyEmpty,
    },
  };
}

/**
 * Whether a tags-only check has to be confirmed by building the email. It
 * counts HTML it didn't clean and no footer, so its size is an estimate:
 * cleaning can shrink an email (a comment goes) or grow it (`&` becomes
 * `&amp;`, `<br>` becomes `<br />`). An email over half the limit, or refused
 * for a limit, is measured as the send measures it. Gmail clips at 102 KB, so
 * an ordinary email never pays for it.
 */
function nearSizeLimit(result: TemplateSendRender): boolean {
  return (
    result.error?.code === "limit_exceeded" || (result.htmlBytes ?? 0) > LIMITS.maxOutputBytes / 2
  );
}

/** `checkDynamicTemplate`'s missing data paths alone. */
export function dynamicTemplateMissingPaths(input: DynamicTemplateCheckInput): string[] {
  return checkDynamicTemplate(input).missing;
}
