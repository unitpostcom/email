// Sample email templates — ready-to-use EmailDocument starting points covering
// the most common transactional and marketing sends. Each is a valid canonical
// document (same shape the visual/code editor and the send API consume), so it
// can be dropped straight into a Template `design` column or POSTed to
// /api/email/templates and opened in the editor with no further conversion.
//
// Variables follow the manifest model in schema.ts:
//   • source "input"   — caller-supplied per send (transactional 1:1).
//   • source "contact" — resolved from the recipient's Contact row (marketing).
// Marketing samples carry the unsubscribe + postal-address footer required by
// CAN-SPAM/GDPR (see EmailDocument.category docs).

// BRAND / DEFAULT_LOGO_URL / BRAND_THEME live in sample-kit.ts and are
// re-exported here so existing imports keep working.
import {
  BRAND,
  BRAND_THEME,
  DEFAULT_LOGO_URL,
  isDefaultLogo,
  type SampleTemplate,
} from "./sample-kit";
export { BRAND, BRAND_THEME, DEFAULT_LOGO_URL, isDefaultLogo, type SampleTemplate };
import { ACCOUNT } from "./samples-account";
import { TRANSACTIONAL_V2 } from "./samples-transactional-v2";
import { MARKETING_V2 } from "./samples-marketing-v2";
import { NEWSLETTER_REBUILDS, NEWSLETTERS_V2 } from "./samples-newsletters";
import { MARKETING_REBUILDS, MARKETING_V3 } from "./samples-marketing-v3";

const rebuilt = (key: string): SampleTemplate => {
  const t = [...NEWSLETTER_REBUILDS, ...MARKETING_REBUILDS].find((r) => r.key === key);
  if (!t) throw new Error(`samples: no rebuilt sample "${key}"`);
  return t;
};

// The full registry. Order here is the fallback display order for pickers that
// don't group; the public gallery (apps/web lib/templates/library.ts) curates
// its own order and grouping.
export const SAMPLE_TEMPLATES: readonly SampleTemplate[] = [
  ...ACCOUNT,
  rebuilt("newsletter"),
  rebuilt("july-newsletter"),
  rebuilt("product-announcement"),
  rebuilt("event-invite"),
  rebuilt("discount-offer"),
  rebuilt("re-engagement"),
  rebuilt("feedback-survey"),
  rebuilt("waitlist-invite"),
  rebuilt("abandoned-cart"),
  rebuilt("case-study"),
  rebuilt("webinar-recap"),
  rebuilt("referral"),
  ...TRANSACTIONAL_V2,
  ...MARKETING_V2,
  ...NEWSLETTERS_V2,
  ...MARKETING_V3,
];

export function getSampleTemplate(key: string): SampleTemplate | undefined {
  return SAMPLE_TEMPLATES.find((t) => t.key === key);
}
