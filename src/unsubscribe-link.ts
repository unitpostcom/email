// The unsubscribe-link rule for marketing email (ADR-0269; owner 2026-12-22:
// never two footers). A marketing email carries ONE way out:
//
//   its own link  when it has a link to {{unsubscribe_url}} that a reader can
//                 see, in any block: a button, a linked word, an image,
//                 Markdown, or a plain `<a href>` in HTML;
//   our footer    for everyone else, and for a recipient whose copy of the
//                 email doesn't show that link (an If they don't match, words
//                 that came out blank).
//
// A template's `unitpostFooter` setting (the API's `unitpost_footer`):
//
//   auto   (default) the rule above.
//   always kept so old calls and saved templates still work; it means `auto`.
//   own    the sender vouches for their own link: any real `<a href>` to
//          {{unsubscribe_url}} counts, even one that looks hidden to us. Only
//          a link that certainly isn't there to click doesn't: nothing in it,
//          or a plain `display:none` (`certainlyUnseen`; owner 2026-12-23).
//          Saves and sends without a link that counts are refused.
//
// The per-recipient decision runs while the body renders. HTML is read for
// what hides a link (`hidden`, display:none inline or from the email's own
// `<style>`, no words, words in the colour behind them); what can't be told
// without a browser (link-look.ts) counts as seen.
//
// One decision (addsUnitpostFooter), used by the renderer (per recipient),
// the raw-HTML marketing send, the test send, the editor's footer zone, the
// API's `unsubscribe_link_found` and the campaign summary. Every scan here is
// linear (F-33): no regex with nested or adjacent quantifiers runs over a
// whole body, and the HTML scan walks it once.

import { stripAnnotations } from "./annotate";
import type { Block, ColumnChild, EmailDocument, LeafBlock, SectionChild } from "./schema";
import { forEachBlockDeep, isLogicBlock, logicChildren } from "./logic-blocks";
import { scanOpenTags, stripDelimited } from "./linear-scans";
import { decodeCharacterReferences } from "./entities";
import { escapeHtml, type Fill } from "./util";
import {
  backdropWithin,
  blendsIn,
  readSheet,
  styleOf,
  type Backdrop,
  type Element,
  type Sheet,
} from "./link-look";
import { blockBodyEnd, findClose } from "./template-language/lexer";
import { withSelfContainedRuns, type GatedRun } from "./styled-tags";
import {
  linkGoesTo,
  readAsUnsubscribeUrl,
  readsLikeOptOut,
  readsLikeUnsubscribe,
  textWithOurUnsubscribeTag,
} from "./unsubscribe-tags";

/** The template setting: `auto` (ours unless the email shows its own link), `always` (accepted, means `auto`), `own` (never ours; the email links to {{unsubscribe_url}} itself). */
export const UNITPOST_FOOTER_MODES = ["auto", "always", "own"] as const;
export type UnitpostFooterMode = (typeof UNITPOST_FOOTER_MODES)[number];

// `{{unsubscribe_url}}`, `{{ unsubscribe_url }}` (any spacing), and with the
// `raw` filter the v2 upgrade writes into a Code template's HTML
// (`{{unsubscribe_url | raw}}`, upgrade.ts; the renderer reads it as the
// plain token, logic-scans withoutRawFilter). Each `\s*` is followed by a
// literal, so a failed attempt reads one run of spaces once.
const TOKEN_RE = /\{\{\s*unsubscribe_url\s*(?:\|\s*raw\s*)?\}\}/;
const TOKEN_EXACT_RE = /^\{\{\s*unsubscribe_url\s*(?:\|\s*raw\s*)?\}\}$/;
// The plain token only: what an unrendered preview body may still hold. A
// `| raw` left in a rendered body was not filled (a v1 template reads no
// filters), so it is no working link.
const PLAIN_TOKEN_EXACT_RE = /^\{\{\s*unsubscribe_url\s*\}\}$/;
const PLAIN_TOKEN_RE = /\{\{\s*unsubscribe_url\s*\}\}/;
/** Every token in a text, for filling it (prepareRawMarketing): a fresh global regex. */
export function unsubscribeTokenPattern(): RegExp {
  return new RegExp(TOKEN_RE.source, "g");
}

/** Does this text mention the token anywhere (as a link or not)? */
export function mentionsUnsubscribeToken(text: string | undefined | null): boolean {
  if (!text) return false;
  if (TOKEN_RE.test(text)) return true;
  // An href written as entities, percent-encoded or in triple braces.
  return /%7b|&#|&lbrace;/i.test(text) && TOKEN_RE.test(normalizeVariableHrefs(text));
}

/** Is this href exactly the token (any spacing)? */
export function isUnsubscribeToken(href: string | undefined | null): boolean {
  return Boolean(href) && TOKEN_EXACT_RE.test(href!.trim());
}

// ------------------------------------------------------ href clean-up --

// One `{{variable}}`, optionally with the `raw` filter (kept, in one spelling).
const VARIABLE_HREF_RE = /^\{\{\s*([A-Za-z_][\w.]*)\s*(\|\s*raw\s*)?\}\}$/;

/**
 * An href that is one `{{variable}}`, written the way editors and URL fields
 * mangle it, back in its plain form: surrounding whitespace, HTML entities
 * (`&#123;&#123;…&#125;&#125;`), percent-encoding (`%7B%7Bunsubscribe_url%7D%7D`,
 * `%20` spaces) and triple braces (`{{{unsubscribe_url}}}`, Handlebars' raw
 * form). Anything else comes back unchanged: a variable inside a longer URL
 * stays as written. Linear, no backtracking.
 */
export function normalizeVariableHref(href: string): string {
  let v = decodeCharacterReferences(href).trim();
  if (/%7b/i.test(v)) v = v.replace(/%7b/gi, "{").replace(/%7d/gi, "}").replace(/%20/g, " ").trim();
  if (v.startsWith("{{{") && v.endsWith("}}}")) v = v.slice(1, -1);
  const m = VARIABLE_HREF_RE.exec(v);
  if (!m) return href;
  return m[2] ? `{{${m[1]} | raw}}` : `{{${m[1]}}}`;
}

// A campaign's check and its send hand the SAME block source to this for every
// recipient, twice (the HTML part and the text part). The answer depends on
// the source alone, so it is kept: the regex walk is skipped, and the caller
// gets the same string object back each time, which is what makes the
// template parser's cache lookup cheap (a Map keyed by an 8 KB string hashes
// a fresh copy on every lookup; on 2026-12-21's check that lookup and this
// walk were about a third of a member's cost). Bounded by count and by the
// sources' total length, the least recently used out first; a source is
// customer content, kept only as the key of its own answer.
const HREFS_CACHE_ENTRIES = 200;
const HREFS_CACHE_CHARS = 4 * 1024 * 1024;
const hrefsCache = new Map<string, string>();
let hrefsCacheChars = 0;

/** For tests: how much the href clean-up cache holds. */
export function variableHrefsCacheStats(): { entries: number; chars: number } {
  return { entries: hrefsCache.size, chars: hrefsCacheChars };
}

/** Every href attribute in this HTML (any quoting), cleaned up as normalizeVariableHref does. */
export function normalizeVariableHrefs(html: string): string {
  if (!html) return html;
  const hit = hrefsCache.get(html);
  if (hit !== undefined) {
    hrefsCache.delete(html);
    hrefsCache.set(html, hit);
    return hit;
  }
  if (!/href/i.test(html)) return html;
  // A short string is not worth an entry: cleaning it costs less.
  if (html.length < 256) return cleanVariableHrefs(html);
  const cleaned = cleanVariableHrefs(html);
  // Unchanged: hand back the caller's own string, not an equal copy.
  const result = cleaned === html ? html : cleaned;
  if (html.length <= HREFS_CACHE_CHARS / 4) {
    hrefsCache.set(html, result);
    hrefsCacheChars += html.length;
    while (hrefsCache.size > HREFS_CACHE_ENTRIES || hrefsCacheChars > HREFS_CACHE_CHARS) {
      const oldest = hrefsCache.keys().next().value as string;
      hrefsCache.delete(oldest);
      hrefsCacheChars -= oldest.length;
    }
  }
  return result;
}

