// Marketing emails with the managed footer, rendered by the renderer that is
// passed in. Shared by footer-dark-mode.test.ts (the current renderer) and the
// script that froze fixtures/footer-light-0.6.5.json (the 0.6.5 renderer), so
// both render exactly the same inputs.
//
// Every case is light-only (no `darkMode: "auto"`): 0.7.0 must render each of
// them byte-for-byte as 0.6.5 did, except the light-only declaration, which is
// spelled `light only` since 0.7.0.

import type { EmailDocument } from "./schema";
import type { MarketingFooterBrandingInput } from "./marketing-footer-branding";
import type { RenderOptions } from "./render";
import type { ComponentFragment } from "./schema";

export type FooterSnapshotApi = {
  parseTsxDocument: (tsx: string) => { doc: EmailDocument };
  buildMarketingFooterFragment: (
    branding: MarketingFooterBrandingInput,
    mode: "tokens" | "preview",
  ) => ComponentFragment;
  renderToHtml: (
    doc: EmailDocument,
    vars?: Record<string, string>,
    options?: RenderOptions,
  ) => string;
};

// The November Wrapped 2026 email's last screen (white card, no dark mode).
// Gmail on iOS inverted it: the card went dark and the workspace's black
// footer band came out white.
const NEWSLETTER = (theme: string) => `<Email ${theme} category="marketing">
  <Section padding-x={20} padding-y={24}>
    <Text align="left" font-size={15} line-height="1.6" margin-bottom={14}>That's November.</Text>
    <Text align="left" font-size={15} line-height="1.6" margin-bottom={4}>The Unitpost team</Text>
  </Section>
  <Section padding-x={20} padding-y={20}>
    <Section background-color="#f6f4fc" padding-x={20} padding-y={20} border-width={1} border-style="solid" border-color="#ebe6fa" border-radius={14}>
      <Text align="left" color="#6d28d9" font-size={12} margin-bottom={8}>EASTER EGG</Text>
      <Heading level={2} font-size={22} align="left" margin-bottom={10}>Automations are live</Heading>
      <Link href="https://www.unitpost.com/automations" align="left" color="#6d28d9" font-size={15} underline={false} margin-bottom={0}>Take a look →</Link>
    </Section>
  </Section>
</Email>`;

const LIGHT_THEME = `background-color="#f5f5f4" body-color="#ffffff" content-width={588} body-padding={0} body-radius={16} text-color="#191c1f" link-color="#191c1f"`;

const FOOTER_VARS = {
  unsubscribe_url: "https://example.com/unsubscribe/abc",
  company_name: "Work Reactor Inc.",
  company_address: "2055 Limestone Road STE 200-C",
};

const UNITPOST_FOOTER: MarketingFooterBrandingInput = {
  brandTextColor: "#191c1f",
  brandAccentColor: "#191c1f",
  footerUnsubLabel: "Manage email preferences",
};

export const FOOTER_SNAPSHOT_CASES: {
  name: string;
  tsx: string;
  footer: MarketingFooterBrandingInput;
  showPoweredBy: boolean;
}[] = [
  // A default (white) band with Unitpost's text colours.
  {
    name: "newsletter-unitpost-footer",
    tsx: NEWSLETTER(LIGHT_THEME),
    footer: UNITPOST_FOOTER,
    showPoweredBy: true,
  },
  // The unitpo.st workspace's real footer (Apple Mail, 2026-12-04): a black
  // band with white text on the white card. Gmail on iOS inverted it to white.
  {
    name: "newsletter-black-band",
    tsx: NEWSLETTER(LIGHT_THEME),
    footer: {
      brandFooterBgColor: "#000000",
      brandTextColor: "#ffffff",
      brandAccentColor: "#ffffff",
      footerUnsubLabel: "Manage email preferences",
    },
    showPoweredBy: true,
  },
  // No branding set at all: the builder's defaults.
  {
    name: "newsletter-default-footer",
    tsx: NEWSLETTER(LIGHT_THEME),
    footer: {},
    showPoweredBy: false,
  },
  // A band in its own colour, brand accent and font.
  {
    name: "newsletter-branded-band",
    tsx: NEWSLETTER(LIGHT_THEME),
    footer: {
      brandFooterBgColor: "#f4f4f5",
      brandTextColor: "#3f3f46",
      brandAccentColor: "#7c3aed",
      brandFontFamily: "Georgia, 'Times New Roman', serif",
      footerIntroText: "You get this because you signed up at example.com.",
    },
    showPoweredBy: true,
  },
  // A dark card that never opted into dark mode: its footer is unchanged too.
  {
    name: "dark-card-light-only",
    tsx: NEWSLETTER(
      `background-color="#0b0b0c" body-color="#18181b" text-color="#f4f4f5" link-color="#a5b4fc" body-radius={12}`,
    ),
    footer: {},
    showPoweredBy: true,
  },
  // darkMode "off" said out loud renders like unset.
  {
    name: "newsletter-dark-mode-off",
    tsx: NEWSLETTER(`${LIGHT_THEME} dark-mode="off"`),
    footer: UNITPOST_FOOTER,
    showPoweredBy: true,
  },
];

export function renderFooterSnapshotCase(
  api: FooterSnapshotApi,
  c: (typeof FOOTER_SNAPSHOT_CASES)[number],
  extra: RenderOptions = {},
): string {
  const { doc } = api.parseTsxDocument(c.tsx);
  return api.renderToHtml(
    doc,
    {},
    {
      marketingFooter: api.buildMarketingFooterFragment(c.footer, "tokens"),
      footerVars: FOOTER_VARS,
      showPoweredBy: c.showPoweredBy,
      assetBaseUrl: "https://assets.example.com",
      ...extra,
    },
  );
}
