// THE "SENT WITH UNITPOST" MARK — one source for every surface that shows it:
// the designed renderer (render.ts), the engine's raw API/SMTP path, the text
// renderer, hand-written system mail, and the dashboard previews
// (`@unitpost/email/brand-mark`, monorepo-only). Deliberately dependency-free
// (a type-only import) so a client component can import it without pulling
// in the renderer.

import type { Theme } from "./schema";

/**
 * Our logo as an email loads it, wherever a sent email shows it. A picture an
 * email already points at is never drawn over: a new logo gets a new file name
 * (docs/design/brand.md "Files"), and the old file stays where it is.
 */
export const UNITPOST_LOGO_URL = "https://www.unitpost.com/unitpost-logo-192.png";

/** The logo until December 2026: in emails already sent and in saved templates. */
export const UNITPOST_LOGO_URL_2026 = "https://www.unitpost.com/web-app-manifest-192x192.png";

// The "Sent with Unitpost" mark pinned at the very bottom of the email, on the
// OUTER backdrop BELOW the body card (a sibling row, not inside the paper):
// muted text + the logo + the wordmark. Links to the marketing site.
// Suppressed only for paid workspaces that turned branding off.
//
// "Sent with", not "Powered by" (2026-10-09): the mark sits inside the
// customer's own email, where "Powered by" read as if Unitpost powered the
// customer's product. "Sent with" says only what we did — delivered it.
const imp = (css: string) =>
  css
    .split(";")
    .filter(Boolean)
    .map((d) => `${d.trim()} !important`)
    .join(";");

// First in the style of every element of the mark: `all` puts back whatever a
// rule set; the rest says it again for clients that drop `all`.
const GUARD =
  "all:initial;visibility:visible;opacity:1;position:static;margin:0;max-height:none;text-indent:0";
const guarded = (css: string) => imp(`${GUARD};${css}`);

const MARK_FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/**
 * The theme's font for the mark, when it is a font list and nothing else. The
 * value is free text (ThemeSchema: any string), and `Arial;display:none` or an
 * open quote or bracket would change the mark's own style; such a value gets
 * the default font.
 */