function cleanVariableHrefs(html: string, read = normalizeVariableHref): string {
  return html.replace(
    /(\shref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi,
    (all, lead: string, dq?: string, sq?: string, bare?: string) => {
      const raw = (dq ?? sq ?? bare) as string;
      const next = read(raw);
      if (next === raw) return all;
      return sq !== undefined ? `${lead}'${next}'` : `${lead}"${next}"`;
    },
  );
}

/** A marketing link's address: normalizeVariableHref, and another tool's unsubscribe tag as ours. */
function marketingHref(href: string, where: "template" | "raw"): string {
  const plain = normalizeVariableHref(href);
  if (plain !== href && PLAIN_TOKEN_EXACT_RE.test(plain)) return plain;
  let v = decodeCharacterReferences(plain).trim();
  // Percent-encoded by an editor or our own cleaner (`%7B%25`), never `%unsubscribe_url%`.
  if (/%(?:7b|5b|7c|3c)/i.test(v))
    v = v.replace(/%(7b|7d|5b|5d|7c|3c|3e|25|20)/gi, (_all, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  return readAsUnsubscribeUrl(v, where) ?? plain;
}

const rawMarketingHref = (href: string) => marketingHref(href, "raw");
const templateMarketingHref = (href: string) => marketingHref(href, "template");

/** Markdown's `[words](address)`, for the tags only: any other address stays as written. */
function marketingMarkdownLinks(markdown: string): string {
  return markdown.replace(/\]\(([^()\n]{1,120})\)/g, (all, href: string) => {
    const ours = readAsUnsubscribeUrl(href.trim(), "template");
    return ours ? `](${ours})` : all;
  });
}

/** A raw marketing send's HTML with every link address as it is read (marketingHref). */
export function normalizeRawMarketingHrefs(html: string): string {
  return html && /href/i.test(html) ? cleanVariableHrefs(html, rawMarketingHref) : html;
}

// Strings that may hold a mangled `{{variable}}` href: worth a walk.
const MANGLED_HINT_RE = /%7b|&#|&lbrace;|\{\{\{/i;
// …or an unsubscribe tag that isn't the plain `{{unsubscribe_url}}`.
const OTHER_TAG_HINT_RE =
  /[uU][nN][sS][uU][bB](?!scribe_url *\}\})|asm_|\/\/\{\{ *unsub|\{\{- *unsub/;
const normalizedDocs = new WeakMap<EmailDocument, EmailDocument>();

/**
 * The document with every link address (`href`, a text run's `link`, an
 * HTML block's `href="…"`) cleaned up as normalizeVariableHref does, so a
 * `{{variable}}` link fills, and counts as the unsubscribe link, however it
 * was typed or imported; and with an `{% if %}` around styled words readable
 * style by style (styled-tags.ts). For reading only, never saved. Returns the
 * same object when nothing changes, and caches per document: a campaign
 * renders one document many times.
 */
export function normalizeDocumentHrefs(doc: EmailDocument): EmailDocument {
  const cached = normalizedDocs.get(doc);
  if (cached) return cached;
  let out = doc;
  const written = JSON.stringify(doc.blocks);
  // Marketing email reads another tool's unsubscribe tag as ours; anywhere
  // else ours would be a dead link, so it stays as written.
  const marketing = doc.category === "marketing" && OTHER_TAG_HINT_RE.test(written);
  const link = marketing ? templateMarketingHref : normalizeVariableHref;
  const links = marketing
    ? (html: string) => cleanVariableHrefs(html, templateMarketingHref)
    : normalizeVariableHrefs;
  if (marketing || MANGLED_HINT_RE.test(written)) {
    const walk = (v: unknown): unknown => {
      if (Array.isArray(v)) {
        let changed = false;
        const next = v.map((x) => {
          const y = walk(x);
          if (y !== x) changed = true;
          return y;
        });
        return changed ? next : v;
      }
      if (!v || typeof v !== "object") return v;
      const o = v as Record<string, unknown>;
      const isHtml = o.type === "html";
      const isMarkdown = marketing && o.type === "markdown";
      let copy: Record<string, unknown> | undefined;
      for (const [k, x] of Object.entries(o)) {
        let y: unknown;
        if (typeof x === "string") {
          y =
            k === "href" || k === "link"
              ? link(x)
              : k === "html" && isHtml
                ? links(x)
                : k === "markdown" && isMarkdown
                  ? marketingMarkdownLinks(x)
                  : x;
        } else y = walk(x);
        if (y !== x) (copy ??= { ...o })[k] = y;
      }
      return copy ?? v;
    };
    const blocks = walk(doc.blocks) as EmailDocument["blocks"];
    if (blocks !== doc.blocks) out = { ...doc, blocks };
  }
  // An {% if %} around styled words: each style reads on its own (styled-tags.ts).
  if (doc.language === "v2" && written.includes("{%")) {
    const blocks = withSelfContainedRuns(out.blocks);
    if (blocks !== out.blocks) out = { ...out, blocks };
  }
  normalizedDocs.set(doc, out);
  if (out !== doc) normalizedDocs.set(out, out);
  return out;
}

/** A resolved unsubscribe URL, or undefined for none / the unfilled token. */
export function resolvedUnsubscribeUrl(
  ...bags: (Record<string, string> | undefined)[]
): string | undefined {
  for (const bag of bags) {
    const v = bag?.unsubscribe_url?.trim();
    if (v && !isUnsubscribeToken(v)) return v;
  }
  return undefined;
}

// ----------------------------------------------------------- HTML scan --
//
// One pass over the HTML finds every link and says whether a reader can see
// it, as far as the markup itself tells: the `hidden` attribute, an inline
// style that hides the link or something around it, a link with no words and
// no picture. With the colour behind the HTML given, the email's own `<style>`
// rules and the colours count too (link-look.ts).

// Elements whose content no client shows as links: their text runs to the
// matching close tag (raw text, templates, the head).
const SKIPPED_CONTENT = new Set([
  "script",
  "style",
  "template",
  "textarea",
  "title",
  "noscript",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "select",
  "head",
]);

/** `lit` (lower case) at `i`, ASCII letters in either case. */
function asciiCiAt(s: string, i: number, lit: string): boolean {
  if (i < 0 || i + lit.length > s.length) return false;
  for (let k = 0; k < lit.length; k++) {
    const want = lit.charCodeAt(k);
    const got = s.charCodeAt(i + k);
    if (got !== want && !(want >= 97 && want <= 122 && got === want - 32)) return false;
  }
  return true;
}

/** Where the next `lit` (lower case, ASCII) starts at or after `from`, any case; -1 for none. */
function indexOfAsciiCi(s: string, lit: string, from: number): number {
  for (let p = s.indexOf("<", from); p >= 0; p = s.indexOf("<", p + 1)) {
    if (asciiCiAt(s, p, lit)) return p;
  }
  return -1;
}

// What the scan asks of every character, by its code: a regex here was most of
// the time a send spent on its own link (2026-12-23, a 24 KB HTML block).
const TAG_NAME = new Uint8Array(128); // A-Z a-z 0-9 : -
for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789:-")
  TAG_NAME[ch.charCodeAt(0)] = 1;
const isLetter = (code: number) => (code | 32) >= 97 && (code | 32) <= 122;
/** `/\s/` for the character at `i`. */
function isSpaceAt(s: string, i: number): boolean {
  const code = s.charCodeAt(i);
  return code < 128 ? code === 32 || (code >= 9 && code <= 13) : /\s/.test(s[i]!);
}
const SLASH = 47;
const EQUALS = 61;
const GREATER = 62;

/**
 * One tag's attributes, read one by one as a browser does (name, optional
 * `=`, a quoted or bare value), from just after its name. Returns the first
 * value of each name (lower-cased) and where the tag ends (just past `>`).
 * A `>` inside a quoted value doesn't end the tag. Linear.
 */
function readTag(s: string, from: number): { attrs: Map<string, string>; end: number } {
  const attrs = new Map<string, string>();
  let i = from;
  const n = s.length;
  for (;;) {
    while (i < n && (s.charCodeAt(i) === SLASH || isSpaceAt(s, i))) i++;
    if (i >= n) return { attrs, end: n };
    if (s.charCodeAt(i) === GREATER) return { attrs, end: i + 1 };
    const nameStart = i;
    for (; i < n; i++) {
      const code = s.charCodeAt(i);
      if (code === EQUALS || code === GREATER || code === SLASH || isSpaceAt(s, i)) break;
    }
    // A stray `=` with no name before it is part of the next name, as in HTML.
    if (i === nameStart) i++;
    const name = s.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < n && isSpaceAt(s, j)) j++;
    let value = "";
    if (s[j] === "=") {
      j++;
      while (j < n && isSpaceAt(s, j)) j++;
      const q = s[j];
      if (q === '"' || q === "'") {
        const close = s.indexOf(q, j + 1);
        value = s.slice(j + 1, close < 0 ? n : close);
        i = close < 0 ? n : close + 1;
      } else {
        let k = j;
        while (k < n && s.charCodeAt(k) !== GREATER && !isSpaceAt(s, k)) k++;
        value = s.slice(j, k);
        i = k;
      }
    }
    if (name && !attrs.has(name)) attrs.set(name, value);
  }
}

/** A link in HTML: where it goes, decoded, and whether a reader can see it. */
export type HtmlAnchor = { href: string; shown: boolean };

// Tags with no content: a hidden one hides nothing after it.
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
// A second one of these ends the first, closing tag or not.
const NEVER_NESTED = new Set(["a", "p"]);
// An inline style worth reading outside a link: the words boxHides looks for.
const MAY_HIDE_BOX = /none|hidden|collapse|opacity|indent|absolute|scale/i;
const NO_CSS: Map<string, string> = new Map();

/** Can't be read: too small, or drawn in no colour or its own background's. */
type TextLook = { tiny: boolean; clear: boolean };
function textLook(css: Map<string, string>, around: TextLook, behind: Backdrop): TextLook {
  // `font: 0/0 a` sets the size too.
  const size = css.get("font-size") ?? /^0(?=\D|$)(?!\.)/.exec(css.get("font") ?? "")?.[0];
  const color = css.get("color");
  const fill = css.get("background-color") ?? css.get("background");
  return {
    tiny: size === undefined ? around.tiny : tinyLength(size, 3),
    clear:
      color === undefined
        ? around.clear || seeThroughColor(css.get("-webkit-text-fill-color"))
        : seeThroughColor(css.get("-webkit-text-fill-color")) ||
          seeThroughColor(color) ||
          color === fill ||
          blendsIn(color, behind),
  };
}

/** An element's words' colour: its own, `<font color>` included, else the one around it. */
function inkOf(
  name: string,
  attrs: Map<string, string>,
  css: Map<string, string>,
  around: string | undefined,
): string | undefined {
  const own =
    css.get("color") ??
    (name === "font" ? attrs.get("color")?.trim().toLowerCase() || undefined : undefined);
  return own === undefined || /^(?:inherit|currentcolor|unset)$/.test(own) ? around : own;
}

/** The styles with that colour written in; `undefined` is one we can't tell. */
function withInk(css: Map<string, string>, ink: string | undefined): Map<string, string> {
  if (css.get("color") === ink) return css;
  const out = new Map(css);
  if (ink === undefined) out.delete("color");
  else out.set("color", ink);
  return out;
}

/** An `<img>` a reader sees: it has a source, and isn't a tracking pixel. */
function imageShows(attrs: Map<string, string>, css: Map<string, string>): boolean {
  const dot = (v: string | undefined) => v !== undefined && Number.parseFloat(v) <= 1;
  if (!attrs.get("src")?.trim()) return false;
  return !dot(attrs.get("width")) && !dot(attrs.get("height")) && !boxHides(css);
}

/** `<style>` rules from elsewhere in the email; `media`: those for some screens too. */
type OtherRules = { from: string; media?: boolean };

/**
 * Every `<a href>` a mail client would show as a link: not inside a comment,
 * an Outlook-only `<!--[if mso]>` block, CDATA, `<script>`, `<style>`,
 * `<template>`, `<textarea>`, `<title>`, `<head>`… (an `[if !mso]` block's
 * content counts: every other client shows it; so does a "downlevel-revealed"
 * `<![if …]>`, a bogus comment to every client but Outlook).
 *
 * `shown` is what the markup says about seeing it. Around the link, what
 * hides a whole box counts, and with `look` a `font-size:0` nothing sets back
 * (emails close the gaps between columns with one). An element left open keeps
 * the rest hidden, which errs toward adding our footer.
 *
 * `look` asks for a closer look at some links: the email's own `<style>`
 * rules, and words in the colour behind them (`behind` is what the HTML is
 * drawn on, null when it can't be told). Styles are worked out only for those
 * links and what is around them, so it costs little more than the scan.
 *
 * The first `href` of a tag counts, as in a browser. One pass: linear in the
 * HTML (promotion audit F5, E-05, E-06, E-12).
 */
export function scanAnchors(
  html: string,
  look?: { at: (href: string) => boolean; behind: Backdrop; rules?: OtherRules },
): HtmlAnchor[] {
  const out: HtmlAnchor[] = [];
  if (!html) return out;
  // With `look`: the elements open around this point. What an element's styles
  // come to is worked out once, for the first judged link inside it: whether
  // it or one around it hides everything, and the colours inside it.
  type Around = { hides: boolean; tiny: boolean; behind: Backdrop; ink?: string };
  type Open = Element & { attrs: Map<string, string>; around?: Around };
  const open: Open[] = [];
  const openCount = new Map<string, number>();
  let sheet: Sheet | null | undefined;
  const fullStyle = (e: Element, depth: number) => {
    if (sheet === undefined)
      sheet = readSheet((look?.rules?.from ?? "") + html, look?.rules?.media);
    const strong = new Set<string>();
    const inline = cssDeclarations(e.attrs.get("style"), strong);
    return styleOf(sheet, e, { inline, strong }, open, depth);
  };
  const inside = (css: Map<string, string>, attrs: Map<string, string>, behind: Backdrop) =>
    attrs.get("background") ? null : backdropWithin(css, behind, attrs.get("bgcolor"));
  const aroundHere = (): Around => {
    let from = open.length;
    while (from > 0 && !open[from - 1]!.around) from--;
    let at =
      from > 0 ? open[from - 1]!.around! : { hides: false, tiny: false, behind: look!.behind };
    for (; from < open.length; from++) {
      const e = open[from]!;
      const css = fullStyle(e, from);
      at = {
        hides: at.hides || boxHides(css, e.name),
        // Not every app hands a size down into a table.
        tiny: textLook(css, { tiny: at.tiny && e.name !== "table", clear: false }, null).tiny,
        behind: inside(css, e.attrs, at.behind),
        ink: inkOf(e.name, e.attrs, css, at.ink),
      };
      e.around = at;
    }
    return at;
  };
  const s = html;
  const n = s.length;
  let i = 0;
  // The element that hides everything until its own close, and how many of
  // the same name are open inside it.
  let hiddenBy = "";
  let hiddenDepth = 0;
  // The link being read, and the text look of each element open inside it.
  let link: HtmlAnchor | null = null;
  let looks: { name: string; look: TextLook; behind: Backdrop }[] = [];
  // The link is one `look` asks about; something around it hides it.
  let judging = false;
  let covered = false;
  const closeLink = () => {
    link = null;
    looks = [];
    judging = false;
  };
  while (i < n) {
    const lt = s.indexOf("<", i);
    if (link && !link.shown && hiddenDepth === 0 && !covered) {
      const look = looks[looks.length - 1]!.look;
      const text = s.slice(i, lt < 0 ? n : lt);
      if (!look.tiny && !look.clear && labelShows(decodeCharacterReferences(text)))
        link.shown = true;
    }
    if (lt < 0) break;
    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (s.startsWith("<![CDATA[", lt)) {
      const end = s.indexOf("]]>", lt + 9);
      i = end < 0 ? n : end + 3;
      continue;
    }
    const c = s[lt + 1];
    const closing = c === "/";
    const from = closing ? lt + 2 : lt + 1;
    let k = from;
    while (k < n && TAG_NAME[s.charCodeAt(k)] === 1) k++;
    const name = s.slice(from, k).toLowerCase();
    if (c === "!" || c === "?" || closing) {
      const end = s.indexOf(">", lt + 2);
      i = end < 0 ? n : end + 1;
      if (!closing) continue;
      if (hiddenDepth > 0 && name === hiddenBy) hiddenDepth--;
      if (openCount.get(name)) {
        for (let was = ""; was !== name;) {
          was = open.pop()!.name;
          openCount.set(was, openCount.get(was)! - 1);
        }
      }
      if (name === "a") closeLink();
      else if (looks.length > 1 && looks[looks.length - 1]!.name === name) looks.pop();
      continue;
    }
    if (k === from || !isLetter(s.charCodeAt(from))) {
      i = lt + 1; // a stray `<`
      continue;
    }
    const tag = readTag(s, k);
    i = tag.end;
    if (SKIPPED_CONTENT.has(name)) {
      const close = indexOfAsciiCi(s, `</${name}`, i);
      i = close < 0 ? n : close;
      continue;
    }
    const href = name === "a" ? tag.attrs.get("href") : undefined;
    const target = href === undefined ? null : decodeCharacterReferences(href).trim();
    if (name === "a") {
      closeLink();
      judging = look !== undefined && target !== null && look.at(target);
    }
    const style = tag.attrs.get("style");
    const css = judging
      ? fullStyle({ name, attrs: tag.attrs }, open.length)
      : style && (link || name === "a" || MAY_HIDE_BOX.test(style))
        ? cssDeclarations(style)
        : NO_CSS;
    if (name === "img") {
      if (link && hiddenDepth === 0 && !covered && imageShows(tag.attrs, css)) link.shown = true;
      continue;
    }
    if (VOID_TAGS.has(name)) continue;
    if (hiddenDepth > 0 && name === hiddenBy)
      hiddenDepth = NEVER_NESTED.has(name) ? 0 : hiddenDepth + 1;
    if (hiddenDepth === 0 && (tag.attrs.has("hidden") || boxHides(css, name))) {
      hiddenBy = name;
      hiddenDepth = 1;
    }
    if (look && NEVER_NESTED.has(name) && open[open.length - 1]?.name === name) {
      open.pop();
      openCount.set(name, openCount.get(name)! - 1);
    }
    if (target !== null) {
      const outer: Around = judging ? aroundHere() : { hides: false, tiny: false, behind: null };
      covered = outer.hides;
      const behind = judging ? inside(css, tag.attrs, outer.behind) : null;
      link = { href: target, shown: false };
      // A link has a colour of its own (blue) unless its style asks for the one around it.
      const inked = css.has("color") ? withInk(css, inkOf(name, tag.attrs, css, outer.ink)) : css;
      looks = [{ name, look: textLook(inked, { tiny: outer.tiny, clear: false }, behind), behind }];
      out.push(link);
    } else if (link) {
      const top = looks[looks.length - 1]!;
      const behind = judging ? inside(css, tag.attrs, top.behind) : null;
      looks.push({
        name,
        look: textLook(withInk(css, inkOf(name, tag.attrs, css, undefined)), top.look, behind),
        behind,
      });
    }
    if (look) {
      open.push({ name, attrs: tag.attrs });
      openCount.set(name, (openCount.get(name) ?? 0) + 1);
    }
  }
  return out;
}

// What can wrap a link's words and draws nothing by itself.
const PLAIN_WRAPPERS = new Set([
  "span",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "font",
  "small",
  "p",
  "div",
]);
// Elements a browser never closes early or moves: what is written in them is
// in them. The table ones only where they belong (TABLE_PARENTS), which the
// scan checks for every table.
const HOLDS_ITS_CONTENT = new Set([
  "a",
  "div",
  "span",
  "table",
  "tbody",
  "thead",
  "tfoot",
  "tr",
  "td",
  "th",
]);
const ROWS = new Set(["table", "tbody", "thead", "tfoot"]);
const TABLE_PARENTS: Record<string, ReadonlySet<string>> = {
  tbody: new Set(["table"]),
  thead: new Set(["table"]),
  tfoot: new Set(["table"]),
  tr: ROWS,
  td: new Set(["tr"]),
  th: new Set(["tr"]),
};

/** Why nobody can click a link: it has no words or picture, or it isn't displayed. */
export type UnseenLink = "empty" | "hidden";

/**
 * Why no reader can see any of the links `at` picks, when there is no doubt
 * about it; null for no such link, or when one of them may be seen. This one
 * refuses a send (`unitpost_footer: "own"`), so it only answers for what the
 * markup says outright (owner 2026-12-23): nothing at all between `<a>` and
 * `</a>`, or a plain `display:none` on the link or a box around it. Everything less plain (a stylesheet that could show it, a class that
 * could draw a picture, tags that don't match, colours, sizes, positions) is
 * null here and a warning elsewhere (unsubscribeLinkUnseen). One pass.
 *
 * `css`: HTML from elsewhere in the email whose `<style>` rules apply here too.
 */
export function certainlyUnseen(
  html: string,
  at: (href: string) => boolean,
  css = "",
): UnseenLink | null {
  const styled = /<style/i.test(html) || /<style/i.test(css);
  // `a::after{content:"Unsubscribe"}` writes words of its own.
  const drawn = styled && (/:(?:before|after)\b/i.test(html) || /:(?:before|after)\b/i.test(css));
  // Template logic can take the style, or the tag, away.
  const logic = html.includes("{%");
  let found: UnseenLink | null = null;
  const open: { name: string; hides: boolean }[] = [];
  // The link being read: hidden, or empty so far.
  let link: { hidden: boolean; empty: boolean } | null = null;
  const draws = (attrs: Map<string, string>) =>
    drawn ||
    (styled && (attrs.has("class") || attrs.has("id"))) ||
    attrs.has("background") ||
    attrs.has("aria-label") ||
    attrs.has("title") ||
    /url\(|gradient|content/i.test(attrs.get("style") ?? "");
  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (link?.empty && labelShows(decodeCharacterReferences(html.slice(i, lt < 0 ? n : lt))))
      link.empty = false;
    if (lt < 0) break;
    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      // Outlook reads some comments: inside the link, one can be its words.
      if (link) link.empty = false;
      const comment = html.startsWith("<!--", lt);
      const end = html.indexOf(comment ? "-->" : ">", lt + (comment ? 4 : 2));
      i = end < 0 ? n : end + (comment ? 3 : 1);
      continue;
    }
    const closing = html[lt + 1] === "/";
    const from = closing ? lt + 2 : lt + 1;
    let k = from;
    while (k < n && TAG_NAME[html.charCodeAt(k)] === 1) k++;
    if (k === from || !isLetter(html.charCodeAt(from))) return null;
    const name = html.slice(from, k).toLowerCase();
    if (closing) {
      const end = html.indexOf(">", k);
      i = end < 0 ? n : end + 1;
      // Tags that don't match: a browser may have put the link elsewhere.
      if (open.pop()?.name !== name) return null;
      if (name === "a" && link) {
        if (!link.hidden && !link.empty) return null;
        found ??= link.hidden ? "hidden" : "empty";
        link = null;
      }
      continue;
    }
    const { attrs, end } = readTag(html, k);
    i = end;
    if (SKIPPED_CONTENT.has(name)) {
      if (link) link.empty = false;
      const close = indexOfAsciiCi(html, `</${name}`, i);
      const after = close < 0 ? -1 : html.indexOf(">", close);
      i = after < 0 ? n : after + 1;
      continue;
    }
    if (VOID_TAGS.has(name)) {
      if (link && name !== "br" && name !== "wbr") link.empty = false;
      continue;
    }
    // A browser moves what a table can't hold out of it.
    const parent = open[open.length - 1]?.name ?? "";
    if (
      TABLE_PARENTS[name] ? !TABLE_PARENTS[name].has(parent) : ROWS.has(parent) || parent === "tr"
    )
      return null;
    if (link && (name === "a" || !PLAIN_WRAPPERS.has(name) || draws(attrs))) link.empty = false;
    const css1 = cssDeclarations(attrs.get("style"));
    const hides =
      HOLDS_ITS_CONTENT.has(name) &&
      !styled &&
      !logic &&
      !attrs.has("class") &&
      !attrs.has("id") &&
      css1.get("display") === "none";
    open.push({ name, hides });
    if (name !== "a") continue;
    if (link) return null; // A link inside a link: a browser splits them.
    const href = attrs.get("href");
    if (href !== undefined && at(decodeCharacterReferences(href).trim()))
      link = { hidden: open.some((e) => e.hides), empty: !draws(attrs) };
  }
  // A link nothing closes takes in what follows.
  return link ? null : found;
}

const WHITE = "#ffffff";

/** The href of every link in the HTML (scanAnchors), seen or not. */
export function anchorHrefs(html: string): string[] {
  return scanAnchors(html).map((a) => a.href);
}

/**
 * Does any real `<a href>` in this HTML (anchorHrefs: outside comments,
 * style blocks and scripts) carry `{{unsubscribe_url}}`, exactly or inside a
 * longer URL, however it was typed? A raw transactional send is refused only
 * for this (verifier #2142, 2026-12-18): the token there would ship as a
 * dead link. A mention in prose or `<code>` is sent as written.
 */
export function hrefMentionsUnsubscribeToken(html: string | undefined | null): boolean {
  if (!html) return false;
  return anchorHrefs(html).some((href) => {
    if (TOKEN_RE.test(href)) return true;
    if (!/%7b/i.test(href)) return false;
    const v = href.replace(/%7b/gi, "{").replace(/%7d/gi, "}").replace(/%20/g, " ");
    return TOKEN_RE.test(v);
  });
}

/**
 * Does this HTML hold a real `<a href>` to the recipient's unsubscribe link
 * (scanAnchors)? With `unsubscribeUrl` (a send), only that exact URL counts:
 * the unfilled token is a dead link there (E-07). Without one (an unrendered
 * preview), the token itself counts, `| raw` only where template logic fills
 * it (`templateLogic`). `shown` asks for one a reader can see, on `behind`
 * (white unless said): what takes our footer off. `own` is what choosing
 * `own` promises: any link counts but one nobody can see for certain
 * (certainlyUnseen; `css`: `<style>` rules from elsewhere in the email).
 */
export function hasUnsubscribeLink(
  html: string,
  unsubscribeUrl?: string,
  opts: {
    templateLogic?: boolean;
    shown?: boolean;
    behind?: Backdrop;
    rules?: OtherRules;
    own?: { css?: () => string };
  } = {},
): boolean {
  if (!html) return false;
  const behind = opts.behind === undefined ? WHITE : opts.behind;
  const url = unsubscribeUrl?.trim();
  const live = url && !isUnsubscribeToken(url) ? url : undefined;
  const at = (href: string) =>
    live ? href === live : isOwnToken(normalizeVariableHref(href), opts.templateLogic === true);
  // A preview's marks around filled values (annotate.ts) aren't part of the link.
  const text = stripAnnotations(html);
  const ours = scanAnchors(text, opts.shown ? { at, behind, rules: opts.rules } : undefined).filter(
    (a) => at(a.href),
  );
  if (opts.shown) return ours.some((a) => a.shown);
  if (ours.length === 0 || !opts.own || ours.some((a) => a.shown)) return ours.length > 0;
  return certainlyUnseen(text, at, opts.own.css?.()) === null;
}

const SHOWN =
  "visibility:visible;opacity:1;position:static;margin:0;width:auto;height:auto;max-width:none;max-height:none;overflow:visible;text-indent:0;transform:none;clip:auto;clip-path:none";
const SHOWS_AS: Record<string, string> = {
  table: "table",
  tbody: "table-row-group",
  tr: "table-row",
  td: "table-cell",
  div: "block",
  p: "block",
  h1: "block",
  h2: "block",
  h3: "block",
};

/**
 * Our footer as it goes under `body`. When the email's own CSS would hide it
 * (`table{display:none!important}`), every part of it says inline, with
 * `!important`, that it shows and how it looks: nothing in a stylesheet beats
 * that. Any other email gets the footer as it is (review of #2244).
 */
export function footerThatShows(footer: string, body: string, unsubscribeUrl?: string): string {
  if (!footer || !/<style/i.test(body)) return footer;
  // The `<tbody>` a browser adds can be hidden too.
  const added: boolean[] = [];
  const whole = footer.replace(
    /<table\b[^>]*>(?=(\s*<tr\b)?)|<\/table>/gi,
    (tag: string, row: string | undefined) => {
      if (tag.startsWith("</")) return added.pop() ? `</tbody>${tag}` : tag;
      added.push(row !== undefined);
      return row === undefined ? tag : `${tag}<tbody>`;
    },
  );
  // It goes inside their <body>, so what they say about that counts too.
  const rules = { from: body, media: true };
  if (
    hasUnsubscribeLink(`<body>${whole}</body>`, unsubscribeUrl, {
      shown: true,
      behind: null,
      rules,
    })
  )
    return footer;
  return whole.replace(
    /<([a-z][a-z0-9]*)\b([^>]*?)(\/?)>/g,
    (_tag, name: string, attrs: string, end: string) => {
      const style = /\sstyle="([^"]*)"/.exec(attrs);
      const own = decodeCharacterReferences(style?.[1] ?? "");
      const css = `${SHOWN};display:${SHOWS_AS[name] ?? "inline"};${own}`
        .split(/;(?![^(]*\))/)
        .map((d) => d.trim())
        .filter(Boolean)
        .map((d) => (/!important$/i.test(d) ? d : `${d}!important`))
        .join(";");
      const rest = style ? attrs.replace(style[0], "") : attrs;
      return `<${name}${rest.trimEnd()} style="${escapeHtml(css)}"${end}>`;
    },
  );
}

