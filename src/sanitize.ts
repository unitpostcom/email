import sanitizeHtmlLib from "sanitize-html";

import {
  DANGEROUS_CSS_DECL,
  DANGEROUS_STYLE,
  mapTagsAndText,
  replaceStyleBlocks,
  scanOpenTags,
  stripDelimited,
} from "./linear-scans";

// ---------------------------------------------------------------------------
// Email HTML safety — forbidden actions + unsafe URL schemes.
//
// The visual editor's `html` block (and any HTML reaching the renderer) is an
// opaque escape hatch. We do NOT let raw, unsanitized markup reach the inbox or
// our own dashboard preview: that's both a deliverability problem (Gmail/Outlook
// strip <script>/JS and spam-flag broken markup) and a stored-XSS surface in the
// canvas/preview.
//
// Policy (see docs/architecture/SECURITY.md §3): allow-list email-safe tags +
// attributes, allow-list URL schemes, and strip everything else. We SANITIZE
// (strip) rather than reject so saving/sending is never blocked; the editor
// surfaces a warning about what was removed. See sanitize-html (the de-facto
// server-side standard) — we configure it for email rather than hand-rolling a
// regex sanitizer (regex sanitizers are trivially bypassable).
// ---------------------------------------------------------------------------

// Tags an email client will actually honor. Structural + text + table + media.
// Notably ABSENT (stripped): script, iframe, object, embed, form, input,
// button, select, textarea, link, meta, base, noscript, template, svg, math,
// audio, video, frame, frameset, applet — i.e. anything scriptable, interactive,
// or external-resource-loading beyond images.
//
// `<style>` is HANDLED SEPARATELY (it is NOT in this list and NOT passed to
// sanitize-html, which can only strip-or-keep its raw text and can't safely
// parse @media/@font-face). We extract <style> blocks first, sanitize the CSS
// (strip expression()/javascript:/behavior:/@import/binding/script-y url()),
// and re-inject them — so responsive marketing CSS (@media queries) survives
// while the XSS vectors inside a stylesheet are neutralized. See M1.
export const EMAIL_ALLOWED_TAGS = [
  "a",
  "abbr",
  "address",
  "area",
  "b",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "font",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "map",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
  "wbr",
] as const;

// URL schemes we permit in href/src-style attributes. `cid:` is for inline
// attachments; relative + anchor URLs are allowed by sanitize-html implicitly.
// Notably ABSENT: javascript:, vbscript:, data: (except images — see below),
// file:, blob:.
export const EMAIL_ALLOWED_SCHEMES = ["http", "https", "mailto", "tel", "cid"];

// Attributes are allowed broadly (presentational HTML email leans on inline
// style + width/height/align/bgcolor/etc.), EXCEPT event handlers. We strip any
// attribute starting with `on` (onclick, onerror, onload, …) and neutralize
// `style` declarations containing `expression(`, `javascript:`, or
// `url(javascript:`. The `*: ["*"]` allow-all is filtered down by the
// `on*`/dangerous-style passes below via sanitize-html transforms.
const STAR_ALLOWED_ATTRS = ["*"];

