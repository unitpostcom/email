import type sanitizeHtmlLib from "sanitize-html";

import { decodeCharacterReferences } from "./entities";
import {
  DANGEROUS_CSS_DECL,
  DANGEROUS_STYLE,
  firstOpenTag,
  mapTagsAndText,
  replaceStyleBlocks,
  scanOpenTags,
  stripDelimited,
  stripDelimitedAsciiCi,
} from "./linear-scans";
import { contrastRatio, seeThrough } from "./color";
import { sanitizeNested } from "./nesting";
import { encodeTagQuotes, mayHoldTags, withoutTags } from "./tag-attributes";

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
// file:, blob:. The app schemes (text, calendar, chat and call links) open an
// app and run nothing in the page; without them `<a href="sms:…">` lost its
// link and a Designed button to `webcal://` became `#` (link-safety audit A3,
// 2026-12-15). Click tracking leaves every non-http(s) link as written.
export const EMAIL_ALLOWED_SCHEMES = [
  "http",
  "https",
  "mailto",
  "tel",
  "cid",
  "sms",
  "webcal",
  "whatsapp",
  "facetime",
  "facetime-audio",
  "zoommtg",
  "zoomus",
  "msteams",
  "skype",
  "geo",
  "maps",
  "itms-apps",
  "ftp",
];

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
// `tagStyles` (a template being saved): where to keep the `style` values that
// hold template tags. sanitize-html reads a style with postcss, which can't
// read `color: {{ accent }}`, and dropped the whole attribute without a word.
// Such a value is put aside for a placeholder declaration, after the same
// script-CSS test as any other, and goes back as one escaped value.
function baseOptions(
  report: SanitizeReport,
  tagStyles?: { nonce: string; values: string[] },
): sanitizeHtmlLib.IOptions {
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
    // HTML is case-insensitive and the allow-lists are lower case: parse
    // names lower case, as a browser does. With both false (MVP default),
    // `<A HREF>` and `<TABLE><TD><IMG>` from legacy senders were discarded
    // with their links and content, and `HREF="javascript:…"` slipped past the
    // scheme filter, which matches attribute names as written (link-safety
    // audit A1/A2, 2026-12-15).
    parser: { lowerCaseTags: true, lowerCaseAttributeNames: true },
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
          if (tagStyles && lower === "style" && mayHoldTags(value)) {
            // `expre{% if x %}{% endif %}ssion(` is `expression(` once sent.
            if (DANGEROUS_STYLE.test(withoutTags(value))) {
              report.styles.add(value);
              continue;
            }
            cleaned[name] = `${TAG_STYLE_PROP}${tagStyles.nonce}:q${tagStyles.values.length}`;
            tagStyles.values.push(value);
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
// The target counts whole: Google's address has a `;` in it (`wght@400;700`), and
// what was left of it broke the rule after it. Bounded, so unclosed ones stay cheap.
const CSS_IMPORT_RE =
  /@import\b(?:url\([^()]{0,2048}\)|"[^"\n]{0,2048}"|'[^'\n]{0,2048}'|[^;{])*;?/gi;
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
  // 1–3, repeated until nothing changes: removing one piece can join two
  // others into a new one (`</sty</stylele>` → `</style>`, `@imp/**/ort`),
  // so a single pass is not enough (verifier on #2075). Each pass only
  // shortens the text, so this ends; the cap is a guard.
  let out = css;
  for (let pass = 0; pass < 16; pass++) {
    const before = out;
    // 1) Strip comments (could conceal `</style` or expression()).
    out = stripCssComments(out);
    // 2) Drop @import at-rules wholesale.
    out = out.replace(CSS_IMPORT_RE, "");
    // 3) Neutralize any premature </style> close.
    out = out.replace(CSS_STYLE_CLOSE_RE, "");
    if (out === before) break;
    if (pass === 15) out = "";
  }
  // 4) Walk declarations and drop the dangerous ones. We split on both `;` and
  //    `}`/`{` boundaries so a single bad declaration inside a rule block is
  //    removed without nuking the surrounding (safe) rules. We re-join with the
  //    original separators by tracking them.
  out = stripDangerousCssDeclarations(out);
  // No `<` survives as markup: CSS needs it only inside a string (`content:
  // "<"`), where the escape `\3c ` reads the same, and a client that flattens
  // a <style> can't turn what's left into a tag (verifier on #2075).
  out = out.replace(/</g, "\\3c ");
  // A CSS escape can spell what the checks above look for (`@\69 mport`,
  // `\65 xpression(`, `\62 ehavior:`). The text is kept as written (escaped
  // class names such as `.md\:flex` must stay escaped), but when the decoded
  // text holds something they would drop, the whole stylesheet goes: fail
  // closed (verifier on #2075).
  const unescaped = decodeCssEscapes(out);
  if (unescaped !== out) {
    const recheck = stripDangerousCssDeclarations(stripCssComments(unescaped)).replace(
      CSS_IMPORT_RE,
      "",
    );
    if (recheck !== stripCssComments(unescaped)) return { css: "", changed: true };
  }
  const changed = out !== original;
  return { css: out.trim(), changed };
}

/**
 * CSS escapes (`\69 `, `\000069`, `\:`) read as the characters they stand
 * for, the way a CSS engine reads them: line breaks normalized first (CRLF,
 * CR and FF are one newline, CSS Syntax §3.3), so a hex escape eats the one
 * whitespace after it however the break was written, and a backslash before
 * a newline (a string's line continuation) reads as nothing (verifier on
 * #2075: `@\69\r\nmport`).
 */
function decodeCssEscapes(css: string): string {
  return css
    .replace(/\r\n|\r|\f/g, "\n")
    .replace(
      /\\([0-9a-fA-F]{1,6})[ \t\n]?|\\\n|\\([^\n0-9a-fA-F])/g,
      (_m, hex: string | undefined, ch: string | undefined) => {
        if (hex === undefined) return ch ?? ""; // `\` + newline: nothing
        const cp = parseInt(hex, 16);
        return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)
          ? String.fromCodePoint(cp)
          : "\ufffd";
      },
    );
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
export function newNonce(): string {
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

// The same for a `style` value that holds template tags (baseOptions'
// `tagStyles`), as a declaration sanitize-html's CSS parser accepts.
const TAG_STYLE_PROP = "unitposttagstyle";
const TAG_STYLE_RE = /unitposttagstyle([0-9a-z]{7}x[0-9a-z]{7}x[0-9a-z]{7}):q(\d+)/g;

function reinjectTagStyles(html: string, values: readonly string[], nonce: string): string {
  if (values.length === 0) return html;
  return html.replace(TAG_STYLE_RE, (p, n: string, i: string) =>
    n === nonce ? escapeAttribute(values[Number(i)] ?? "") : p,
  );
}

const escapeAttribute = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Put the sanitized <style> blocks back into sanitize-html's output, but only
// where a placeholder sits in text. sanitize-html escapes `<` and `>` in text
// and attribute values, so in its output a raw `<` always opens a tag and the
// next raw `>` closes it: splitting on /<[^>]*>/ separates tags from text
// reliably. A placeholder found inside a tag (an attribute value: the input
// had a <style> block inside an attribute) is dropped, never expanded. Each
// block is used at most once.
function reinjectStyleBlocks(
  html: string,
  blocks: string[],
  nonce: string,
  used = new Set<number>(),
): string {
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
  blocks: string[] = [],
): { html: string; blocks: string[] } {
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
// Outlook conditional blocks (link-safety audit A6, 2026-12-15).
//
// `<!--[if mso]>…<![endif]-->` is a comment to every client but Outlook for
// Windows, which renders what is inside: the VML "bulletproof" button, the
// ghost table that holds a fluid layout at 600px, Outlook-only CSS. sanitize-
// html drops every comment, so an imported button lost its Outlook version
// while its HTML twin (often `mso-hide:all`) stayed hidden there: Outlook
// showed no button at all. A block is now kept when everything in it passes
// the same checks as the rest of the email: allowed tags (plus the VML /
// Office ones), no event handlers, safe URLs, clean CSS. Anything else drops
// the whole block, as before. Tags are read one by one and never balanced: a
// ghost table opens in one block and closes in another.
//
// Safety: browsers see a comment, which ends at the first `-->` (or `--!>`);
// the block is found by that same end, and one holding `<!` or `--!>` is
// dropped, so nothing inside can end the comment early and become markup.
// Re-injection is the <style> blocks' (text positions only, per-call nonce),
// and a kept block whose placeholder does not come back as text (the parser
// read its start inside a tag, another comment or a raw-text element) makes
// the whole email sanitize as before, keeping none: the rest of the email is
// never parsed differently because a block was kept.
// ---------------------------------------------------------------------------

const MSO_EXTRA_TAGS = [
  "v:roundrect",
  "v:rect",
  "v:oval",
  "v:line",
  "v:shape",
  "v:shapetype",
  "v:fill",
  "v:stroke",
  "v:textbox",
  "v:shadow",
  "v:image",
  "v:imagedata",
  "v:path",
  "v:group",
  "w:anchorlock",
  "o:officedocumentsettings",
  "o:allowpng",
  "o:pixelsperinch",
  "o:lock",
  "xml",
  "noscript",
  "style",
];
const MSO_TAG_SET = new Set<string>([...ALLOWED_TAG_SET, ...MSO_EXTRA_TAGS]);
// `if mso`, `if gte mso 9`, `if (gte mso 9)|(IE)`, `if mso | IE`, `if !mso`.
const MSO_CONDITION_RE = /^if[ \t]+[A-Za-z0-9 \t|&()!]{1,60}$/;
const MSO_TAG_NAME_RE = /^[A-Za-z][\w:.-]{0,63}/;
const MSO_ATTR_NAME_RE = /^[A-Za-z_:][\w:.-]{0,63}$/;
const MSO_ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const MSO_URL_ATTRS = new Set(["href", "src", "background", "cite", "longdesc", "action"]);
const MSO_IMAGE_ATTRS = new Set(["src", "background"]);
const MSO_TAG_MAX = 4096;

/**
 * Each `<!--[if …]>…<![endif]-->` comment, ended where a browser ends it (the
 * first `-->`), replaced by `fn(condition, inner)`. Other comments, the
 * down-level-revealed `<!--[if !mso]><!-->` included, are left as written.
 */
function replaceMsoBlocks(
  html: string,
  fn: (cond: string, inner: string, whole: string) => string,
): string {
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const start = html.indexOf("<!--[", from);
    if (start === -1) break;
    const end = html.indexOf("-->", start + 4);
    if (end === -1) break;
    from = start + 5;
    const body = html.slice(start + 5, end); // after "<!--["
    const close = body.indexOf("]>");
    const endif = body.length - "<![endif]".length;
    if (close === -1 || endif < close + 2 || body.slice(endif).toLowerCase() !== "<![endif]") {
      continue;
    }
    out +=
      html.slice(copied, start) +
      fn(body.slice(0, close), body.slice(close + 2, endif), html.slice(start, end + 3));
    copied = from = end + 3;
  }
  return out + html.slice(copied);
}

/** A URL attribute's value as written when it is safe, else "#". */
function msoUrl(raw: string, image: boolean): string {
  // Everything before the first `/`, `?` or `#` is where a scheme can sit.
  // A character reference or control character there can hide one from our
  // decoder in forms Outlook still reads (`javascript&#00000058;`,
  // `javascript&#58`, `javascript&colon;`, `java&#115;cript:`), so the URL
  // is refused rather than decoded: fail closed. A real link has neither
  // there (an `&` in a query string comes after the `?`).
  const lead = raw.trimStart();
  const cut = lead.search(/[/?#]/);
  const head = cut === -1 ? lead : lead.slice(0, cut);
  // oxlint-disable-next-line no-control-regex -- C0 controls hide a scheme the way browsers read it
  if (/[&\u0000-\u001f]/.test(head) || /\s/.test(head.trim())) return "#";
  const decoded = decodeCharacterReferences(raw);
  const safe = image ? safeImageUrl(decoded) : safeUrl(decoded);
  return safe === "#" && decoded.trim() !== "#" ? "#" : raw;
}

const msoAttrValue = (v: string) =>
  v.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One tag (between `<` and `>`), cleaned, or null when it is not allowed. */
function sanitizeMsoTag(
  raw: string,
  report: SanitizeReport,
): { tag: string; style: boolean } | null {
  if (raw.startsWith("/")) {
    const name = raw.slice(1).trim();
    const m = MSO_TAG_NAME_RE.exec(name);
    if (!m || m[0] !== name || !MSO_TAG_SET.has(name.toLowerCase())) {
      report.tags.add(name.toLowerCase());
      return null;
    }
    return { tag: `</${name}>`, style: false };
  }
  const m = MSO_TAG_NAME_RE.exec(raw);
  if (!m) return null;
  const name = m[0];
  const lower = name.toLowerCase();
  if (!MSO_TAG_SET.has(lower)) {
    report.tags.add(lower);
    return null;
  }
  let rest = raw.slice(name.length);
  if (rest && !/^[\s/]/.test(rest)) return null;
  const selfClose = /\/\s*$/.test(rest);
  // `<style />` is not void in HTML or Outlook: it opens a stylesheet whose
  // CSS would skip sanitizeStyleCss and the balance check. Drop the block.
  if (selfClose && lower === "style") {
    report.tags.add(lower);
    return null;
  }
  if (selfClose) rest = rest.replace(/\/\s*$/, "");
  let attrs = "";
  MSO_ATTR_RE.lastIndex = 0;
  let a: RegExpExecArray | null;
  while ((a = MSO_ATTR_RE.exec(rest))) {
    const attr = a[1]!;
    const attrLower = attr.toLowerCase();
    const value = a[2] ?? a[3] ?? a[4];
    if (!MSO_ATTR_NAME_RE.test(attr) || attrLower.startsWith("on")) {
      report.attributes.add(attr);
      continue;
    }
    if (value === undefined) {
      attrs += ` ${attr}`;
      continue;
    }
    let clean = value;
    if (MSO_URL_ATTRS.has(attrLower) || attrLower.endsWith(":href")) {
      clean = msoUrl(value, MSO_IMAGE_ATTRS.has(attrLower));
      if (clean !== value) report.urls.add(value.trim());
    } else if (attrLower === "style") {
      const decoded = decodeCharacterReferences(value);
      // A reference our decoder left undecoded (`&#00000101;`), a CSS
      // escape (`\65`) or a comment (`behavior/**/:`) can spell a dangerous
      // property for Outlook: drop the style. Outlook's own inline styles
      // use none of them.
      if (/[&\\]|\/\*/.test(decoded)) {
        report.styles.add(value);
        continue;
      }
      if (DANGEROUS_STYLE.test(decoded)) {
        report.styles.add(value);
        clean = stripDangerousStyle(decoded);
      }
    }
    attrs += ` ${attr}="${msoAttrValue(clean)}"`;
  }
  return { tag: `<${name}${attrs}${selfClose ? " /" : ""}>`, style: lower === "style" };
}

/** What an Outlook block holds, cleaned, or null to drop the whole block. */
function sanitizeMsoInner(inner: string, report: SanitizeReport): string | null {
  if (inner.includes("<!") || inner.includes("--!>")) return null;
  let out = "";
  let i = 0;
  while (i < inner.length) {
    const lt = inner.indexOf("<", i);
    if (lt === -1) {
      out += inner.slice(i);
      break;
    }
    out += inner.slice(i, lt);
    // The tag's end: the first `>` outside a quoted attribute value.
    let gt = -1;
    let quote = "";
    for (let k = lt + 1; k < inner.length && k - lt <= MSO_TAG_MAX; k++) {
      const c = inner[k]!;
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") {
        gt = k;
        break;
      } else if (c === "<") break;
    }
    if (gt === -1) return null;
    const tag = sanitizeMsoTag(inner.slice(lt + 1, gt), report);
    if (!tag) return null;
    out += tag.tag;
    i = gt + 1;
    if (tag.style && !tag.tag.endsWith("/>")) {
      const closeRe = /<\/style\s*>/gi;
      closeRe.lastIndex = i;
      const c = closeRe.exec(inner);
      if (!c) return null;
      const css = inner.slice(i, c.index);
      const cleaned = sanitizeStyleCss(css);
      // Outlook CSS never needs a `<`; one left after cleaning could open
      // markup inside the kept block. Drop the block (fail closed).
      if (cleaned.css.includes("<")) {
        report.styles.add(css);
        return null;
      }
      if (cleaned.changed) report.styles.add(css);
      out += `${cleaned.css}</style>`;
      i = c.index + c[0].length;
    }
  }
  return out;
}

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "wbr",
]);

/**
 * True when the kept blocks, read in order, close every tag they open. A ghost
 * table opens in one block and closes in a later one, so balance is checked
 * across all of them: one left open would hold the rest of the email inside
 * it in Outlook (an `html` block is a fragment of a Design email).
 */
function msoBlocksBalanced(blocks: readonly string[]): boolean {
  const open: string[] = [];
  for (const block of blocks) {
    const markup = replaceStyleBlocks(block, () => "");
    for (const m of markup.matchAll(/<(\/?)([A-Za-z][\w:.-]*)[^>]*>/g)) {
      const name = m[2]!.toLowerCase();
      if (m[1]) {
        if (open.pop() !== name) return false;
      } else if (!m[0].endsWith("/>") && !VOID_TAGS.has(name)) open.push(name);
    }
  }
  return open.length === 0;
}

/** Clean Outlook blocks out for placeholders (into `blocks`); the rest as written. */
function extractMsoBlocks(
  html: string,
  report: SanitizeReport,
  nonce: string,
  blocks: string[],
): string {
  if (!html.includes("<!--[")) return html;
  return replaceMsoBlocks(html, (cond, inner, whole) => {
    const clean = MSO_CONDITION_RE.test(cond) ? sanitizeMsoInner(inner, report) : null;
    // Not kept: left as written, for sanitize-html to drop with the other
    // comments exactly as before.
    if (clean === null || /--!?>|<!--/.test(clean)) return whole;
    blocks.push(`<!--[${cond}]>${clean}<![endif]-->`);
    return stylePlaceholder(nonce, blocks.length - 1);
  });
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

// ---------------------------------------------------------------------------
// What the sender set on <body>: the font, the text color, the page color.
//
// <body> is not an allowed tag, so its style went with it, and an email that
// sets its font once, on <body> (most developer email libraries do), reached
// the reader in the mail app's default serif, black on white (2026-12-23).
//
// `keepBody` (a whole raw email: API, batch, SMTP) puts the tag back around the
// result with the attributes below, cleaned like any other element's, after the
// leading <style> blocks, which a parser puts in the implied <head>. An html
// block sits inside our own <body>, so there the inherited part of the style (font,
// color, line height) moves to a <div> around the block instead; the page color
// goes to the theme (html-import.ts).
// ---------------------------------------------------------------------------

const BODY_ATTRS = ["class", "id", "dir", "lang", "bgcolor", "text", "style"] as const;
const INHERITED_CSS =
  /^(?:font(?:-family|-size|-weight|-style)?|color|line-height|letter-spacing|word-spacing|text-align|direction)\s*:/i;
// What a raw email's own <body> keeps. Not `visibility`, `display`, a height or
// anything else that could take the footer we add inside it out of sight.
const BODY_CSS =
  /^(?:(?:background|margin|padding)(?:-[a-z-]+)?|(?:min-)?width|-(?:webkit|moz|ms)-text-size-adjust|text-size-adjust|-webkit-font-smoothing|-moz-osx-font-smoothing|word-break|word-wrap|overflow-wrap)\s*:/i;
/** The class of the <div> that carries a body's inherited style (html-import.ts skips it). */
export const BODY_STYLE_CLASS = "ee-body-style";
/** Text at less contrast than this on what it sits on isn't used (bodyTextOn). */
const MIN_BODY_TEXT_CONTRAST = 3;

/** The <body> tag's kept attributes, cleaned and escaped, `dir` and `lang` of <html> included. */
function bodyAttributes(input: string): Map<string, string> {
  const kept = new Map<string, string>();
  if (!/<(?:body|html)\b/i.test(input)) return kept;
  const markup = stripDelimitedAsciiCi(stripDelimited(input, "<!--", "-->"), "<style", "</style>");
  const read = (name: "body" | "html", wanted: readonly string[]) => {
    const at = firstOpenTag(markup, name);
    if (!at) return;
    const source = markup.slice(at[0] + 1 + name.length, at[1] - 1).replace(/\/$/, "");
    const clean = sanitizeNested(`<div${source}></div>`, baseOptions(emptyReport()));
    const tag = clean.slice(0, clean.indexOf(">")).replace(/^<div/, "");
    ATTR_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = ATTR_RE.exec(tag))) {
      const attr = m[1]!.toLowerCase();
      const value = (m[2] ?? "").trim();
      if (value && wanted.includes(attr) && !kept.has(attr)) kept.set(attr, value);
    }
  };
  read("body", BODY_ATTRS);
  read("html", ["dir", "lang"]);
  return kept;
}

