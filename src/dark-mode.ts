// ---------------------------------------------------------------------------
// Dark mode for a Designed email (0.4.0).
//
// Mail clients that honour `prefers-color-scheme` (Apple Mail, iOS Mail,
// Outlook for Mac, some webmail) apply the CSS below when the reader's device
// is dark; Outlook.com's dark mode is reached through its [data-ogsc] /
// [data-ogsb] attribute hooks. Gmail ignores both and applies its own
// inversion, which this can't change.
//
// What changes: the backdrop (.ee-bg), the body card (.ee-body), text whose
// colour is the THEME's text colour (.ee-dm-text), and links in the theme's
// link colour (.ee-dm-link). The renderer only tags text and links that sit on
// the theme's own body card, so copy on a section, row or column with its own
// background keeps its colours (it was chosen against that background).
// Images, buttons and anything given its own colour are never touched, except
// our hosted `ink` icons on the card, which swap to their white copy.
//
// Opt-in: `theme.darkMode: "auto"` (or `<Email dark-mode="auto">`) turns it
// on; only then does the email declare `color-scheme: light dark`. A theme
// without `darkMode` gets no dark CSS (verifier on #1056: on by default it
// changed every existing template sent through /v1, and text given its own
// dark colour went unreadable on the dark card) AND declares itself
// light-only, exactly like `"off"`. Until 0.5.0 an unset theme kept the
// pre-0.4.0 `light dark` declaration with no dark CSS, which told Apple Mail
// and iOS Mail the email handled dark mode itself: they darkened the card
// and left the template's own dark text on it (2026-11-05, a customer
// newsletter in Apple Mail). Declaring what the email actually supports is
// the documented way to keep a light design light (Litmus, Apple's
// supported-color-schemes); the system emails made the same move on
// 2026-11-04 (apps/web system-email.ts). "auto" and "off" render as before.
//
// 0.7.0: light-only is declared as `light only`, not `light`. The Gmail apps
// (iOS and Android) don't list a plain `light` and force their own dark
// recolour on the email; since September 2026 they keep an email light, for
// Google accounts, when its meta says `light only` (Google's Gmail CSS guide;
// issue tracker 201441498).
// On 2026-12-03 the November newsletter, a light-only white card with the
// workspace's black footer band, reached Gmail on iOS inverted: the app turns
// light areas dark AND dark areas light, so the card went dark and the black
// footer band (and the black buttons) came out white. Apple Mail showed it as
// designed in both themes. Apple Mail reads both spellings the same way, so
// nothing changes there or in any light view.
//
// The managed marketing footer (render.ts) follows dark mode too: when its
// band is the card's own colour it joins the card (its text and link take the
// classes below, its fine print DARK_MUTED_CLASS), so an opted-in email's
// footer turns dark with the card instead of staying a white band.
// ---------------------------------------------------------------------------

import { contrastRatio, mix, parseColor, shadeToContrast } from "./color";
import type { Theme } from "./schema";

export const DARK_TEXT_CLASS = "ee-dm-text";
export const DARK_LINK_CLASS = "ee-dm-link";
export const DARK_BG_CLASS = "ee-bg";
// An `ink` icon on the card renders twice: the ink copy (shown) and its white
// copy (hidden); dark mode flips them (render.ts renderImageBlock).
export const DARK_HIDE_CLASS = "ee-dm-hide";
export const DARK_SHOW_CLASS = "ee-dm-show";
// The managed footer's fine print (company · address): muted in both themes.
export const DARK_MUTED_CLASS = "ee-dm-muted";
// Our default near-black button, which the dark card would swallow: it turns
// light, its label dark (render.ts swapsInDarkMode).
export const DARK_BUTTON_CLASS = "ee-dm-btn";
export const DARK_BUTTON_LABEL_CLASS = "ee-dm-btn-label";

/**
 * A bg- utility behind a variant (sm:, hover:, …): it applies only at some
 * widths or states, and the dark text colours can't be scoped the same way,
 * so such a block keeps its own (light-mode) text everywhere (render.ts
 * surfaceCtx) and the lint asks for a look (design-lint.ts).
 */
export const CONDITIONAL_BG_RE =
  /(^|\s)[\w-]+:(?:[\w:-]*:)?bg-(?!(?:transparent|none|inherit|current)(?:\s|$))/;

export type DarkPalette = {
  backgroundColor: string;
  bodyColor: string;
  textColor: string;
  linkColor: string;
};

const DEFAULT_DARK = {
  backgroundColor: "#0f0f11",
  bodyColor: "#1c1c1f",
  textColor: "#ececee",
} as const;

export function darkModeEnabled(theme: Pick<Theme, "darkMode">): boolean {
  return theme.darkMode === "auto";
}

/**
 * Whether the rendered email declares itself light-only (`color-scheme:
 * light only` in the meta tags and in CSS): every theme that did not opt into dark
 * mode, "off" and unset alike. The complement of darkModeEnabled.
 */
export function lightOnlyDeclaration(theme: Pick<Theme, "darkMode">): boolean {
  return !darkModeEnabled(theme);
}