// sanitize-html expt"" config. We allow a wide attribute surface (presentational
// email) but block scriptable schemes + the data: scheme everywhere except <img>
// (where data: URIs are a legitimate inline-image technique).
function baseOptions(report: SanitizeReport): sanitizeHtmlLib.IOptions {
  return {
    allowedTags: [...EMAIL_ALLOWED_TAGS],
    allowedAttributes: { "*": STAR_ALLOWED_ATTRS },
    allowedSchemes: EMAIL_ALLOWED_SCHEMES,
    allowedSchemesByTag: {
      // Inline images may use data: URIs (and the normal web schemes).
      img: [...EMAIL_ALLOWED_SCHEMES, "data"],
    },
    allowedSchemesAppliedToAttributes: ["href", "src", "cite", "longdesc"],
    // Drop disallowed tags AND their contents for the dangerous, content-bearing
    // ones (script/style/etc.); for everything else, sanitize-html keeps inner
    // text by default. `nonTextTags` lists tags whose contents are also removed.
    // `title` too: a whole email's <head><title> is document metadata, and
    // keeping its text put the title into the body as stray copy (2026-10-23).
    nonTextTags: [
      "script",
      "style",
      "title",
      "textarea",
      "option",
      "noscript",
      "template",
      "iframe",
      "object",
      "embed",
    ],
    disallowedTagsMode: "discard",
    // Allow common presentational protocols-relative URLs and keep relative URLs.
    allowProtocolRelative: true,
    parser: { lowerCaseTags: false, lowerCaseAttributeNames: false },
    // Per-element transform: strip event handlers + neutralize dangerous inline
    // CSS, and record what we removed so the editor can warn.
    transformTags: {
      "*": (tagName, attribs) => {
        const cleaned: Record<string, string> = {};
        for (const [name, value] of Object.entries(attribs)) {
          const lower = name.toLowerCase();
          // Event handlers (onclick, onerror, onload, onmouseover, …).
          if (lower.startsWith("on")) {
            report.attributes.add(name);
            continue;
          }
          // `style` with script-y CSS (IE expression(), behavior:, javascript:).
          if (lower === "style" && DANGEROUS_STYLE.test(value)) {
            report.styles.add(value);
            // Strip only the offending declarations, keep the rest.
            const safe = stripDangerousStyle(value);
            if (safe) cleaned[name] = safe;
            continue;
          }
          cleaned[name] = value;
        }
        return { tagName, attribs: cleaned };
      },
    },
    exclusiveFilter: () => false,
  };
}

function stripDangerousStyle(style: string): string {
  return style
    .split(";")
    .filter((decl) => decl.trim() && !DANGEROUS_STYLE.test(decl))
    .join(";")
    .trim();
}

// ---------------------------------------------------------------------------
// <style> block CSS sanitization (M1).
//
// Email clients honor a <style> block for responsive design (@media queries),
// web fonts (@font-face), and pseudo-classes/hover — none of which can be
// expressed as inline style. Previously we stripped <style> entirely, which
// broke responsive marketing email. We now KEEP the block but sanitize the CSS:
// remove the handful of constructs that turn a stylesheet into a script/exfil
// vector, while leaving ordinary (incl. @media/@font-face) rules intact.
//
// We do NOT delegate this to sanitize-html: it treats <style> as opaque text
// (strip-or-keep, gated behind allowVulnerableTags) and cannot parse block CSS.
// A targeted CSS pass is both safer (we own the rules) and preserves @media.
// ---------------------------------------------------------------------------