function markFont(font: string): string {
  const balanced = ["'", '"'].every((q) => font.split(q).length % 2 === 1);
  // Single quotes only, so nothing in it needs escaping in the attribute.
  return balanced && /^[\p{L}\p{N} ,'"_.-]+$/u.test(font) ? font.replace(/"/g, "'") : MARK_FONT;
}

/** The mark in one table, every part written out (a browser adds the tbody itself) and guarded. */
function markTable(fontFamily: string, tableCss: string): string {
  // The cell carries its own font-size + line-height: without them it inherits
  // the client's (or editor's) text line box — a 16px/1.5 strut put ~2x the
  // space above the 12px mark as below it, varying by client. With them the
  // row is exactly padding + 12px everywhere, so the padding is symmetric.
  const font = `font-family:${markFont(fontFamily)}`;
  const td = guarded(
    `display:table-cell;padding:12px 24px 12px;font-size:11px;line-height:12px;text-align:center;${font}`,
  );
  const text = `color:#8a8a8a;font-size:11px;line-height:1;cursor:pointer;${font}`;
  const a = guarded(`display:inline-block;text-decoration:none;${text}`);
  const muted = guarded(`display:inline;vertical-align:middle;${text}`);
  const mark = guarded(
    `display:inline;vertical-align:middle;font-weight:700;letter-spacing:0.02em;${text}`,
  );
  const img = guarded(
    "display:inline;width:12px;height:12px;border-radius:2px;overflow:hidden;vertical-align:middle;margin-right:4px;opacity:0.9;cursor:pointer",
  );
  return [
    `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="${guarded(`display:table;width:100%;${tableCss}`)}">`,
    `<tbody style="${guarded("display:table-row-group")}"><tr style="${guarded("display:table-row")}"><td style="${td}">`,
    `<a href="https://www.unitpost.com?utm_source=email_footer&utm_medium=powered_by" target="_blank" style="${a}">`,
    `<span style="${muted}">Sent with </span>`,
    // Raster mark (SVG is stripped by Gmail/Outlook), hosted at an absolute URL.
    `<img src="${UNITPOST_LOGO_URL}" width="12" height="12" alt="" style="${img}" />`,
    `<span style="${mark}">Unitpost</span>`,
    `</a>`,
    `</td></tr></tbody></table>`,
  ].join("");
}

/**
 * "Sent with Unitpost" — the mark a workspace shows until it may remove it.
 *
 * HARDENED (2026-09-26): customer templates may carry sanitized <style> blocks,
 * so the mark must not be hideable from author CSS. Therefore:
 *   • no class / id on any element (nothing to select by);
 *   • every element, the rows a browser adds included, resets itself INLINE
 *     with !important (GUARD): inline !important wins over a stylesheet's, so
 *     no rule can hide, move, clip or shrink any part of it (2026-12-22: a
 *     plain `tr{display:none!important}` did, the rows had no style of their
 *     own);
 *   • transparent: no chip, no border, no background — it sits on whatever the
 *     template's backdrop is (light or dark) in a mid grey that reads on both,
 *     so it "fits into any template" instead of overriding the row's colour.
 * Responsiveness comes from width:100% + max-width (no media-query class).
 */
export function poweredByHtml(theme: Pick<Theme, "fontFamily">): string {
  return markTable(theme.fontFamily, "");
}

/** The same, as wide as the email and centred: under the card, or under raw HTML. */
export function poweredByRow(theme: Pick<Theme, "fontFamily" | "contentWidth">): string {
  return markTable(theme.fontFamily, `max-width:${theme.contentWidth}px;margin:0 auto`);
}

/**
 * Append the mark to CUSTOMER-SUPPLIED HTML (raw `html` sends through the API
 * / SMTP, which never pass through the designed shell). Inserted just before
 * </body> when there is one, else appended — inside a width-fluid, transparent
 * row so it fits the sender's own layout. Same hardened markup as above.
 */
/**
 * Both HTML marks (the designed pill and Simple's "Sent with Unitpost" line)
 * link to a URL carrying this parameter — the one stable thing about them (the
 * pill deliberately has no class/id hooks). Any HTML that already contains it
 * has been branded by our renderer; appending again would show the mark twice
 * (test-send → engine raw path, 2026-09-27 report). The value keeps its old
 * name on purpose: it is invisible, and changing it would break idempotency
 * for HTML rendered before a deploy and still in flight.
 */
export const POWERED_BY_SENTINEL = "utm_medium=powered_by";

export function hasPoweredByMark(html: string): boolean {
  return html.includes(POWERED_BY_SENTINEL);
}

/**
 * Plain-text counterpart of the mark: every text/plain part (designed, Simple,
 * raw text sends, text derived from raw HTML) ends with this one line — the
 * words only. Plain text cannot embed a link (no markup separates link text
 * from destination), and a printed URL or "Unitpost (unitpost.com)" is the
 * shape we never ship (2026-10-09; it printed the full tracked URL before).
 * HTML marks — the pill and Simple's footer — keep "Unitpost" as an embedded
 * link.
 */
export const POWERED_BY_TEXT = "Sent with Unitpost";

/**
 * Whether a text part already ENDS with our mark, so re-appending is a no-op.
 * Only the last non-empty line counts: the mark is always appended as the final
 * line, and a body that merely mentions "Sent with Unitpost" mid-text must
 * still get it (2026-10-09: a dev test email whose body quoted the phrase went
 * out with no mark). Simple's text line ends with it after "· Unsubscribe: …",
 * hence endsWith. Text branded before 2026-10-09 ends with the tracked URL.
 */
export function hasPoweredByText(text: string): boolean {
  const last = text.trimEnd().split("\n").pop()?.trim() ?? "";
  return last.endsWith(POWERED_BY_TEXT) || last.includes(POWERED_BY_SENTINEL);
}

/**
 * `always` (a customer's own body, engine raw path): only a last line that is
 * the mark and nothing else counts as already there. A sender's own words, or
 * a link carrying the parameter, never take the mark's place (2026-12-22).
 */
export function appendPoweredByText(text: string, opts: { always?: boolean } = {}): string {
  const there = opts.always
    ? text.trimEnd().split("\n").pop()?.trim() === POWERED_BY_TEXT
    : hasPoweredByText(text);
  if (there) return text;
  // trimEnd, not .replace(/\s+$/, ""): same characters, but the regex is
  // quadratic in a run of inner whitespace (a send's own text part).
  return `${text.trimEnd()}\n\n${POWERED_BY_TEXT}\n`;
}

export function appendPoweredBy(
  html: string,
  theme: Theme = DEFAULT_MARK_THEME,
  opts: { always?: boolean } = {},
): string {
  // Idempotent: HTML our renderer already branded (pill or Simple line) is
  // returned untouched — the same input can flow through more than one layer.
  // `always` (a customer's own HTML): the parameter alone proves nothing, any
  // sender can type it, and a reply that quotes a marked email holds it too
  // (2026-12-22). There the caller knows whether our renderer made the body.
  if (!opts.always && hasPoweredByMark(html)) return html;
  const row = poweredByRow(theme);
  const i = html.search(/<\/body\s*>/i);
  return i >= 0 ? `${html.slice(0, i)}${row}${html.slice(i)}` : `${html}${row}`;
}

const DEFAULT_MARK_THEME: Theme = {
  fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  contentWidth: 600,
} as Theme;