/** Every `<a>` in the HTML a client shows as a link, as [href, inner text] (the hints' opt-out check). */
export function visibleAnchors(html: string): { href: string; text: string }[] {
  // Comments go first: `<!--[if mso]>…<![endif]-->` is one comment (its body
  // included), while `<!--[if !mso]><!-->…<!--<![endif]-->` leaves its body,
  // which every other client shows.
  const visible = stripDelimited(html, "<!--", "-->");
  const out: { href: string; text: string }[] = [];
  // Once no `</a` follows, none follows a later anchor either: stop looking
  // (F6-3, unclosed anchors would rescan to the end each time).
  let noMoreClose = false;
  for (const [start, end] of scanOpenTags(visible, "a")) {
    const href = readTag(visible, start + 2).attrs.get("href");
    if (href === undefined) continue;
    const close = noMoreClose ? -1 : indexOfAsciiCi(visible, "</a", end);
    if (close < 0) noMoreClose = true;
    const inner = visible.slice(end, close < 0 ? end : close);
    out.push({
      href: decodeCharacterReferences(href).trim(),
      text: decodeCharacterReferences(stripTagsLinear(inner)).trim(),
    });
  }
  return out;
}

function stripTagsLinear(s: string): string {
  let out = "";
  let i = 0;
  for (;;) {
    const lt = s.indexOf("<", i);
    if (lt < 0) return out + s.slice(i);
    out += s.slice(i, lt);
    const gt = s.indexOf(">", lt);
    if (gt < 0) return out + s.slice(lt);
    i = gt + 1;
  }
}

// Whether a document's text runs through the template language (fill.ts
// usesTemplateLogic, inlined: this module stays free of the template engine).
const usesTemplateLogic = (doc: { language?: "v1" | "v2" | null }): boolean =>
  doc.language === "v2";

/** The plain token, or with `| raw` where template logic fills it. */
function isOwnToken(href: string, templateLogic: boolean): boolean {
  const v = href.trim();
  return PLAIN_TOKEN_EXACT_RE.test(v) || (templateLogic && TOKEN_EXACT_RE.test(v));
}

