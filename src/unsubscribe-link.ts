// The unsubscribe-link rule for marketing email (ADR-0269, simplified by the
// owner on 2026-12-18). A template's `unitpostFooter` setting:
//
//   auto   (default) Our footer is added unless the email has one of OUR
//          unsubscribe components (an Unsubscribe link or button, or a text
//          link, to {{unsubscribe_url}}) that a reader sees.
//   always Ours is added too.
//   own    Ours is never added: the customer keeps their own visible link.
//          The email must hold a real `<a href>` to {{unsubscribe_url}}
//          (saves and sends without one are refused).
//
// Pasted HTML, Code mode, HTML blocks and raw-HTML sends are never judged
// for visibility: there our footer stays unless the customer chooses `own`.
// The per-recipient decision runs while the body renders (a branch not taken
// for the recipient doesn't count, a label filled blank doesn't either).
//
// One decision (addsUnitpostFooter), used by the renderer (per recipient),
// the raw-HTML marketing send, the test send, the editor's footer zone, the
// API's `unsubscribe_link_found` and the campaign summary. Every scan here is
// linear (F-33): no regex with nested or adjacent quantifiers runs over a
// whole body, and the HTML scan keeps no element stack.

import type { Block, ColumnChild, EmailDocument, LeafBlock, SectionChild } from "./schema";
import { forEachBlockDeep, isLogicBlock, logicChildren } from "./logic-blocks";
import { scanOpenTags, stripDelimited } from "./linear-scans";
import { decodeCharacterReferences } from "./entities";
import { blockBodyEnd, findClose } from "./template-language/lexer";

/** The template setting: `auto` (ours unless our Unsubscribe link shows), `always` (ours too), `own` (never ours; the email links to {{unsubscribe_url}} itself). */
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

function cleanVariableHrefs(html: string): string {
  return html.replace(
    /(\shref\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi,
    (all, lead: string, dq?: string, sq?: string, bare?: string) => {
      const raw = (dq ?? sq ?? bare) as string;
      const next = normalizeVariableHref(raw);
      if (next === raw) return all;
      return sq !== undefined ? `${lead}'${next}'` : `${lead}"${next}"`;
    },
  );
}

// Strings that may hold a mangled `{{variable}}` href: worth a walk.
const MANGLED_HINT_RE = /%7b|&#|&lbrace;|\{\{\{/i;
const normalizedDocs = new WeakMap<EmailDocument, EmailDocument>();

/**
 * The document with every link address (`href`, a text run's `link`, an
 * HTML block's `href="…"`) cleaned up as normalizeVariableHref does, so a
 * `{{variable}}` link fills, and counts as the unsubscribe link, however it
 * was typed or imported. Returns the same object when nothing changes, and
 * caches per document: a campaign renders one document many times.
 */
export function normalizeDocumentHrefs(doc: EmailDocument): EmailDocument {
  const cached = normalizedDocs.get(doc);
  if (cached) return cached;
  let out = doc;
  if (MANGLED_HINT_RE.test(JSON.stringify(doc.blocks))) {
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
      let copy: Record<string, unknown> | undefined;
      for (const [k, x] of Object.entries(o)) {
        let y: unknown;
        if (typeof x === "string") {
          y =
            k === "href" || k === "link"
              ? normalizeVariableHref(x)
              : k === "html" && isHtml
                ? normalizeVariableHrefs(x)
                : x;
        } else y = walk(x);
        if (y !== x) (copy ??= { ...o })[k] = y;
      }
      return copy ?? v;
    };
    const blocks = walk(doc.blocks) as EmailDocument["blocks"];
    if (blocks !== doc.blocks) out = { ...doc, blocks };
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
// Raw HTML is never judged for visibility (owner 2026-12-18, "simpler rule"):
// a style, a stylesheet or a class can hide anything, and no linear scan can
// be a CSS engine. HTML only answers "is there a real `<a href>` to the
// recipient's link?", for the explicit `own` choice. Everything else about
// the footer is decided on our own components (below).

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

const WS = /\s/;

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
    while (i < n && (WS.test(s[i]!) || s[i] === "/")) i++;
    if (i >= n) return { attrs, end: n };
    if (s[i] === ">") return { attrs, end: i + 1 };
    const nameStart = i;
    while (i < n && !WS.test(s[i]!) && s[i] !== "/" && s[i] !== ">" && s[i] !== "=") i++;
    // A stray `=` with no name before it is part of the next name, as in HTML.
    if (i === nameStart) i++;
    const name = s.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < n && WS.test(s[j]!)) j++;
    let value = "";
    if (s[j] === "=") {
      j++;
      while (j < n && WS.test(s[j]!)) j++;
      const q = s[j];
      if (q === '"' || q === "'") {
        const close = s.indexOf(q, j + 1);
        value = s.slice(j + 1, close < 0 ? n : close);
        i = close < 0 ? n : close + 1;
      } else {
        let k = j;
        while (k < n && !WS.test(s[k]!) && s[k] !== ">") k++;
        value = s.slice(j, k);
        i = k;
      }
    }
    if (name && !attrs.has(name)) attrs.set(name, value);
  }
}

