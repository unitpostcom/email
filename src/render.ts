import { poweredByRow } from "./brand-mark";
import type {
  Block,
  ButtonBlock,
  LogicBlock,
  CodeBlock,
  ColumnBlock,
  ComponentFragment,
  DividerBlock,
  EmailDocument,
  HeadingBlock,
  ListBlock,
  HtmlBlock,
  ImageBlock,
  LeafBlock,
  LinkBlock,
  MarkdownBlock,
  RowBlock,
  SectionBlock,
  SectionChild,
  SpacerBlock,
  TextBlock,
  Theme,
} from "./schema";
import {
  COMPONENT_DEFAULTS,
  EmailDocumentSchema,
  STYLE_TOKENS,
  isBuiltInContactField,
} from "./schema";
import {
  cssValue,
  escapeHtml,
  inlineStyle,
  interpolate,
  isNullBackground,
  legacyFill,
  renderInlineRuns,
  type Fill,
} from "./util";
import { expandLogic, forEachBlockDeep, HTML_METER, isLogicBlock } from "./logic-blocks";
import { LIMITS } from "./template-language";
import { sanitizeEmailHtml, safeUrl, safeImageUrl } from "./sanitize";
import { compileClasses, rulesToCss, type CompiledClasses, type CssRule } from "./tw-compile";
import { cleanFilledMarkup } from "./html-block-cache";
import { resolveHtmlImageSrcs, resolveImageSrc } from "./library-image-url";
import { renderSimpleHtml } from "./render-simple";
import { documentFontStacks, loadWebFonts, parseWebFontStack } from "./web-fonts";
import { LINKED_FALLBACK_FOOTER_ONLY, WITH_OUR_FOOTER_TOO } from "./render-flags";
import {
  matchMarkdownLine,
  parseBackgroundDecl,
  replaceMarkdownLinks,
  stripTags,
  trimEndChars,
  trimTrailingSeparator,
} from "./linear-scans";
import { editOutsideUrls, EMPHASIS_TAGS, markUnderscores, readUnderscores } from "./markdown-urls";
import { rowEmptyShare } from "./blocks";
import { documentFill, usesTemplateLogic, type TemplateLogic } from "./fill";
import {
  annotateHtml,
  declaredContactField,
  dropMarkupMarks,
  isBlankFill,
  type AnnotateOptions,
} from "./annotate";
import { documentRequiredNames } from "./document-logic";
import {
  CONDITIONAL_BG_RE,
  DARK_BG_CLASS,
  DARK_BUTTON_CLASS,
  DARK_BUTTON_LABEL_CLASS,
  DARK_HIDE_CLASS,
  DARK_LINK_CLASS,
  DARK_MUTED_CLASS,
  DARK_SHOW_CLASS,
  DARK_TEXT_CLASS,
  darkModeCss,
  darkModeEnabled,
  lightOnlyDeclaration,
  LIGHT_ONLY_CSS,
  LIGHT_ONLY_SCHEME,
  darkPalette,
} from "./dark-mode";
import { contrastRatio, opaqueHex, parseColor, seeThrough } from "./color";
import { fitMarketingFooter } from "./marketing-footer-branding";
import { detectPageBackground } from "./html-import";
import { htmlBlockSurfaces } from "./html-surface";
import { darkModeIconTwin } from "./email-assets";
import {
  addsUnitpostFooter,
  documentMentionsUnsubscribeToken,
  effectiveUnitpostFooter,
  footerThatShows,
  normalizeDocumentHrefs,
  normalizeVariableHrefs,
  ownUnsubscribeLinkTracker,
  resolvedUnsubscribeUrl,
  type OwnUnsubscribeLinkTracker,
} from "./unsubscribe-link";

// The unsubscribe-link rule's stable functions are public (public.ts names
// them); its scanners, hints and wording stay internal (index.ts), so they
// can change without a breaking release (promotion audit F7-6).

// Cross-client email HTML renderer.
//
// Email clients (especially Outlook/Windows) don't support modern CSS, so we
// emit TABLE-based layout with INLINE styles. Everything is wrapped in a
// max-width container centered on a colored backdrop. We own the markup so we
// control client coverage and can grow the block set deliberately.

type Vars = Record<string, string>;

// Render options. `editor` injects data-block-id attributes so the live preview
// can map clicks back to blocks; production sends omit it for clean output.
// `marketingFooter` is the workspace's customizable compliance footer (a
// ComponentFragment); when provided AND the doc is marketing AND the rendered
// body has no link to {{unsubscribe_url}} (or the template says "always"), its
// blocks go through the block pipeline after the body (ADR-0269). Falls back to the
// built-in hardcoded footer when omitted (back-compat / no stored footer yet).
export type RenderOptions = {
  editor?: boolean;
  marketingFooter?: ComponentFragment;
  // Append a prominent "Sent with Unitpost" mark at the very bottom of the
  // email, on the outer backdrop BELOW the body card (a sibling row under the
  // paper, not inside it). Off unless the caller asks for it: the library is
  // used on its own, with any provider, and must not brand someone else's
  // email. The Unitpost platform resolves it from the workspace's plan
  // entitlement + stored preference (free plans can't remove it; paid plans that
  // opted out pass false) and always passes it explicitly. When on, it renders
  // on marketing AND transactional email alike — it's a brand mark, not a
  // compliance element.
  showPoweredBy?: boolean;
  // Design → Code (modes.ts): a Condition or a Loop prints as the {% if %} /
  // {% for %} tags it stands for around its children, each branch once, so
  // the HTML keeps the logic. Only with a document shown as written.
  logicAsTags?: boolean;
  // Reserved system/branding tokens the FOOTER fragment references but the body
  // usually does not: {{unsubscribe_url}}, {{company_name}}, {{company_address}}.
  // The document-level variable scan (collectVariables → resolveVariables) only
  // sees the BODY + subject, so these never make it into `variables` unless the
  // author happened to inline them — which is why footers historically shipped a
  // literal `{{unsubscribe_url}}` href and a bare ` · ` company line. We resolve
  // the footer fragment against `{ ...variables, ...footerVars }` so its tokens
  // always fill, independently of the body. Values that are absent/empty here
  // let the footer drop the block that would otherwise render blank (the company
  // line when the workspace hasn't set a name/address).
  footerVars?: Record<string, string>;
  // Absolute base URL for hosted library images (the asset CDN, e.g.
  // "https://assets.unitpost.com"). Image blocks store an origin-INDEPENDENT
  // relative `src` (`/img/{id}`); at render we rewrite it to `${assetBaseUrl}/img/{id}`
  // so recipients fetch the bytes from the CDN. Omit (or "") in same-origin
  // contexts (the dashboard live preview) — the relative path resolves there.
  // Swapping the asset domain later is a one-env-var change (no template edits).
  assetBaseUrl?: string;
  // Under each button, a small grey "Button not working?" line with the link
  // to copy, for an email whose one action is that link (a team invite). Off
  // by default; customer emails never set it.
  buttonLinkFallback?: boolean;
  // Told whether the Unitpost footer was added to this message (ADR-0269), so
  // the caller can hand the same decision to the text part
  // (TextRenderOptions.unitpostFooter).
  onUnitpostFooter?: (added: boolean) => void;
  // Handed the body as filled for this message, without our footer or mark: the
  // campaign check asks whether it shows anything (shows-nothing.ts).
  onBody?: (bodyHtml: string) => void;
  // Template language v2 (fill.ts): the message's session, from
  // createTemplateLogic(data). Pass one to render a v2 document strictly (a
  // template or data problem throws, and the session gathers missing data
  // across subject, HTML and text). Without it a v2 document renders
  // leniently from `variables`, a failing part shown as written.
  logic?: TemplateLogic;
  // In-app previews only (annotate.ts, ADR-0275): values, {% if %} / {% for %}
  // tags and Condition / Loop blocks come back marked as the editor draws
  // them (classes `up-var`, `up-tag`, `up-logic`), for a frame that adds
  // PREVIEW_ANNOTATION_CSS. With `logic`, the session decides (its own
  // `annotate`) and its maker finishes the HTML (renderDocumentMessage).
  // Never on a send: the send path refuses it (template-send.ts).
  annotate?: boolean | AnnotateOptions;
};

// A className compiled once per render, however many times it renders (a
// Loop renders its blocks once per item: a 995 KB className over 38 items
// took 2.9 s, verifier round 3 N3). Keyed by theme as well, though no child
// ctx changes it. `pushedTo`: the rules array its hoisted rules went into;
// pushing them again added only duplicates, which dedupeRules dropped, so the
// output is unchanged.
type ClassCacheEntry = { compiled: CompiledClasses; pushedTo: CssRule[] | null };
type ClassCache = WeakMap<Theme, Map<string, ClassCacheEntry>>;

// A customCss read once per render, however many times it renders (verifier
// round 4, N3b: in dark mode a Loop parsed a 990 KB customCss again for each
// of 36 items, 1.6 s). Both parts depend on the text alone.
type CustomCssEntry = {
  // Its background declarations, in order (paintsOwnBackground).
  bg?: ReturnType<typeof parseBackgroundDecl>[];
  // What withCustom appends.
  extra?: string;
};

function customCssEntry(ctx: RenderCtx, customCss: string): CustomCssEntry {
  let entry = ctx.customCssCache.get(customCss);
  if (!entry) {
    entry = {};
    ctx.customCssCache.set(customCss, entry);
  }
  return entry;
}

function compiledClassesFor(ctx: RenderCtx, className: string): ClassCacheEntry {
  let byTheme = ctx.classCache.get(ctx.theme);
  if (!byTheme) {
    byTheme = new Map();
    ctx.classCache.set(ctx.theme, byTheme);
  }
  let entry = byTheme.get(className);
  if (!entry) {
    entry = { compiled: compileClasses(className, ctx.theme), pushedTo: null };
    byTheme.set(className, entry);
  }
  return entry;
}

type RenderCtx = {
  theme: Theme;
  // Shared by every ctx a render spreads from its root (compiledClassesFor,
  // customCssEntry).
  classCache: ClassCache;
  customCssCache: Map<string, CustomCssEntry>;
  vars: Vars;
  logicAsTags?: boolean;
  // Resolves data in every text (fill.ts): legacy {{name}} swaps, or the
  // template language for a v2 document. The footer always gets legacy.
  fill: Fill;
  editor: boolean;
  // Hoisted CSS rules (responsive / pseudo) collected from block className
  // compilation; written into <head><style> at the end of the render.
  rules: CssRule[];
  // The column gaps (px) of the rows that stack on phones, collected while the
  // body renders: each size gets one rule in the head's mobile media query
  // that turns its spacer cells into a strip that tall (renderRow).
  stackGaps: Set<number>;
  // Absolute asset CDN base for resolving relative library-image `src` paths
  // (`/img/{id}` → `${assetBaseUrl}/img/{id}`). "" leaves the path relative.
  assetBaseUrl: string;
  buttonLinkFallback?: boolean;
  // Set ONLY while rendering the marketing-footer fragment: drop a text/link
  // block whose content resolves to "effectively empty" (blank or just
  // separator punctuation like `·`/`|`/`-`). This hides the compliance-footer
  // company line — `{{company_name}} · {{company_address}}` — when the
  // workspace hasn't set either, instead of shipping a bare ` · `. Never set
  // for the body, so an intentionally-empty body block is untouched.
  dropEmptyText?: boolean;
  // Dark mode (dark-mode.ts): on for a send (theme.darkMode !== "off"), off in
  // the editor canvas. `offSurface` is set while rendering inside a section /
  // row / column with its own background: text there keeps its colours, since
  // they were chosen against that background, not the theme's body card.
  dark?: boolean;
  offSurface?: boolean;
  // Set ONLY while rendering a marketing footer that sits on the card in dark
  // mode (renderToHtml, footerOnCard): its own text colours, which the
  // workspace's branding set, map to the dark classes (colour → class), and
  // its links swap like theme links. Without it a footer's explicit colours
  // keep their light values on the dark card.
  footerTones?: Record<string, string>;
  // Set when a button takes the dark-mode button classes, so only an email
  // that has one carries their rules. Shared by every copy of the context.
  darkButton?: { used: boolean };
  // What each Html block sits on (html-surface.ts), read only for one that
  // brings its own text color.
  htmlSurfaces?: () => ReadonlyMap<string, string>;
  // The px width available to the current container, tracked only so a
  // section's background image can size its Outlook VML shape. Unset = the
  // theme's content width. It never changes any other output.
  width?: number;
  // Inside a section whose background image Outlook draws as a VML shape. A
  // shape can't hold another one there, so a picture section in it shows its
  // colour in Outlook instead.
  insideVml?: boolean;
  // ADR-0269 `auto`: handed every leaf the body renders for this recipient, so
  // the footer decision knows whether the email's own unsubscribe link showed
  // (ownUnsubscribeLinkTracker). Unset for the footer and when the decision
  // doesn't depend on it.
  ownLink?: OwnUnsubscribeLinkTracker;
};

// The tracker for one render, or undefined when the footer decision doesn't
// read it: not marketing, a mode other than `auto`, or a document that never
// mentions the token (nothing to find).
function ownLinkTrackerFor(doc: EmailDocument, vars: Vars): OwnUnsubscribeLinkTracker | undefined {
  if (doc.category !== "marketing" || effectiveUnitpostFooter(doc) !== "auto") return undefined;
  if (!documentMentionsUnsubscribeToken(doc)) return undefined;
  return ownUnsubscribeLinkTracker(doc, resolvedUnsubscribeUrl(vars));
}

// Text / links in the THEME's colours on the theme's body card get the dark
// mode class; anything with its own colour or background is left alone.
function darkTextClass(ctx: RenderCtx): string | undefined {
  return ctx.dark && !ctx.offSurface ? DARK_TEXT_CLASS : undefined;
}
function darkLinkClass(ctx: RenderCtx): string | undefined {
  return ctx.dark && !ctx.offSurface ? DARK_LINK_CLASS : undefined;
}
// The colour a highlighted inline run (or a Markdown code chip) keeps in dark
// mode: its parent's light-mode colour, which is the theme's only when the
// parent is the one being swapped (`themeText`, from composeStyle). A parent
// in its own colour isn't swapped, so the run inherits that as before
// (verifier on #1056: white Text with a black highlight got near-black).
function onBackground(ctx: RenderCtx, themeText: boolean): string | undefined {
  return themeText && ctx.dark && !ctx.offSurface ? ctx.theme.textColor : undefined;
}