/**
 * The `color-scheme` / `supported-color-schemes` meta value of a light-only
 * email. `light only`, not `light`: Google's Gmail CSS guide lists only the
 * `only` forms for keeping an email light in the Gmail apps (Google accounts),
 * on either meta name (developers.google.com/workspace/gmail/design/css).
 */
export const LIGHT_ONLY_SCHEME = "light only";

/**
 * The `<style>` rule a light-only email carries next to its meta tags, for
 * clients that read the CSS property rather than the tags (Apple Mail on
 * macOS Catalina and later). Gmail strips the property; it reads the meta.
 */
export const LIGHT_ONLY_CSS = ":root{color-scheme:light only;supported-color-schemes:light only;}";

/** The fine-print colour: the text colour mixed 45% toward its background. */
export function mutedOn(text: string, background: string): string {
  return mix(text, background, 0.45);
}

/** The dark palette: the theme's darkColors, else derived defaults. */
export function darkPalette(theme: Pick<Theme, "linkColor" | "darkColors">): DarkPalette {
  const o = theme.darkColors ?? {};
  const bodyColor = o.bodyColor ?? DEFAULT_DARK.bodyColor;
  const textColor = o.textColor ?? DEFAULT_DARK.textColor;
  // The light link colour lifted until it reads on the dark card (AA, 4.5:1).
  const linkColor =
    o.linkColor ??
    (parseColor(theme.linkColor) ? shadeToContrast(theme.linkColor, bodyColor, 4.5) : "#8ab4ff");
  return {
    backgroundColor: o.backgroundColor ?? DEFAULT_DARK.backgroundColor,
    bodyColor,
    textColor,
    linkColor,
  };
}

/** Contrast of the dark palette's text and links on its card (null = unreadable colour). */
export function darkContrast(theme: Pick<Theme, "linkColor" | "darkColors">): {
  text: number | null;
  link: number | null;
} {
  const p = darkPalette(theme);
  return {
    text: contrastRatio(p.textColor, p.bodyColor),
    link: contrastRatio(p.linkColor, p.bodyColor),
  };
}

// Keeps colour syntax only. The slash stays: modern rgb()/hsl() put the alpha
// after it (rgb(28 28 31 / 100%); verifier on #1056). Nothing here can end the
// <style> block or open a comment: "<", "*", ";" and braces are dropped.
const safe = (c: string) => c.replace(/[^#a-zA-Z0-9(),.%/\s-]/g, "");

/**
 * The <style> rules for dark mode ("" when the theme opted out). `muted` adds
 * the fine-print rule, only for an email whose managed footer sits on the card
 * (render.ts), so every other email's CSS stays as it was. So does `button`,
 * for one with a button that swaps.
 */
export function darkModeCss(
  theme: Theme,
  opts: { muted?: boolean; button?: boolean } = {},
): string {
  if (!darkModeEnabled(theme)) return "";
  const p = darkPalette(theme);
  const bg = `background-color:${safe(p.backgroundColor)} !important;`;
  const card = `background-color:${safe(p.bodyColor)} !important;`;
  const text = `color:${safe(p.textColor)} !important;`;
  const link = `color:${safe(p.linkColor)} !important;`;
  const muted = opts.muted
    ? `color:${safe(parseColor(p.textColor) && parseColor(p.bodyColor) ? mutedOn(p.textColor, p.bodyColor) : p.textColor)} !important;`
    : "";
  const button = `background-color:${safe(p.textColor)} !important;`;
  const label = `color:${safe(p.bodyColor)} !important;`;
  return [
    `:root{color-scheme:light dark;supported-color-schemes:light dark;}`,
    `@media (prefers-color-scheme:dark){`,
    `.${DARK_BG_CLASS}{${bg}}`,
    `.ee-body{${card}}`,
    `.${DARK_TEXT_CLASS}{${text}}`,
    `.${DARK_LINK_CLASS}{${link}}`,
    `.${DARK_HIDE_CLASS}{display:none !important;}`,
    `.${DARK_SHOW_CLASS}{display:inline !important;}`,
    muted ? `.${DARK_MUTED_CLASS}{${muted}}` : "",
    opts.button ? `.${DARK_BUTTON_CLASS}{${button}}.${DARK_BUTTON_LABEL_CLASS}{${label}}` : "",
    `}`,
    // Outlook.com dark mode marks recoloured nodes with these attributes.
    `[data-ogsb] .${DARK_BG_CLASS}{${bg}}`,
    `[data-ogsb] .ee-body{${card}}`,
    `[data-ogsc] .${DARK_TEXT_CLASS}{${text}}`,
    `[data-ogsc] .${DARK_LINK_CLASS}{${link}}`,
    `[data-ogsc] .${DARK_HIDE_CLASS}{display:none !important;}`,
    `[data-ogsc] .${DARK_SHOW_CLASS}{display:inline !important;}`,
    muted ? `[data-ogsc] .${DARK_MUTED_CLASS}{${muted}}` : "",
    opts.button
      ? `[data-ogsb] .${DARK_BUTTON_CLASS}{${button}}[data-ogsc] .${DARK_BUTTON_LABEL_CLASS}{${label}}`
      : "",
  ].join("");
}