/**
 * Does this href link to the recipient's unsubscribe URL in this document?
 * The plain `{{unsubscribe_url}}` (any spacing, however it was typed), or
 * `{{unsubscribe_url | raw}}` in a template-logic (v2) document. A v1 document
 * fills no filter; a marketing one has it read as the plain token first
 * (marketingHref).
 */
export function linksToUnsubscribeUrl(
  href: string | undefined | null,
  doc: Pick<EmailDocument, "language">,
): boolean {
  if (!href) return false;
  return isOwnToken(normalizeVariableHref(href), usesTemplateLogic(doc));
}

// ----------------------------------------------- the email's own links --
//
// Our footer steps aside for a link to {{unsubscribe_url}} that a reader sees:
//
//   - a Button or Link block, or a linked run of a Text, Heading or List
//     block, whose words aren't blank once filled for the recipient;
//   - a linked image, a Markdown link, or an `<a href>` in an HTML block
//     (owner 2026-12-22), read in the HTML they render to (scanAnchors).
//
// In both, the block and the sections around it aren't hidden by their
// settings, Custom CSS or classes.

// Characters that draw nothing (zero-width, joiners, soft hyphen, variation
// selectors, Braille blank, Hangul fillers…): a label made only of these and
// spaces is blank (E-01). Ranges of code points, read one character at a time.
const INVISIBLE_RANGES: [number, number][] = [
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180e],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2800, 0x2800],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
];
const invisible = (cp: number) => INVISIBLE_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);

/** Does this label show anything? Spaces, no-break spaces and invisible characters don't. */
export function labelShows(label: string | undefined | null): boolean {
  if (!label) return false;
  for (const ch of label) {
    if (!/\s/.test(ch) && !invisible(ch.codePointAt(0)!)) return true;
  }
  return false;
}

// Utilities that hide a block, under any variant (`sm:hidden` hides it on
// phones: those readers get no link, so it doesn't count).
const HIDING_CLASSES = new Set([
  "hidden",
  "invisible",
  "collapse",
  "sr-only",
  "opacity-0",
  "text-transparent",
  "h-0",
  "max-h-0",
  "w-0",
  "max-w-0",
  "text-[0]",
  "text-[0px]",
  "text-[1px]",
  "text-[2px]",
]);

function classHides(className: string | undefined | null): boolean {
  if (!className) return false;
  for (const raw of className.split(/\s+/)) {
    if (!raw) continue;
    const base = raw.slice(raw.lastIndexOf(":") + 1).replace(/^!/, "");
    if (HIDING_CLASSES.has(base)) return true;
  }
  return false;
}

// A number in a CSS value, or NaN.
const cssNumber = (v: string | undefined): number =>
  v === undefined ? Number.NaN : Number.parseFloat(v);

// A length too small to read: under `max` px (px, pt or unitless), under
// 0.2em, under 20%; zero or less in any unit.
function tinyLength(v: string | undefined, max: number): boolean {
  if (v === undefined) return false;
  const n = Number.parseFloat(v);
  if (Number.isNaN(n)) return false;
  const unit = v.replace(/^[-+\d.]+/, "");
  if (n <= 0) return true;
  if (unit === "" || unit === "px" || unit === "pt") return n < max;
  if (unit === "em" || unit === "rem") return n < 0.2;
  if (unit === "%") return n < 20;
  return false;
}

/** An inline style's declarations, lower-cased, spaces and `!important` out (`strong`: the ones that had it). */
function cssDeclarations(
  css: string | undefined | null,
  strong?: Set<string>,
): Map<string, string> {
  const decls = new Map<string, string>();
  if (!css) return decls;
  for (const d of stripDelimited(css, "/*", "*/").toLowerCase().replace(/\s+/g, "").split(";")) {
    const c = d.indexOf(":");
    if (c <= 0) continue;
    const value = d.slice(c + 1).replace(/!important/g, "");
    decls.set(d.slice(0, c), value);
    if (value.length < d.length - c - 1) strong?.add(d.slice(0, c));
  }
  return decls;
}

const seeThroughColor = (color: string | undefined): boolean =>
  color === "transparent" ||
  // `rgba(0,0,0,0)`, `rgb(0 0 0 / 0)`, `#0000`, `#00000000`.
  /^(?:rgb|hsl)a?\((?:[^,()]*,){3}0(?:\.0*)?%?\)$|\/0(?:\.0*)?%?\)$|^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/.test(
    color ?? "",
  );

/** A distance that puts something off the screen: -500px and beyond (`margin:0 0 0 -9999px`, spaces out). */
function farOff(v: string | undefined): boolean {
  if (!v?.includes("-")) return false;
  for (const [, n, unit] of v.matchAll(/-(\d{1,9}(?:\.\d{1,9})?)(px|pt|r?em|v[wh]|%)?/g)) {
    const far = unit === "em" || unit === "rem" ? 50 : unit && /^(?:v|%)/.test(unit) ? 100 : 500;
    if (Number(n) >= far) return true;
  }
  return false;
}

// A cell is as wide as what is in it, whatever its width says.
const WIDE_AS_CONTENT = new Set(["td", "th", "table"]);