// The colour and image parts of a `background` shorthand (verifier on #1056:
// the whole value read as a colour, so `background:none no-repeat` painted).
// Image: a url()/gradient()/image-set() layer, or none. Colour: the one token
// that is neither an image, a repeat/position/size/attachment/box keyword nor
// a length. Unset parts are the shorthand's initial values: transparent, none.
const BG_IMAGE_FN_RE =
  /^(?:url|(?:repeating-)?(?:linear|radial|conic)-gradient|image-set|-webkit-[a-z-]+)\(/i;
const BG_KEYWORDS = new Set([
  "none",
  "repeat",
  "no-repeat",
  "repeat-x",
  "repeat-y",
  "space",
  "round",
  "scroll",
  "fixed",
  "local",
  "top",
  "bottom",
  "left",
  "right",
  "center",
  "auto",
  "cover",
  "contain",
  "border-box",
  "padding-box",
  "content-box",
  "text",
  "/",
]);
function splitBackgroundShorthand(value: string): { color?: string; image?: string } {
  const tokens: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value.trim()) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) tokens.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) tokens.push(cur);
  const out: { color?: string; image?: string } = {};
  for (const t of tokens) {
    const lower = t.toLowerCase();
    if (BG_IMAGE_FN_RE.test(t)) out.image = t;
    else if (
      BG_KEYWORDS.has(lower) ||
      /^-?[\d.]+(?:[a-z%]+)?$/.test(lower) ||
      lower.startsWith("/")
    )
      continue;
    else out.color = t;
  }
  return out;
}

// Does the block's background actually paint? Resolved in composeStyle's
// order, last one winning: className's inline utilities (bg-white bg-transparent
// is transparent), then the backgroundColor prop, then customCss (verifier on
// #1056: OR-ing the raw declarations counted a transparent override as a
// surface, and a customCss background as none). As in CSS, a later declaration
// doesn't override an !important one unless it is !important too.
function paintsOwnBackground(
  ctx: RenderCtx,
  block: { backgroundColor?: string | null; className?: string; customCss?: string | null },
): boolean {
  const inline = block.className ? compiledClassesFor(ctx, block.className).compiled.inline : {};
  type Layer = { value: string | undefined; important: boolean };
  const color: Layer = {
    value: inline["background-color"] == null ? undefined : String(inline["background-color"]),
    important: false,
  };
  const image: Layer = {
    value: inline["background-image"] == null ? undefined : String(inline["background-image"]),
    important: false,
  };
  if (block.backgroundColor) color.value = block.backgroundColor;
  const set = (layer: Layer, value: string | undefined, important: boolean) => {
    if (layer.important && !important) return;
    layer.value = value;
    layer.important = important;
  };
  let decls: ReturnType<typeof parseBackgroundDecl>[] = [];
  if (block.customCss) {
    const entry = customCssEntry(ctx, block.customCss);
    entry.bg ??= block.customCss
      .split(";")
      .map(parseBackgroundDecl)
      .filter((m) => m !== null);
    decls = entry.bg;
  }
  for (const m of decls) {
    if (!m) continue;
    const prop = m[0].toLowerCase();
    const important = m[2];
    // The shorthand sets both parts (an unset one to its initial value).
    if (prop === "background") {
      const parts = isNullBackground(m[1]) ? {} : splitBackgroundShorthand(m[1]);
      set(color, parts.color, important);
      set(image, parts.image, important);
    } else if (prop === "background-color") set(color, m[1], important);
    else set(image, m[1], important);
  }
  const paints = (v: string | undefined) => Boolean(v && v.trim() && !isNullBackground(v));
  return paints(color.value) || paints(image.value);
}

// Children of a container with its own background render "off surface".
function surfaceCtx(
  ctx: RenderCtx,
  block: {
    backgroundColor?: string | null;
    className?: string;
    customCss?: string | null;
    backgroundImage?: unknown;
  },
): RenderCtx {
  if (!ctx.dark || ctx.offSurface) return ctx;
  const ownBg =
    paintsOwnBackground(ctx, block) ||
    CONDITIONAL_BG_RE.test(block.className ?? "") ||
    Boolean(block.backgroundImage);
  return ownBg ? { ...ctx, offSurface: true } : ctx;
}