/**
 * The href of every `<a>` a mail client would show as a link, decoded: not
 * inside a comment, an Outlook-only `<!--[if mso]>` block, CDATA,
 * `<script>`, `<style>`, `<template>`, `<textarea>`, `<title>`, `<head>`…
 * (an `[if !mso]` block's content counts: every other client shows it; so
 * does a "downlevel-revealed" `<![if …]>`, a bogus comment to every client
 * but Outlook).
 * The first `href` of a tag counts, as in a browser. One pass, no stack:
 * linear in the HTML (promotion audit F5, E-05, E-06, E-12).
 */
export function anchorHrefs(html: string): string[] {
  const out: string[] = [];
  if (!html) return out;
  const s = html;
  const n = s.length;
  let i = 0;
  while (i < n) {
    const lt = s.indexOf("<", i);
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
    if (c === "!" || c === "?" || c === "/") {
      const end = s.indexOf(">", lt + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    let k = lt + 1;
    while (k < n && /[A-Za-z0-9:-]/.test(s[k]!)) k++;
    if (k === lt + 1 || !/[A-Za-z]/.test(c ?? "")) {
      i = lt + 1; // a stray `<`
      continue;
    }
    const name = s.slice(lt + 1, k).toLowerCase();
    const tag = readTag(s, k);
    i = tag.end;
    if (name === "a") {
      const href = tag.attrs.get("href");
      if (href !== undefined) out.push(decodeCharacterReferences(href).trim());
    } else if (SKIPPED_CONTENT.has(name)) {
      const close = indexOfAsciiCi(s, `</${name}`, i);
      i = close < 0 ? n : close;
    }
  }
  return out;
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
 * (anchorHrefs)? With `unsubscribeUrl` (a send), only that exact URL counts:
 * the unfilled token is a dead link there (E-07). Without one (an unrendered
 * preview), the token itself counts, `| raw` only where template logic fills
 * it (`templateLogic`). The link's words, look and visibility are not
 * checked: that is what choosing your own link (`own`) promises.
 */
export function hasUnsubscribeLink(
  html: string,
  unsubscribeUrl?: string,
  opts: { templateLogic?: boolean } = {},
): boolean {
  if (!html) return false;
  const url = unsubscribeUrl?.trim();
  const live = url && !isUnsubscribeToken(url) ? url : undefined;
  return anchorHrefs(html).some((href) =>
    live ? href === live : isOwnToken(normalizeVariableHref(href), opts.templateLogic === true),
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
 * `{{unsubscribe_url | raw}}` in a template-logic (v2) document. In a v1
 * document `| raw` isn't filled, so it is a dead link (F7-7).
 */
export function linksToUnsubscribeUrl(
  href: string | undefined | null,
  doc: Pick<EmailDocument, "language">,
): boolean {
  if (!href) return false;
  return isOwnToken(normalizeVariableHref(href), usesTemplateLogic(doc));
}

// ------------------------------------------------- our unsubscribe links --
//
// Under `auto` our footer steps aside only for one of OUR unsubscribe
// components (owner 2026-12-18): a Button or Link block, or a linked run of a
// Text, Heading or List block, whose address is {{unsubscribe_url}}, that a
// reader sees: its block and the sections around it aren't hidden by their
// settings, Custom CSS or classes, and its words aren't blank once filled for
// the recipient. Image, Markdown and HTML blocks never count (HTML is pasted
// markup we don't guess about): with those, choose `own`.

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

/** Does a block's Custom CSS hide it? A short list of what hides a block, not a CSS engine. */
function cssHides(css: string | undefined | null): boolean {
  if (!css) return false;
  const decls = new Map<string, string>();
  for (const d of stripDelimited(css, "/*", "*/")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/!important/g, "")
    .split(";")) {
    const c = d.indexOf(":");
    if (c > 0) decls.set(d.slice(0, c), d.slice(c + 1));
  }
  const tiny = (p: string) => tinyLength(decls.get(p), 2);
  const color = decls.get("color");
  return (
    decls.get("display") === "none" ||
    decls.get("visibility") === "hidden" ||
    decls.get("visibility") === "collapse" ||
    decls.get("mso-hide") === "all" ||
    cssNumber(decls.get("opacity")) < 0.1 ||
    tinyLength(decls.get("font-size"), 3) ||
    /^0(?:[^.\d]|$)/.test(decls.get("font") ?? "x") ||
    color === "transparent" ||
    /^rgba\(.*,0(?:\.0*)?\)$/.test(color ?? "") ||
    cssNumber(decls.get("text-indent")) <= -999 ||
    (decls.get("position") === "absolute" &&
      (cssNumber(decls.get("left")) <= -999 || cssNumber(decls.get("top")) <= -999)) ||
    /scale\(0/.test(decls.get("transform") ?? "") ||
    (decls.get("overflow") === "hidden" &&
      ["height", "max-height", "width", "max-width"].some(tiny))
  );
}

type Styled = { className?: string | null; customCss?: string | null };
const styleHides = (b: Styled) => classHides(b.className) || cssHides(b.customCss);

/** A Button or Link block that draws its words unreadably (size, or text on its own colour). */
function blockLookHides(b: LeafBlock): boolean {
  if (b.type === "button") {
    if (b.fontSize !== undefined && b.fontSize < 3) return true;
    const bg = b.backgroundColor?.trim().toLowerCase();
    return Boolean(bg) && bg === b.textColor?.trim().toLowerCase();
  }
  if (b.type === "link") return b.fontSize < 3 || b.color?.trim().toLowerCase() === "transparent";
  return false;
}

/** The words of each of a leaf's links to {{unsubscribe_url}} (empty when none is ours). */
function ownLinkLabels(b: LeafBlock, doc: EmailDocument): string[] {
  const runs = (content: { text: string; marks?: { link?: string; color?: string } }[] = []) =>
    content
      .filter(
        (r) =>
          linksToUnsubscribeUrl(r.marks?.link, doc) &&
          r.marks?.color?.trim().toLowerCase() !== "transparent",
      )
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

const ownLinkLeafCache = new WeakMap<EmailDocument, Set<LeafBlock>>();

/**
 * The leaves of a document that are our unsubscribe components and aren't
 * hidden by their own or an enclosing section's settings, Custom CSS or
 * classes. Every logic branch included. A Simple email draws its lines
 * without any of those, so only its own lines count, unstyled. Cached per
 * document (a campaign renders one document many times).
 */
function ownLinkLeaves(doc: EmailDocument): Set<LeafBlock> {
  const cached = ownLinkLeafCache.get(doc);
  if (cached) return cached;
  const out = new Set<LeafBlock>();
  // A Simple email draws every block as a plain line, without styles.
  const simple = doc.compositionMode === "simple";
  const walk = (blocks: readonly (Block | SectionChild | ColumnChild)[], hidden: boolean) => {
    for (const raw of blocks) {
      const b = raw as Block;
      if (isLogicBlock(b)) {
        walk(logicChildren(b), hidden);
        continue;
      }
      if (b.type === "section") {
        walk(b.children, hidden || (!simple && styleHides(b)));
        continue;
      }
      if (b.type === "row") {
        const rowHidden = hidden || (!simple && styleHides(b));
        for (const col of b.columns)
          walk(col.children, rowHidden || (!simple && styleHides(col as Styled)));
        continue;
      }
      const leaf = b as LeafBlock;
      if (!simple && (hidden || styleHides(leaf as Styled) || blockLookHides(leaf))) continue;
      if (ownLinkLabels(leaf, doc).length) out.add(leaf);
    }
  };
  walk(doc.blocks, false);
  ownLinkLeafCache.set(doc, out);
  return out;
}

/**
 * Per recipient: while a renderer draws a document, it shows each leaf it
 * renders to `visit` with that recipient's fill; `shown` turns true once one
 * of our unsubscribe components rendered with words (render.ts,
 * render-simple.ts). A branch not taken for the recipient is never visited.
 */
export type OwnUnsubscribeLinkTracker = {
  shown: boolean;
  visit(block: unknown, fill: { text(source: string): string }): void;
};

export function ownUnsubscribeLinkTracker(rawDoc: EmailDocument): OwnUnsubscribeLinkTracker {
  const doc = normalizeDocumentHrefs(rawDoc);
  const leaves = ownLinkLeaves(doc);
  // A Simple email renders some blocks as new lines (a Button flattened into
  // a linked line), so there the line itself is judged: it has no styles.
  const simple = doc.compositionMode === "simple";
  const tracker: OwnUnsubscribeLinkTracker = {
    shown: false,
    visit(block, fill) {
      if (tracker.shown || !(simple || leaves.has(block as LeafBlock))) return;
      if (ownLinkLabels(block as LeafBlock, doc).some((l) => labelShows(fill.text(l))))
        tracker.shown = true;
    },
  };
  return tracker;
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
      return b.href ? [b.href] : [];
    case "markdown":
      return markdownHrefs(b.markdown);
    case "html":
      return anchorHrefs(normalizeVariableHrefs(b.html));
    default:
      return [];
  }
}

// Stands in for the recipient's link while an HTML block is checked the way
// a send reads it: the token filled first, then the links read.
const FILLED_LINK = "https://unsubscribe.invalid/filled";

/** Does an HTML block link to {{unsubscribe_url}} once it is filled as a send fills it? */
function htmlLinksToUnsubscribeUrl(html: string, doc: Pick<EmailDocument, "language">): boolean {
  if (!mentionsUnsubscribeToken(html)) return false;
  const token = usesTemplateLogic(doc) ? TOKEN_RE : PLAIN_TOKEN_RE;
  const filled = normalizeVariableHrefs(html).replace(new RegExp(token.source, "g"), FILLED_LINK);
  return anchorHrefs(filled).some((h) => h === FILLED_LINK);
}

// `[label](href)`: the href of each Markdown link, read without a regex.
function markdownHrefs(md: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = md.indexOf("](", from);
    if (at < 0) return out;
    const end = md.indexOf(")", at + 2);
    if (end < 0) return out;
    // `[](…)`, an empty label, renders no link.
    if (md[at - 1] !== "[") out.push(md.slice(at + 2, end).trim());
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
 * campaign summary: does the email have one of our unsubscribe components
 * (ownLinkLeaves) with words? Every logic branch counts, and a label made of
 * `{{variables}}` counts as written; the send decides per recipient with the
 * same rule (ownUnsubscribeLinkTracker).
 */
export function documentHasUnsubscribeLink(rawDoc: EmailDocument): boolean {
  return unsubscribeLinkBlockId(rawDoc) !== null;
}

/** The id of the first of our unsubscribe components with words (the editor's "Select link"), or null. */
export function unsubscribeLinkBlockId(rawDoc: EmailDocument): string | null {
  const doc = normalizeDocumentHrefs(rawDoc);
  for (const leaf of ownLinkLeaves(doc)) {
    if (ownLinkLabels(leaf, doc).some(labelShows)) return leaf.id ?? null;
  }
  return null;
}

/**
 * Under `own`: does the email link to {{unsubscribe_url}} at all, in any
 * block (an HTML block's real `<a href>` included, anchorHrefs)? Visibility
 * isn't checked: choosing your own link means you keep it visible.
 */
export function documentLinksToUnsubscribeUrl(rawDoc: EmailDocument): boolean {
  const doc = normalizeDocumentHrefs(rawDoc);
  return leaves(doc).some((b) =>
    b.type === "html"
      ? htmlLinksToUnsubscribeUrl(b.html, doc)
      : leafHrefs(b).some((h) => linksToUnsubscribeUrl(h, doc)),
  );
}

/**
 * The reason a document can't be saved with its footer setting, or null:
 * a marketing email set to `own` must link to {{unsubscribe_url}} itself
 * (documentLinksToUnsubscribeUrl). The API answers 422 with it.
 */
export function unitpostFooterProblem(doc: EmailDocument): string | null {
  if (doc.category !== "marketing" || doc.unitpostFooter !== "own") return null;
  return documentLinksToUnsubscribeUrl(doc) ? null : UNSUBSCRIBE_SEND_TEXT.ownTemplateLinkMissing;
}

/**
 * The document with its footer rule written out (the editor pins it at load):
 * a document saved before the rule gets the one it renders with now.
 */
export function withPinnedUnitpostFooter(doc: EmailDocument): EmailDocument {
  return doc.unitpostFooter ? doc : { ...doc, unitpostFooter: effectiveUnitpostFooter(doc) };
}

const mentionCache = new WeakMap<EmailDocument, boolean>();

/** Does the document mention the token anywhere (a link, text, a comment)? Cached per document. */
export function documentMentionsUnsubscribeToken(doc: EmailDocument): boolean {
  const cached = mentionCache.get(doc);
  if (cached !== undefined) return cached;
  // A link typed as entities, percent-encoded or in triple braces counts too.
  const out = mentionsUnsubscribeToken(JSON.stringify(normalizeDocumentHrefs(doc).blocks));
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
    mentionsUnsubscribeToken(blocks) ||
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
 * The template's footer setting as it applies. A document saved before the
 * setting existed (no `unitpostFooter`) keeps yesterday's behaviour: ours is
 * always added when it already mentions the token, so no email changes on
 * release day even where the release backfill didn't run (ADR-0269). Every
 * save from Unitpost writes the setting explicitly.
 */
export function effectiveUnitpostFooter(doc: EmailDocument): UnitpostFooterMode {
  if (doc.unitpostFooter) return doc.unitpostFooter;
  return documentMentionsUnsubscribeToken(doc) ? "always" : "auto";
}

/**
 * THE footer decision (ADR-0269, owner 2026-12-18), shared by the renderer
 * (per recipient), the raw-HTML marketing send, the test send, the editor,
 * the API and the campaign summary, so they never disagree:
 *
 * - never for transactional;
 * - `always`: always;
 * - `auto` (the default): unless one of our unsubscribe components shows
 *   (`ownLinkShown`: ownUnsubscribeLinkTracker per recipient,
 *   documentHasUnsubscribeLink statically);
 * - `own`: never, as long as the body links to the recipient's
 *   {{unsubscribe_url}} with a real `<a href>` (hasUnsubscribeLink, no
 *   visibility guess). Without one we add ours anyway: no email goes out
 *   with no way to unsubscribe.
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
  const mode = effectiveUnitpostFooter(doc);
  if (mode === "always") return true;
  if (mode === "own") {
    if (bodyHtml === undefined) return false;
    return !hasUnsubscribeLink(bodyHtml, unsubscribeUrl, {
      templateLogic: usesTemplateLogic(doc),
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
 * A raw-HTML marketing send (POST /email with `category: "marketing"`): our
 * footer is added unless the caller chose `own` and the HTML, as filled for
 * the recipient, has a real `<a href>` to their link. Raw HTML has none of
 * our components, so `auto` and `always` both add it (prepareRawMarketing,
 * and the API's notice, read this one answer: E-11).
 */
export function rawMarketingAddsFooter(
  html: string | undefined,
  mode: UnitpostFooterMode | undefined,
  unsubscribeUrl?: string,
): boolean {
  if (mode !== "own" || !html) return true;
  return !hasUnsubscribeLink(html, unsubscribeUrl);
}

// ----------------------------------------------------------- warnings --

export type UnsubscribeHintRule =
  | "unsubscribe-token-as-text"
  | "unsubscribe-token-in-url"
  | "unsubscribe-link-not-ours"
  | "own-unsubscribe-link"
  | "no-postal-address"
  | "footer-in-body";

export type UnsubscribeHint = {
  rule: UnsubscribeHintRule;
  message: string;
  blockId: string | null;
};

// Words people put on their own opt-out link.
const OPT_OUT_WORDS =
  /^(?:click here to )?(?:unsubscribe|opt[ -]?out|manage (?:your )?(?:email |subscription )?preferences|update (?:your )?preferences|email preferences)\b/i;

/** The plain words of each message, so every surface says the same. */
export const UNSUBSCRIBE_HINT_TEXT = {
  tokenAsText: "{{unsubscribe_url}} is text, not a link, so our footer is added. Make it a link.",
  tokenInUrl:
    "{{unsubscribe_url}} is inside another address, so our footer is added. Make it the whole link.",
  linkNotOurs:
    'Your link is in HTML, Markdown or an image, so our footer is added. Use an Unsubscribe link block, or "Only my own link".',
  ownLink: (label: string) =>
    `"${label}" points elsewhere, so opt-outs miss Unitpost. Point it to {{unsubscribe_url}}.`,
  noAddress: "Add a postal address to your footer. Marketing law requires it.",
  doubleFooter:
    "Your email has its own unsubscribe link and our footer too (Always add Unitpost footer).",
} as const;

/**
 * The editor's no-link hint and the found-link status, the same words
 * everywhere. "Unsubscribe footer", never bare "Unitpost footer": the
 * "Sent with Unitpost" mark right above the row is branding, added either way
 * (core E2E 2026-12-18, U-4).
 */
export const UNSUBSCRIBE_STATUS_TEXT = {
  linkFound: "Your email has its own Unsubscribe link, so our unsubscribe footer isn't added.",
  linkFoundAlways:
    "Your email has its own Unsubscribe link, and our unsubscribe footer is also added.",
  own: "Using your own unsubscribe link. Keep it visible.",
  /** "Only my own link" with no link yet: ours isn't shown, publishing needs one. */
  ownNoLink:
    "Only my own link: our unsubscribe footer isn't added, so add an Unsubscribe link (Insert → Unsubscribe link) before you publish. Until then, a test send adds ours.",
  noLink:
    "Using your own footer? Add an Unsubscribe link (Insert → Unsubscribe link) and ours steps aside.",
  /** "Always add Unitpost footer" and no link of its own: ours never steps aside here. */
  alwaysNoLink: "Always add Unitpost footer: our unsubscribe footer is added to this email.",
  /** The editor's words for a publish refused under "own" (UNSUBSCRIBE_SEND_TEXT.ownTemplateLinkMissing over the API). */
  ownLinkMissing:
    'The footer setting is "Only my own link", but the email has no Unsubscribe link. Add one (Insert → Unsubscribe link, or a link to {{unsubscribe_url}} in HTML), or choose "Automatic" and we add our unsubscribe footer.',
} as const;

/**
 * An editor-facing error: the API's refusal of an "own" template with no
 * link, said with the editor's labels instead of `own` / `auto`. Any other
 * message is returned as it is.
 */
export function editorUnsubscribeMessage(message: string): string {
  return message.replace(
    UNSUBSCRIBE_SEND_TEXT.ownTemplateLinkMissing,
    UNSUBSCRIBE_STATUS_TEXT.ownLinkMissing,
  );
}

/**
 * The Unsubscribe footer setting's choices in the editor (owner 2026-12-18):
 * a short label each, and the line under the Select for the chosen one.
 * Docs and guides use the same labels.
 */
export const UNITPOST_FOOTER_MODE_TEXT: Record<
  UnitpostFooterMode,
  { label: string; help: string }
> = {
  auto: {
    label: "Automatic",
    help: "We add the Unitpost footer unless your email has an Unsubscribe link block.",
  },
  always: {
    label: "Always add Unitpost footer",
    help: "Our footer is added even if your email has its own link.",
  },
  own: {
    label: "Only my own link",
    help: "Our footer is never added. Your email must link to {{unsubscribe_url}}.",
  },
};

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
    case "html":
      return visibleAnchors(normalizeVariableHrefs(b.html));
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
  const blocks = leaves(doc);
  const mode = effectiveUnitpostFooter(doc);
  const anyLink = documentLinksToUnsubscribeUrl(doc);
  // What drops our footer: one of our components under `auto`, any real link under `own`.
  const linked = mode === "own" ? anyLink : documentHasUnsubscribeLink(doc);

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
  // Under `auto`, a link to the token that isn't one of our components (HTML,
  // Markdown, an image, a hidden or blank one): ours is still added.
  if (!linked && anyLink && mode === "auto") {
    const at = blocks.find((b) => leafHrefs(b).some((h) => linksToUnsubscribeUrl(h, norm)));
    out.push({
      rule: "unsubscribe-link-not-ours",
      message: UNSUBSCRIBE_HINT_TEXT.linkNotOurs,
      blockId: at?.id ?? null,
    });
  }
  // (b) A link that reads like an opt-out but points elsewhere.
  for (const b of blocks) {
    const own = leafLinks(b).find(
      (l) => OPT_OUT_WORDS.test(l.text.trim()) && !mentionsUnsubscribeToken(l.href),
    );
    if (own) {
      out.push({
        rule: "own-unsubscribe-link",
        message: UNSUBSCRIBE_HINT_TEXT.ownLink(own.text.trim()),
        blockId: b.id,
      });
      break;
    }
  }
  // (a) Our footer is off and the body has no postal address.
  if (linked && mode !== "always") {
    if (!documentHasPostalAddress(doc, opts.companyAddress))
      out.push({
        rule: "no-postal-address",
        message: UNSUBSCRIBE_HINT_TEXT.noAddress,
        blockId: null,
      });
  }
  // Their footer and ours, both on purpose: say so once.
  if (anyLink && mode === "always") {
    out.push({
      rule: "footer-in-body",
      message: UNSUBSCRIBE_HINT_TEXT.doubleFooter,
      blockId: null,
    });
  }
  return out;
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
  return decodeCharacterReferences(s).toLowerCase().replace(/\s+/g, " ").trim();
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
 * Does the email show the workspace's postal address? Its visible text holds
 * it (street line enough), or it uses `{{company_address}}`, which a
 * template fills from the same setting.
 */
export function documentHasPostalAddress(
  doc: EmailDocument,
  companyAddress: string | null | undefined,
): boolean {
  if (/\{\{\s*company_address\s*\}\}/.test(JSON.stringify(doc.blocks))) return true;
  const all = leaves(doc)
    .flatMap((b) => (b.type === "html" ? [htmlVisibleText(b.html)] : leafTexts(b)))
    .join("\n");
  return textHasPostalAddress(all, companyAddress);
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
  return !textHasPostalAddress(htmlVisibleText(html), companyAddress);
}

/** Send-time words (API, SMTP, MCP), the same everywhere (ADR-0269). */
export const UNSUBSCRIBE_SEND_TEXT = {
  transactionalRaw:
    '`{{unsubscribe_url}}` only works in marketing email. Send with `category: "marketing"` (the recipient becomes a contact and the link works), or use your own link.',
  transactionalTemplate:
    "`{{unsubscribe_url}}` only works in marketing email. Mark the template as marketing (the recipient becomes a contact and the link works), or use your own link.",
  smtp: '{{unsubscribe_url}} only works in marketing email, and SMTP sends are transactional. Send it through the API with category "marketing" (the recipient becomes a contact and the link works), or use your own link.',
  footerAdded:
    'Our unsubscribe footer was added under your HTML. To send only your own, link to `{{unsubscribe_url}}` and send with `unitpost_footer: "own"`.',
  ownLinkMissing:
    '`unitpost_footer` is "own", but the email has no link to `{{unsubscribe_url}}` (an `<a href="{{unsubscribe_url}}">` outside comments, `<style>` and `<script>`). Add one, or use "auto" and Unitpost adds its footer.',
  ownTemplateLinkMissing:
    'The unsubscribe footer is "own", but the template has no link to `{{unsubscribe_url}}`. Add an Unsubscribe link or button (or an `<a href="{{unsubscribe_url}}">` in HTML), or use "auto" and Unitpost adds its footer.',
  ownOnTemplate:
    "`unitpost_footer` applies to raw `html` sends. A template uses its own setting: change it on the template.",
} as const;