// Dangerous CSS constructs inside a <style> block. Broader than DANGEROUS_STYLE
// (inline-attr) because a stylesheet can also pull remote/script resources via
// @import and IE/Mozilla behavior bindings:
//   • expression( … )            — legacy IE dynamic CSS (script execution)
//   • behavior: / -ms-behavior   — IE HTC binding (script)
//   • -moz-binding               — Firefox XBL binding (script)
//   • @import                     — pulls a remote stylesheet (exfil/inject)
//   • javascript: / vbscript:     — script URL schemes anywhere in the rule
//   • url( javascript:|vbscript:|data:text/html ) — script-y url() targets
// (DANGEROUS_CSS_DECL, in linear-scans.ts with DANGEROUS_STYLE.)
// `@import` is matched separately so we can drop the whole at-rule (including a
// url()/string target) rather than a single declaration.
const CSS_IMPORT_RE = /@import\b[^;{]*;?/gi;
// `</style` (in any casing/spacing) inside the CSS would prematurely close the
// block and let following text escape as markup — neutralize it.
const CSS_STYLE_CLOSE_RE = /<\s*\/\s*style/gi;
// CSS comments can hide payloads from a naive scan; strip them before checking.
// A scan, not /\/\*[\s\S]*?\*\//g: that regex rescanned to the end of the CSS
// from every unclosed "/*" (linear-scans.ts).
const stripCssComments = (css: string) => stripDelimited(css, "/*", "*/");

// Sanitize the CSS text of a single <style> block. Returns the cleaned CSS and
// whether anything was removed (so the caller can report it). Keeps @media,
// @font-face, @supports, keyframes, etc.; drops only the dangerous bits.
function sanitizeStyleCss(css: string): { css: string; changed: boolean } {
  const original = css;
  // 1) Strip comments (could conceal `</style` or expression()).
  let out = stripCssComments(css);
  // 2) Drop @import at-rules wholesale.
  out = out.replace(CSS_IMPORT_RE, "");
  // 3) Neutralize any premature </style> close.
  out = out.replace(CSS_STYLE_CLOSE_RE, "");
  // 4) Walk declarations and drop the dangerous ones. We split on both `;` and
  //    `}`/`{` boundaries so a single bad declaration inside a rule block is
  //    removed without nuking the surrounding (safe) rules. We re-join with the
  //    original separators by tracking them.
  out = stripDangerousCssDeclarations(out);
  const changed = out !== original;
  return { css: out.trim(), changed };
}

// Remove individual dangerous declarations while preserving CSS structure
// (selectors, braces, @media wrappers). We tokenize on `{`, `}`, and `;` and
// drop only the *declaration* tokens that match DANGEROUS_CSS_DECL, keeping
// selectors and block delimiters so the stylesheet stays well-formed.
function stripDangerousCssDeclarations(css: string): string {
  let result = "";
  let token = "";
  const flush = (sep: string) => {
    // A declaration token is the text since the last separator. Drop it when it
    // carries a dangerous construct; otherwise keep it verbatim.
    if (DANGEROUS_CSS_DECL.test(token)) {
      token = "";
      // Swallow a trailing `;` of a dropped declaration; keep block braces.
      if (sep === ";") return;
    }
    result += token + sep;
    token = "";
  };
  for (const ch of css) {
    if (ch === ";" || ch === "{" || ch === "}") {
      flush(ch);
    } else {
      token += ch;
    }
  }
  if (token) {
    if (!DANGEROUS_CSS_DECL.test(token)) result += token;
  }
  return result;
}

// A whole <style ...>…</style> block (case-insensitive, multiline) is what
//   /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi
// matches: the content group excludes the closing tag, and it is non-greedy so
// adjacent blocks don't merge. `replaceStyleBlocks` (linear-scans.ts) reads the
// same blocks in linear time; the regex rescanned to the end of the input from
// every unclosed "<style" (200 KB of them took 6.6 s).
// A placeholder we swap <style> blocks out for BEFORE sanitize-html runs (so it
// never sees / strips them), then swap back AFTER. sanitize-html strips HTML
// comments, so we use a bare alphanumeric text sentinel (no markup chars, so it
// passes through untouched as a text node).
//
// Security (V140): the placeholder must not be forgeable and must only come
// back at a TEXT position. A fixed sentinel let an author write it into an
// attribute (`<img alt="unitpoststyle...">`) next to a <style> block whose CSS
// was `" onerror="alert(1)" x="`; re-injection then closed the attribute and
// produced a live handler. So each call mints a fresh random nonce (an author
// can't type a value they can't know), and re-injection skips anything inside
// a tag (see reinjectStyleBlocks).
function newStyleNonce(): string {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } })
    .crypto;
  const words = new Uint32Array(3);
  if (c?.getRandomValues) c.getRandomValues(words);
  else for (let i = 0; i < words.length; i++) words[i] = Math.floor(Math.random() * 2 ** 32);
  // Fixed width (7 base-36 digits hold 2^32), so the placeholder pattern can't
  // run one placeholder into the next one (adjacent <style> blocks).
  return Array.from(words, (w) => w.toString(36).padStart(7, "0")).join("x");
}
const stylePlaceholder = (nonce: string, i: number) => `unitpoststyle${nonce}q${i}qend`;
// A literal pattern (no RegExp built from a string): the nonce is captured and
// compared, so a look-alike carrying another nonce is left as typed.
const STYLE_PLACEHOLDER_RE = /unitpoststyle([0-9a-z]{7}x[0-9a-z]{7}x[0-9a-z]{7})q(\d+)qend/g;