// A text/link block's resolved content is "effectively empty" (nothing worth
// showing) when, after stripping HTML tags and common separator punctuation,
// no visible characters remain. Used by the footer sub-render to hide the
// company line when its {{company_name}}/{{company_address}} tokens resolved to
// nothing (so recipients don't see a stray " · ").
function isEffectivelyEmpty(html: string): boolean {
  // stripTags is .replace(/<[^>]*>/g, ""), linear (linear-scans.ts).
  const text = stripTags(html)
    .replace(/&[a-z]+;|&#\d+;/gi, " ") // collapse entities to space
    .replace(/[·|•\-–—,;:/\\]+/g, "") // drop separator punctuation
    .replace(/\s+/g, "") // drop whitespace
    .trim();
  return text.length === 0;
}

// The marketing-footer company line is `{{company_name}} · {{company_address}}`.
// isEffectivelyEmpty drops it when BOTH are empty; when only one is, this trims
// the separator left hanging at either end (it shipped as "Unitpost System ·",
// 2026-10-09). Tags around the text are kept.
const SEP = String.raw`(?:\s|&nbsp;)*[·|•](?:\s|&nbsp;)*`;
const LEADING_SEP = new RegExp(`^((?:<[^>]+>)*)${SEP}`);
// The trailing trim is a scan (linear-scans.ts): its regex,
// `${SEP}((?:</[^>]+>)*)$`, was quadratic on a long space run (F-33). The
// leading one is anchored, so it stays a regex.
export function trimDanglingSeparators(html: string): string {
  return trimTrailingSeparator(html.trim().replace(LEADING_SEP, "$1"));
}

// `data-block-id="<id>"` attribute string (only in editor mode), with a leading
// space so it can be dropped straight into a tag.
function idAttr(id: string, ctx: RenderCtx): string {
  return ctx.editor ? ` data-block-id="${id}"` : "";
}

// Compose a block's final inline style honoring the LOCKED precedence:
//   theme defaults → className (compiled inline) → schema style props → customCss
// `schemaStyle` is the property→value map the block already builds from its
// typed props + theme defaults (lowest-but-above-className: schema props WIN
// over className so explicit inspector values aren't silently overridden).
// Returns the final inline `style=` value plus a ` class="..."` attribute
// fragment (empty unless the className produced hoisted responsive/pseudo
// rules), and registers those rules on the ctx for the <head>.
function composeStyle(
  ctx: RenderCtx,
  className: string | undefined,
  schemaStyle: Record<string, string | number | undefined | null>,
  customCss?: string,
  extraClass?: string,
  // Theme-derived DEFAULTS (e.g. fallback text color/font). These sit BELOW
  // className in the locked precedence (theme → className → schema → customCss),
  // so an explicit utility like `text-red-500` beats the theme default but an
  // explicit schema prop still wins over the utility. Pass only true defaults
  // here; pass user-set values via `schemaStyle`.
  themeDefaults?: Record<string, string | number | undefined | null>,
  // The theme's text colour when a block sets it as its OWN style (Markdown,
  // which always has): the colour that still counts as theme text for dark
  // mode. Defaults to themeDefaults.color.
  themeColor?: string,
): { style: string; classAttr: string; themeText: boolean } {
  const entry = className ? compiledClassesFor(ctx, className) : null;
  const compiled = entry ? entry.compiled : compileClasses(className, ctx.theme);
  // Layer order (lowest → highest): theme defaults, className inline, schema.
  const merged: Record<string, string | number | undefined | null> = {};
  if (themeDefaults) {
    for (const [k, v] of Object.entries(themeDefaults)) {
      if (v !== undefined && v !== null && v !== "") merged[k] = v;
    }
  }
  Object.assign(merged, compiled.inline);
  for (const [k, v] of Object.entries(schemaStyle)) {
    if (v !== undefined && v !== null && v !== "") merged[k] = v;
  }
  let style = inlineStyle(merged);
  style = withCustom(style, customCss, ctx);
  if (compiled.rules.length && (!entry || entry.pushedTo !== ctx.rules)) {
    ctx.rules.push(...compiled.rules);
    if (entry) entry.pushedTo = ctx.rules;
  }
  // Dark mode: the theme's own text colour (nothing set it otherwise) can be
  // swapped for the dark palette's.
  const themeTextColor = themeDefaults?.color ?? themeColor;
  const themeText =
    themeTextColor != null &&
    merged.color === themeTextColor &&
    !/(^|;)\s*color\s*:/i.test(customCss ?? "");
  const footerTone =
    !themeText && ctx.footerTones && ctx.dark && !ctx.offSurface && typeof merged.color === "string"
      ? ctx.footerTones[merged.color.toLowerCase()]
      : undefined;
  const classes = [extraClass, compiled.className, themeText ? darkTextClass(ctx) : footerTone]
    .filter(Boolean)
    .join(" ");
  const classAttr = classes ? ` class="${classes}"` : "";
  return { style, classAttr, themeText };
}

// Append a block's customCss declarations to a base style string so user CSS
// wins (it comes last). Tolerates declarations with or without a trailing ';'.
// The declarations stay inside the style="…" attribute: characters that end it
// or open markup (" < >), open a rule ({ }) or hide one (\) are dropped —
// `color:red" onmouseover="…` used to add an event handler (2026-10-13).
function withCustom(base: string, customCss?: string, ctx?: RenderCtx): string {
  if (!customCss) return base;
  const entry = ctx ? customCssEntry(ctx, customCss) : {};
  entry.extra ??= customCssExtra(customCss);
  const extra = entry.extra;
  if (!extra) return base;
  return base ? `${base};${extra}` : extra;
}

function customCssExtra(customCss: string): string {
  if (!customCss.trim()) return "";
  let extra = customCss.replace(/["<>{}\\]/g, "").trim();
  // Drop one trailing ";" (the text is trimmed, so nothing follows it). Was
  // .replace(/;?\s*$/, ""), which is quadratic in a run of inner whitespace.
  if (extra.endsWith(";")) extra = extra.slice(0, -1);
  return extra;
}

// ---------------------------------------------------------------------------
// Spacing resolution. The new per-side `padding`/`margin` BoxSpacing objects
// WIN when present; otherwise we fall back to the legacy fields so existing
// documents render identically.
// ---------------------------------------------------------------------------
type Side = { top?: number; right?: number; bottom?: number; left?: number };

function sidesToCss(s: Side): string {
  // CSS shorthand "top right bottom left"; missing sides default to 0.
  return `${s.top ?? 0}px ${s.right ?? 0}px ${s.bottom ?? 0}px ${s.left ?? 0}px`;
}

// Effective margin CSS value for a block. Uses `margin` per-side if set, else
// the legacy `marginBottom` (bottom-only). Returns undefined when there's no
// spacing to emit (so inlineStyle drops it).
function resolveMargin(block: { margin?: Side; marginBottom?: number }): string | undefined {
  if (block.margin && hasAnySide(block.margin)) return sidesToCss(block.margin);
  if (typeof block.marginBottom === "number") return `0 0 ${block.marginBottom}px 0`;
  return undefined;
}

// Effective padding CSS value. Uses `padding` per-side if set, else the legacy
// axis padding (paddingY vertical, paddingX horizontal) when provided.
function resolvePadding(block: {
  padding?: Side;
  paddingX?: number;
  paddingY?: number;
}): string | undefined {
  if (block.padding && hasAnySide(block.padding)) return sidesToCss(block.padding);
  if (typeof block.paddingX === "number" || typeof block.paddingY === "number")
    return `${block.paddingY ?? 0}px ${block.paddingX ?? 0}px`;
  return undefined;
}

// Effective body-container padding. Per-side `bodyPaddingSides` wins when any
// side is set; otherwise the legacy uniform `bodyPadding` number. Shared by the
// renderer and the editor canvas so both surfaces match exactly.
export function resolveBodyPadding(theme: {
  bodyPaddingSides?: Side;
  bodyPadding?: number;
}): string | undefined {
  if (theme.bodyPaddingSides && hasAnySide(theme.bodyPaddingSides))
    return sidesToCss(theme.bodyPaddingSides);
  return theme.bodyPadding ? `${theme.bodyPadding}px` : undefined;
}

/** The bottom side of resolveBodyPadding, in px. */
export function bodyPaddingBottom(theme: {
  bodyPaddingSides?: Side;
  bodyPadding?: number;
}): number {
  if (theme.bodyPaddingSides && hasAnySide(theme.bodyPaddingSides))
    return theme.bodyPaddingSides.bottom ?? 0;
  return theme.bodyPadding ?? 0;
}

function hasAnySide(s: Side): boolean {
  return s.top != null || s.right != null || s.bottom != null || s.left != null;
}

// Border object → CSS declarations, emitted ONLY when a positive width is set
// (a border-less block passes `undefined` for `border` shorthand so inlineStyle
// drops it). `radius` is returned separately since containers apply it to their
// own element while images map it onto the existing `borderRadius` field. All
// returned values are `undefined` when not set, so existing blocks (no `border`)
// render byte-identically.
type BorderLike =
  | {
      width?: number;
      style?: "solid" | "dashed" | "dotted";
      color?: string;
      radius?: number;
    }
  | undefined;

function resolveBorder(border: BorderLike): {
  border?: string;
  "border-radius"?: string;
} {
  if (!border) return {};
  const out: { border?: string; "border-radius"?: string } = {};
  if (border.width && border.width > 0) {
    out.border = `${border.width}px ${border.style ?? "solid"} ${border.color ?? "#e4e4e7"}`;
  }
  if (border.radius && border.radius > 0) {
    out["border-radius"] = `${border.radius}px`;
  }
  return out;
}

function renderLeaf(block: LeafBlock, outer: RenderCtx): string {
  const html = renderLeafHtml(block, outer);
  outer.ownLink?.visit(block, outer.fill, html);
  return html;
}

function renderLeafHtml(block: LeafBlock, outer: RenderCtx): string {
  // A leaf with its own background (customCss, a bg- class, backgroundColor)
  // is its own surface, like a section: its copy and links keep their colours
  // in dark mode (verifier on #1056: a white Text block's default text was
  // recoloured near-white).
  // A button's color is its fill, not what it sits on (swapsInDarkMode).
  const own: { backgroundColor?: string | null; className?: string; customCss?: string | null } =
    block.type === "button" ? { ...block, backgroundColor: undefined } : block;
  const ctx = surfaceCtx(outer, own);
  switch (block.type) {
    case "text":
      return renderTextBlock(block, ctx);
    case "heading":
      return renderHeadingBlock(block, ctx);
    case "list":
      return renderListBlock(block, ctx);
    case "button":
      return renderButtonBlock(block, ctx);
    case "image":
      return renderImageBlock(block, ctx);
    case "divider":
      return renderDividerBlock(block, ctx);
    case "link":
      return renderLinkBlock(block, ctx);
    case "spacer":
      return renderSpacerBlock(block, ctx);
    case "markdown":
      return renderMarkdownBlock(block, ctx);
    case "code":
      return renderCodeBlock(block, ctx);
    case "html":
      return renderHtmlBlock(block, ctx);
  }
}

function renderTextBlock(block: TextBlock, outer: RenderCtx): string {
  // A filled line is its own surface: dark mode leaves its colours alone.
  const ctx = block.backgroundColor ? surfaceCtx(outer, block) : outer;
  const { style, classAttr, themeText } = composeStyle(
    ctx,
    block.className,
    {
      margin: resolveMargin(block),
      padding: resolvePadding(block),
      "background-color": block.backgroundColor,
      "border-radius": block.borderRadius ? `${block.borderRadius}px` : undefined,
      color: block.color,
      "font-size": `${block.fontSize}px`,
      "line-height": block.lineHeight ?? STYLE_TOKENS.bodyLineHeight,
      "letter-spacing": block.letterSpacing != null ? `${block.letterSpacing}px` : undefined,
      "font-weight": block.fontWeight,
      "text-align": block.align,
      "font-family": block.fontFamily,
    },
    block.customCss,
    undefined,
    {
      color: ctx.theme.textColor,
      "font-family": ctx.theme.fontFamily,
    },
  );
  const resolved =
    block.content && block.content.length
      ? renderInlineRuns(
          block.content,
          ctx.fill,
          ctx.theme.linkColor,
          darkLinkClass(ctx),
          onBackground(ctx, themeText),
        )
      : ctx.fill.html(block.text).replace(/\n/g, "<br />");
  // Footer band only: a company line with one side empty ("Acme · " when no
  // postal address is set) loses its dangling separator.
  const inner = ctx.dropEmptyText ? trimDanglingSeparators(resolved) : resolved;
  if (ctx.dropEmptyText && isEffectivelyEmpty(inner)) return "";
  // An intentionally blank paragraph (Enter twice, Gmail-style spacing) must
  // keep its line height in every client — an empty <p> collapses to nothing.
  const body = isBlankFill(inner, ctx.fill) ? "&nbsp;" : inner;
  return `<p${idAttr(block.id, ctx)}${classAttr} style="${style}">${body}</p>`;
}

function renderHeadingBlock(block: HeadingBlock, ctx: RenderCtx): string {
  const { style, classAttr, themeText } = composeStyle(
    ctx,
    block.className,
    {
      margin: resolveMargin(block),
      padding: resolvePadding(block),
      color: block.color,
      "font-size": `${block.fontSize ?? STYLE_TOKENS.headingSize[block.level]}px`,
      "line-height": block.lineHeight ?? STYLE_TOKENS.headingLineHeight,
      "letter-spacing": block.letterSpacing != null ? `${block.letterSpacing}px` : undefined,
      "font-weight": block.fontWeight,
      "text-align": block.align,
      "font-family": block.fontFamily,
      // A heading keeps whole words (see the body cell in renderToHtml): a
      // display word wider than a phone would otherwise break mid-word.
      "word-break": "normal",
    },
    block.customCss,
    undefined,
    {
      color: ctx.theme.textColor,
      "font-family": ctx.theme.headingFontFamily || ctx.theme.fontFamily,
      "font-weight": "700",
    },
  );
  const tag = `h${block.level}`;
  const inner =
    block.content && block.content.length
      ? renderInlineRuns(
          block.content,
          ctx.fill,
          ctx.theme.linkColor,
          darkLinkClass(ctx),
          onBackground(ctx, themeText),
        )
      : ctx.fill.html(block.text).replace(/\n/g, "<br />");
  return `<${tag}${idAttr(block.id, ctx)}${classAttr} style="${style}">${inner}</${tag}>`;
}

// Bulleted / numbered list. Plain <ul>/<ol> with inline styles is the most
// portable list markup in email: every major client renders native markers.
// We pin the indent (padding-left) and zero the outer margins so Outlook and
// Gmail agree; item spacing is a small bottom margin per <li>.
function renderListBlock(block: ListBlock, ctx: RenderCtx): string {
  const { style, classAttr, themeText } = composeStyle(
    ctx,
    block.className,
    {
      margin: resolveMargin(block),
      padding: resolvePadding(block) ?? "0 0 0 24px",
      color: block.color,
      "font-size": `${block.fontSize}px`,
      "line-height": block.lineHeight ?? STYLE_TOKENS.bodyLineHeight,
      "font-family": block.fontFamily,
    },
    block.customCss,
    undefined,
    {
      color: ctx.theme.textColor,
      "font-family": ctx.theme.fontFamily,
    },
  );
  const items = block.items
    .map((item) => {
      const inner =
        item.content && item.content.length
          ? renderInlineRuns(
              item.content,
              ctx.fill,
              ctx.theme.linkColor,
              darkLinkClass(ctx),
              onBackground(ctx, themeText),
            )
          : ctx.fill.html(item.text).replace(/\n/g, "<br />");
      return `<li style="margin:0 0 4px 0;">${isBlankFill(inner, ctx.fill) ? "&nbsp;" : inner}</li>`;
    })
    .join("");
  if (ctx.dropEmptyText && block.items.every((i) => isEffectivelyEmpty(i.text))) return "";
  const tag = block.ordered ? "ol" : "ul";
  return `<${tag}${idAttr(block.id, ctx)}${classAttr} style="${style}">${items}</${tag}>`;
}

function renderButtonBlock(block: ButtonBlock, ctx: RenderCtx): string {
  // Buttons need bulletproof markup. We use a table so the clickable area is
  // padded consistently across clients. (VML for Outlook can be layered in
  // later; this padded-table approach already renders acceptably there.)
  // The className applies to the wrapper div (alignment/spacing context).
  const { style: wrapStyle, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      margin: resolveMargin(block),
      padding: resolvePadding(block),
      "text-align": block.align,
    },
    block.customCss,
  );
  // Every optional look field is emitted only when set, so a button saved
  // before they existed renders byte-identically.
  const stroke =
    block.border && (block.border.width ?? 0) > 0
      ? `${block.border.width}px ${block.border.style ?? "solid"} ${cssValue(block.border.color ?? block.textColor)}`
      : undefined;
  const cellStyle = inlineStyle({
    "background-color": block.backgroundColor,
    "border-radius": `${block.borderRadius}px`,
    border: stroke,
  });
  const linkStyle = inlineStyle({
    display: block.fullWidth ? "block" : "inline-block",
    padding: `${block.innerPaddingY}px ${block.innerPaddingX}px`,
    color: block.textColor,
    "font-family": block.fontFamily,
    "font-size": `${block.fontSize ?? STYLE_TOKENS.buttonFontSize}px`,
    "font-weight": block.fontWeight ?? STYLE_TOKENS.buttonFontWeight,
    "text-align": block.fullWidth ? "center" : undefined,
    "text-decoration": "none",
    "border-radius": `${block.borderRadius}px`,
  });
  const swap = swapsInDarkMode(block, ctx);
  if (swap && ctx.darkButton) ctx.darkButton.used = true;
  const cellClass = swap ? ` class="${DARK_BUTTON_CLASS}"` : "";
  const labelClass = swap ? ` class="${DARK_BUTTON_LABEL_CLASS}"` : "";
  const href = escapeHtml(safeUrl(ctx.fill.text(block.href)));
  const tableStyle = block.fullWidth ? "width:100%;" : "display:inline-table;";
  const tableWidth = block.fullWidth ? ` width="100%"` : "";
  return [
    `<div${idAttr(block.id, ctx)}${classAttr} style="${wrapStyle}">`,
    `<table role="presentation"${tableWidth} border="0" cellpadding="0" cellspacing="0" style="${tableStyle}">`,
    `<tr><td${cellClass} style="${cellStyle}" align="center">`,
    `<a href="${href}" target="_blank"${labelClass} style="${linkStyle}">${ctx.fill.html(block.text)}</a>`,
    `</td></tr></table>`,
    ctx.buttonLinkFallback && href && href !== "#"
      ? buttonLinkFallback(href, block.align, ctx)
      : "",
    `</div>`,
  ].join("");
}

// Our own default button, near-black with a white label, all but disappears on
// the dark-mode card. It turns light there, as our ink icons do. Any other
// color is the author's and stays, and so does a button that shows on its card.
function swapsInDarkMode(block: ButtonBlock, ctx: RenderCtx): boolean {
  const { backgroundColor, textColor } = COMPONENT_DEFAULTS.button;
  return (
    ctx.dark === true &&
    !ctx.offSurface &&
    !(block.border?.width ?? 0) &&
    sameColor(block.backgroundColor, backgroundColor) &&
    sameColor(block.textColor, textColor) &&
    darkCardHidesInk(ctx.theme)
  );
}

// The copy-the-link line under a button whose link is the email's only
// action: small and grey, never the client's default link blue.
function buttonLinkFallback(href: string, align: string | undefined, ctx: RenderCtx): string {
  const p = inlineStyle({
    margin: "20px 0 0 0",
    "font-size": "13px",
    "line-height": "1.5",
    color: "#71717a",
    "text-align": align,
    "font-family": ctx.theme.fontFamily,
  });
  const link = inlineStyle({
    color: "#71717a",
    "font-size": "12px",
    "text-decoration": "none",
    "word-break": "break-all",
  });
  return `<p style="${p}"><span style="font-weight:600;color:#52525b">Button not working?</span><br />Copy this link into your browser:<br /><a href="${href}" target="_blank" style="${link}">${href}</a></p>`;
}

// An ink icon (#18181b stroke) can't be seen on the dark-mode card, and a
// white one can: the card is dark enough to swap.
function darkCardHidesInk(theme: Theme): boolean {
  const card = darkPalette(theme).bodyColor;
  const ink = contrastRatio("#18181b", card);
  const white = contrastRatio("#ffffff", card);
  return ink !== null && white !== null && white > ink && ink < 3;
}

function renderImageBlock(block: ImageBlock, ctx: RenderCtx): string {
  // No picture chosen, or a tag that filled with nothing: `<img src="">` shows
  // readers a broken picture.
  const src = ctx.fill.text(block.src);
  if (!src.trim()) return "";
  const { style: wrapStyle, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      margin: resolveMargin(block),
      padding: resolvePadding(block),
      "text-align": block.align,
    },
    block.customCss,
  );
  // The FRAME is a sized box; the image fills it (width:100%). When a height is
  // pinned the image fits the frame via object-fit; otherwise the frame height
  // adapts to the image's aspect ratio. object-fit support in email clients is
  // limited — treated as a best-effort hint that gracefully degrades.
  const hasHeight = Boolean(block.height);
  const borderCss = resolveBorder(block.border);
  // A set width is a CAP, not a fixed width: `width:100%;max-width:{w}px`
  // (the fluid-hybrid image idiom), never `width:{w}px;max-width:100%`. Every
  // email is a stack of auto-layout tables, and a table cell can't be narrower
  // than its content's min-content width. A fixed px width on this inline-block
  // span counts in full there, while its percentage max-width can't resolve
  // during that sizing and is ignored; so one 536px frame held its cell, and
  // with it the `.ee-body` card, at 600px on a 375px phone, overriding the
  // fluid media query (2026-12-05). With the width as a max, the frame sizes
  // against its container instead: the same w px wherever there's room (every
  // desktop view), the container's width where there isn't. It lives in the
  // inline styles, so it doesn't depend on media-query support. Outlook for
  // Windows ignores both properties on a span and sizes the picture from the
  // <img> width attribute below, as before.
  const frameWidth = block.width
    ? { "max-width": `${block.width}px`, width: "100%" }
    : { "max-width": "100%", width: "100%" };
  const frameStyle = inlineStyle({
    display: "inline-block",
    ...frameWidth,
    ...(hasHeight ? { height: `${block.height}px` } : {}),
    ...(block.backgroundColor ? { "background-color": block.backgroundColor } : {}),
    ...(borderCss.border ? { border: borderCss.border } : {}),
    ...(block.borderRadius
      ? { "border-radius": `${block.borderRadius}px`, overflow: "hidden" }
      : {}),
    "line-height": "0",
  });
  const imgStyle = inlineStyle({
    display: "block",
    width: "100%",
    // Fill the frame height when set; otherwise preserve intrinsic aspect ratio.
    height: hasHeight ? "100%" : "auto",
    border: "0",
    outline: "none",
    "text-decoration": "none",
    ...(hasHeight ? { "object-fit": block.objectFit ?? "cover" } : {}),
  });
  // width attr mirrors the frame width for Outlook; height attr only when pinned.
  const widthAttr = block.width ? ` width="${block.width}"` : "";
  const heightAttr = block.height ? ` height="${block.height}"` : "";
  // Resolve a relative library-image path (`/img/{id}`) against the asset CDN
  // base before sanitizing. Absolute URLs, `{{variables}}`, and external CDNs
  // pass through unchanged. Variable interpolation runs first so a `{{var}}`
  // that expands to a relative path is still resolved.
  const resolvedSrc = resolveImageSrc(src, ctx.assetBaseUrl);
  const imgTag = (src: string) =>
    `<img src="${escapeHtml(safeImageUrl(src))}" alt="${ctx.fill.html(block.alt)}"${widthAttr}${heightAttr} style="${imgStyle}" />`;
  let frame = `<span style="${frameStyle}">${imgTag(resolvedSrc)}</span>`;
  // One of our `ink` icons on the theme's card would vanish when dark mode
  // darkens the card (images are never recoloured), so its white copy rides
  // along, hidden, and the dark-mode CSS swaps them (dark-mode.ts). Outlook
  // for Windows never sees the copy. An icon on its own background, or on a
  // band with one, keeps the look that was picked for it.
  // Only when the dark card really is dark: theme.darkColors.bodyColor may
  // be light, and a white icon would vanish on it (verifier on #1090).
  const twin =
    ctx.dark && !ctx.offSurface && !block.backgroundColor && darkCardHidesInk(ctx.theme)
      ? darkModeIconTwin(resolvedSrc)
      : null;
  if (twin) {
    frame =
      `<span class="${DARK_HIDE_CLASS}">${frame}</span>` +
      `<!--[if !mso]><!--><span class="${DARK_SHOW_CLASS}" style="display:none;"><span style="${frameStyle}">${imgTag(twin)}</span></span><!--<![endif]-->`;
  }
  if (block.href) {
    // A linked frame of a set width: the link carries the same cap, so the
    // frame's 100% resolves against a definite box (the link's width) and not
    // against a shrink-to-fit one, which would size it from the picture's
    // natural width, or collapse it with images off. The link stays exactly
    // as big as the frame, as it was.
    const linkWidth = block.width ? frameWidth : { "max-width": "100%" };
    frame = `<a href="${escapeHtml(safeUrl(ctx.fill.text(block.href)))}" target="_blank" style="${inlineStyle({ display: "inline-block", ...linkWidth })}">${frame}</a>`;
  }
  return `<div${idAttr(block.id, ctx)}${classAttr} style="${wrapStyle}">${frame}</div>`;
}

function renderDividerBlock(block: DividerBlock, ctx: RenderCtx): string {
  const { style, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      "border-top": `1px solid ${block.color}`,
      "font-size": "1px",
      "line-height": "1px",
      margin: resolveMargin(block),
      padding: resolvePadding(block),
    },
    block.customCss,
  );
  return `<div${idAttr(block.id, ctx)}${classAttr} style="${style}">&nbsp;</div>`;
}

