// Shared low-level helpers for the renderer and codec.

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
};

// The part of the message a renderer builds (logic-blocks.ts OutputMeter).
export type OutputPart = "html" | "text";

// A Loop block's list (schema.ts LoopBlock).
export type LoopSpec = { each: string; as: string; max?: number };

// Each method is exactly the call the renderers made before v2, so a legacy
// template renders byte for byte as it did.
export function legacyFill(vars: Record<string, string> = {}): Fill {
  return {
    text: (s) => interpolate(s, vars),
    html: (s) => renderText(s, vars),
    markup: (s) => interpolate(s, vars),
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