// Put the sanitized <style> blocks back into sanitize-html's output, but only
// where a placeholder sits in text. sanitize-html escapes `<` and `>` in text
// and attribute values, so in its output a raw `<` always opens a tag and the
// next raw `>` closes it: splitting on /<[^>]*>/ separates tags from text
// reliably. A placeholder found inside a tag (an attribute value: the input
// had a <style> block inside an attribute) is dropped, never expanded. Each
// block is used at most once.
function reinjectStyleBlocks(html: string, blocks: string[], nonce: string): string {
  const used = new Set<number>();
  // The split is `mapTagsAndText` (linear-scans.ts), not a regex: the regex
  // rescanned to the end of the input from every "<" after the last ">".
  return mapTagsAndText(
    html,
    (tag) => tag.replace(STYLE_PLACEHOLDER_RE, (p, n: string) => (n === nonce ? "" : p)),
    (text) =>
      text.replace(STYLE_PLACEHOLDER_RE, (p, n: string, i: string) => {
        if (n !== nonce) return p;
        const idx = Number(i);
        if (used.has(idx)) return "";
        used.add(idx);
        return blocks[idx] ?? "";
      }),
  );
}

// Pull every <style> block out of the HTML, returning the HTML with each block
// replaced by an inert placeholder plus the sanitized CSS for each. The caller
// re-injects after the main sanitize pass so the surrounding markup is cleaned
// by sanitize-html while the (separately-sanitized) stylesheet survives intact.
function extractStyleBlocks(
  html: string,
  report: SanitizeReport,
  nonce: string,
): { html: string; blocks: string[] } {
  const blocks: string[] = [];
  const replaced = replaceStyleBlocks(html, (css) => {
    const { css: safe, changed } = sanitizeStyleCss(css);
    if (changed) report.styles.add(css);
    const idx = blocks.length;
    // Re-wrap in a clean <style> tag (drop any attributes on the original — a
    // <style> needs none, and dropping them removes another injection surface).
    blocks.push(`<style>${safe}</style>`);
    return stylePlaceholder(nonce, idx);
  });
  return { html: replaced, blocks };
}

export type SanitizeReport = {
  // Disallowed tags that were removed (e.g. "script", "iframe").
  tags: Set<string>;
  // Event-handler / disallowed attributes that were stripped (e.g. "onclick").
  attributes: Set<string>;
  // Unsafe URLs that were neutralized (e.g. "javascript:alert(1)").
  urls: Set<string>;
  // Inline style values that contained script-y CSS.
  styles: Set<string>;
};

export type SanitizeResult = {
  html: string;
  report: SanitizeReport;
  // Convenience: true when anything at all was stripped/neutralized.
  changed: boolean;
};

function emptyReport(): SanitizeReport {
  return {
    tags: new Set(),
    attributes: new Set(),
    urls: new Set(),
    styles: new Set(),
  };
}

// Tag/scheme detection for the report: sanitize-html doesn't tell us WHAT it
// removed, so we do a cheap pre-scan for forbidden tags + unsafe URL schemes.
const TAG_RE = /<\/?\s*([a-zA-Z][\w-]*)/g;
const URL_ATTR_RE =
  /(?:href|src|background|cite|longdesc|action|poster|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const UNSAFE_URL_RE = /^\s*(?:javascript|vbscript|file|blob)\s*:/i;
const DATA_HTML_RE = /^\s*data\s*:\s*text\/html/i;

const ALLOWED_TAG_SET = new Set<string>(EMAIL_ALLOWED_TAGS.map((t) => t.toLowerCase()));

function scanForRemovals(html: string, report: SanitizeReport): void {
  let m: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((m = TAG_RE.exec(html))) {
    const tag = m[1].toLowerCase();
    if (!ALLOWED_TAG_SET.has(tag)) report.tags.add(tag);
  }
  URL_ATTR_RE.lastIndex = 0;
  while ((m = URL_ATTR_RE.exec(html))) {
    const url = m[1] ?? m[2] ?? m[3] ?? "";
    if (UNSAFE_URL_RE.test(url) || DATA_HTML_RE.test(url)) {
      report.urls.add(url.trim());
    }
  }
}

// ---------------------------------------------------------------------------
// The sender's light/dark declaration (0.7.0), for whole raw-HTML emails only.
//
// `<meta>` is not an allowed tag, so until 0.7.0 a raw API/SMTP send lost its
// `<meta name="color-scheme">` and the Gmail apps, which read only that tag
// (they strip the CSS property), recoloured an email its sender had declared
// `light only`. With `keepColorScheme`, the two inert declarations survive:
// `color-scheme` and `supported-color-schemes`, each with a value rebuilt from
// the CSS keywords (`normal`, `light`, `dark`, `only`), so nothing the sender
// wrote is echoed. They come out first in the result, where an HTML parser puts
// them in the implied <head> (as it does with the <style> block after them).
//
// Off by default: an `html` block inside a Design email is sanitized by the
// same function, and there the renderer's own declaration must be the only one.
// ---------------------------------------------------------------------------

const COLOR_SCHEME_META_NAMES = ["color-scheme", "supported-color-schemes"] as const;
// Meta tags are /<meta\b[^>]*>/gi and comments /<!--[\s\S]*?-->/g, read by
// `scanOpenTags` and `stripDelimited` (linear-scans.ts): both regexes rescanned
// to the end of the input from every unclosed opener.

const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/**
 * One attribute's value from a tag's source, lowercased, read the way an HTML
 * parser reads it: attribute by attribute, the first of a repeated name wins,
 * and text inside another attribute's quotes is never an attribute.
 */
function metaAttr(tag: string, name: string): string | null {
  const body = tag.replace(/^<meta\b/i, "").replace(/\/?>$/, "");
  ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTR_RE.exec(body))) {
    if (m[1]!.toLowerCase() === name) return (m[2] ?? m[3] ?? m[4] ?? "").trim().toLowerCase();
  }
  return null;
}