function renderLinkBlock(block: LinkBlock, ctx: RenderCtx): string {
  const { style: wrapStyle, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      margin: resolveMargin(block),
      padding: resolvePadding(block),
      "text-align": block.align,
      "font-family": block.fontFamily ?? ctx.theme.fontFamily,
    },
    block.customCss,
  );
  const linkStyle = inlineStyle({
    color: block.color ?? ctx.theme.linkColor,
    "font-size": `${block.fontSize}px`,
    // Undefined (existing links) keeps the historical always-underlined look;
    // an explicit `false` removes it, `true` forces it.
    "text-decoration": block.underline === false ? "none" : "underline",
  });
  const href = escapeHtml(safeUrl(ctx.fill.text(block.href)));
  // A standalone link in the theme's link colour is swapped in dark mode like
  // an inline one; an explicitly coloured link keeps its colour (#1056),
  // except the managed footer's unsubscribe link on the card (footerTones).
  const darkLink = block.color && !ctx.footerTones ? undefined : darkLinkClass(ctx);
  const linkClass = darkLink ? ` class="${darkLink}"` : "";
  return `<div${idAttr(block.id, ctx)}${classAttr} style="${wrapStyle}"><a href="${href}" target="_blank"${linkClass} style="${linkStyle}">${ctx.fill.html(block.text)}</a></div>`;
}

function renderSpacerBlock(block: SpacerBlock, ctx: RenderCtx): string {
  // A fixed-height cell is the only reliable way to add vertical space across
  // clients (margins/padding collapse unpredictably). The non-breaking space
  // keeps Outlook from collapsing the row.
  const { style, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      height: `${block.height}px`,
      "line-height": `${block.height}px`,
      "font-size": "1px",
      margin: resolveMargin(block),
    },
    block.customCss,
  );
  return `<div${idAttr(block.id, ctx)}${classAttr} style="${style}">&nbsp;</div>`;
}

function renderCodeBlock(block: CodeBlock, ctx: RenderCtx): string {
  const { style: preStyle, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      margin: resolveMargin(block),
      padding: resolvePadding(block) ?? "16px",
      "background-color": block.backgroundColor,
      color: block.color,
      "border-radius": "6px",
      "font-family": STYLE_TOKENS.codeFontFamily,
      "font-size": STYLE_TOKENS.codeFontSize,
      "line-height": STYLE_TOKENS.bodyLineHeight,
      "white-space": "pre-wrap",
      "word-break": "break-word",
      "overflow-x": "auto",
    },
    block.customCss,
  );
  // Interpolate (so {{vars}} work) then escape — code is shown verbatim.
  return `<pre${idAttr(block.id, ctx)}${classAttr} style="${preStyle}"><code>${ctx.fill.html(block.code)}</code></pre>`;
}

// The author's HTML keeps its own word breaking: `word-break:normal` around it
// undoes the body cell's `break-word` (see renderToHtml). Inherited by an
// author's table, `break-word` lowers every cell's min-content width, and an
// auto-layout table then squeezes short cells below their words: "Qua/ntity",
// "$1,29/9.00" in a receipt, on desktop too (promotion audit, 2026-12-06). A
// div of its own, inside any wrapper the block already had, so that wrapper is
// unchanged, and marked `ee-html` so a read taken before this, sent back,
// stays a read (web template.ts takes exactly this div back out, never an
// author's own). Not when the block's own custom CSS sets `word-break`: the
// author's choice reaches their HTML, as before 0.8.
const HTML_BLOCK_WORD_BREAK_OPEN = '<div class="ee-html" style="word-break:normal">';
const SETS_WORD_BREAK = /(?:^|;)\s*word-break\s*:/i;

// Raw HTML escape hatch. The content IS markup, so we DON'T escape it — we
// interpolate {{vars}} and emit verbatim. In editor mode we wrap it in a marked
// div so the canvas/preview can map clicks back to the block; production sends
// emit the content with a marginBottom-only wrapper (or none if margin is 0),
// around the word-break reset above.
function renderHtmlBlock(block: HtmlBlock, ctx: RenderCtx): string {
  // Sanitize the raw HTML before emitting: strip forbidden actions (<script>,
  // event handlers, javascript: URLs, …) so unsafe markup never reaches the
  // inbox or the dashboard preview. Defense-in-depth — ingestion also sanitizes,
  // but the renderer is the last line before output. Interpolate first so any
  // markup injected via {{vars}} is sanitized too.
  // Library images resolve against the asset host, as an Image block's do.
  // A `{{variable}}` href written as entities, percent-encoded, in triple
  // braces or padded with whitespace fills like the plain one (ADR-0269).
  const source = normalizeVariableHrefs(block.html);
  const bodyTextOn = () => ctx.htmlSurfaces?.().get(block.id) ?? null;
  // A check reads only what the tags reported (Fill.checkOnly): the filled
  // source stands in for the block, so the output limits still count it.
  // Otherwise the cleaning is shared by the recipients of one email
  // (html-block-cache.ts), except with a preview's marks.
  const markup = ctx.fill.checkOnly
    ? ctx.fill.markup(source)
    : resolveHtmlImageSrcs(
        ctx.fill.markupPrinted
          ? cleanFilledMarkup(ctx.fill.markupPrinted(source), bodyTextOn, dropMarkupMarks)
          : sanitizeEmailHtml(dropMarkupMarks(ctx.fill.markup(source)), { bodyTextOn }).html,
        ctx.assetBaseUrl,
      );
  const inner = SETS_WORD_BREAK.test(block.customCss ?? "")
    ? markup
    : `${HTML_BLOCK_WORD_BREAK_OPEN}${markup}</div>`;
  // No outer wrapper unless the block actually has spacing or a className —
  // preserve that by only emitting margin/padding when non-zero.
  const marginCss = resolveMargin(block);
  const paddingCss = resolvePadding(block);
  const { style, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      margin: marginCss && marginCss !== "0 0 0px 0" ? marginCss : undefined,
      padding: paddingCss && paddingCss !== "0px 0px 0px 0px" ? paddingCss : undefined,
    },
    block.customCss,
  );
  if (!ctx.editor && !style && !classAttr) return inner;
  const styleAttr = style ? ` style="${style}"` : "";
  return `<div${idAttr(block.id, ctx)}${classAttr}${styleAttr}>${inner}</div>`;
}

function renderMarkdownBlock(block: MarkdownBlock, ctx: RenderCtx): string {
  // The theme's text colour stays the block's own style, exactly as before
  // 0.4 (its place in the style and its precedence over a class colour), so a
  // template's HTML is unchanged without dark mode; `themeColor` tells dark
  // mode it's the theme's, so Markdown no longer keeps near-black text on the
  // dark card (verifier on #1056).
  const {
    style: wrapStyle,
    classAttr,
    themeText,
  } = composeStyle(
    ctx,
    block.className,
    {
      margin: resolveMargin(block),
      padding: resolvePadding(block),
      color: block.color ?? ctx.theme.textColor,
      "font-size": `${block.fontSize}px`,
      "line-height": STYLE_TOKENS.bodyLineHeight,
      "text-align": block.align,
      "font-family": ctx.theme.fontFamily,
    },
    block.customCss,
    undefined,
    undefined,
    block.color == null ? ctx.theme.textColor : undefined,
  );
  // Interpolate variables BEFORE markdown compilation so values participate in
  // formatting; the compiler escapes all literal text internally.
  const html = readUnderscores(
    compileMarkdown(
      ctx.fill.text(markUnderscores(block.markdown)),
      ctx.theme,
      darkLinkClass(ctx),
      onBackground(ctx, themeText),
    ),
    EMPHASIS_TAGS,
  );
  return `<div${idAttr(block.id, ctx)}${classAttr} style="${wrapStyle}">${html}</div>`;
}

// ---------------------------------------------------------------------------
// Minimal, email-safe Markdown → HTML compiler.
//
// Deliberately small: headings, bold, italic, links, inline code, unordered/
// ordered lists, and paragraphs. Everything is escaped first, then a fixed set
// of inline patterns is re-introduced as inline-styled tags so the output is
// self-contained and Outlook-tolerant. This is NOT a general Markdown engine —
// it's a predictable subset whose output we fully control.
// ---------------------------------------------------------------------------
function compileInline(
  escaped: string,
  theme: Theme,
  linkClass?: string,
  onBackgroundColor?: string,
): string {
  const cls = linkClass ? ` class="${linkClass}"` : "";
  // Inline code keeps its light chip in dark mode, so it keeps light-mode
  // text too, like a highlight (verifier on #1056: near-white on #f4f4f5).
  const codeColor = onBackgroundColor ? `color:${cssValue(onBackgroundColor)};` : "";
  // links [text](href) — href is already escaped; quotes became &#39;/&quot;.
  // Guard the scheme too so a javascript:/vbscript: link can't slip through.
  // replaceMarkdownLinks is a linear scan (linear-scans.ts). The emphasis and
  // code regexes run with every href and bare URL masked (markdown-urls.ts):
  // a `*` pair inside `?_gl=1*abc*_ga` used to become <em> inside the href.
  return editOutsideUrls(
    escaped,
    (s, keep) =>
      replaceMarkdownLinks(
        s,
        (text, href) =>
          `<a href="${keep(safeUrl(href))}" target="_blank"${cls} style="color:${cssValue(theme.linkColor)};text-decoration:underline;">${text}</a>`,
      ),
    (s) =>
      s
        // bold **text**
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        // italic *text*
        .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
        // inline code `code`
        .replace(
          /`([^`]+)`/g,
          `<code style="${codeColor}font-family:Consolas,Menlo,monospace;background-color:#f4f4f5;padding:2px 4px;border-radius:3px;">$1</code>`,
        ),
  );
}

function compileMarkdown(
  src: string,
  theme: Theme,
  linkClass?: string,
  onBackgroundColor?: string,
): string {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  const headingFont = theme.headingFontFamily
    ? `font-family:${cssValue(theme.headingFontFamily)};`
    : "";
  let listType: "ul" | "ol" | null = null;
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    const text = compileInline(
      escapeHtml(paragraph.join(" ")),
      theme,
      linkClass,
      onBackgroundColor,
    );
    out.push(`<p style="margin:0 0 12px 0;">${text}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.trim() === "") {
      flushParagraph();
      closeList();
      continue;
    }
    // matchMarkdownLine is the exec of /^(#{1,3})\s+(.*)$/, /^[-*]\s+(.*)$/ and
    // /^\d+\.\s+(.*)$/ in linear time (each retried every split of the
    // whitespace after the marker; linear-scans.ts).
    const heading = matchMarkdownLine(line, "heading");
    if (heading) {
      flushParagraph();
      closeList();
      const level = heading[1].length;
      const size = level === 1 ? 24 : level === 2 ? 20 : 16;
      out.push(
        `<h${level} style="margin:0 0 12px 0;font-size:${size}px;line-height:1.3;${headingFont}">${compileInline(escapeHtml(heading[2]), theme, linkClass, onBackgroundColor)}</h${level}>`,
      );
      continue;
    }
    const ul = matchMarkdownLine(line, "bullet");
    const ol = matchMarkdownLine(line, "number");
    if (ul || ol) {
      flushParagraph();
      const want: "ul" | "ol" = ul ? "ul" : "ol";
      if (listType !== want) {
        closeList();
        listType = want;
        out.push(`<${want} style="margin:0 0 12px 0;padding-left:24px;">`);
      }
      const item = (ul ?? ol)![1];
      out.push(
        `<li style="margin:0 0 4px 0;">${compileInline(escapeHtml(item), theme, linkClass, onBackgroundColor)}</li>`,
      );
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();
  closeList();
  return out.join("");
}

