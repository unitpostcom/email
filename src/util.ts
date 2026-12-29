// Shared low-level helpers for the renderer and codec.

import { isEmptyFill, type LogicMark } from "./annotate";
import type { FilledMarkup } from "./html-block-cache";
import { safeUrl } from "./sanitize";

// A background that paints nothing shows what's behind it: a null keyword, or
// a colour with zero alpha (#ffffff00, #fff0, rgba(255,255,255,0),
// rgb(0 0 0 / 0%), hsla(…, 0)). One test for blocks (render.ts) and inline
// runs (renderInlineRuns), so both agree on what is a surface (verifier on
// #1056).
const NULL_BG_RE = /^\s*(?:transparent|none|inherit|initial|unset)\s*$/i;
export function isNullBackground(value: string): boolean {
  if (NULL_BG_RE.test(value)) return true;
  const v = value.trim().toLowerCase();
  if (/^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/.test(v)) return true;
  const fn = /^(?:rgba?|hsla?)\((.*)\)$/.exec(v);
  if (!fn) return false;
  const args = fn[1]!;
  // The alpha is what follows a slash, or the fourth comma-separated value.
  const alpha = args.includes("/") ? args.split("/")[1] : args.split(",")[3];
  return alpha !== undefined && alpha.trim() !== "" && parseFloat(alpha) === 0;
}

// Escape text destined for HTML body/attribute context.
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Substitute {{ variable }} tokens with values from `variables`. Unknown tokens
// are left as-is so a missing value is visible rather than silently blank.
// Whitespace inside the braces is tolerated: {{ first_name }} === {{first_name}}.
export function interpolate(input: string, variables: Record<string, string> = {}): string {
  return input.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key: string) => {
    return Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : match;
  });
}