/**
 * A `color-scheme` value in CSS keywords, normalised (lowercase, one space), or
 * null. `normal` alone, or `light` / `dark` (each at most once) with `only` at
 * most once, first or last: what the CSS Color Adjustment grammar allows,
 * without custom idents.
 */
function colorSchemeValue(raw: string): string | null {
  const words = raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 3) return null;
  if (words.length === 1 && words[0] === "normal") return "normal";
  const onlyAt = words.indexOf("only");
  if (onlyAt !== -1 && onlyAt !== 0 && onlyAt !== words.length - 1) return null;
  const schemes = words.filter((w) => w !== "only");
  if (words.length - schemes.length > 1) return null;
  if (schemes.length === 0 || new Set(schemes).size !== schemes.length) return null;
  if (!schemes.every((w) => w === "light" || w === "dark")) return null;
  return words.join(" ");
}

/** True for a `<meta>` whose name is one of the two colour-scheme names. */
function isColorSchemeMeta(tag: string): boolean {
  const name = metaAttr(tag, "name");
  return name !== null && (COLOR_SCHEME_META_NAMES as readonly string[]).includes(name);
}

/** The first valid declaration per name, as the meta tags we re-emit. */
function colorSchemeMetas(input: string): string {
  const found = new Map<string, string>();
  const uncommented = stripDelimited(input, "<!--", "-->");
  for (const [start, end] of scanOpenTags(uncommented, "meta")) {
    const tag = uncommented.slice(start, end);
    const name = metaAttr(tag, "name");
    if (!name || found.has(name) || !isColorSchemeMeta(tag)) continue;
    const value = colorSchemeValue(metaAttr(tag, "content") ?? "");
    if (value) found.set(name, value);
  }
  return COLOR_SCHEME_META_NAMES.filter((n) => found.has(n))
    .map((n) => `<meta name="${n}" content="${found.get(n)}" />\n`)
    .join("");
}

export type SanitizeOptions = {
  /**
   * Keep the sender's `color-scheme` / `supported-color-schemes` meta tags.
   * Only for a whole raw-HTML email (API, batch, SMTP sends); never for an
   * `html` block inside a Design email. See above.
   */
  keepColorScheme?: boolean;
};