/** Styles that hide an element and everything in it, whatever is inside. */
function boxHides(decls: Map<string, string>, tag = ""): boolean {
  if (decls.size === 0) return false;
  const tiny = (p: string) => tinyLength(decls.get(p), 2);
  const off = (p: string) => farOff(decls.get(p));
  const clips = (p: string) => /^(?:hidden|clip)$/.test(decls.get(p) ?? "");
  const opacity = decls.get("opacity");
  return (
    decls.get("display") === "none" ||
    decls.get("visibility") === "hidden" ||
    decls.get("visibility") === "collapse" ||
    cssNumber(opacity) / (opacity?.endsWith("%") ? 100 : 1) < 0.1 ||
    /opacity\(0?(?:\.0\d*)?%?\)/.test(decls.get("filter") ?? "") ||
    // Nothing a reader can click.
    decls.get("pointer-events") === "none" ||
    ["text-indent", "margin", "margin-left", "margin-top"].some(off) ||
    (/^(?:absolute|fixed|relative)$/.test(decls.get("position") ?? "") &&
      ["left", "top", "right", "bottom"].some(off)) ||
    /scale(?:x|y|3d)?\((?:[\d.]+,){0,2}0(?:\.0*)?[,)]/.test(decls.get("transform") ?? "") ||
    (/translate/.test(decls.get("transform") ?? "") && off("transform")) ||
    /^rect\((?:[01](?:px)?,|(?:[01](?:px)?){4}\))/.test(decls.get("clip") ?? "") ||
    /^inset\((?:50|100)%/.test(decls.get("clip-path") ?? "") ||
    ((clips("overflow") || clips("overflow-y")) && ["height", "max-height"].some(tiny)) ||
    ((clips("overflow") || clips("overflow-x")) &&
      !WIDE_AS_CONTENT.has(tag) &&
      ["width", "max-width"].some(tiny))
  );
}

/** Does a block's Custom CSS hide it? A short list of what hides a block, not a CSS engine. */
function cssHides(css: string | undefined | null): boolean {
  if (!css) return false;
  const decls = cssDeclarations(css);
  const tiny = (p: string) => tinyLength(decls.get(p), 2);
  return (
    boxHides(decls) ||
    decls.get("mso-hide") === "all" ||
    tinyLength(decls.get("font-size"), 3) ||
    /^0(?:[^.\d]|$)/.test(decls.get("font") ?? "x") ||
    seeThroughColor(decls.get("color")) ||
    (decls.get("overflow") === "hidden" && ["width", "max-width"].some(tiny))
  );
}

type Styled = { className?: string | null; customCss?: string | null };
const styleHides = (b: Styled) => classHides(b.className) || cssHides(b.customCss);

/** A Button or Link block that draws its words unreadably (size, or text in the colour behind it). */
function blockLookHides(b: LeafBlock, behind: Backdrop): boolean {
  if (b.type === "button") {
    if (b.fontSize !== undefined && b.fontSize < 3) return true;
    const bg = b.backgroundColor?.trim().toLowerCase();
    if (!bg) return false;
    return bg === b.textColor?.trim().toLowerCase() || blendsIn(b.textColor, bg);
  }
  if (b.type === "link")
    return (
      b.fontSize < 3 || b.color?.trim().toLowerCase() === "transparent" || blendsIn(b.color, behind)
    );
  return false;
}

/** The colour behind a block's content: its own background, else the one around it. */
function backdropOfBlock(
  b: Styled & { backgroundColor?: string; backgroundImage?: unknown },
  around: Backdrop,
): Backdrop {
  // A `bg-…` class compiles to a colour or a gradient we don't read here.
  if (b.backgroundImage || /(?:^|[\s:!])bg-/.test(b.className ?? "")) return null;
  const own = b.backgroundColor
    ? backdropWithin(
        new Map([["background-color", b.backgroundColor.trim().toLowerCase()]]),
        around,
      )
    : around;
  return backdropWithin(cssDeclarations(b.customCss), own);
}

/** The words of each of a leaf's links to {{unsubscribe_url}} (empty when none is ours), unreadable ones too with `anyLook`. */
function ownLinkLabels(
  b: LeafBlock,
  doc: EmailDocument,
  behind: Backdrop,
  anyLook = false,
): string[] {
  type Run = { text: string; marks?: { link?: string; color?: string; fontSize?: number } };
  // A Simple email's lines have one size, whatever the block says.
  const lineSize =
    doc.compositionMode !== "simple" && "fontSize" in b ? (b.fontSize ?? Infinity) : Infinity;
  // The same limits as a Button's and a Link block's (blockLookHides).
  const readable = ({ marks }: Run) =>
    (marks?.fontSize ?? lineSize) >= 3 &&
    marks?.color?.trim().toLowerCase() !== "transparent" &&
    !blendsIn(marks?.color, behind);
  const runs = (content: Run[] = []) =>
    content
      .filter((r) => linksToUnsubscribeUrl(r.marks?.link, doc) && (anyLook || readable(r)))
      .map((r) => r.text);
  switch (b.type) {
    case "button":
    case "link":
      return linksToUnsubscribeUrl(b.href, doc) ? [b.text] : [];
    case "text":
    case "heading":
      return runs(b.content);
    case "list":
      return b.items.flatMap((it) => runs(it.content));
    default:
      return [];
  }
}

/** Blocks whose link is read in the HTML they render to, not in a label of ours. */
const RAW_LINK_BLOCKS = new Set<string>(["html", "markdown", "image"]);

/** Does this leaf hold a link to {{unsubscribe_url}} with something to see, as written? */
function leafShowsOwnLink(b: LeafBlock, doc: EmailDocument, behind: Backdrop): boolean {
  switch (b.type) {
    case "html":
      return htmlLinksToUnsubscribeUrl(b.html, doc, behind);
    case "markdown":
      return markdownLinks(b.markdown).some(
        (l) => labelShows(l.label) && linksToUnsubscribeUrl(l.href, doc),
      );
    case "image":
      return Boolean(b.src?.trim()) && !((b.width ?? 2) <= 1) && linksToUnsubscribeUrl(b.href, doc);
    default:
      return ownLinkLabels(b, doc, behind).some(labelShows);
  }
}

const ownLinkLeafCache = new WeakMap<EmailDocument, Map<LeafBlock, Backdrop>>();

/**
 * The leaves of a document that link to {{unsubscribe_url}} and aren't
 * hidden by their own or an enclosing section's settings, Custom CSS or
 * classes, each with the colour behind it. Every logic branch included. A Simple email draws its lines
 * without any of those, so only its own lines count, unstyled. Cached per
 * document (a campaign renders one document many times).
 */
function ownLinkLeaves(doc: EmailDocument): Map<LeafBlock, Backdrop> {
  const cached = ownLinkLeafCache.get(doc);
  if (cached) return cached;
  const out = new Map<LeafBlock, Backdrop>();
  // A Simple email draws every block as a plain line, without styles.
  const simple = doc.compositionMode === "simple";
  const within = (b: object, around: Backdrop) =>
    simple ? null : backdropOfBlock(b as Parameters<typeof backdropOfBlock>[0], around);
  const walk = (
    blocks: readonly (Block | SectionChild | ColumnChild)[],
    hidden: boolean,
    behind: Backdrop,
  ) => {
    for (const raw of blocks) {
      const b = raw as Block;
      if (isLogicBlock(b)) {
        walk(logicChildren(b), hidden, behind);
        continue;
      }
      if (b.type === "section") {
        walk(b.children, hidden || (!simple && styleHides(b)), within(b, behind));
        continue;
      }
      if (b.type === "row") {
        const rowHidden = hidden || (!simple && styleHides(b));
        const rowBehind = within(b, behind);
        for (const col of b.columns)
          walk(
            col.children,
            rowHidden || (!simple && styleHides(col as Styled)),
            within(col, rowBehind),
          );
        continue;
      }
      const leaf = b as LeafBlock;
      // A button's own colour is judged with its words.
      const on = leaf.type === "button" ? behind : within(leaf, behind);
      if (!simple && (hidden || styleHides(leaf as Styled) || blockLookHides(leaf, on))) continue;
      if (
        RAW_LINK_BLOCKS.has(leaf.type)
          ? leafLinksToUnsubscribeUrl(leaf, doc)
          : ownLinkLabels(leaf, doc, on).length
      )
        out.set(leaf, on);
    }
  };
  walk(doc.blocks, false, simple ? null : doc.theme.bodyColor);
  ownLinkLeafCache.set(doc, out);
  return out;
}

/**
 * Per recipient: while a renderer draws a document, it hands `visit` each
 * leaf it rendered, with that recipient's fill and the HTML it came out as;
 * `shown` turns true once one of the email's own unsubscribe links is there
 * to see (render.ts, render-simple.ts). A branch not taken for the recipient
 * is never visited.
 */
export type OwnUnsubscribeLinkTracker = {
  readonly shown: boolean;
  visit(block: unknown, fill: Pick<Fill, "text" | "checkOnly">, html: string): void;
};

export function ownUnsubscribeLinkTracker(
  rawDoc: EmailDocument,
  unsubscribeUrl?: string,
): OwnUnsubscribeLinkTracker {
  const doc = normalizeDocumentHrefs(rawDoc);
  const leaves = ownLinkLeaves(doc);
  // A Simple email renders some blocks as new lines (a Button flattened into
  // a linked line), so there the line itself is judged: it has no styles.
  const simple = doc.compositionMode === "simple";
  const templateLogic = usesTemplateLogic(doc);
  // The links that show by themselves, and the HTML blocks with a `<style>`:
  // one block's rules hold for the whole email, so they are read together
  // once every block is drawn (review of #2244).
  const links: { leaf: LeafBlock; html: string; behind: Backdrop }[] = [];
  const styled: { leaf: LeafBlock; html: string }[] = [];
  return {
    get shown() {
      return links.some(({ leaf, html, behind }) => {
        const from = styled.filter((s) => s.leaf !== leaf).map((s) => s.html);
        if (from.length === 0) return true;
        const rules = { from: from.join("") };
        return hasUnsubscribeLink(html, unsubscribeUrl, {
          templateLogic,
          shown: true,
          behind,
          rules,
        });
      });
    },
    visit(block, fill, html) {
      const leaf = block as LeafBlock;
      // A check (Fill.checkOnly) throws the email away, and our footer has no
      // tags that report: reading the HTML for each person made the pre-send
      // check 3 times slower (2026-12-23). A label's tags still run below, as
      // on a send, so both do the same work.
      const check = fill.checkOnly === true;
      if (!check && leaf.type === "html" && /<style/i.test(html)) styled.push({ leaf, html });
      if (!(simple || leaves.has(leaf))) return;
      const behind = leaves.get(leaf) ?? null;
      // As sent, not as written: inside a Loop the tag can name something else.
      const shows = RAW_LINK_BLOCKS.has(leaf.type)
        ? check || hasUnsubscribeLink(html, unsubscribeUrl, { templateLogic, shown: true, behind })
        : ownLinkLabels(leaf, doc, behind).some((l) =>
            labelShows(stripAnnotations(fill.text(l))),
          ) &&
          (check || hasUnsubscribeLink(html, unsubscribeUrl, { templateLogic }));
      if (shows) links.push({ leaf, html, behind });
    },
  };
}

// --------------------------------------------------------- document scan --

type AnyBlock = Block | SectionChild | ColumnChild;

/** Every href a leaf block links to (text runs, buttons, links, images, Markdown, HTML). */
function leafHrefs(b: LeafBlock): string[] {
  switch (b.type) {
    case "text":
    case "heading":
      return (b.content ?? []).map((r) => r.marks?.link ?? "").filter(Boolean);
    case "list":
      return b.items
        .flatMap((it) => (it.content ?? []).map((r) => r.marks?.link ?? ""))
        .filter(Boolean);
    case "button":
    case "link":
      return [b.href];
    case "image":
      // One with no picture isn't in the email, nor is its link (renderImageBlock).
      return b.href && b.src?.trim() ? [b.href] : [];
    case "markdown":
      return markdownLinks(b.markdown).map((l) => l.href);
    case "html":
      return anchorHrefs(normalizeVariableHrefs(b.html));
    default:
      return [];
  }
}

// Stands in for the recipient's link while an HTML block is checked the way
// a send reads it: the token filled first, then the links read.
const FILLED_LINK = "https://unsubscribe.invalid/filled";

/** An HTML block with {{unsubscribe_url}} filled as a send fills it, and what picks its links to it. */
function filledHtmlBlock(html: string, doc: Pick<EmailDocument, "language">): string {
  const token = usesTemplateLogic(doc) ? TOKEN_RE : PLAIN_TOKEN_RE;
  return normalizeVariableHrefs(html).replace(new RegExp(token.source, "g"), FILLED_LINK);
}
const toFilledLink = (href: string) => href === FILLED_LINK;

/** certainlyUnseen for an HTML block's links to {{unsubscribe_url}}. */
const htmlLinkUnseen = (html: string, doc: Pick<EmailDocument, "language">, css: string) =>
  certainlyUnseen(filledHtmlBlock(html, doc), toFilledLink, css);

/** Does an HTML block link to {{unsubscribe_url}} (on `behind`: where a reader sees it) once filled as a send fills it? */
function htmlLinksToUnsubscribeUrl(
  html: string,
  doc: Pick<EmailDocument, "language">,
  behind?: Backdrop,
): boolean {
  if (!mentionsUnsubscribeToken(html)) return false;
  const filled = filledHtmlBlock(html, doc);
  const at = toFilledLink;
  return scanAnchors(filled, behind === undefined ? undefined : { at, behind }).some(
    (a) => at(a.href) && (a.shown || behind === undefined),
  );
}

// `[label](href)`: each Markdown link, read without a regex. The label is
// what stands between the last `[` before it and the `]`.
function markdownLinks(md: string): { label: string; href: string }[] {
  const out: { label: string; href: string }[] = [];
  let from = 0;
  for (;;) {
    const at = md.indexOf("](", from);
    if (at < 0) return out;
    const end = md.indexOf(")", at + 2);
    if (end < 0) return out;
    const open = md.slice(from, at).lastIndexOf("[");
    const label = open < 0 ? md.slice(from, at) : md.slice(from + open + 1, at);
    // `[](…)`, an empty label, renders no link.
    if (label !== "") out.push({ label, href: md.slice(at + 2, end).trim() });
    from = end + 1;
  }
}

/** The leaf blocks of a document, every logic branch included. */
function leaves(doc: EmailDocument): LeafBlock[] {
  const out: LeafBlock[] = [];
  forEachBlockDeep(normalizeDocumentHrefs(doc).blocks as AnyBlock[], (b) => {
    if (b.type !== "section" && b.type !== "row" && !isLogicBlock(b)) out.push(b as LeafBlock);
  });
  return out;
}

/**
 * Static check, for the editor, the API's `unsubscribe_link_found` and the
 * campaign summary: does the email have its own link to {{unsubscribe_url}}
 * for readers to see (ownLinkLeaves), in any block? Every logic branch
 * counts, and a label made of `{{variables}}` counts as written; the send
 * decides per recipient with the same rule (ownUnsubscribeLinkTracker).
 */
export function documentHasUnsubscribeLink(rawDoc: EmailDocument): boolean {
  return unsubscribeLinkBlockId(rawDoc) !== null;
}

/** The first block with an unsubscribe link readers see (the editor's "Select link"), or null. */
export function unsubscribeLinkBlockId(rawDoc: EmailDocument): string | null {
  const doc = normalizeDocumentHrefs(rawDoc);
  for (const [leaf, behind] of ownLinkLeaves(doc)) {
    if (leafShowsOwnLink(leaf, doc, behind)) return leaf.id ?? null;
  }
  return null;
}

/**
 * Every block whose link keeps our footer off, in reading order. `whole`: the
 * block is nothing but that link (a button, a link, a line that is only the
 * link), so the editor can take it out; anything else also holds words or
 * markup of the author's.
 */
export function ownUnsubscribeLinkBlocks(
  rawDoc: EmailDocument,
): { id: string; type: LeafBlock["type"]; whole: boolean }[] {
  const doc = normalizeDocumentHrefs(rawDoc);
  const out: { id: string; type: LeafBlock["type"]; whole: boolean }[] = [];
  for (const [leaf, behind] of ownLinkLeaves(doc)) {
    if (!leafShowsOwnLink(leaf, doc, behind)) continue;
    const whole =
      leaf.type === "button" ||
      leaf.type === "link" ||
      ((leaf.type === "text" || leaf.type === "heading") &&
        (leaf.content ?? []).every(
          (r) => !labelShows(r.text) || linksToUnsubscribeUrl(r.marks?.link, doc),
        ));
    out.push({ id: leaf.id, type: leaf.type, whole });
  }
  return out;
}

/** Does this leaf link to {{unsubscribe_url}} in any way, HTML, Markdown and an image included? */
function leafLinksToUnsubscribeUrl(b: LeafBlock, doc: EmailDocument): boolean {
  return b.type === "html"
    ? htmlLinksToUnsubscribeUrl(b.html, doc)
    : leafHrefs(b).some((h) => linksToUnsubscribeUrl(h, doc));
}

/** Is this block or container simply not displayed (Custom CSS, or the class `hidden`), at every screen width? */
function plainlyOff(b: Styled): boolean {
  const classes = b.className ?? "";
  // `hidden sm:block` shows it on some screens.
  if (classes.includes(":")) return false;
  const display = cssDeclarations(b.customCss).get("display");
  return display ? display === "none" : classes.split(/\s+/).includes("hidden");
}

/**
 * Under `own`: is one of the email's links to {{unsubscribe_url}} there for
 * someone to click ("ok")? `missing`: there is none. `empty` / `hidden`:
 * nobody can see any of them, and there is no doubt about it (certainlyUnseen;
 * for our own blocks, no words, or simply not displayed: plainlyOff). A link
 * we only think is hard to see is "ok", and warned about.
 */
export function ownLinkState(rawDoc: EmailDocument): "ok" | "missing" | UnseenLink {
  const doc = normalizeDocumentHrefs(rawDoc);
  const css = styleBlocks(doc);
  const simple = doc.compositionMode === "simple";
  let state: "missing" | UnseenLink = "missing";
  const leafState = (b: LeafBlock): "ok" | "missing" | "empty" | "hidden" => {
    if (!leafLinksToUnsubscribeUrl(b, doc)) return "missing";
    if (b.type === "html") return htmlLinkUnseen(b.html, doc, css) ?? "ok";
    if (b.type === "image") return "ok";
    const labels =
      b.type === "markdown"
        ? markdownLinks(b.markdown)
            .filter((l) => linksToUnsubscribeUrl(l.href, doc))
            .map((l) => l.label)
        : ownLinkLabels(b, doc, null, true);
    return labels.some(labelShows) ? "ok" : "empty";
  };
  const walk = (blocks: readonly (Block | SectionChild | ColumnChild)[], off: boolean): boolean => {
    for (const raw of blocks) {
      const b = raw as Block;
      const hidden = off || (!simple && !css && plainlyOff(b as Styled));
      if (isLogicBlock(b)) {
        if (walk(logicChildren(b), off)) return true;
      } else if (b.type === "section") {
        if (walk(b.children, hidden)) return true;
      } else if (b.type === "row") {
        for (const col of b.columns)
          if (walk(col.children, hidden || (!simple && !css && plainlyOff(col as Styled))))
            return true;
      } else {
        const found = leafState(b as LeafBlock);
        if (found === "missing") continue;
        if (found === "ok" && !hidden) return true;
        if (state === "missing") state = found === "ok" ? "hidden" : found;
      }
    }
    return false;
  };
  return walk(doc.blocks, false) ? "ok" : state;
}

/** The HTML blocks with a `<style>`, whose rules hold for the whole email. */
function styleBlocks(doc: EmailDocument): string {
  return leaves(doc)
    .map((b) => (b.type === "html" && /<style/i.test(b.html) ? b.html : ""))
    .join("");
}

/** The block to show for "your unsubscribe link": one readers see, else any block that links to it. */
export function anyUnsubscribeLinkBlockId(rawDoc: EmailDocument): string | null {
  const shown = unsubscribeLinkBlockId(rawDoc);
  if (shown) return shown;
  const doc = normalizeDocumentHrefs(rawDoc);
  return leaves(doc).find((b) => leafLinksToUnsubscribeUrl(b, doc))?.id ?? null;
}

/** The email links to {{unsubscribe_url}}, but nowhere a reader can see it: no words, or hidden. */
export function unsubscribeLinkUnseen(rawDoc: EmailDocument): boolean {
  return !documentHasUnsubscribeLink(rawDoc) && documentLinksToUnsubscribeUrl(rawDoc);
}

/** A line whose every unsubscribe link sits inside an `{% if %}` in the text (styled-tags.ts). */
function linkOnlyInsideTags(b: LeafBlock, doc: EmailDocument): boolean {
  const lines =
    b.type === "text" || b.type === "heading"
      ? [b.content]
      : b.type === "list"
        ? b.items.map((i) => i.content)
        : [];
  const links = lines
    .flatMap((l) => (l ?? []) as GatedRun[])
    .filter((r) => linksToUnsubscribeUrl(r.marks?.link, doc));
  return links.length > 0 && links.every((r) => r.gate);
}

/**
 * The email's own link sits only inside an If or a Loop, so some readers
 * don't get it. A send adds our footer for those (ownUnsubscribeLinkTracker
 * under `auto`, the rendered body under `own`). An If whose every branch has
 * the link, "otherwise" included, covers everyone.
 */
export function unsubscribeLinkIsConditional(rawDoc: EmailDocument): boolean {
  const doc = normalizeDocumentHrefs(rawDoc);
  const own = ownLinkLeaves(doc);
  const counts = (b: LeafBlock) =>
    effectiveUnitpostFooter(rawDoc) === "own"
      ? leafLinksToUnsubscribeUrl(b, doc)
      : own.has(b) && leafShowsOwnLink(b, doc, own.get(b)!);
  let found = false;
  const everyone = (blocks: readonly (Block | SectionChild | ColumnChild)[]): boolean => {
    let all = false;
    for (const raw of blocks) {
      const b = raw as Block;
      if (b.type === "section") all = everyone(b.children) || all;
      else if (b.type === "row") {
        for (const col of b.columns) all = everyone(col.children) || all;
      } else if (b.type === "loop") everyone(b.children);
      else if (b.type === "condition") {
        const each = b.branches.map((branch) => everyone(branch.children));
        all = (b.branches.some((branch) => !branch.if) && each.every(Boolean)) || all;
      } else if (counts(b as LeafBlock)) {
        found = true;
        all = all || !linkOnlyInsideTags(b as LeafBlock, doc);
      }
    }
    return all;
  };
  return !everyone(doc.blocks) && found;
}

/**
 * Does the email link to {{unsubscribe_url}} at all, in any block (an HTML
 * block's real `<a href>` included, anchorHrefs), seen or not? What `own`
 * asks for is ownLinkState.
 */
export function documentLinksToUnsubscribeUrl(rawDoc: EmailDocument): boolean {
  const doc = normalizeDocumentHrefs(rawDoc);
  return leaves(doc).some((b) => leafLinksToUnsubscribeUrl(b, doc));
}

/**
 * The reason a document can't be saved with its footer setting, or null:
 * a marketing email set to `own` must link to {{unsubscribe_url}} itself,
 * where someone can click it (ownLinkState). The API answers 422 with it.
 */
export function unitpostFooterProblem(doc: EmailDocument): string | null {
  if (doc.category !== "marketing" || doc.unitpostFooter !== "own") return null;
  const state = ownLinkState(doc);
  return state === "ok" ? null : UNSUBSCRIBE_SEND_TEXT[OWN_TEMPLATE_TEXT[state]];
}
const OWN_TEMPLATE_TEXT = {
  missing: "ownTemplateLinkMissing",
  empty: "ownTemplateLinkEmpty",
  hidden: "ownTemplateLinkHidden",
} as const;

/**
 * The same for a raw-HTML marketing send with `unitpost_footer: "own"`: the
 * reason it is refused, or null. `html` as it goes out (cleaned).
 */
export function rawOwnFooterProblem(html: string | undefined | null): string | null {
  const filled = html
    ? normalizeRawMarketingHrefs(html).replace(unsubscribeTokenPattern(), FILLED_LINK)
    : "";
  if (!hasUnsubscribeLink(filled, FILLED_LINK)) return UNSUBSCRIBE_SEND_TEXT.ownLinkMissing;
  const unseen = hasUnsubscribeLink(filled, FILLED_LINK, { own: {} })
    ? null
    : certainlyUnseen(filled, toFilledLink);
  if (!unseen) return null;
  return unseen === "empty"
    ? UNSUBSCRIBE_SEND_TEXT.ownLinkEmpty
    : UNSUBSCRIBE_SEND_TEXT.ownLinkHidden;
}

/** The document with its footer rule written out as it applies (the editor pins it at load). */
export function withPinnedUnitpostFooter(doc: EmailDocument): EmailDocument {
  const mode = effectiveUnitpostFooter(doc);
  return doc.unitpostFooter === mode ? doc : { ...doc, unitpostFooter: mode };
}

/**
 * The editor has no footer setting to switch (owner 2026-12-22): the email's
 * own link decides. So an `own` email whose last link was deleted, or left
 * with no words, goes back to `auto`, and gets our footer, instead of
 * refusing to publish.
 */
export function withSettledUnitpostFooter(doc: EmailDocument): EmailDocument {
  return doc.unitpostFooter === "own" && ownLinkState(doc) !== "ok"
    ? { ...doc, unitpostFooter: "auto" }
    : doc;
}

/**
 * Blocks as one text to look for the token in. JSON writes a line break or a
 * tab as `\n` or `\t`, which the token's `\s` doesn't match: such a link
 * works in the email, so it is read as the space it is (2026-12-22).
 */
const blocksText = (json: string): string => json.replace(/\\[nrtf]/g, " ");

const mentionCache = new WeakMap<EmailDocument, boolean>();

/** Does the document mention the token anywhere (a link, text, a comment)? Cached per document. */
export function documentMentionsUnsubscribeToken(doc: EmailDocument): boolean {
  const cached = mentionCache.get(doc);
  if (cached !== undefined) return cached;
  // A link typed as entities, percent-encoded or in triple braces counts too.
  const out = mentionsUnsubscribeToken(
    blocksText(JSON.stringify(normalizeDocumentHrefs(doc).blocks)),
  );
  mentionCache.set(doc, out);
  return out;
}

/**
 * A template-language text without the parts the language never evaluates:
 * the bodies of `{% raw %}…{% endraw %}` and `{% comment %}…{% endcomment %}`,
 * tags included (lexer.ts). Found the way the lexer finds them: a tag runs to
 * its closer outside quotes (findClose), and output tags are stepped over so a
 * `{%` inside one is never read as a tag. One pass, each opener searched for
 * again only once the scan passes it (F-33). A text the lexer would refuse (a
 * tag or body never closed) comes back as written, so a check over it errs
 * toward finding the token.
 */
export function withoutUnevaluatedTemplateText(source: string): string {
  if (!source.includes("{%")) return source;
  let out = "";
  let copied = 0;
  let pos = 0;
  let nextOut = -2;
  let nextTag = -2;
  while (pos < source.length) {
    if (nextOut !== -1 && nextOut < pos) nextOut = source.indexOf("{{", pos);
    if (nextTag !== -1 && nextTag < pos) nextTag = source.indexOf("{%", pos);
    const open = nextOut === -1 ? nextTag : nextTag === -1 ? nextOut : Math.min(nextOut, nextTag);
    if (open === -1) break;
    const isOutput = open === nextOut;
    const close = findClose(source, open + 2, isOutput ? "}}" : "%}");
    if (close === -1) return source;
    const end = close + 2;
    pos = end;
    if (isOutput) continue;
    const name = /^-?\s*([A-Za-z_]+)/.exec(source.slice(open + 2, close))?.[1];
    const bodyEnd = name ? blockBodyEnd(name, source, end) : undefined;
    if (bodyEnd === undefined) continue;
    if (bodyEnd === -1) return source;
    out += source.slice(copied, open);
    copied = bodyEnd;
    pos = bodyEnd;
  }
  return copied === 0 ? source : out + source.slice(copied);
}

/**
 * Would a transactional template put `{{unsubscribe_url}}` into the email it
 * renders (ADR-0269, Decisions 2026-12-18)? Transactional mail mints no link,
 * so the send is refused (prepareSend) when it would. Every mention the
 * template fills counts, prose included. In a template-logic (v2) template a
 * mention inside `{% raw %}` or `{% comment %}` doesn't: the language never
 * evaluates it, and it is sent as written (or not at all). An HTML comment
 * still counts: the language fills `{{…}}` inside `<!-- -->` like anywhere
 * else, and Outlook shows a conditional comment's body. A v1 template has no
 * raw blocks: every mention is filled. Kept apart from
 * documentMentionsUnsubscribeToken, which the marketing footer rule reads.
 */
export function templateRendersUnsubscribeToken(
  doc: EmailDocument,
  subject?: string | null,
): boolean {
  if (doc.language !== "v2") {
    return documentMentionsUnsubscribeToken(doc) || mentionsUnsubscribeToken(subject);
  }
  const blocks = JSON.stringify(normalizeDocumentHrefs(doc).blocks, (_key, value: unknown) =>
    typeof value === "string" ? withoutUnevaluatedTemplateText(value) : value,
  );
  return (
    mentionsUnsubscribeToken(blocksText(blocks)) ||
    mentionsUnsubscribeToken(subject ? withoutUnevaluatedTemplateText(subject) : subject)
  );
}

/**
 * The send's refusal for a transactional template that would render
 * `{{unsubscribe_url}}` (ADR-0269), or null: the words every earlier check
 * says too (promotion review F4-3), so a template is refused where it is
 * made transactional, published or test-sent, and an automation at
 * validate and publish, never only at the real send. A marketing template
 * is never refused here.
 */
export function transactionalUnsubscribeProblem(
  doc: EmailDocument,
  subject?: string | null,
): string | null {
  if (doc.category === "marketing") return null;
  return templateRendersUnsubscribeToken(doc, subject)
    ? UNSUBSCRIBE_SEND_TEXT.transactionalTemplate
    : null;
}

/**
 * A document readied once per campaign for many sends (promotion audit F6-4):
 * its footer rule written out (withPinnedUnitpostFooter), its link addresses
 * normalized, and whether it mentions the token worked out. Copy it per
 * recipient with cloneDocumentForSend, which carries those facts over, so no
 * render re-derives them from a fresh copy.
 */
export function prepareDocumentForSends(doc: EmailDocument): EmailDocument {
  const out = normalizeDocumentHrefs(withPinnedUnitpostFooter(doc));
  documentMentionsUnsubscribeToken(out);
  return out;
}

/**
 * One recipient's copy of a document (structuredClone, so no render sees
 * another's), with what prepareDocumentForSends worked out carried over: the
 * renderer then finds the copy already normalized and the token answer known.
 * A document that wasn't prepared is copied with nothing carried.
 */
export function cloneDocumentForSend(doc: EmailDocument): EmailDocument {
  const copy = structuredClone(doc);
  if (normalizedDocs.get(doc) === doc) normalizedDocs.set(copy, copy);
  const mentions = mentionCache.get(doc);
  if (mentions !== undefined) mentionCache.set(copy, mentions);
  return copy;
}

/**
 * The template's footer setting as it applies: `own` when the sender chose
 * it, else the one rule. `always` (retired 2026-12-22: it put two unsubscribe
 * links in one email) and a template saved before the setting existed are
 * both `auto`.
 */
export function effectiveUnitpostFooter(
  doc: Pick<EmailDocument, "unitpostFooter">,
): Exclude<UnitpostFooterMode, "always"> {
  return doc.unitpostFooter === "own" ? "own" : "auto";
}

/**
 * THE footer decision (ADR-0269, owner 2026-12-22), shared by the renderer
 * (per recipient), the raw-HTML marketing send, the test send, the editor,
 * the API and the campaign summary, so they never disagree:
 *
 * - never for transactional;
 * - `auto` (the default): unless the email shows its own link
 *   (`ownLinkShown`: ownUnsubscribeLinkTracker per recipient,
 *   documentHasUnsubscribeLink statically);
 * - `own`: never, as long as the body links to the recipient's
 *   {{unsubscribe_url}} with a real `<a href>` that isn't certainly empty or
 *   hidden (certainlyUnseen). Without one we add ours anyway: no email goes
 *   out with no way to unsubscribe.
 *
 * `bodyHtml` is read only under `own`; leave it out for the static answer
 * (the save already refused an `own` email with no link).
 */
export function addsUnitpostFooter(
  doc: EmailDocument,
  ownLinkShown: boolean,
  bodyHtml?: string,
  unsubscribeUrl?: string,
): boolean {
  if (doc.category !== "marketing") return false;
  if (effectiveUnitpostFooter(doc) === "own") {
    if (bodyHtml === undefined) return false;
    return !hasUnsubscribeLink(bodyHtml, unsubscribeUrl, {
      templateLogic: usesTemplateLogic(doc),
      own: { css: () => styleBlocks(normalizeDocumentHrefs(doc)) },
    });
  }
  return !ownLinkShown;
}

/** The static answer (editor, API, campaign summary): addsUnitpostFooter on documentHasUnsubscribeLink. */
export function documentAddsUnitpostFooter(doc: EmailDocument): boolean {
  if (doc.category !== "marketing") return false;
  return addsUnitpostFooter(doc, documentHasUnsubscribeLink(doc));
}

/**
 * A raw-HTML marketing send (POST /email with `category: "marketing"`): the
 * same rule. Our footer is added unless the HTML, as filled for the recipient,
 * shows a link to their unsubscribe URL; under `own` any real `<a href>` to it
 * is enough, unless nobody can see it for certain (prepareRawMarketing, and
 * the API's notice, read this one answer: E-11).
 */
export function rawMarketingAddsFooter(
  html: string | undefined,
  mode: UnitpostFooterMode | undefined,
  unsubscribeUrl?: string,
): boolean {
  if (!html) return true;
  // Before the send, the token is filled first, as the send fills it.
  const filled = unsubscribeUrl
    ? html
    : normalizeRawMarketingHrefs(html).replace(unsubscribeTokenPattern(), FILLED_LINK);
  return !hasUnsubscribeLink(
    filled,
    unsubscribeUrl ?? FILLED_LINK,
    mode === "own" ? { own: {} } : { shown: true },
  );
}

// ----------------------------------------------------------- warnings --

export type UnsubscribeHintRule =
  | "unsubscribe-token-as-text"
  | "unsubscribe-token-in-url"
  | "unsubscribe-link-hidden"
  | "own-unsubscribe-link"
  | "no-postal-address";

export type UnsubscribeHint = {
  rule: UnsubscribeHintRule;
  message: string;
  blockId: string | null;
};

/** The plain words of each message, so every surface says the same. */
export const UNSUBSCRIBE_HINT_TEXT = {
  tokenAsText: "{{unsubscribe_url}} is text, not a link, so our footer is added. Make it a link.",
  tokenInUrl:
    "{{unsubscribe_url}} is inside another address, so our footer is added. Make it the whole link.",
  linkHidden: "Readers can't see your unsubscribe link: it's hidden or empty.",
  ownLink: (label: string, href: string, footerAdded: boolean) =>
    `"${label}" goes to ${linkGoesTo(href)}, ` +
    (footerAdded
      ? "so our footer is added too and readers see two ways out."
      : "so opt-outs there don't reach Unitpost.") +
    " Point it to {{unsubscribe_url}}.",
  noAddress: "No postal address found. Marketing law requires one.",
} as const;

const shortLabel = (text: string): string => {
  const label = text.replace(/\s+/g, " ").trim();
  return label.length > 40 ? `${label.slice(0, 39).trimEnd()}…` : label;
};

/** The editor's words for a publish refused under `own` (UNSUBSCRIBE_SEND_TEXT.ownTemplateLinkMissing over the API). */
export const OWN_LINK_MISSING_IN_EDITOR =
  "Add an Unsubscribe link before you publish (Insert → Unsubscribe link), or choose the Unitpost footer under the email.";
const OWN_LINK_UNSEEN_IN_EDITOR = {
  empty:
    "Your unsubscribe link has no words or image, so there is nothing to click. Write some before you publish, or choose the Unitpost footer under the email.",
  hidden:
    "Your unsubscribe link is hidden with `display:none`. Show it before you publish, or choose the Unitpost footer under the email.",
} as const;

/**
 * An editor-facing error: the API's refusal of an `own` template whose link
 * is missing or can't be seen, said with the editor's labels. Any other
 * message is returned as it is.
 */
export function editorUnsubscribeMessage(message: string): string {
  return message
    .replace(UNSUBSCRIBE_SEND_TEXT.ownTemplateLinkMissing, OWN_LINK_MISSING_IN_EDITOR)
    .replace(UNSUBSCRIBE_SEND_TEXT.ownTemplateLinkEmpty, OWN_LINK_UNSEEN_IN_EDITOR.empty)
    .replace(UNSUBSCRIBE_SEND_TEXT.ownTemplateLinkHidden, OWN_LINK_UNSEEN_IN_EDITOR.hidden);
}

/** Visible words of a leaf block's text (what a reader sees), for the token-as-text check. */
function leafTexts(b: LeafBlock): string[] {
  switch (b.type) {
    case "text":
    case "heading":
      return b.content?.length ? b.content.map((r) => r.text) : [b.text];
    case "list":
      return b.items.flatMap((it) =>
        it.content?.length ? it.content.map((r) => r.text) : [it.text],
      );
    case "button":
    case "link":
      return [b.text];
    case "markdown":
      return [
        b.markdown
          .split("](")
          .map((part, i) => (i === 0 ? part : part.slice(part.indexOf(")") + 1)))
          .join(""),
      ];
    case "html":
      return [stripTagsLinear(stripDelimited(b.html, "<!--", "-->"))];
    case "code":
      return [b.code];
    default:
      return [];
  }
}

/** Link labels with their hrefs, for the own-opt-out check. */
function leafLinks(b: LeafBlock): { href: string; text: string }[] {
  switch (b.type) {
    case "text":
    case "heading":
      return (b.content ?? [])
        .filter((r) => r.marks?.link)
        .map((r) => ({ href: r.marks!.link!, text: r.text }));
    case "list":
      return b.items.flatMap((it) =>
        (it.content ?? [])
          .filter((r) => r.marks?.link)
          .map((r) => ({ href: r.marks!.link!, text: r.text })),
      );
    case "button":
    case "link":
      return [{ href: b.href, text: b.text }];
    case "image":
      return b.href ? [{ href: b.href, text: b.alt }] : [];
    case "markdown":
      return markdownLinks(b.markdown).map((l) => ({ href: l.href, text: l.label }));
    case "html":
      return visibleAnchors(b.html);
    default:
      return [];
  }
}

/**
 * Warnings about the unsubscribe link, for every mode. They never block a
 * save or a send. `companyAddress` is the workspace's address (Settings →
 * Unsubscribe and footer), which counts as written in the body.
 */
export function unsubscribeHints(
  doc: EmailDocument,
  opts: { companyAddress?: string | null } = {},
): UnsubscribeHint[] {
  if (doc.category !== "marketing") return [];
  const out: UnsubscribeHint[] = [];
  const norm = normalizeDocumentHrefs(doc);
  const blocks = leaves(norm);
  const mode = effectiveUnitpostFooter(doc);
  const anyLink = documentLinksToUnsubscribeUrl(doc);
  // What takes our footer off: a link readers see, or under `own` one they may see.
  const linked = mode === "own" ? ownLinkState(doc) === "ok" : documentHasUnsubscribeLink(doc);

  // (c) The token as text, with no link to it anywhere.
  if (!linked) {
    const asText = blocks.find((b) => leafTexts(b).some((t) => mentionsUnsubscribeToken(t)));
    if (asText)
      out.push({
        rule: "unsubscribe-token-as-text",
        message: UNSUBSCRIBE_HINT_TEXT.tokenAsText,
        blockId: asText.id,
      });
  }
  // A link with the token inside another URL (`https://x.com/out?u={{unsubscribe_url}}`).
  if (!linked) {
    const inUrl = blocks.find((b) =>
      leafHrefs(b).some((h) => mentionsUnsubscribeToken(h) && !linksToUnsubscribeUrl(h, norm)),
    );
    if (inUrl)
      out.push({
        rule: "unsubscribe-token-in-url",
        message: UNSUBSCRIBE_HINT_TEXT.tokenInUrl,
        blockId: inUrl.id,
      });
  }
  // A link nobody can see. Under `auto` ours is still added; under `own` it is
  // the only link the email has.
  if (anyLink && unsubscribeLinkUnseen(doc)) {
    out.push({
      rule: "unsubscribe-link-hidden",
      message: UNSUBSCRIBE_HINT_TEXT.linkHidden,
      blockId: anyUnsubscribeLinkBlockId(doc),
    });
  }
  // (b) A link that reads like an opt-out but points elsewhere.
  for (const b of blocks) {
    const own = leafLinks(b).find((l) => readsLikeOptOut(l) && !mentionsUnsubscribeToken(l.href));
    if (own) {
      out.push({
        rule: "own-unsubscribe-link",
        message: UNSUBSCRIBE_HINT_TEXT.ownLink(shortLabel(own.text), own.href, !linked),
        blockId: b.id,
      });
      break;
    }
  }
  // (a) Our footer is off and the body has no postal address.
  if (linked && !documentHasPostalAddress(doc, opts.companyAddress)) {
    out.push({
      rule: "no-postal-address",
      message: UNSUBSCRIBE_HINT_TEXT.noAddress,
      blockId: null,
    });
  }
  return out;
}

/**
 * What is wrong with this email's unsubscribe link, for whoever saves,
 * publishes, checks or sends it (the first of unsubscribeHints), or null.
 * Never a refusal. Left out: the missing address, which OWN_LINK_NO_ADDRESS
 * says, and a second link of the sender's beside ours ("Email preferences").
 */
export function unsubscribeLinkProblem(doc: EmailDocument): string | null {
  const ours = !documentAddsUnitpostFooter(doc);
  return (
    unsubscribeHints(doc).find(
      (h) => h.rule !== "no-postal-address" && !(ours && h.rule === "own-unsubscribe-link"),
    )?.message ?? null
  );
}

/** The same for a raw marketing send: its HTML, or the text of a text-only one. */
export function rawUnsubscribeLinkProblem(
  input: { html?: string; text?: string },
  mode?: UnitpostFooterMode,
): string | null {
  if (!input.html) {
    const text = input.text ?? "";
    if (mentionsUnsubscribeToken(textWithOurUnsubscribeTag(text))) return null;
    const own = (text.match(/https?:\/\/[^\s<>"']{1,500}/gi) ?? []).find((href) =>
      readsLikeOptOut({ href, text: "" }),
    );
    return own ? UNSUBSCRIBE_SEND_TEXT.ownLinkElsewhere(own) : null;
  }
  const html = normalizeRawMarketingHrefs(input.html);
  const added = rawMarketingAddsFooter(html, mode);
  if (!added) {
    // `own` is the sender's word that the link is there to see.
    return mode === "own" && rawMarketingAddsFooter(html, "auto")
      ? UNSUBSCRIBE_HINT_TEXT.linkHidden
      : null;
  }
  const own = visibleAnchors(html).find(
    (l) => readsLikeOptOut(l) && !mentionsUnsubscribeToken(l.href),
  );
  return own ? UNSUBSCRIBE_SEND_TEXT.ownLinkElsewhere(own.href) : null;
}

/**
 * A raw transactional send whose HTML or text has an unsubscribe link of its
 * own: likely a newsletter sent with no `category` (owner 2026-12-23). A note
 * in the API's answer, never a refusal; the caller decides when to ask (not
 * for a reply, nor when it named the category or set List-Unsubscribe).
 */
export function transactionalOptOutNote(input: { html?: string; text?: string }): string | null {
  const links = input.html
    ? visibleAnchors(input.html)
    : (input.text?.match(/https?:\/\/[^\s<>"']{1,500}/gi) ?? []).map((href) => ({
        href,
        text: "",
      }));
  return links.some(readsLikeUnsubscribe) ? UNSUBSCRIBE_SEND_TEXT.transactionalOptOut : null;
}

// ------------------------------------------------- the postal address --
//
// Our unsubscribe footer carries the workspace's company name and postal
// address (Settings → Unsubscribe and footer). When the email's own link
// replaces it, the address goes with it unless the email shows it itself.
// Owner 2026-12-19: no requirement (senders keep the choice), one nudge:
// a toast in the editor, a recommendation in the API's warnings.

/** The nudge, the same words in the editor's toast and the API's warning. */
export const OWN_LINK_NO_ADDRESS = {
  code: "own_link_no_address",
  message:
    "Your own unsubscribe link replaces our unsubscribe footer, which carries your postal address. Add your address to the email so it stays compliant.",
} as const;

/** The API's warning text: the stable code, then the sentence. */
export const OWN_LINK_NO_ADDRESS_WARNING = `${OWN_LINK_NO_ADDRESS.code}: ${OWN_LINK_NO_ADDRESS.message}`;

function foldForAddress(s: string): string {
  return asWritten(s).toLowerCase();
}

/** The same folding with the capitals kept: they tell "8 The Green" from "8 ways". */
function asWritten(s: string): string {
  return decodeCharacterReferences(s).replace(/\s+/g, " ").trim();
}

/**
 * What counts as the workspace's address in a body, folded (case and
 * whitespace ignored): the whole address, and its street line (the first
 * line with a number in it, or the part before the first comma of a one-line
 * address). An empty address has none.
 */
export function postalAddressKeys(companyAddress: string | null | undefined): string[] {
  const full = foldForAddress(companyAddress ?? "");
  if (!full) return [];
  const lines = (companyAddress ?? "").split(/\r?\n/).map(foldForAddress).filter(Boolean);
  // The street line: the first with a number in it (a first line may be a
  // name: "Acme Studio\n12 Harbour Street"), else the first.
  let street = lines.find((l) => /\d/.test(l)) ?? lines[0] ?? full;
  if (lines.length <= 1 && street.includes(","))
    street = street.slice(0, street.indexOf(",")).trim();
  // A street line too short to mean anything on its own ("PO", "1") never matches alone.
  return street && street !== full && street.length >= 6 ? [full, street] : [full];
}

/** Does this visible text hold the workspace's postal address (its street line is enough)? */
export function textHasPostalAddress(
  text: string | null | undefined,
  companyAddress: string | null | undefined,
): boolean {
  const keys = postalAddressKeys(companyAddress);
  if (!text || keys.length === 0) return false;
  const folded = foldForAddress(text);
  return keys.some((k) => folded.includes(k));
}

// An address someone typed themselves: a street (or a PO box) with a postcode
// soon after it, in either order. A customer's own footer had
// one while their workspace had no address saved, and we told them to add
// one (2026-12-22). Every quantifier is bounded
// and runs on a capped slice, so a huge email stays linear.
const STREET_WORD =
  "street|st|road|rd|avenue|ave|av|boulevard|blvd|lane|ln|drive|dr|court|ct|square|sq|place|pl|highway|hwy|parkway|pkwy|way|terrace|ter|close|crescent|cres|quay|mews|row|walk|plaza|circle|cir|trail|loop|alley|broadway|house|building|floor|suite|jalan|jl|marg|nagar";
const STREET_EVIDENCE = [
  // 1840 Harbor Street · 12-14 Harbour St · 5b, King's Road
  new RegExp(
    `(?<![\\p{L}\\d])\\d{1,6}[a-z]?(?:[-/]\\d{1,5})?,? (?:[^\\s,;|]{1,30} ){0,4}(?:${STREET_WORD})(?![\\p{L}\\d])`,
    "gu",
  ),
  // Hauptstraße 5 · Keizersgracht 12 · Storgatan 3
  /\p{L}{2,40}(?:stra(?:ß|ss)e|str\.|gasse|allee|platz|weg|gracht|straat|laan|gatan|vägen|gade|vej|veien) \d{1,5}(?!\d)/gu,
  // 12 rue de Rivoli · via Roma 10 · Calle Mayor 4
  /(?<!\p{L})(?:rue|viale|piazza|calle|avenida|carrer|rua|ulica|ul\.|plaza|jalan|jl\.?) (?:[^\s,;|]{1,30} ){0,5}?\d{1,5}(?!\d)/gu,
  // "via 5 carriers" is English, so an Italian via needs its name.
  /(?<!\p{L})via (?:[^\s,;|]{1,30} ){1,5}?\d{1,5}(?!\d)/gu,
  // 建国路88号
  /\p{Script=Han}{2,20}\d{1,5}(?:号|號|番地)/gu,
  /(?<!\d)\d{1,5}(?: bis| ter)?,? (?:rue|avenue|boulevard|place|quai|chemin|allée|impasse) \p{L}/gu,
  /(?<!\p{L})p\.? ?o\.? ?box \d{1,7}/gu,
];
// The streets no word list holds, by their shape: a house number beside a
// capitalized name ("8 The Green", "Mannerheimintie 12", "Karl Johans gate 22").
// Read on the text as written; bounded like the rest.
const STREET_NAME = "\\p{Lu}[\\p{L}'’.-]{0,30}";
const STREET_SMALL =
  "de|del|della|la|las|los|da|do|dos|di|du|des|le|van|den|der|gate|gata|katu|tie|vei|väg|út|utca|náměstí|ulice";
const NOT_A_YEAR = "(?!(?:19|20)\\d{2}(?!\\d))";
const STREET_SHAPE = [
  new RegExp(
    `(?<![\\p{L}\\d#$€£.,:-])${NOT_A_YEAR}\\d{1,5}[a-zA-Z]?(?:-\\d{1,5})?,? ${STREET_NAME}`,
    "gu",
  ),
  new RegExp(
    `(?<![\\p{L}\\d])${STREET_NAME}(?:,? (?:${STREET_NAME}|${STREET_SMALL})(?!\\p{L})){0,4},? (?:[Nn][or]\\.? ?)?${NOT_A_YEAR}\\d{1,4}[a-z]?(?![\\p{L}\\d%])`,
    "gu",
  ),
];
/** Capitalized words beside a number that are a date, a time or a reference, not a street. */
const NOT_A_STREET =
  /(?<!\p{L})(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|am|pm|order|invoice|version|flight|room|top)(?!\p{L})/iu;
const POSTCODE = [
  // 94114 · 94114-1234 · 10115 · 560001 (a year isn't one: "© 2026")
  /(?<![\p{L}\d#$€£.-])(?!(?:19|20)\d{2}(?!\d))\d{4,7}(?:-\d{3,4})?(?![\d%])/gu,
  // 111 36 (SE, CZ, GR) · 00-590 (PL) · 100-8111 (JP)
  /(?<![\d+()-] ?)\d{3} \d{2}(?= \p{L})/gu,
  /(?<![\d-])\d{2}-\d{3}(?= \p{L})/gu,
  /(?<![\d-] ?)\d{3}-\d{4}(?![\d-])/gu,
  // NSW 2000 (AU): the state makes a year-like number a postcode
  /(?<!\p{L})(?:nsw|vic|qld|wa|sa|tas|act|nt) \d{4}(?!\d)/gu,
  // 2011 AB (NL)
  /(?<!\d)\d{4} ?[a-z]{2}(?!\p{L})/gu,
  // SW1A 1AA (UK) · M5V 2T6 (CA) · D02 X285 (IE)
  /(?<![\p{L}\d])[a-z]{1,2}\d[a-z\d]? ?\d[a-z]{2}(?![\p{L}\d])/gu,
  /(?<![\p{L}\d])[a-z]\d[a-z] ?\d[a-z]\d(?![\p{L}\d])/gu,
  /(?<![\p{L}\d])[a-z]\d[\dw] ?[a-z\d]{4}(?![\p{L}\d])/gu,
  // Places that have no postcodes, after a street or a PO box.
  /(?<!\p{L})(?:hong kong|dubai|abu dhabi|sharjah|doha|macau)(?!\p{L})/gu,
];
/** How far from the street a postcode may be, and how much text is read. */
const ADDRESS_SPAN = 140;
const ADDRESS_SCAN_MAX = 40_000;

/** Does this visible text hold something written like a postal address, whoever's it is? */
export function looksLikePostalAddress(text: string | null | undefined): boolean {
  if (!text) return false;
  // A footer's address is at the end, so an oversized text keeps its tail.
  // The written and the folded text are read side by side, so they must line
  // up: İ is the one letter that lowercases to two.
  const cased = asWritten(text.slice(-ADDRESS_SCAN_MAX)).replace(/İ/g, "I");
  const folded = cased.toLowerCase();
  if (/〒 ?\d{3}-?\d{4}/u.test(folded)) return true;
  return (
    STREET_EVIDENCE.some((street, i) => hasStreetWithPostcode(folded, cased, street, i === 0)) ||
    STREET_SHAPE.some((street) => hasStreetWithPostcode(cased, cased, street, true, true))
  );
}

/** Words before a number that make it a reference, not a postcode. */
const NOT_A_POSTCODE = /(?<!\p{L})(?:sku|ref|code|id|no|page|order|invoice|build)[.:#]* ?$/iu;

/**
 * A street with a postcode near it. `strict`: a number followed by a
 * lower-case word is a count, not a postcode ("down the road to 10000 orders"),
 * unless the text has no capitals at all. `shape`: the street was told by its
 * capitals alone, so the postcode must sit in the same sentence, after a
 * capitalized word or a comma.
 */
function hasStreetWithPostcode(
  text: string,
  cased: string,
  street: RegExp,
  strict: boolean,
  shape = false,
): boolean {
  const checkCase = strict && /\p{Lu}/u.test(cased);
  for (const m of text.matchAll(street)) {
    if (shape && NOT_A_STREET.test(m[0])) continue;
    const end = m.index + m[0].length;
    const head = cased.slice(Math.max(0, m.index - 40), m.index);
    const near = `${head}|${cased.slice(end, end + ADDRESS_SPAN)}`;
    const low = near.toLowerCase();
    for (const postcode of POSTCODE) {
      for (const p of low.matchAll(postcode)) {
        const code = near.slice(p.index, p.index + p[0].length);
        if (checkCase && /^ \p{Ll}{2}/u.test(near.slice(p.index + code.length))) continue;
        // "2027 at" reads like a Dutch 2011 AB until you see the small letters.
        if (checkCase && /\d/.test(code) && /\p{Ll}/u.test(code)) continue;
        if (shape) {
          const between = m[0].slice(-5) + near.slice(head.length + 1, p.index);
          if (p.index < head.length || /\p{L}{4}\. |[:!?]/u.test(between)) continue;
          if (/(?<!\p{L})\p{Ll}\p{L}* ?$/u.test(between) || NOT_A_POSTCODE.test(between)) continue;
        }
        return true;
      }
    }
  }
  return false;
}

/** HTML's visible text (comments, `<style>` and `<script>` out, tags stripped). */
function htmlVisibleText(html: string): string {
  let s = stripDelimited(html, "<!--", "-->");
  for (const tag of ["style", "script"]) s = stripElementLinear(s, tag);
  // Each tag reads as a space, so `Main St<br>Springfield` keeps its words apart.
  return stripTagsLinear(s.replace(/</g, " <"));
}

function stripElementLinear(html: string, tag: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let i = 0;
  for (;;) {
    const open = lower.indexOf(`<${tag}`, i);
    if (open < 0) return out + html.slice(i);
    out += html.slice(i, open);
    const close = lower.indexOf(`</${tag}`, open);
    if (close < 0) return out;
    const gt = lower.indexOf(">", close);
    i = gt < 0 ? html.length : gt + 1;
  }
}

/**
 * Does the email show a postal address? Its visible text holds the
 * workspace's (street line enough) or one written out by hand, or it uses
 * `{{company_address}}`, which a template fills from the same setting.
 */
export function documentHasPostalAddress(
  doc: EmailDocument,
  companyAddress: string | null | undefined,
): boolean {
  if (/\{\{\s*company_address\s*\}\}/.test(JSON.stringify(doc.blocks))) return true;
  const all = leaves(doc)
    .flatMap((b) => (b.type === "html" ? [htmlVisibleText(b.html)] : leafTexts(b)))
    .join("\n");
  return textHasPostalAddress(all, companyAddress) || looksLikePostalAddress(all);
}

/**
 * A marketing template whose own link keeps our footer (and the address it
 * carries) off, and that doesn't show the address itself: "own", or "auto"
 * with a visible Unsubscribe link.
 */
export function templateOwnLinkNoAddress(
  doc: EmailDocument,
  companyAddress: string | null | undefined,
): boolean {
  if (doc.category !== "marketing") return false;
  if (documentAddsUnitpostFooter(doc)) return false;
  return !documentHasPostalAddress(doc, companyAddress);
}

/**
 * A raw-HTML marketing send with `unitpost_footer: "own"` and its link, whose
 * HTML doesn't show the address. `{{company_address}}` isn't filled in raw
 * HTML (prepareRawMarketing fills only the unsubscribe link), so it doesn't count.
 */
export function rawOwnLinkNoAddress(
  html: string | undefined,
  mode: UnitpostFooterMode | undefined,
  companyAddress: string | null | undefined,
): boolean {
  if (!html || rawMarketingAddsFooter(html, mode)) return false;
  const text = htmlVisibleText(html);
  return !textHasPostalAddress(text, companyAddress) && !looksLikePostalAddress(text);
}

/** Send-time words (API, SMTP, MCP), the same everywhere (ADR-0269). */
export const UNSUBSCRIBE_SEND_TEXT = {
  transactionalRaw:
    '`{{unsubscribe_url}}` only works in marketing email. Send with `category: "marketing"` (the recipient becomes a contact and the link works), or use your own link.',
  transactionalTemplate:
    "`{{unsubscribe_url}}` only works in marketing email. Mark the template as marketing (the recipient becomes a contact and the link works), or use your own link.",
  transactionalOptOut:
    'This email has an unsubscribe link but no `category`, so it goes out as transactional and Unitpost doesn\'t handle its opt-outs. For a newsletter or a promotion, send `category: "marketing"` and link to `{{unsubscribe_url}}`. If you handle opt-outs yourself, send `category: "transactional"` and a `List-Unsubscribe` header.',
  smtp: '{{unsubscribe_url}} only works in marketing email, and SMTP sends are transactional. Send it through the API with category "marketing" (the recipient becomes a contact and the link works), or use your own link.',
  footerAdded:
    'Our unsubscribe footer was added: your HTML has no link to `{{unsubscribe_url}}` that readers can see. Add `<a href="{{unsubscribe_url}}">Unsubscribe</a>` and ours steps aside.',
  ownLinkElsewhere: (href: string) =>
    `Our unsubscribe footer was added: your unsubscribe link goes to ${linkGoesTo(href)}, so readers see two ways out. Point it to \`{{unsubscribe_url}}\` and ours steps aside.`,
  ownLinkMissing:
    '`unitpost_footer` is "own", but the email has no link to `{{unsubscribe_url}}` (an `<a href="{{unsubscribe_url}}">` outside comments, `<style>` and `<script>`). Add one, or leave `unitpost_footer` out and Unitpost adds its footer.',
  ownTemplateLinkMissing:
    'The unsubscribe footer is "own", but the template has no link to `{{unsubscribe_url}}`. Add an Unsubscribe link or button (or an `<a href="{{unsubscribe_url}}">` in HTML), or use "auto" and Unitpost adds its footer.',
  ownLinkEmpty:
    '`unitpost_footer` is "own", but your link to `{{unsubscribe_url}}` has no words or image, so there is nothing to click. Write some (`<a href="{{unsubscribe_url}}">Unsubscribe</a>`), or leave `unitpost_footer` out and Unitpost adds its footer.',
  ownLinkHidden:
    '`unitpost_footer` is "own", but your link to `{{unsubscribe_url}}` is hidden with `display:none`. Show it, or leave `unitpost_footer` out and Unitpost adds its footer.',
  ownTemplateLinkEmpty:
    'The unsubscribe footer is "own", but the link to `{{unsubscribe_url}}` has no words or image, so there is nothing to click. Write some, or use "auto" and Unitpost adds its footer.',
  ownTemplateLinkHidden:
    'The unsubscribe footer is "own", but the link to `{{unsubscribe_url}}` is hidden with `display:none`. Show it, or use "auto" and Unitpost adds its footer.',
  ownOnTemplate:
    "`unitpost_footer` applies to raw `html` sends. A template uses its own setting: change it on the template.",
} as const;

/**
 * Does a send of this template add our footer? documentAddsUnitpostFooter,
 * plus the one draft it leaves out: `own` with no link yet, which gets ours
 * until the link is there (addsUnitpostFooter). `/v1`'s `unitpost_footer_added`.
 */
export function templateGetsUnitpostFooter(doc: EmailDocument): boolean {
  if (doc.category !== "marketing") return false;
  if (documentAddsUnitpostFooter(doc)) return true;
  return effectiveUnitpostFooter(doc) === "own" && ownLinkState(doc) !== "ok";
}