function renderSectionChild(child: SectionChild, ctx: RenderCtx): string {
  if (isLogicBlock(child))
    return renderLogic(child, ctx, (c) => renderSectionChild(c as SectionChild, ctx));
  return child.type === "section" ? renderSection(child, ctx) : renderLeaf(child, ctx);
}

// A Condition or a Loop (template language v2, logic-blocks.ts): its children
// in the parent's flow, rendered the way the parent renders its own. A legacy
// document never holds one; shown "as written", every branch renders once.
function renderLogic(block: LogicBlock, ctx: RenderCtx, renderChild: (c: Block) => string): string {
  if (ctx.logicAsTags) return logicAsTags(block, renderChild);
  return expandLogic(block, ctx.fill, renderChild, HTML_METER).join("\n");
}

function logicAsTags(block: LogicBlock, renderChild: (c: Block) => string): string {
  const inner = (children: Block[]) => children.map(renderChild).join("\n");
  if (block.type === "loop") {
    const limit = ` limit: ${block.max ?? LIMITS.defaultRepeatItems}`;
    return `{% for ${block.as || "item"} in ${block.each}${limit} %}\n${inner(block.children)}\n{% endfor %}`;
  }
  const [first, ...rest] = block.branches;
  if (!first) return "";
  if (first.if === undefined) return inner(first.children);
  return [
    `{% if ${first.if} %}`,
    inner(first.children),
    ...rest.flatMap((b) => [
      b.if === undefined ? "{% else %}" : `{% elsif ${b.if} %}`,
      inner(b.children),
    ]),
    "{% endif %}",
  ].join("\n");
}

/** Left + right padding of a container, in px (the per-side box wins, as in resolvePadding). */
function horizontalPadding(block: { padding?: Side; paddingX?: number }): number {
  if (block.padding && hasAnySide(block.padding))
    return (block.padding.left ?? 0) + (block.padding.right ?? 0);
  return 2 * (block.paddingX ?? 0);
}

/** A child context with the px width left after `inset` (used only for VML sizing). */
function narrowed(ctx: RenderCtx, inset: number): RenderCtx {
  const width = Math.max(0, (ctx.width ?? ctx.theme.contentWidth) - inset);
  return width === ctx.width ? ctx : { ...ctx, width };
}

// Fractional origin/position for a VML `frame` fill, by CSS position keyword.
const VML_POSITION: Record<string, string> = {
  center: "0.5,0.5",
  top: "0.5,0",
  bottom: "0.5,1",
  left: "0,0.5",
  right: "1,0.5",
  "top left": "0,0",
  "top right": "1,0",
  "bottom left": "0,1",
  "bottom right": "1,1",
};

// A section with a background image. Separate from renderSection so every
// section without one renders byte-for-byte as before. The picture goes in
// three places, as email clients each read a different one: CSS longhands on
// the cell (Apple Mail, Gmail, iOS), the HTML `background` attribute (older
// webmail), and an Outlook-only VML rectangle (classic Outlook ignores CSS
// backgrounds). The colour goes in two (`bgcolor` and CSS) and is what shows
// where the image doesn't. The padding moves to an inner cell inside the VML
// shape, so Outlook paints the picture under the padding too.
const CSS_URL_ESCAPES: Record<string, string> = { '"': "%22", "'": "%27", "(": "%28", ")": "%29" };

function renderImageSection(block: SectionBlock, ctx: RenderCtx, url: string): string {
  const img = block.backgroundImage!;
  // Every character the style pipeline would touch is percent-encoded first:
  // quotes and parentheses (they'd close `url('…')`; encodeURIComponent leaves
  // ' ( ) alone), whitespace, and everything cssValue strips (`; { } < > \`),
  // so the URL reaches the style attribute unchanged: no stripped `;` asking
  // for the wrong image, and no stripped brace rejoining `&{#59` into `&#59`.
  // Then a numeric character reference (`&#59`, `&#39`), which would decode
  // inside the attribute with or without its semicolon, has its `&`
  // percent-encoded. A plain `&` between query parameters stays as it is
  // (reviews 2026-11-07).
  const cssUrl = url
    .replace(/["'()\s;{}<>\\]/g, (c) => CSS_URL_ESCAPES[c] ?? encodeURIComponent(c))
    .replace(/&#/g, "%26#");
  const { style: cellStyle, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      margin: resolveMargin(block),
      "background-color": block.backgroundColor ?? undefined,
      // A data: image keeps the `;` in its header (`data:image/png;base64,`),
      // which the style attribute can't carry (cssValue strips it, and
      // percent-encoding breaks the header), so it is given only by the
      // `background` attribute and VML, which escape it as HTML.
      "background-image": /^data:/i.test(url) ? undefined : `url('${cssUrl}')`,
      "background-size": img.size,
      "background-position": img.position,
      "background-repeat": img.repeat,
      ...resolveBorder(block.border),
    },
    block.customCss,
  );
  const width = Math.round(ctx.width ?? ctx.theme.contentWidth);
  const childCtx = narrowed(
    { ...surfaceCtx(ctx, block), insideVml: true },
    horizontalPadding(block),
  );
  const inner = block.children.map((c) => renderSectionChild(c, childCtx)).join("\n");
  const padStyle = inlineStyle({ padding: resolvePadding(block) });
  const fill =
    img.repeat === "repeat"
      ? `type="tile"`
      : `type="frame"${img.size === "cover" ? ` aspect="atleast"` : img.size === "contain" ? ` aspect="atmost"` : ""} origin="${VML_POSITION[img.position]}" position="${VML_POSITION[img.position]}"`;
  const color = block.backgroundColor ?? ctx.theme.bodyColor;
  const bgcolorAttr = block.backgroundColor
    ? ` bgcolor="${escapeHtml(block.backgroundColor)}"`
    : "";
  return [
    `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">`,
    `<tr><td${idAttr(block.id, ctx)}${classAttr} background="${escapeHtml(url)}"${bgcolorAttr} style="${cellStyle}">`,
    ctx.insideVml
      ? ""
      : `<!--[if gte mso 9]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:${width}px;"><v:fill ${fill} src="${escapeHtml(url)}" color="${escapeHtml(color)}" /><v:textbox style="mso-fit-shape-to-text:true" inset="0,0,0,0"><![endif]-->`,
    `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0"><tr><td style="${padStyle}">`,
    inner,
    `</td></tr></table>`,
    ctx.insideVml ? "" : `<!--[if gte mso 9]></v:textbox></v:rect><![endif]-->`,
    `</td></tr></table>`,
  ].join("");
}

/** The background picture's resolved, sanitized URL; null when there's none (or it isn't a safe image URL). */
function sectionBackgroundUrl(block: SectionBlock, ctx: RenderCtx): string | null {
  if (!block.backgroundImage?.src) return null;
  const url = safeImageUrl(
    resolveImageSrc(ctx.fill.text(block.backgroundImage.src), ctx.assetBaseUrl),
  );
  return url && url !== "#" && url !== "about:blank" ? url : null;
}

function renderSection(block: SectionBlock, ctx: RenderCtx): string {
  const bgUrl = sectionBackgroundUrl(block, ctx);
  if (bgUrl) return renderImageSection(block, ctx, bgUrl);
  const childCtx = narrowed(surfaceCtx(ctx, block), horizontalPadding(block));
  const { style: cellStyle, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      padding: resolvePadding(block),
      margin: resolveMargin(block),
      "background-color": block.backgroundColor ?? undefined,
      ...resolveBorder(block.border),
    },
    block.customCss,
  );
  // In the marketing-footer band (dropEmptyText), the number of VISIBLE lines
  // varies at send time: the company line is hidden when its tokens resolve
  // empty (see isEffectivelyEmpty). To keep the band vertically symmetric in
  // BOTH cases, we render children first, drop the ones that came back empty,
  // and neutralize the trailing bottom margin so the last visible line sits
  // flush against the band's bottom padding — the band's own paddingY is then
  // the ONLY outer spacing, top and bottom, no matter which line is last.
  if (ctx.dropEmptyText) {
    const rendered = block.children
      .map((c) => renderSectionChild(c, childCtx))
      .filter((html) => html.trim().length > 0);
    const inner = rendered
      .map((html, i) => (i === rendered.length - 1 ? stripTrailingBottomMargin(html) : html))
      .join("\n");
    return [
      `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">`,
      `<tr><td${idAttr(block.id, ctx)}${classAttr} style="${cellStyle}">`,
      inner,
      `</td></tr></table>`,
    ].join("");
  }
  const inner = block.children.map((c) => renderSectionChild(c, childCtx)).join("\n");
  return [
    `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">`,
    `<tr><td${idAttr(block.id, ctx)}${classAttr} style="${cellStyle}">`,
    inner,
    `</td></tr></table>`,
  ].join("");
}

// Force the bottom margin of a block's outermost element to 0 by rewriting its
// inline `style`. Used only for the LAST visible footer line so its own
// marginBottom never stacks on top of the band's bottom padding (which would
// make the footer look bottom-heavy). Operates on the first `style="..."` in
// the emitted HTML — the wrapper — and either rewrites an existing
// `margin`/`margin-bottom` shorthand's bottom component or appends
// `margin-bottom:0`.
function stripTrailingBottomMargin(html: string): string {
  return html.replace(/style="([^"]*)"/, (_m, style: string) => {
    let s: string = style;
    // Rewrite a `margin` shorthand so its BOTTOM component is 0. CSS shorthand:
    // 1 value = all sides; 2 = [top&bottom, left&right]; 3 = [top, l&r, bottom];
    // 4 = [top, right, bottom, left]. We expand to explicit 4-side with bottom 0.
    s = s.replace(/margin:\s*([^;]+);?/, (_mm: string, val: string) => {
      const p = val.trim().split(/\s+/);
      const [t, r, b, l] =
        p.length === 1
          ? [p[0], p[0], p[0], p[0]]
          : p.length === 2
            ? [p[0], p[1], p[0], p[1]]
            : p.length === 3
              ? [p[0], p[1], p[2], p[1]]
              : [p[0], p[1], p[2], p[3]];
      void b;
      return `margin:${t} ${r} 0 ${l};`;
    });
    s = s.replace(/margin-bottom:\s*[^;]+;?/, "margin-bottom:0;");
    if (!/margin-bottom:/.test(s) && !/margin:/.test(s)) s += ";margin-bottom:0";
    return `style="${s}"`;
  });
}

function renderColumn(block: ColumnBlock, ctx: RenderCtx): string {
  // `ee-col` lets the head <style> media query stack columns on mobile; it's
  // passed as extraClass so it coexists with any compiled className.
  const { style: cellStyle, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      "background-color": block.backgroundColor ?? undefined,
      padding: resolvePadding(block),
      "vertical-align": block.verticalAlign ?? "top",
      ...resolveBorder(block.border),
      // Columns keep whole words (see the body cell in renderToHtml). Side by
      // side, a lower min-content lets the table squeeze a narrow column below
      // its longest word ("check-out", "24,1-80") in an email that fit before.
      "word-break": "normal",
    },
    block.customCss,
    "ee-col",
  );
  const leafCtx = narrowed(surfaceCtx(ctx, block), horizontalPadding(block));
  const renderColumnChild = (c: Block): string =>
    isLogicBlock(c)
      ? renderLogic(c, leafCtx, renderColumnChild)
      : renderLeaf(c as LeafBlock, leafCtx);
  const inner = block.children.map(renderColumnChild).join("\n");
  // Empty columns still render their <td> so the row keeps its shape.
  return `<td${classAttr} width="${block.width}%" valign="${block.verticalAlign ?? "top"}"${idAttr(block.id, ctx)} style="${cellStyle}">${inner || "&nbsp;"}</td>`;
}