// Sanitize a raw HTML fragment for email. Returns the cleaned HTML plus a report
// of what was stripped (so the editor can warn). Idempotent: sanitizing already-
// clean HTML returns it unchanged with an empty report.
export function sanitizeEmailHtml(input: string, options: SanitizeOptions = {}): SanitizeResult {
  if (options.keepColorScheme && input) {
    const metas = colorSchemeMetas(input);
    if (metas) {
      // The declarations (and the line break after each) leave the body, so a
      // result fed back in comes out the same.
      // Each /<meta\b[^>]*>(?:\r?\n)?/gi match, dropped when it is a
      // colour-scheme declaration.
      let rest = "";
      let copied = 0;
      for (const [start, end] of scanOpenTags(input, "meta", true)) {
        if (!isColorSchemeMeta(input.slice(start, end))) continue;
        rest += input.slice(copied, start);
        copied = end;
      }
      rest += input.slice(copied);
      const inner = sanitizeEmailHtml(rest);
      const html = metas + inner.html;
      return { html, report: inner.report, changed: inner.changed || html !== input };
    }
  }
  const report = emptyReport();
  if (!input) return { html: "", report, changed: false };
  // Pull <style> blocks out FIRST (M1): sanitize-html would discard them, but
  // responsive email needs them. We sanitize each block's CSS ourselves and
  // swap in an inert placeholder so sanitize-html only sees the body markup;
  // the cleaned <style> blocks are re-injected after.
  const nonce = newStyleNonce();
  const { html: withoutStyles, blocks } = extractStyleBlocks(input, report, nonce);
  // Pre-scan so we can tell the user WHAT was forbidden (sanitize-html only
  // returns the cleaned string).
  scanForRemovals(withoutStyles, report);
  let html = sanitizeHtmlLib(withoutStyles, baseOptions(report));
  // Re-inject the sanitized <style> blocks where their placeholders landed.
  if (blocks.length > 0) html = reinjectStyleBlocks(html, blocks, nonce);
  const changed =
    html !== input ||
    report.tags.size > 0 ||
    report.attributes.size > 0 ||
    report.urls.size > 0 ||
    report.styles.size > 0;
  return { html, report, changed };
}

// True if a string has any forbidden HTML actions or unsafe URLs. Cheap check
// used to decide whether to surface an editor warning without re-sanitizing.
export function hasForbiddenHtml(input: string): boolean {
  if (!input) return false;
  const report = emptyReport();
  // <style> is no longer forbidden (M1) — we sanitize its CSS rather than
  // reject it. Strip blocks out before the tag scan so a legitimate <style>
  // doesn't read as a removed tag; but DO flag a block whose CSS carries a
  // dangerous construct (it'll be cleaned, which is a change worth surfacing).
  let styleNeedsClean = false;
  const withoutStyles = replaceStyleBlocks(input, (css) => {
    if (sanitizeStyleCss(css).changed) styleNeedsClean = true;
    return "";
  });
  if (styleNeedsClean) return true;
  scanForRemovals(withoutStyles, report);
  if (report.tags.size > 0 || report.urls.size > 0) return true;
  // Event handlers / dangerous inline styles.
  if (/\son[a-z]+\s*=/i.test(withoutStyles)) return true;
  if (DANGEROUS_STYLE.test(withoutStyles)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// safeUrl — scheme guard for structured block URLs (button/link/image href+src).
//
// These don't go through sanitize-html (they're single attribute values on tags
// the renderer emits itself), so we guard the scheme directly. Allowed: the
// email schemes, relative paths, anchors, protocol-relative (//host), and our
// own {{variable}} tokens (so authors can template the URL). Anything else
// (javascript:, vbscript:, data:text/html, …) is neutralized to "#".
// ---------------------------------------------------------------------------

const SAFE_URL_SCHEMES = new Set(EMAIL_ALLOWED_SCHEMES);

// The URL a browser actually reads (WHATWG URL parsing): leading and trailing
// C0 controls and spaces are dropped and every tab / newline inside is
// removed, so "java\tscript:alert(1)" IS javascript:. The scheme check runs on
// that form, and that form is what we return (verifier on #1090: `&#9;` in a
// TSX href decodes to a tab).
function browserUrl(url: string): string {
  // oxlint-disable-next-line no-control-regex -- strips C0 controls the way browsers do around a URL
  return url.replace(/[\t\n\r]/g, "").replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "");
}

export function safeUrl(url: string): string {
  const trimmed = browserUrl(url ?? "");
  if (!trimmed) return trimmed;
  // Template tokens (whole value or leading token) are trusted — resolved later.
  if (/^\{\{\s*[\w.]+\s*\}\}/.test(trimmed)) return trimmed;
  // Relative, root-relative, anchor, query, and protocol-relative URLs are safe.
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("?") ||
    trimmed.startsWith(".")
  ) {
    return trimmed;
  }
  // Has an explicit scheme? Validate it.
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (SAFE_URL_SCHEMES.has(scheme)) return trimmed;
    // data: only allowed for images (handled by the caller passing isImage).
    return "#";
  }
  // No scheme + not obviously relative (e.g. "example.com/x") — leave as-is; the
  // browser/email client treats it as relative, which is harmless.
  return trimmed;
}