// A variable value placed inside a quoted attribute value, written so the
// attribute holds exactly the value: the quote that would end it, and an `&`
// a parser would read as a character reference (`&copy_id=2` is "©_id=2"),
// are escaped. An `&` already starting a complete reference (`&amp;`, `&#38;`)
// is left alone, so a value someone escaped by hand reads as it did.
// Unquoted values also escape what ends them (whitespace, `>`).
const BARE_AMP_RE = /&(?!#\d{1,7};|#[xX][0-9a-fA-F]{1,6};|[A-Za-z][A-Za-z0-9]{0,31};)/g;
function attributeValue(value: string, quote: '"' | "'" | ""): string {
  const v = value.replace(BARE_AMP_RE, "&amp;");
  if (quote === '"') return v.replace(/"/g, "&quot;");
  if (quote === "'") return v.replace(/'/g, "&#39;");
  return v.replace(/[\t\n\f\r ]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/>/g, "&gt;");
}

// The attribute-value quote each offset of `markup` sits in: '"', "'", ""
// (unquoted) or null (outside any attribute value: text, tag names,
// <style>/<script> content). One pass, read the way an HTML parser reads a
// tag: a quote opens a value only after `=`. Comments are read through, so a
// VML button inside `<!--[if mso]>` gets the same treatment.
export type AttrQuote = '"' | "'" | "" | null;
const TAG_START_RE = /^<(\/?)([A-Za-z][\w:.-]{0,63})/;
const RAW_CLOSE_RE: Record<string, RegExp> = { style: /<\/style/gi, script: /<\/script/gi };
export function attributeQuotesAt(
  markup: string,
  offsets: ReadonlySet<number>,
): Map<number, AttrQuote> {
  const out = new Map<number, AttrQuote>();
  let mode: "text" | "tag" | "eq" | "dq" | "sq" | "unq" | "raw" = "text";
  let raw = "";
  const afterTag = () => (raw ? "raw" : "text");
  for (let i = 0; i < markup.length; i++) {
    if (offsets.has(i)) {
      out.set(
        i,
        mode === "dq" ? '"' : mode === "sq" ? "'" : mode === "unq" || mode === "eq" ? "" : null,
      );
    }
    const c = markup[i]!;
    switch (mode) {
      case "text":
        if (c === "<") {
          const m = TAG_START_RE.exec(markup.slice(i, i + 66));
          if (m) {
            mode = "tag";
            raw = !m[1] && m[2]!.toLowerCase() in RAW_CLOSE_RE ? m[2]!.toLowerCase() : "";
            i += m[0].length - 1;
          }
        }
        break;
      case "tag":
        if (c === ">") mode = afterTag();
        else if (c === "=") mode = "eq";
        break;
      case "eq":
        if (c === '"') mode = "dq";
        else if (c === "'") mode = "sq";
        else if (c === ">") mode = afterTag();
        else if (!/\s/.test(c)) mode = "unq";
        break;
      case "dq":
        if (c === '"') mode = "tag";
        break;
      case "sq":
        if (c === "'") mode = "tag";
        break;
      case "unq":
        if (c === ">") mode = afterTag();
        else if (/\s/.test(c)) mode = "tag";
        break;
      case "raw": {
        const re = RAW_CLOSE_RE[raw]!;
        re.lastIndex = i;
        const close = re.exec(markup);
        i = close ? close.index - 1 : markup.length;
        mode = "text";
        raw = "";
        break;
      }
    }
  }
  return out;
}

// interpolate for HTML the author wrote (an HTML block in a legacy template):
// a value inside an attribute is escaped for it (link-safety audit A5,
// 2026-12-15: `href='{{link}}'` with `/women's-sale` sent `/women`, and
// `?a=1&copy_id=2` sent `?a=1©_id=2`). Values elsewhere go in as before, so
// a template that inserts HTML through a variable keeps working.
// Which quote each token of a markup string sits in depends on the markup
// alone, never on the values: a campaign fills one HTML block per recipient
// (twice: HTML and text part), so the walk runs once per block, not per
// recipient (promotion audit F6-5). A few recent strings are kept.
const MARKUP_QUOTES_MAX = 8;
const markupQuotes = new Map<string, Map<number, AttrQuote>>();
function tokenQuotes(input: string, token: RegExp): Map<number, AttrQuote> {
  const hit = markupQuotes.get(input);
  if (hit) {
    // Most recent last, so the oldest is the one dropped.
    markupQuotes.delete(input);
    markupQuotes.set(input, hit);
    return hit;
  }
  const offsets = new Set<number>();
  for (const m of input.matchAll(token)) offsets.add(m.index);
  const quotes = attributeQuotesAt(input, offsets);
  markupQuotes.set(input, quotes);
  if (markupQuotes.size > MARKUP_QUOTES_MAX)
    markupQuotes.delete(markupQuotes.keys().next().value as string);
  return quotes;
}

// `printed`, when given, is filled with where each value starts and ends in
// the result (html-block-cache.ts).
export function interpolateMarkup(
  input: string,
  variables: Record<string, string> = {},
  printed?: [number, number][],
): string {
  if (!input.includes("{{")) return input;
  const TOKEN = /\{\{\s*([\w.]+)\s*\}\}/g;
  const quotes = tokenQuotes(input, TOKEN);
  let grown = 0;
  return input.replace(TOKEN, (match, key: string, offset: number) => {
    if (!Object.prototype.hasOwnProperty.call(variables, key)) return match;
    const quote = quotes.get(offset) ?? null;
    // Not a string when a caller passes a number: replace() prints it as one.
    const raw = String(variables[key]!);
    const value = quote === null ? raw : attributeValue(raw, quote);
    printed?.push([offset + grown, offset + grown + value.length]);
    grown += value.length - match.length;
    return value;
  });
}

// Render text content: interpolate variables, then escape. Order matters —
// interpolate first so injected values are also escaped (no HTML injection via
// variable values).
export function renderText(input: string, variables: Record<string, string> = {}): string {
  return escapeHtml(interpolate(input, variables));
}

// One CSS property VALUE, safe to place inside a double-quoted style="…"
// attribute. Author-controlled values (a run's colour / font / highlight) used
// to be emitted raw, so `red" onmouseover="…` broke out of the attribute and
// added an event handler to the sent email — past sanitizeDesignHtml, which
// only cleans html blocks (found 2026-10-13). Drops the characters that can
// end the attribute or open markup (" < >), add another declaration or rule
// (; { }), or hide either behind a CSS escape (\). No real colour, size or
// font stack needs them (font stacks quote with ').
export function cssValue(value: string | number): string {
  return String(value)
    .replace(/["<>;{}\\]/g, "")
    .trim();
}

// Turn a style object into an inline style attribute value. Skips
// null/undefined so callers can pass conditional properties. Every value goes
// through cssValue.
export function inlineStyle(styles: Record<string, string | number | undefined | null>): string {
  return Object.entries(styles)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}:${cssValue(v as string | number)}`)
    .filter((decl) => !decl.endsWith(":"))
    .join(";");
}

// Inline run shape (kept structural here to avoid importing the schema into
// low-level util). Mirrors InlineRun from schema.ts.
export type RenderInlineRun = {
  text: string;
  marks?: {
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: boolean;
    link?: string;
    color?: string;
    background?: string;
    fontFamily?: string;
    fontSize?: number;
  };
  // The whole run sits inside an {% if %} (styled-tags.ts): nothing of it is
  // left, link included, when the condition doesn't hold.
  gate?: { open: string; close: string };
};

// Render an array of inline runs to email-safe HTML. Each run's text is
// variable-interpolated then escaped (no injection); marks become nested
// inline tags / inline styles. A linked run wraps in <a>; visual marks add a
// <span style>. Plain runs emit just escaped text. `linkColor` styles links
// when the run doesn't set its own color.
// How a renderer resolves data in a text (fill.ts): legacy swaps flat
// {{name}} strings; template language v2 runs a RenderSession.
export type Fill = {
  // Tags resolved, nothing escaped: URLs, markdown source, plain text.
  text(source: string): string;
  // A plain-text field shown in HTML: resolved, then escaped.
  html(source: string): string;
  // HTML the author wrote (an HTML block): data escaped, the markup kept.
  markup(source: string): string;
  // The same, and where each printed value sits (html-block-cache.ts). Absent
  // on a fill that marks what it prints.
  markupPrinted?(source: string): FilledMarkup;
  // Template language v2 (logic-blocks.ts). A Loop block's renders, one per
  // item of the list (`each`), the item in scope under `as`; a Condition's
  // branch: the index of the first condition that holds (an absent one is
  // Otherwise, always true), -1 for none. Legacy has neither: every branch
  // and every child render once, as written.
  loop?: <T>(spec: LoopSpec, render: () => T) => T[];
  pick?: (conditions: readonly (string | undefined)[]) => number;
  // Template language v2: what a logic block's children rendered, counted as
  // they render (RenderSession.blockOutput), so a Loop of static blocks is
  // work and the page is bounded while it is built. `add` throws past the
  // limit; `total` is the count so far.
  output?: {
    add(part: OutputPart, chars: number): void;
    total(part: OutputPart): number;
  };
  // In-app previews only (annotate.ts): this fill's html and markup carry
  // marks, and a Condition or Loop block's HTML goes inside the marks of its
  // frame. Absent on every fill a send uses.
  marks?: true;
  markLogic?: (mark: LogicMark) => { open: string; close: string };
  // Template language v2, a check whose output nobody reads (the pre-send
  // recipient check, renderTemplateForSend `checkOnly: "logic"`): an HTML
  // block's tags still run, so missing data and template errors are found as
  // on a send, but its markup is not sanitized or turned into text. That was
  // 92 % of a check's time (2026-12-21, a 5 KB HTML block: 1.7 ms a member
  // for two passes), all of it on output that is thrown away.
  checkOnly?: boolean;
};

// The part of the message a renderer builds (logic-blocks.ts OutputMeter).
export type OutputPart = "html" | "text";

// A Loop block's list (schema.ts LoopBlock).
export type LoopSpec = { each: string; as: string; max?: number };

// Each method is the call the renderers made before v2, so a legacy template
// renders as it did; one exception: a value inside an attribute of an HTML
// block is escaped for it (interpolateMarkup, A5).
export function legacyFill(vars: Record<string, string> = {}): Fill {
  return {
    text: (s) => interpolate(s, vars),
    html: (s) => renderText(s, vars),
    markup: (s) => interpolateMarkup(s, vars),
    markupPrinted: (s) => {
      const printed: [number, number][] = [];
      return { html: interpolateMarkup(s, vars, printed), printed };
    },
  };
}

export function renderInlineRuns(
  runs: RenderInlineRun[],
  variables: Record<string, string> | Fill = {},
  linkColor?: string,
  // Class for a link in the THEME's link colour (dark mode, dark-mode.ts); a
  // link with its own colour never gets it.
  linkClass?: string,
  // Dark mode only: a run with its own background (a highlight) sits on its
  // own surface, so without a colour of its own it keeps this one (the theme's
  // light-mode text colour) instead of inheriting the dark palette's light
  // text, and a link with its own background gets no dark-link class
  // (verifier on #1056: a white highlight went near-white on white).
  onBackgroundColor?: string,
): string {
  const fill = isFill(variables) ? variables : legacyFill(variables);
  return runs
    .map((run) => {
      // Soft line breaks (Shift+Enter) live as "\n" in run text → <br />.
      let html = fill.html(run.text).replace(/\n/g, "<br />");
      // No text, no link or bold around it. A preview keeps its marks alone.
      if (run.gate && isEmptyFill(html, fill)) return html;
      const m = run.marks ?? {};
      if (m.bold) html = `<strong>${html}</strong>`;
      if (m.italic) html = `<em>${html}</em>`;
      if (m.underline) html = `<u>${html}</u>`;
      if (m.strike) html = `<s>${html}</s>`;
      // A transparent (non-painting) background isn't a surface of its own.
      const ownSurface = Boolean(m.background) && !isNullBackground(m.background ?? "");
      const spanStyle = inlineStyle({
        color: m.color ?? (ownSurface ? onBackgroundColor : undefined),
        "background-color": m.background,
        "font-family": m.fontFamily,
        "font-size": m.fontSize ? `${m.fontSize}px` : undefined,
      });
      if (m.link) {
        const href = escapeHtml(safeUrl(fill.text(m.link)));
        const aStyle = inlineStyle({
          color: m.color ?? linkColor,
          "background-color": m.background,
          "font-family": m.fontFamily,
          "font-size": m.fontSize ? `${m.fontSize}px` : undefined,
          // Mail clients underline a link; `underline: false` turns it off.
          "text-decoration": m.underline === false ? "none" : undefined,
        });
        const cls = linkClass && !m.color && !ownSurface ? ` class="${linkClass}"` : "";
        html = `<a href="${href}" target="_blank"${cls}${
          aStyle ? ` style="${aStyle}"` : ""
        }>${html}</a>`;
      } else if (spanStyle) {
        html = `<span style="${spanStyle}">${html}</span>`;
      }
      return html;
    })
    .join("");
}

function isFill(v: Record<string, string> | Fill): v is Fill {
  return typeof (v as Fill).text === "function" && typeof (v as Fill).html === "function";
}

// Concatenate run text into a plain string (for the `text` fallback field and
// variable scanning).
export function runsToPlain(runs: RenderInlineRun[]): string {
  return runs.map((r) => r.text).join("");
}

// ---------------------------------------------------------------------------
// CSS → Tailwind utility normalizer.
//
// Lets the editor accept raw CSS (pasted declarations or a `customCss`/`style`
// string) and convert the parts it recognizes into Tailwind utilities "on the
// fly", so authored content converges on the canonical className layer. This is
// best-effort: declarations we can't map cleanly are returned in `leftover` as
// a CSS string the caller keeps in `customCss` (passthrough inline fallback),
// so nothing is silently dropped or changed.
//
// Intentionally conservative — only maps declarations with an exact,
// unambiguous utility (px values on the spacing scale, common alignments/
// weights, width/display). Everything else passes through untouched.
// ---------------------------------------------------------------------------

// Reverse of the compiler's px spacing scale (px value → utility numeric key).
const PX_TO_SPACING: Record<string, string> = {
  "0": "0",
  "1px": "px",
  "2px": "0.5",
  "4px": "1",
  "6px": "1.5",
  "8px": "2",
  "10px": "2.5",
  "12px": "3",
  "14px": "3.5",
  "16px": "4",
  "20px": "5",
  "24px": "6",
  "28px": "7",
  "32px": "8",
  "36px": "9",
  "40px": "10",
  "44px": "11",
  "48px": "12",
  "56px": "14",
  "64px": "16",
};

function normUnit(v: string): string {
  const t = v.trim();
  if (t === "0" || t === "0px") return "0";
  return t;
}

export type CssToUtilitiesResult = {
  // Space-separated Tailwind utilities for the declarations we recognized.
  utilities: string;
  // Remaining CSS declarations we couldn't map (keep as customCss). May be "".
  leftover: string;
};

export function cssToUtilities(css: string): CssToUtilitiesResult {
  const utils: string[] = [];
  const leftover: string[] = [];
  if (!css || !css.trim()) return { utilities: "", leftover: "" };

  for (const decl of css.split(";")) {
    const idx = decl.indexOf(":");
    if (idx === -1) {
      if (decl.trim()) leftover.push(decl.trim());
      continue;
    }
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const value = decl.slice(idx + 1).trim();
    const mapped = mapDeclaration(prop, value);
    if (mapped) utils.push(mapped);
    else leftover.push(`${prop}: ${value}`);
  }
  return {
    utilities: utils.join(" "),
    leftover: leftover.length ? leftover.join("; ") : "",
  };
}

function spacingUtil(prefix: string, value: string): string | null {
  const key = PX_TO_SPACING[normUnit(value)];
  if (key != null) return `${prefix}-${key}`;
  // Arbitrary value so it still round-trips through the compiler.
  if (/^-?[\d.]/.test(value)) return `${prefix}-[${value.replace(/\s+/g, "_")}]`;
  return null;
}

function mapDeclaration(prop: string, value: string): string | null {
  switch (prop) {
    case "padding":
      return spacingUtil("p", value);
    case "padding-top":
      return spacingUtil("pt", value);
    case "padding-right":
      return spacingUtil("pr", value);
    case "padding-bottom":
      return spacingUtil("pb", value);
    case "padding-left":
      return spacingUtil("pl", value);
    case "margin":
      return value === "0 auto" ? "mx-auto" : spacingUtil("m", value);
    case "margin-top":
      return spacingUtil("mt", value);
    case "margin-bottom":
      return spacingUtil("mb", value);
    case "margin-left":
      return spacingUtil("ml", value);
    case "margin-right":
      return spacingUtil("mr", value);
    case "text-align":
      return value === "left" || value === "center" || value === "right" ? `text-${value}` : null;
    case "font-weight": {
      const map: Record<string, string> = {
        "400": "font-normal",
        "500": "font-medium",
        "600": "font-semibold",
        "700": "font-bold",
        normal: "font-normal",
        bold: "font-bold",
      };
      return map[value] ?? null;
    }
    case "font-style":
      return value === "italic" ? "italic" : null;
    case "text-decoration":
      return value.includes("underline") ? "underline" : null;
    case "text-transform":
      return value === "uppercase" || value === "lowercase" || value === "capitalize"
        ? value
        : null;
    case "border-radius": {
      const key = PX_TO_SPACING[normUnit(value)];
      // Map common radii to named utilities; otherwise arbitrary.
      const named: Record<string, string> = {
        "0": "rounded-none",
        "2px": "rounded-sm",
        "4px": "rounded",
        "6px": "rounded-md",
        "8px": "rounded-lg",
        "12px": "rounded-xl",
        "16px": "rounded-2xl",
      };
      if (named[normUnit(value)]) return named[normUnit(value)];
      void key;
      return `rounded-[${value.replace(/\s+/g, "_")}]`;
    }
    case "width":
      return value === "100%" ? "w-full" : spacingUtil("w", value);
    case "max-width":
      return value === "100%" ? "max-w-full" : null;
    case "display": {
      const map: Record<string, string> = {
        block: "block",
        "inline-block": "inline-block",
        inline: "inline",
        none: "hidden",
      };
      return map[value] ?? null;
    }
    default:
      return null;
  }
}