function renderRow(block: RowBlock, ctx: RenderCtx): string {
  const { style: wrapStyle, classAttr } = composeStyle(
    ctx,
    block.className,
    {
      "background-color": block.backgroundColor ?? undefined,
      ...resolveBorder(block.border),
    },
    block.customCss,
  );
  const cellPad = inlineStyle({
    padding: resolvePadding(block),
  });
  // Table cells can't use CSS `gap`, so we insert fixed-width spacer <td>s
  // between columns to reproduce the canvas's columnGap in a cross-client way.
  // Every spacer carries `ee-gap`, which the mobile stacking rules hide. In a
  // row that stacks, the spacers BETWEEN two columns also carry
  // `ee-gap-{gap}`: the same media query turns those into a full-width strip
  // `gap` px tall, so stacked columns keep their gap vertically instead of
  // touching (two bordered cards stacked into one double border, 2026-12-05).
  // A class per size because the height can't come from the inline style:
  // clients that ignore the media query (Outlook for Windows, Gmail with a
  // non-Google account) keep the side-by-side table, byte for byte.
  const gap = block.columnGap ?? 0;
  const spacerCell = (cls: string) =>
    `<td class="${cls}" style="width:${gap}px;font-size:1px;line-height:1px;" width="${gap}">&nbsp;</td>`;
  const stackGap = Boolean(block.stackOnMobile) && gap > 0 && block.columns.length > 1;
  if (stackGap) ctx.stackGaps.add(gap);
  const spacer = gap > 0 ? spacerCell(stackGap ? `ee-gap ee-gap-${gap}` : "ee-gap") : "";
  // Columns that add up to less than the row leave the rest empty: an empty
  // cell takes it, or table layout would stretch the columns to fill the row
  // (one column at 50% rendered full width). It and the spacer before it carry
  // `ee-gap` only, so a row that stacks on mobile drops both: no strip after
  // its last column.
  const rest = rowEmptyShare(block.columns);
  const filler = rest
    ? `${gap > 0 ? spacerCell("ee-gap") : ""}<td class="ee-gap" width="${rest}%" style="font-size:1px;line-height:1px;">&nbsp;</td>`
    : "";
  // Columns share what's left after the inset, the row's padding and the gaps (for VML sizing only).
  const inset = block.insetX ?? 0;
  const rowCtx = surfaceCtx(ctx, block);
  const inner = Math.max(
    0,
    (ctx.width ?? ctx.theme.contentWidth) -
      2 * inset -
      horizontalPadding(block) -
      gap * Math.max(0, block.columns.length - 1),
  );
  const cols =
    block.columns
      .map((c) => renderColumn(c, { ...rowCtx, width: Math.round((inner * c.width) / 100) }))
      .join(spacer) + filler;
  // `ee-cols` marks a row whose columns should stack on narrow viewports (the
  // head <style> media query keys on it). Only applied when the author left
  // stackOnMobile on — so the inspector toggle actually controls stacking.
  const colsClass = block.stackOnMobile ? ` class="ee-cols"` : "";
  // insetX (optional): the row sits inside a padded cell, so its background,
  // border and radius start `insetX` px in from the card's edges.
  const wrap = (html: string) =>
    inset > 0
      ? `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0"><tr><td style="padding:0 ${inset}px;">${html}</td></tr></table>`
      : html;
  // Inner fixed table holds the columns; outer cell carries row padding/bg.
  // `table-layout:fixed` is CRITICAL for editor↔email parity: with auto layout
  // the percentage widths + the px gap spacer over-constrain the table
  // (50% + 16px + 50% > 100%) and browsers resolve it by silently shrinking
  // ONE column (e.g. 272px vs 256px on a 50/50 split). Fixed layout scales the
  // declared widths proportionally, keeping the split true to the canvas.
  return wrap(
    [
      `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0"${idAttr(block.id, ctx)}${classAttr} style="${wrapStyle}">`,
      `<tr><td style="${cellPad}">`,
      `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0"${colsClass} style="table-layout:fixed;"><tr>`,
      cols,
      `</tr></table>`,
      `</td></tr></table>`,
    ].join(""),
  );
}

// One rule per column gap of the rows that stack (renderRow): the spacer
// between two stacked columns shows as a full-width strip that tall. Two
// classes, so it outranks the `.ee-gap` rule that hides the other gap cells.
function stackGapCss(gaps: Set<number>): string {
  return [...gaps]
    .sort((a, b) => a - b)
    .map(
      (g) =>
        `table.ee-cols .ee-gap.ee-gap-${g}{display:block !important;width:100% !important;height:${g}px !important;}`,
    )
    .join("");
}

function renderBlock(block: Block, ctx: RenderCtx): string {
  if (isLogicBlock(block)) return renderLogic(block, ctx, (c) => renderBlock(c, ctx));
  if (block.type === "section") return renderSection(block, ctx);
  if (block.type === "row") return renderRow(block, ctx);
  return renderLeaf(block, ctx);
}

// Dedupe hoisted Tailwind rules: identical className strings hash to the same
// generated selector and produce byte-identical rules, so a document that
// reuses `sm:hidden` across ten blocks emits the rule once.
function dedupeRules(rules: CssRule[]): CssRule[] {
  const seen = new Set<string>();
  const out: CssRule[] = [];
  for (const r of rules) {
    const sig = `${r.media ?? ""}|${r.selector}|${JSON.stringify(r.declarations)}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(r);
  }
  return out;
}

// Hidden preheader: the inbox preview snippet. We append zero-width spaces so
// clients don't pull following body text into the preview.
//
// The industry-standard "hidden preheader" pattern (every major ESP does
// this) necessarily hides real text via display:none — which is also the
// generic spam/phishing "hidden text" signal that content-risk.ts screens
// for. Carry a stable marker attribute so that scanner can recognize and
// exempt exactly this one element instead of flagging every template that
// sets a preview text (see content-risk.ts's stripKnownPreheader).
function previewSpan(previewText: string, fill: Fill): string {
  if (!previewText.trim()) return "";
  const text = fill.html(previewText);
  const style = "display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0;";
  const filler = "&#847;&zwnj;&nbsp;".repeat(60);
  return `<div data-unitpost-preheader="true" style="${style}">${text}${filler}</div>`;
}

// Is this a marketing document (one that carries a per-recipient unsubscribe
// link, ours or the author's)? Marketing email legally requires an
// unsubscribe mechanism (CAN-SPAM/GDPR); transactional does not. Whether OUR
// footer is added is decided per recipient on the rendered body
// (addsUnitpostFooter, ADR-0269): the email's own link to {{unsubscribe_url}}
// replaces it. The "Sent with Unitpost" mark is separate and never depends on
// it.
function needsUnsubscribeFooter(doc: EmailDocument): boolean {
  return doc.category === "marketing";
}

// The built-in default footer markup — the back-compat fallback used when a
// workspace has no stored MarketingFooter fragment yet. Kept as a hardcoded
// string (not a fragment) so render has zero new dependencies for old data.
// Tokens are interpolated against the footer vars (unsubscribe_url + branding)
// so this fallback ships a working link + a company line only when set.
function defaultFooterHtml(theme: Theme, vars: Vars): string {
  const address = interpolate("{{company_address}}", vars).trim();
  const addressLine = address && !/^\{\{/.test(address) ? `<br />${escapeHtml(address)}` : "";
  const unsubUrl = safeUrl(interpolate("{{unsubscribe_url}}", vars));
  return [
    `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0"><tr><td style="padding:24px;text-align:center;font-family:${cssValue(theme.fontFamily)};font-size:12px;color:#9ca3af;line-height:1.5;">`,
    `You are receiving this email because you opted in. `,
    `<a href="${escapeHtml(unsubUrl)}" style="color:#9ca3af;text-decoration:underline;">Unsubscribe</a>.`,
    addressLine,
    `</td></tr></table>`,
  ].join("");
}

// The "Sent with Unitpost" mark and its helpers live in brand-mark.ts — a
// dependency-free module so client previews can render the exact markup
// without pulling this renderer into their bundle.
export {
  poweredByHtml,
  POWERED_BY_SENTINEL,
  POWERED_BY_TEXT,
  hasPoweredByMark,
  hasPoweredByText,
  appendPoweredByText,
  appendPoweredBy,
} from "./brand-mark";

// Whether a component fragment contains the mandatory unsubscribe link — i.e.
// any block references the {{unsubscribe_url}} token (typically a link block's
// href). Used to GUARANTEE the footer ships a working unsubscribe and to
// validate edits before save.
export function fragmentHasUnsubscribeLink(fragment: ComponentFragment): boolean {
  let found = false;
  const re = /\{\{\s*unsubscribe_url\s*\}\}/;
  const scan = (s: string | undefined) => {
    if (s && re.test(s)) found = true;
  };
  const scanLeaf = (b: LeafBlock) => {
    if ("text" in b) scan(b.text);
    if ((b.type === "text" || b.type === "heading") && b.content) {
      b.content.forEach((run) => {
        scan(run.text);
        scan(run.marks?.link);
      });
    }
    if (b.type === "markdown") scan(b.markdown);
    if (b.type === "code") scan(b.code);
    if (b.type === "button" || b.type === "link") scan(b.href);
    if (b.type === "image") {
      scan(b.src);
      scan(b.alt);
      scan(b.href);
    }
  };
  forEachBlockDeep(fragment.blocks, (b) => {
    if (b.type !== "section" && b.type !== "row" && !isLogicBlock(b)) scanLeaf(b);
  });
  return found;
}

/** The same opaque colour, however it is written (#fff, #ffffff, white, rgb()). */
function sameColor(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b || seeThrough(a) || seeThrough(b)) return false;
  const ca = parseColor(a);
  const cb = parseColor(b);
  return Boolean(ca && cb && ca.every((v, i) => v === cb[i]));
}

/**
 * A marketing footer whose band is the card's own colour, ready to follow the
 * card into dark mode: the band without its background, and the colour → dark
 * class map for its text (the first text colour is the body text, any other
 * is the fine print, muted). Null for any other footer shape (a band in its
 * own colour, a background image or CSS, several top-level blocks), which
 * renders unchanged.
 */
function footerBandOnCard(
  fragment: ComponentFragment | undefined,
  theme: Theme,
): { blocks: Block[]; tones: Record<string, string>; muted: boolean } | null {
  const band = fragment?.blocks.length === 1 ? fragment.blocks[0] : undefined;
  if (!band || band.type !== "section") return null;
  if (band.backgroundImage || band.customCss || band.className || band.border) return null;
  if (band.backgroundColor && !sameColor(band.backgroundColor, theme.bodyColor)) return null;
  const tones: Record<string, string> = {};
  let muted = false;
  for (const child of band.children) {
    if ((child.type !== "text" && child.type !== "heading") || !child.color) continue;
    const key = child.color.toLowerCase();
    if (tones[key]) continue;
    const first = Object.keys(tones).length === 0;
    tones[key] = first ? DARK_TEXT_CLASS : DARK_MUTED_CLASS;
    if (!first) muted = true;
  }
  const { backgroundColor: _bg, ...rest } = band;
  return { blocks: [rest as Block], tones, muted };
}

// Render the full document to a complete, standalone HTML email.
export function renderToHtml(
  rawDoc: EmailDocument,
  variables: Vars = {},
  options: RenderOptions = {},
): string {
  const html = loadWebFonts(renderDocumentHtml(rawDoc, variables, options), () =>
    documentFontStacks(rawDoc),
  );
  // A preview without a session of its own: its marks are drawn here. With
  // a session, its maker draws them after its own checks (dynamic.ts).
  if (!options.annotate || options.logic) return html;
  return annotateHtml(html, {
    isContactField: declaredContactField(rawDoc),
    ...(typeof options.annotate === "object" ? options.annotate : {}),
  });
}