// Variant for <img src> where data: image URIs are legitimate.
export function safeImageUrl(url: string): string {
  const trimmed = browserUrl(url ?? "");
  if (/^\s*data\s*:\s*image\//i.test(trimmed)) return trimmed;
  return safeUrl(trimmed);
}

// ---------------------------------------------------------------------------
// Document/fragment sanitization — used at API ingestion + save so the STORED
// design JSON never carries forbidden HTML (defense-in-depth alongside the
// renderer, which also sanitizes html blocks on the way out). Walks the block
// tree, sanitizing every `html` block's `html` field, and returns the cleaned
// design plus an aggregate report of everything stripped.
//
// Loosely typed (operates on `unknown`) so the same pass works for a full
// EmailDocument and a ComponentFragment without importing their schemas.
// ---------------------------------------------------------------------------

type AnyBlock = Record<string, unknown> & { type?: string };

function sanitizeBlockTree(node: unknown, report: SanitizeReport): unknown {
  if (Array.isArray(node)) {
    return node.map((child) => sanitizeBlockTree(child, report));
  }
  if (!node || typeof node !== "object") return node;
  const block = { ...(node as AnyBlock) };

  if (block.type === "html" && typeof block.html === "string") {
    const result = sanitizeEmailHtml(block.html);
    block.html = result.html;
    mergeReport(report, result.report);
  }

  // Recurse into container children/columns.
  if (Array.isArray(block.children)) {
    block.children = block.children.map((c) => sanitizeBlockTree(c, report));
  }
  if (Array.isArray(block.columns)) {
    block.columns = block.columns.map((c) => sanitizeBlockTree(c, report));
  }
  // A Condition's blocks sit in its branches (a Loop's in `children`, above).
  if (Array.isArray(block.branches)) {
    block.branches = block.branches.map((b) =>
      b && typeof b === "object" && Array.isArray((b as AnyBlock).children)
        ? {
            ...(b as AnyBlock),
            children: ((b as AnyBlock).children as unknown[]).map((c) =>
              sanitizeBlockTree(c, report),
            ),
          }
        : b,
    );
  }
  return block;
}

function mergeReport(into: SanitizeReport, from: SanitizeReport): void {
  for (const t of from.tags) into.tags.add(t);
  for (const a of from.attributes) into.attributes.add(a);
  for (const u of from.urls) into.urls.add(u);
  for (const s of from.styles) into.styles.add(s);
}

export type DesignSanitizeResult = {
  // The design with every html block sanitized (same shape as the input).
  design: unknown;
  report: SanitizeReport;
  changed: boolean;
};

// Sanitize all html blocks inside a document or fragment design. Returns a new
// design object (the input is not mutated) plus an aggregate report.
export function sanitizeDesignHtml(design: unknown): DesignSanitizeResult {
  const report = emptyReport();
  if (!design || typeof design !== "object") {
    return { design, report, changed: false };
  }
  const doc = { ...(design as Record<string, unknown>) };
  if (Array.isArray(doc.blocks)) {
    doc.blocks = (doc.blocks as unknown[]).map((b) => sanitizeBlockTree(b, report));
  }
  const changed =
    report.tags.size > 0 ||
    report.attributes.size > 0 ||
    report.urls.size > 0 ||
    report.styles.size > 0;
  return { design: doc, report, changed };
}

// Flatten a report into a short, human-readable summary for warnings/toasts.
export function summarizeReport(report: SanitizeReport): string | null {
  const parts: string[] = [];
  if (report.tags.size) parts.push(`removed ${[...report.tags].map((t) => `<${t}>`).join(", ")}`);
  if (report.attributes.size) parts.push(`stripped ${[...report.attributes].join(", ")}`);
  if (report.urls.size) parts.push(`blocked unsafe link(s)`);
  if (report.styles.size) parts.push(`cleaned unsafe inline CSS`);
  return parts.length ? parts.join("; ") : null;
}