/** A style's declarations: split at each `;` outside quotes and brackets. */
function cssDeclarations(style: string): string[] {
  const out: string[] = [];
  let quote = "";
  let depth = 0;
  let from = 0;
  for (let i = 0; i < style.length; i++) {
    const c = style[i]!;
    if (quote) quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth += 1;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === ";" && depth === 0) {
      out.push(style.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(style.slice(from).trim());
  return out.filter(Boolean);
}

/** Where a cleaned email's leading <style> blocks and head-only Outlook comments end. */
function headEnd(html: string): number {
  let at = 0;
  for (;;) {
    const start = at + /^\s*/.exec(html.slice(at, at + 4096))![0].length;
    const close = html.startsWith("<style>", start)
      ? "</style>"
      : html.startsWith("<!--[if", start)
        ? "<![endif]-->"
        : null;
    const end = close ? html.indexOf(close, start) : -1;
    if (!close || end < 0) return at;
    // `<!--[if mso]><table …><![endif]-->` opens the body's own layout.
    if (close !== "</style>" && /<(?:table|tr|td|div|center|v:)/i.test(html.slice(start, end)))
      return at;
    at = end + close.length;
  }
}

function withBody(input: string, html: string, keepBody: boolean): string {
  const attrs = bodyAttributes(input);
  const style = cssDeclarations(decodeCharacterReferences(attrs.get("style") ?? "")).filter(
    (d) => INHERITED_CSS.test(d) || (keepBody && BODY_CSS.test(d)),
  );
  if (!keepBody)
    for (const name of ["style", "class", "id", "bgcolor", "text", "lang"]) attrs.delete(name);
  if (style.length > 0) attrs.set("style", escapeAttribute(style.join(";")));
  else attrs.delete("style");
  if (!keepBody && attrs.size > 0) attrs.set("class", BODY_STYLE_CLASS);
  if (attrs.size === 0) return html;
  const tag = keepBody ? "body" : "div";
  const list = [...attrs].map(([name, value]) => ` ${name}="${value}"`).join("");
  const at = headEnd(html);
  return `${html.slice(0, at)}<${tag}${list}>${html.slice(at)}</${tag}>`;
}

// An open <div> tag, its quoted values read whole.
const DIV_TAG = /<div\b(?:"[^"]*"|[^"<>])*>/g;