function renderDocumentHtml(
  rawDoc: EmailDocument,
  variables: Vars,
  options: RenderOptions,
): string {
  const doc = normalizeDocumentHrefs(rawDoc);
  // SIMPLE emails never go through the designed shell: they render as the
  // mail-client fragment (render-simple.ts) so they arrive looking like a
  // message typed in Gmail / Outlook / Spark. The footer collapses to one
  // muted text line (marketing only) and the Powered-by mark to a text link.
  const fill = documentFill(doc, variables, {
    logic: options.logic,
    annotate: Boolean(options.annotate),
  });
  if (doc.compositionMode === "simple") {
    const fv = { ...variables, ...(options.footerVars ?? {}) };
    const unsub = fv.unsubscribe_url;
    const ownLink = ownLinkTrackerFor(doc, variables);
    return renderSimpleHtml(doc, {
      variables,
      fill,
      footer: needsUnsubscribeFooter(doc)
        ? {
            unsubscribeUrl: unsub && unsub !== "{{unsubscribe_url}}" ? unsub : undefined,
            companyName: fv.company_name || undefined,
            companyAddress: fv.company_address || undefined,
          }
        : null,
      // The one-line footer is what the email's own link replaces (ADR-0269).
      onBody: options.onBody,
      onLeaf: ownLink ? (block, f, html) => ownLink.visit(block, f, html) : undefined,
      keepFooter: (bodyHtml) => {
        // `own` reads the body: its links hold the body's own value.
        const added =
          addsUnitpostFooter(
            doc,
            ownLink?.shown ?? false,
            bodyHtml,
            resolvedUnsubscribeUrl(variables),
          ) || withOurFooterToo(doc, options);
        options.onUnitpostFooter?.(added);
        return added;
      },
      showPoweredBy: options.showPoweredBy ?? false,
      // Pasted / library images resolve against the same asset host as a
      // designed email's image blocks.
      assetBaseUrl: options.assetBaseUrl,
    });
  }
  const theme = doc.theme;
  let htmlSurfaces: ReadonlyMap<string, string> | undefined;
  const ctx: RenderCtx = {
    theme,
    classCache: new WeakMap(),
    customCssCache: new Map(),
    vars: variables,
    logicAsTags: options.logicAsTags,
    fill,
    editor: options.editor ?? false,
    rules: [],
    stackGaps: new Set(),
    assetBaseUrl: trimEndChars(options.assetBaseUrl ?? "", "/"), // .replace(/\/+$/, "")
    buttonLinkFallback: options.buttonLinkFallback === true,
    // Dark mode ships with a send, never in the editor canvas (its preview
    // frame would follow the author's OS theme mid-edit).
    dark: !options.editor && darkModeEnabled(theme),
    darkButton: { used: false },
    htmlSurfaces: () => (htmlSurfaces ??= htmlBlockSurfaces(doc)),
    ownLink: ownLinkTrackerFor(doc, variables),
    // The card's inner width (for VML sizing only).
    width:
      theme.contentWidth -
      (theme.bodyPaddingSides && hasAnySide(theme.bodyPaddingSides)
        ? (theme.bodyPaddingSides.left ?? 0) + (theme.bodyPaddingSides.right ?? 0)
        : 2 * (theme.bodyPadding ?? 0)),
  };
  const body = doc.blocks.map((b) => renderBlock(b, ctx)).join("\n");
  options.onBody?.(body);

  const outerStyle = inlineStyle({
    margin: "0",
    padding: "0",
    width: "100%",
    "background-color": theme.backgroundColor,
    "font-family": theme.fontFamily,
  });
  // Document-level className applies to the body "paper" container. Compile it
  // through the same path so page-wide utilities (e.g. a custom max-width or
  // background) work and any responsive rules are hoisted with block rules.
  const containerCompiled = compileClasses(doc.className, theme);
  if (containerCompiled.rules.length) ctx.rules.push(...containerCompiled.rules);
  // Body padding now lives on the BODY row's <td> (not the container table), so
  // the managed footer can be a SEPARATE full-width row that ignores that
  // padding and attaches edge-to-edge at the bottom. The container carries the
  // width, background, and (new) corner radius. `overflow:hidden` clips the
  // footer's own background to the rounded bottom corners so a rounded body
  // yields a seamless rounded footer with no square background poking out.
  const hasRadius = theme.bodyRadius > 0;
  // A stroke around the card (theme.bodyBorder). The collapsing table model
  // below draws a table's own border square and ignores its radius, so a
  // rounded, bordered card rendered as a square frame (2026-10-23 newsletter,
  // via a `border` utility in the document className). Only a card with a
  // bodyBorder switches to the separate model; every other email — a className
  // border included — renders exactly as before.
  const bodyBorder = theme.bodyBorder;
  const hasBodyBorder = Boolean(bodyBorder?.width && bodyBorder.width > 0);
  const containerStyle = withCustom(
    inlineStyle({
      ...containerCompiled.inline,
      width: `${theme.contentWidth}px`,
      "max-width": "100%",
      margin: "0 auto",
      "background-color": theme.bodyColor,
      // Collapse cell borders + zero spacing so adjacent rows (body → footer
      // band) butt together with NO seam. Gmail (esp. light mode) otherwise
      // rounds the table layout and paints a 1px light hairline at the top of
      // the dark footer band where the two <td> backgrounds meet. Belt-and-
      // suspenders with the cellspacing="0" attribute below. A bordered card
      // needs the separate model for its rounded stroke (see above); zero
      // spacing still butts the rows together.
      "border-collapse": hasBodyBorder ? "separate" : "collapse",
      "border-spacing": "0",
      ...(hasBodyBorder
        ? {
            border: `${bodyBorder!.width}px ${bodyBorder!.style ?? "solid"} ${bodyBorder!.color ?? STYLE_TOKENS.bodyBorderColor}`,
          }
        : {}),
      ...(hasRadius ? { "border-radius": `${theme.bodyRadius}px`, overflow: "hidden" } : {}),
    }),
    undefined,
  );
  // The container always carries the stable `ee-body` class so the responsive
  // media query below can target it (fluid width on narrow viewports). A
  // document-level className (if any) compiles to its own class alongside it.
  const containerClassAttr = ` class="${["ee-body", containerCompiled.className].filter(Boolean).join(" ")}"`;

  // Marketing footer: render the workspace's stored, customizable footer
  // fragment when provided (so edits propagate to every marketing email);
  // otherwise fall back to the built-in default. Injected on a marketing doc
  // unless the body links to {{unsubscribe_url}} (addsUnitpostFooter). The
  // footer goes through the same block pipeline as the body so it inherits the
  // theme and hoists any responsive rules.
  //
  // Footer tokens ({{unsubscribe_url}}, {{company_name}}, {{company_address}})
  // live only in the footer fragment, which the document-level variable scan
  // never sees — so we resolve the footer against `{ ...ctx.vars, ...footerVars }`
  // (footerVars carries the system/branding values the caller resolved) and set
  // `dropEmptyText` so a company line that resolved to nothing vanishes instead
  // of shipping a bare separator. The unsubscribe LINK is a link block, so it's
  // never dropped — it always ships (compliance).
  // Default the company tokens to "" so an unset name/address collapses the
  // line to just its separator (caught by dropEmptyText) instead of shipping a
  // literal `{{company_name}}`. unsubscribe_url is intentionally NOT defaulted
  // to "" — a blank href would break the (never-dropped) unsubscribe link; a
  // caller that omits it is a bug we'd rather surface than silently blank.
  const footerVars: Vars = {
    company_name: "",
    company_address: "",
    ...ctx.vars,
    ...(options.footerVars ?? {}),
  };
  const footerCtx: RenderCtx = {
    ...ctx,
    ownLink: undefined,
    vars: footerVars,
    // Our tokens, not the customer's data: always legacy, even under v2.
    fill: legacyFill(footerVars),
    dropEmptyText: true,
  };
  // Dark mode: a footer band in the card's own colour (the default white
  // footer on a white card) IS the card, so it follows the card into dark
  // mode instead of staying a light band under it. Its background is dropped
  // (the card shows through, same colour in light mode) and its text and
  // link take the dark classes. A band the workspace gave its own, different
  // colour keeps it in both themes, like any block with its own background.
  // Light-only emails (no dark CSS) render their footer exactly as before.
  //
  // Before that, a footer whose color the workspace never chose takes this
  // card's own (fitMarketingFooter).
  const ourFooter =
    options.marketingFooter && fitMarketingFooter(options.marketingFooter, theme.bodyColor);
  const footerOnCard = ctx.dark ? footerBandOnCard(ourFooter, theme) : null;
  if (footerOnCard) footerCtx.footerTones = footerOnCard.tones;
  const footerBlocks = footerOnCard?.blocks ?? ourFooter?.blocks;
  // The email's own link to this recipient's {{unsubscribe_url}}, in the body
  // as rendered for them, replaces our footer (ADR-0269).
  // `own` reads the body, whose links hold the body's own value: a preview
  // without one still shows the unfilled token (E-07 on a send).
  const addFooter =
    addsUnitpostFooter(doc, ctx.ownLink?.shown ?? false, body, resolvedUnsubscribeUrl(ctx.vars)) ||
    withOurFooterToo(doc, options);
  options.onUnitpostFooter?.(addFooter);
  const footerOnly = (options as Record<symbol, unknown>)[FOOTER_ONLY] === true;
  // The library's React render() asks for the built-in fallback only with a
  // recipient's real unsubscribe link (LINKED_FALLBACK_FOOTER_ONLY, F7-3).
  const linkedOnly = (options as Record<symbol, unknown>)[LINKED_FALLBACK_FOOTER_ONLY] === true;
  // A check throws the page away (Fill.checkOnly), and the footer has no tag
  // that can fail: nobody needs it drawn.
  const footer =
    addFooter && !fill.checkOnly
      ? footerBlocks && footerBlocks.length > 0
        ? footerBlocks.map((b) => renderBlock(b, footerCtx)).join("\n")
        : !linkedOnly || resolvedUnsubscribeUrl(ctx.vars, options.footerVars)
          ? defaultFooterHtml(theme, footerCtx.vars)
          : ""
      : "";

  if (footerOnly) return footer;

  // "Sent with Unitpost" mark: a brand badge pinned at the very bottom of the
  // email — marketing AND transactional — when the caller (which resolved the
  // plan entitlement + stored preference) asked for it. On marketing emails it sits
  // just below the compliance footer; on transactional it's the only appended
  // band, so it reads as a clean, bare pill under the body.
  // It takes no class, so it can't have Outlook's fallback for a web font
  // (web-fonts.ts): it is set in the fallback everywhere.
  const markFont = parseWebFontStack(theme.fontFamily)?.fallback ?? theme.fontFamily;
  const poweredBy =
    (options.showPoweredBy ?? false)
      ? poweredByRow({ fontFamily: markFont, contentWidth: theme.contentWidth })
      : "";
  const footerRow = footer
    ? footerThatShows(
        `<tr><td style="padding:0;word-break:break-word;">${footer}</td></tr>`,
        body,
        resolvedUnsubscribeUrl(footerCtx.vars),
      )
    : "";

  // Mobile stacking for columns: only applied where supported (ignored by
  // Outlook, which keeps the table layout — acceptable degradation). In editor
  // mode we add a hover/selected outline so blocks are visibly clickable.
  // Compiled Tailwind responsive/pseudo rules (collected during body render)
  // are appended here so they live in one place and degrade safely in Outlook.
  const twRules = ctx.rules.length ? rulesToCss(dedupeRules(ctx.rules)) : "";
  const headStyle = [
    `<style>`,
    // Fluid body: below the template's own content width, drop the fixed pixel
    // width so the container fills the viewport instead of forcing a horizontal
    // scrollbar on narrow desktop clients and mobile. The inline `width:Npx`
    // stays for Outlook (which ignores media queries and needs the fixed width);
    // clients that DO honor media queries (Apple Mail, iOS, Gmail app, most
    // narrow desktop clients) get the fluid override. Breakpoint tracks
    // contentWidth so a 700px template goes fluid <700px, a 480px one <480px.
    `@media only screen and (max-width:${theme.contentWidth}px){`,
    `.ee-body{width:100% !important;}`,
    // The powered-by wrapper carries the same fixed inline width as the body
    // card (to align with it) and needs the same fluid override, or IT becomes
    // the element pinning the layout wider than a phone viewport.
    `}`,
    `@media only screen and (max-width:600px){`,
    // Stack columns: the whole column table (table + row + cells) must become
    // block-level — turning only the <td>s into blocks leaves them wrapped in
    // an anonymous table row, so they stay side-by-side. The filler cell of an
    // under-full row, and the spacer before it, are hidden; a spacer between
    // two columns becomes a strip as tall as the row's gap (renderRow).
    // Scoped to `.ee-cols` so only rows that opted into stackOnMobile reflow.
    `table.ee-cols, table.ee-cols > tbody, table.ee-cols > tbody > tr, table.ee-cols > tr{display:block !important;width:100% !important;}`,
    `table.ee-cols .ee-col{display:block !important;width:100% !important;box-sizing:border-box !important;}`,
    `table.ee-cols .ee-gap{display:none !important;}`,
    stackGapCss(ctx.stackGaps),
    `}`,
    twRules,
    ctx.editor
      ? `[data-block-id]{cursor:pointer;} [data-block-id]:hover{outline:2px solid rgba(37,99,235,0.4);outline-offset:1px;} [data-block-id].ee-selected{outline:2px solid #2563eb !important;outline-offset:1px;}`
      : ``,
    // Dark mode (dark-mode.ts): backdrop, card, theme text and links only.
    // A theme that did not opt in pins the light scheme in CSS too, for the
    // clients that read the property rather than the meta tags.
    ctx.dark
      ? darkModeCss(theme, {
          muted: Boolean(footer && footerOnCard?.muted),
          button: ctx.darkButton?.used,
        })
      : lightOnlyDeclaration(theme)
        ? LIGHT_ONLY_CSS
        : ``,
    `</style>`,
  ].join("");

  // Outlook for Windows (Word engine): 96 DPI so pixel sizes hold on high-DPI
  // screens, no extra table spacing, and exact line heights. Conditional
  // comments, so every other client ignores them. Sends only (the editor's
  // preview frame has no use for them).
  const msoHead = ctx.editor
    ? ""
    : [
        `<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->`,
        `<!--[if mso]><style>table,td{mso-table-lspace:0pt;mso-table-rspace:0pt;}p,h1,h2,h3,h4,li{mso-line-height-rule:exactly;}</style><![endif]-->`,
      ].join("\n");
  // Outlook ignores max-width and media queries: a fixed-width "ghost" table
  // holds the card (and the brand mark under it) at the content width.
  const msoOpen = ctx.editor
    ? ""
    : `<!--[if mso]><table role="presentation" align="center" width="${theme.contentWidth}" border="0" cellpadding="0" cellspacing="0"><tr><td><![endif]-->`;
  const msoClose = ctx.editor ? "" : `<!--[if mso]></td></tr></table><![endif]-->`;
  // The color-scheme declaration: "light dark" only when the theme opted
  // into dark mode (`darkMode: "auto"`), because only then does the email
  // carry dark CSS. Everything else, "off" AND unset, declares light-only, so
  // clients that honour the declaration leave the designed colours alone.
  // Unset used to declare `light dark` with no dark CSS (#1056 kept it as the
  // pre-0.4.0 output): Apple Mail then darkened the card under the template's
  // own dark text (2026-11-05, a customer newsletter). Same rule as the
  // system emails (apps/web system-email.ts, 2026-11-04). See dark-mode.ts.
  // Spelled `light only` since 0.7.0: the Gmail apps ignore a plain `light`
  // and recolour the email themselves (dark-mode.ts LIGHT_ONLY_SCHEME).
  const scheme = lightOnlyDeclaration(theme) ? LIGHT_ONLY_SCHEME : "light dark";
  const bgClass = ctx.dark ? ` class="${DARK_BG_CLASS}"` : "";

  // Body row padding lives on the body <td> (moved off the container table) so
  // the managed footer row below can span the FULL card width, ignoring this
  // padding and attaching flush to the bottom edge. Default 24px when unset.
  // An explicit 0 means edge-to-edge (schema: "applied identically in the
  // canvas and renderer"). resolveBodyPadding returns undefined for 0, and the
  // old `?? "24px"` turned every edge-to-edge template into a 24px-padded send
  // while the editor showed it flush. 24px stays the default only when unset.
  //
  // `word-break:break-word` on the two content cells (body and footer) is
  // inherited by every block. A word longer than its line (a "copy this link"
  // URL, a long domain or email address, an order id) breaks where it must
  // instead of setting the table's min-content width, which held the card
  // open on a phone just as a fixed width does (2026-12-05). Text that fits is
  // laid out exactly as before; `overflow-wrap:break-word` alone would not
  // do, since it doesn't lower min-content. MJML puts the same declaration on
  // the cell around every block. Inline, so it holds where `<style>` is
  // stripped. Headings and column cells reset it to `normal`: measured on the
  // kit, a display heading broke mid-word ("DOUBL-E") and narrow side-by-side
  // columns shrank below their longest word, in emails that used to fit. So
  // does an Html block, around the author's own markup: their tables are laid
  // out exactly as before 0.8 (renderHtmlBlock).
  const bodyTdStyle = inlineStyle({
    padding: resolveBodyPadding(theme) ?? (theme.bodyPadding === 0 ? "0" : "24px"),
    "word-break": "break-word",
  });

  return [
    `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">`,
    ctx.editor
      ? `<html lang="en" xmlns="http://www.w3.org/1999/xhtml">`
      : `<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">`,
    `<head>`,
    `<meta charset="utf-8" />`,
    `<meta name="viewport" content="width=device-width, initial-scale=1.0" />`,
    `<meta http-equiv="X-UA-Compatible" content="IE=edge" />`,
    // Declare which colour schemes the email is built for (see `scheme`).
    `<meta name="color-scheme" content="${scheme}" />`,
    `<meta name="supported-color-schemes" content="${scheme}" />`,
    `<title></title>`,
    ...(msoHead ? [msoHead] : []),
    headStyle,
    `</head>`,
    `<body${bgClass} style="${outerStyle}">`,
    previewSpan(doc.previewText, ctx.fill),
    `<table role="presentation"${bgClass} width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color:${cssValue(theme.backgroundColor)};">`,
    `<tr><td align="center" style="padding:24px 0;">`,
    ...(msoOpen ? [msoOpen] : []),
    // The body "paper": the max-width, background-colored card. Two rows:
    //   1. the body content, padded by the theme's body padding;
    //   2. the managed marketing/compliance footer, a SEPARATE full-width row
    //      with NO horizontal padding so it spans the whole card and attaches
    //      flush to the bottom edge (inheriting the card's rounded bottom corners
    //      via the container's overflow:hidden). Omitted for transactional / when
    //      no footer is needed — then the body row's own bottom padding remains.
    // The "Sent with Unitpost" brand mark is emitted AFTER this card in its own
    // row so it sits on the outer backdrop, below the body — not inside the paper.
    `<table role="presentation" border="0" cellpadding="0" cellspacing="0"${containerClassAttr} style="${containerStyle}">`,
    `<tr><td style="${bodyTdStyle}">`,
    body,
    `</td></tr>`,
    footerRow,
    `</table>`,
    // "Sent with Unitpost": a sibling row on the outer backdrop, centered under
    // the body card. Constrained to the same content width so it aligns with the
    // paper above it. Omitted entirely when the workspace opted out.
    // `ee-pby-wrap` matters: like `.ee-body`, the fixed inline width must be
    // relaxed by the fluid media query on narrow viewports — a percentage
    // max-width alone can't shrink a fixed-width table during intrinsic table
    // sizing, so without the class this row pins the whole email at contentWidth
    // and forces a horizontal scroll on phones.
    // No class hook (see poweredByHtml): fluid via width:100% + max-width.
    poweredBy,
    ...(msoClose ? [msoClose] : []),
    `</td></tr>`,
    `</table>`,
    `</body>`,
    `</html>`,
  ].join("\n");
}