/** The body's text color taken off its <div> where it doesn't read on `surface` (bodyTextOn). */
function fitBodyText(html: string, surface: string | null): string {
  return html.replace(DIV_TAG, (tag) => {
    if (!tag.includes(`class="${BODY_STYLE_CLASS}"`)) return tag;
    return tag.replace(/ style="([^"]*)"/, (attr, value: string) => {
      const style = cssDeclarations(decodeCharacterReferences(value));
      const kept = style.filter((d) => {
        const color = /^color\s*:\s*(.*?)\s*(?:!important)?$/i.exec(d)?.[1];
        if (color === undefined) return true;
        const ratio = seeThrough(color) ? null : contrastRatio(color, surface);
        return ratio !== null && ratio >= MIN_BODY_TEXT_CONTRAST;
      });
      if (kept.length === style.length) return attr;
      return kept.length > 0 ? ` style="${escapeAttribute(kept.join(";"))}"` : "";
    });
  });
}

export type SanitizeOptions = {
  /**
   * For showing or sending an Html block: the solid color it sits on, or null
   * when that can't be told (html-surface.ts). The text color its sender set on
   * <body> is left out where it doesn't read there, and the theme's is used.
   * Without this option it stays, as in what is stored.
   */
  bodyTextOn?: () => string | null;
  /**
   * A whole raw-HTML email (API, batch, SMTP sends): keep its <body> tag with
   * the style the sender set there. Without it, the inherited part of that style
   * moves to a <div> around the content. See above.
   */
  keepBody?: boolean;
  /**
   * Keep the sender's `color-scheme` / `supported-color-schemes` meta tags.
   * Only for a whole raw-HTML email (API, batch, SMTP sends); never for an
   * `html` block inside a Design email. See above.
   */
  keepColorScheme?: boolean;
  /**
   * The input is a template being saved: keep its `{{ }}` and `{% %}` tags
   * whole inside attribute values and `style` (tag-attributes.ts). Off for
   * HTML that is about to be sent: its tags are already filled.
   */
  templateTags?: boolean;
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
      const inner = sanitizeEmailHtml(rest, { ...options, keepColorScheme: false });
      const html = metas + inner.html;
      return { html, report: inner.report, changed: inner.changed || html !== input };
    }
  }
  const tags = options.templateTags && mayHoldTags(input ?? "");
  const result = tags
    ? sanitizeBody(encodeTagQuotes(input), true, true)
    : sanitizeBody(input, true);
  const whole = withBody(input ?? "", result.html, options.keepBody === true);
  const html =
    options.bodyTextOn && whole.includes(BODY_STYLE_CLASS)
      ? fitBodyText(whole, options.bodyTextOn())
      : whole;
  return { ...result, html, changed: result.changed || html !== input };
}