// Collect the set of {{variable}} names referenced anywhere in the document.
// Useful for the editor to show "available variables" + test-send forms.
//
// `extraTexts` scans additional send-level strings that live OUTSIDE the
// document — chiefly the campaign / single-send SUBJECT line, which references
// the same {{token}} space but isn't part of the EmailDocument. Passing it here
// means a subject-only variable enters the same missing-var report + resolution
// as body tokens, instead of shipping as a literal `{{token}}` in the subject.
export function collectVariables(
  rawDoc: EmailDocument,
  extraTexts: (string | undefined)[] = [],
): string[] {
  const doc = normalizeDocumentHrefs(rawDoc);
  // Template language v2: the names the template needs, read from its data
  // schema (a regex would take `{{ x | money }}` and loop items for names).
  if (usesTemplateLogic(doc)) return documentRequiredNames(doc, extraTexts);
  const found = new Set<string>();
  const scan = (s: string | undefined) => {
    if (!s) return;
    const re = /\{\{\s*([\w.]+)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) found.add(m[1]);
  };
  const scanLeaf = (b: LeafBlock) => {
    if ("text" in b) scan(b.text);
    if ((b.type === "text" || b.type === "heading") && b.content) {
      b.content.forEach((run) => {
        scan(run.text);
        scan(run.marks?.link);
      });
    }
    // List items carry their own text + inline runs (no block-level `text`),
    // so without this they were invisible to the scan: a {{token}} in a bullet
    // was never resolved into `values`, never reported missing, and shipped
    // literally — the Startups approval email's "{{team_seats}} teammates"
    // line (Oct 2026). The renderer already interpolates list runs; the scan
    // just has to see them.
    if (b.type === "list") {
      b.items.forEach((item) => {
        scan(item.text);
        item.content?.forEach((run) => {
          scan(run.text);
          scan(run.marks?.link);
        });
      });
    }
    if (b.type === "markdown") scan(b.markdown);
    if (b.type === "code") scan(b.code);
    // Raw-HTML blocks interpolate {{vars}} at render time (renderHtmlBlock),
    // so their tokens must join the referenced set — otherwise the send
    // pre-flight never resolves them and a literal {{token}} ships.
    if (b.type === "html") scan(normalizeVariableHrefs(b.html));
    if (b.type === "button" || b.type === "link") scan(b.href);
    if (b.type === "image") {
      scan(b.src);
      scan(b.alt);
      scan(b.href);
    }
  };
  // Also scan document-level fields (preview text can carry variables).
  scan(doc.previewText);
  forEachBlockDeep(doc.blocks, (b) => {
    // A background image interpolates {{vars}} like an <img> src
    // (renderImageSection), so its tokens are referenced too.
    if (b.type === "section") scan(b.backgroundImage?.src);
    else if (b.type !== "row" && !isLogicBlock(b)) scanLeaf(b);
  });
  extraTexts.forEach(scan);
  return [...found].sort();
}

// ---------------------------------------------------------------------------
// Variable enforcement.
//
// At send time, every variable REFERENCED in the document ({{token}}) must
// resolve to a value from an explicit caller-supplied `provided` map — this
// resolver is the TRANSACTIONAL path (no contact / no campaign fallback).
// Templates deliberately carry NO per-variable defaults; a referenced token
// with no `provided` value is REPORTED AS MISSING and the send must fail with
// a validation error. The
// marketing path (resolveVariablesWithContact) additionally consults the
// recipient's contact row + a per-campaign fill-only default; see below.
// ---------------------------------------------------------------------------
export type ResolvedVariables = {
  // The merged values ready to pass to renderToHtml.
  values: Record<string, string>;
  // Referenced variables that never resolved (block the send).
  missing: string[];
};

export function resolveVariables(
  doc: EmailDocument,
  provided: Record<string, string | number> = {},
  extraTexts: (string | undefined)[] = [],
): ResolvedVariables {
  const referenced = collectVariables(doc, extraTexts);
  const values: Record<string, string> = {};
  const missing: string[] = [];

  for (const name of referenced) {
    if (Object.prototype.hasOwnProperty.call(provided, name)) {
      values[name] = String(provided[name]);
    } else {
      missing.push(name);
    }
  }
  return { values, missing };
}

// ---------------------------------------------------------------------------
// Contact-aware resolution (the marketing / per-recipient personalization path).
//
// Extends resolveVariables with a per-recipient `contact` data source. Each
// declared variable with `source: "contact"` pulls its value from the
// recipient's contact record via `contactField` (a built-in field name or a
// custom properties key). The merge precedence — DECIDED, see MESSAGING_MODEL.md —
// is:
//
//   1. explicitly `provided` value (system tokens, branding, transactional
//      caller vars) — a hard OVERRIDE that always wins.
//   2. the recipient's contact field (for source === "contact"). Workspace-level
//      custom-field defaults are folded into `contact` upstream (see
//      contact-data.server.ts), so they act as a real per-recipient value.
//   3. `defaults` (campaign-level fallback) — FILL-ONLY: applies only where the
//      recipient has no contact value, so it never clobbers real per-contact
//      data. This is the campaign author's "default for everyone missing it",
//      set in the pre-send Validate report.
//   4. otherwise → missing (the caller MUST block the send; the engine records
//      the row as FAILED with the missing-variable message).
//
// Templates deliberately carry NO per-variable fallback: silent per-template
// defaults would let placeholder copy ship to real recipients without any UI
// surfacing (the bug that triggered this rule). Every missing value must be
// resolved by workspace/contact data or an explicit per-campaign choice.
//
// Splitting `provided` (override) from `defaults` (fill-only) is what lets a
// campaign set a blanket default for a variable WITHOUT overwriting the
// contacts who already supply a real value — see MESSAGING_MODEL.md §4.2.
//
// `contact` is a flat string map of the recipient's fields already flattened by
// the caller (e.g. { first_name, last_name, email, ...customProperties,
// unsubscribe_url }). Keeping it flat (not the Prisma row) means this stays
// dependency-free and the engine owns how a Contact maps to fields.
// ---------------------------------------------------------------------------

// A flattened, send-ready view of a recipient's contact data. Keys are the
// `contactField` names a variable can reference (built-ins + custom props +
// reserved system tokens like `unsubscribe_url`).
// A Yes/No field is a boolean, so `{% if vip %}` is false for a No.
export type ContactData = Record<string, string | number | boolean | null | undefined>;

export function resolveVariablesWithContact(
  doc: EmailDocument,
  provided: Record<string, string | number> = {},
  contact: ContactData = {},
  defaults: Record<string, string | number> = {},
  // Extra send-level texts to include in the referenced-variable scan (e.g. the
  // campaign / single-send subject), so subject-only tokens are resolved and
  // reported as missing here instead of shipping literally in the subject.
  extraTexts: (string | undefined)[] = [],
): ResolvedVariables {
  const referenced = collectVariables(doc, extraTexts);
  // Index declarations so we know each token's source/contactField.
  const declared = new Map(doc.variables.map((v) => [v.name, v]));
  const values: Record<string, string> = {};
  const missing: string[] = [];

  for (const name of referenced) {
    // 1. Explicit provided value always wins (system tokens, branding,
    //    transactional caller override).
    if (Object.prototype.hasOwnProperty.call(provided, name)) {
      values[name] = String(provided[name]);
      continue;
    }
    // A built-in contact field ({{first_name}}, {{last_name}}, {{email}}, …)
    // only ever means the contact's own field (VariableSchema forces
    // `source: "contact"` on a declared one), so an UNDECLARED reference reads
    // the contact too. Templates written by Ask Unit, the public API / MCP, or
    // typed rather than picked carry no declarations at all — before this
    // their "Hi {{first_name}}" failed every live send (2026-10-13 audit).
    const decl =
      declared.get(name) ??
      (isBuiltInContactField(name)
        ? { source: "contact" as const, contactField: name }
        : undefined);
    // 2. Contact source → pull from the recipient's flattened contact data
    //    (custom-field workspace defaults are already merged in upstream).
    if (decl?.source === "contact") {
      const field = decl.contactField ?? name;
      const raw = contact[field];
      if (raw !== undefined && raw !== null && String(raw) !== "") {
        values[name] = String(raw);
        continue;
      }
    }
    // 3. Fill-only default (campaign-level fallback). Applies only when the
    //    contact had no value — never clobbers real per-contact data.
    if (Object.prototype.hasOwnProperty.call(defaults, name)) {
      values[name] = String(defaults[name]);
      continue;
    }
    // 4. Unresolved. Templates carry no per-variable fallback anymore, so this
    //    is the terminal "missing" branch — the send must be blocked.
    missing.push(name);
  }
  return { values, missing };
}

// Does this document personalize per recipient? True if any REFERENCED variable
// is declared with `source: "contact"` (so each recipient renders differently
// and the send must fan out one message per contact rather than share a body).
// Also true when the marketing unsubscribe footer is needed, since the
// per-recipient {{unsubscribe_url}} is itself contact-scoped.
export function documentHasPerRecipientVariables(doc: EmailDocument): boolean {
  // A v2 template can read any contact field (`contact.*`, a bare name) and
  // branch on it: always render it per recipient.
  if (usesTemplateLogic(doc)) return true;
  const referenced = new Set(collectVariables(doc));
  const contactScoped = doc.variables.some((v) => v.source === "contact" && referenced.has(v.name));
  if (contactScoped) return true;
  // An undeclared built-in contact field resolves from the contact too
  // (resolveVariablesWithContact), so it personalizes per recipient.
  if ([...referenced].some((name) => isBuiltInContactField(name))) return true;
  // Marketing footer injects a per-recipient {{unsubscribe_url}}.
  return needsUnsubscribeFooter(doc);
}

// ---------------------------------------------------------------------------
// Our footer on a raw-HTML marketing send (ADR-0269): the same workspace
// footer a marketing template gets, under the sender's own HTML, when that
// HTML has no link to {{unsubscribe_url}}.
// ---------------------------------------------------------------------------

const FOOTER_ONLY = Symbol("unitpost.footerOnly");
const FOOTER_ONLY_DOC: EmailDocument = EmailDocumentSchema.parse({
  category: "marketing",
  unitpostFooter: "always",
});

/** WITH_OUR_FOOTER_TOO asked for it, and the email could have had it. */
function withOurFooterToo(doc: EmailDocument, options: RenderOptions): boolean {
  return (
    (options as Record<symbol, unknown>)[WITH_OUR_FOOTER_TOO] === true &&
    doc.category === "marketing" &&
    doc.unitpostFooter !== "own"
  );
}

export type UnitpostFooterOptions = {
  marketingFooter?: ComponentFragment;
  footerVars?: Record<string, string>;
};

/** The Unitpost footer as an HTML table, on its own, on an email with this background. */
export function unitpostFooterHtml(
  options: UnitpostFooterOptions,
  emailBackground?: string | null,
): string {
  // It goes into a style attribute, and callers outside this repo pass their own.
  const bodyColor = opaqueHex(emailBackground) ?? "#ffffff";
  const doc = {
    ...FOOTER_ONLY_DOC,
    theme: { ...FOOTER_ONLY_DOC.theme, backgroundColor: bodyColor, bodyColor },
  };
  const footer = renderToHtml(doc, {}, {
    marketingFooter: options.marketingFooter,
    footerVars: options.footerVars,
    [FOOTER_ONLY]: true,
  } as RenderOptions);
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;margin:0 auto;background-color:${bodyColor}"><tr><td style="padding:0;word-break:break-word">${footer}</td></tr></table>`;
}

/**
 * Raw HTML with the Unitpost footer added just before `</body>` (or at the
 * end), on the email's own background as in a template: a white box under a
 * dark email looked like a mistake (WYSIWYG review 2026-12-23).
 */
export function appendUnitpostFooter(html: string, options: UnitpostFooterOptions): string {
  const row = footerThatShows(
    unitpostFooterHtml(options, detectPageBackground(html)),
    html,
    options.footerVars?.unsubscribe_url,
  );
  const i = html.search(/<\/body\s*>/i);
  return i >= 0 ? `${html.slice(0, i)}${row}${html.slice(i)}` : `${html}${row}`;
}