function sanitizeBody(input: string, keepMso: boolean, templateTags = false): SanitizeResult {
  const report = emptyReport();
  if (!input) return { html: "", report, changed: false };
  // Pull <style> blocks out FIRST (M1): sanitize-html would discard them, but
  // responsive email needs them. We sanitize each block's CSS ourselves and
  // swap in an inert placeholder so sanitize-html only sees the body markup;
  // the cleaned <style> blocks are re-injected after.
  const nonce = newNonce();
  // Outlook conditional blocks first (A6): a <style> inside one is Outlook's
  // only, and stays inside it. They share the placeholder and re-injection.
  const blocks: string[] = [];
  const withoutMso = keepMso ? extractMsoBlocks(input, report, nonce, blocks) : input;
  const msoBlocks = blocks.length;
  const { html: withoutStyles } = extractStyleBlocks(withoutMso, report, nonce, blocks);
  // Pre-scan so we can tell the user WHAT was forbidden (sanitize-html only
  // returns the cleaned string).
  scanForRemovals(withoutStyles, report);
  const tagStyles = templateTags ? { nonce, values: [] as string[] } : undefined;
  let html = sanitizeNested(withoutStyles, baseOptions(report, tagStyles));
  // Re-inject the sanitized <style> blocks where their placeholders landed.
  if (blocks.length > 0) {
    const used = new Set<number>();
    html = reinjectStyleBlocks(html, blocks, nonce, used);
    // A kept Outlook block that did not come back at a text position, or
    // blocks that leave a tag open: as before, keeping none.
    for (let i = 0; i < msoBlocks; i++) {
      if (!used.has(i)) return sanitizeBody(input, false, templateTags);
    }
    if (msoBlocks > 0 && !msoBlocksBalanced(blocks.slice(0, msoBlocks))) {
      return sanitizeBody(input, false, templateTags);
    }
  }
  if (tagStyles) html = reinjectTagStyles(html, tagStyles.values, nonce);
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
  // Outlook conditional blocks may be kept (A6): what the sanitizer reports.
  if (input.includes("<!--[")) {
    const { report: r } = sanitizeEmailHtml(input);
    return r.tags.size > 0 || r.urls.size > 0 || r.attributes.size > 0 || r.styles.size > 0;
  }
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

/** An html block with nothing in it. A non-breaking space is something: people space with it. */
const isEmptyHtmlBlock = (node: unknown): boolean => {
  const block = node as AnyBlock | null;
  return (
    block?.type === "html" && typeof block.html === "string" && !/[^ \t\r\n\f]/.test(block.html)
  );
};

function sanitizeBlockList(
  list: readonly unknown[],
  report: SanitizeReport,
  dropEmptied: boolean,
): unknown[] {
  const clean = list.map((node) => sanitizeBlockTree(node, report, dropEmptied));
  return dropEmptied
    ? clean.filter((node, i) => !isEmptyHtmlBlock(node) || isEmptyHtmlBlock(list[i]))
    : clean;
}

function sanitizeBlockTree(node: unknown, report: SanitizeReport, dropEmptied: boolean): unknown {
  if (Array.isArray(node)) return sanitizeBlockList(node, report, dropEmptied);
  if (!node || typeof node !== "object") return node;
  const block = { ...(node as AnyBlock) };

  if (block.type === "html" && typeof block.html === "string") {
    const result = sanitizeEmailHtml(block.html, { templateTags: true });
    block.html = result.html;
    mergeReport(report, result.report);
  }

  // Recurse into container children/columns.
  if (Array.isArray(block.children)) {
    block.children = sanitizeBlockList(block.children, report, dropEmptied);
  }
  if (Array.isArray(block.columns)) {
    block.columns = sanitizeBlockList(block.columns, report, dropEmptied);
  }
  // A Condition's blocks sit in its branches (a Loop's in `children`, above).
  if (Array.isArray(block.branches)) {
    block.branches = block.branches.map((b) =>
      b && typeof b === "object" && Array.isArray((b as AnyBlock).children)
        ? {
            ...(b as AnyBlock),
            children: sanitizeBlockList((b as AnyBlock).children as unknown[], report, dropEmptied),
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
// `dropEmptied`: a block with nothing left in it goes too. One that was empty
// before stays.
export function sanitizeDesignHtml(
  design: unknown,
  { dropEmptied = false }: { dropEmptied?: boolean } = {},
): DesignSanitizeResult {
  const report = emptyReport();
  if (!design || typeof design !== "object") {
    return { design, report, changed: false };
  }
  const doc = { ...(design as Record<string, unknown>) };
  if (Array.isArray(doc.blocks)) {
    doc.blocks = sanitizeBlockList(doc.blocks, report, dropEmptied);
  }
  const changed =
    report.tags.size > 0 ||
    report.attributes.size > 0 ||
    report.urls.size > 0 ||
    report.styles.size > 0;
  return { design: doc, report, changed };
}

/**
 * What to tell whoever wrote this HTML about a stylesheet it loads from
 * somewhere else (`<link rel="stylesheet">`, `@import`): sanitizing removes
 * it, and with it a Google Font's usual embed code. Null when it loads none.
 */
export function removedStylesheetsNote(html: string | null | undefined): string | null {
  if (!html || !/<link\b|@import\b/i.test(html)) return null;
  // A comment's text isn't loaded; what stands between two conditional ones is.
  const shown = stripDelimited(html, "<!--", "-->");
  const sources: string[] = [];
  const styles = replaceStyleBlocks(shown, (css) => {
    for (const [, url] of stripCssComments(css).matchAll(
      /@import\b\s*(?:url\(\s*)?["']?([^"')\s;]{0,2048})/gi,
    ))
      sources.push(url!);
    return "";
  });
  for (const [start, end] of scanOpenTags(styles, "link")) {
    const tag = styles.slice(start, end);
    if (!/\srel\s*=\s*["']?[^"'>]*\bstylesheet\b/i.test(tag)) continue;
    sources.push(/\shref\s*=\s*["']?([^"'\s>]{0,2048})/i.exec(tag)?.[1] ?? "");
  }
  if (sources.length === 0) return null;
  const hosts = new Set(
    sources.flatMap((url) => /^(?:https?:)?\/\/([\w.-]{1,253})/i.exec(url)?.[1] ?? []),
  );
  const from = hosts.size > 0 ? ` (${[...hosts].slice(0, 3).join(", ")})` : "";
  return `A stylesheet loaded with \`<link>\` or \`@import\`${from} was removed, so its fonts and styles aren't in the email. To load a web font, put its \`@font-face\` rule in a \`<style>\` block, and an email-safe font after it in each \`font-family\`.`;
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
