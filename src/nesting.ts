import sanitizeHtmlLib from "sanitize-html";

import { stripTags } from "./linear-scans";

// Every read of customer or received HTML by sanitize-html goes through
// `sanitizeNested`, so the time it takes grows with the length of the HTML and
// not with its square.
//
// htmlparser2 keeps its open tags in an array with the newest first: a closing
// tag that matches none of them compares itself with all of them, and each tag
// opened moves all of them. 512 KB of "<b><b>…</i></i>…" took 7 s to clean and
// 10 s to turn into text, on the thread that serves everyone else.

/**
 * The most tags an email's HTML may hold open at once before the deepest are
 * left out. Chrome stops nesting at 512 and mailparser at 1,000. Email markup
 * stays far below, nested tables and long reply chains included.
 *
 * It has to stay under sanitize-html's own limit. From 2.19.0 on that stops at
 * 1,000 open tags and drops the rest of the input, words included; ours, reached
 * first, keeps them.
 */
export const MAX_OPEN_TAGS = 990;

class NestedTooDeep extends Error {}

/** `options` that stop the parse once more than `MAX_OPEN_TAGS` are open. */
function counting(options: sanitizeHtmlLib.IOptions): sanitizeHtmlLib.IOptions {
  let open = 0;
  return {
    ...options,
    onOpenTag: () => {
      // One more for a tag that holds none itself (`<br>`, `<style>`) at the
      // deepest level.
      if (++open > MAX_OPEN_TAGS + 1) throw new NestedTooDeep();
    },
    onCloseTag: () => {
      open--;
    },
  };
}

function tryNested(html: string, options: sanitizeHtmlLib.IOptions): string | null {
  try {
    return sanitizeHtmlLib(html, counting(options));
  } catch (err) {
    if (err instanceof NestedTooDeep) return null;
    throw err;
  }
}

/**
 * `sanitizeHtml(html, options)`, in time that grows with the length of the
 * HTML. The parser counts its own open tags, so HTML within the limit gets
 * exactly what sanitize-html returns. Past it the parse stops, the tags nested
 * too deep are left out (their text stays), and it runs once more.
 */
export function sanitizeNested(html: string, options: sanitizeHtmlLib.IOptions): string {
  return (
    tryNested(html, options) ??
    tryNested(flattenNesting(html), options) ??
    // Read by the parser in a way flattenNesting didn't foresee: the text alone.
    stripTags(html).replace(/</g, "&lt;").replace(/>/g, "&gt;")
  );
}

/** True when a parser would hold more than `MAX_OPEN_TAGS` tags of `html` open at once. */
export function nestsTooDeep(html: string): boolean {
  return tryNested(html, { allowedTags: [], allowedAttributes: {} }) === null;
}

const VOID_TAGS = new Set(
  (
    "area base basefont br col command embed frame hr img input isindex keygen link meta param " +
    "source track wbr"
  ).split(" "),
);

// Tags whose content a parser reads as text: nothing nests in them, and without
// the tag that content (CSS, a script) would read as the email's own words.
const TEXT_TAGS = new Set("iframe noembed noframes script style textarea title xmp".split(" "));

// Tags people leave unclosed, and what an opening one closes when it is the
// innermost (htmlparser2's rules for them).
const CLOSES = new Map([
  ["p", ["p"]],
  ["li", ["li"]],
  ["tr", ["tr", "th", "td"]],
  ["td", ["thead", "th", "td"]],
  ["th", ["th"]],
]);

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13);
const isLetter = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90);

/** Past the `>` that ends the tag whose name ends at `i`, or -1. A `>` inside a quoted value is text. */
function tagEnd(html: string, i: number): number {
  let value = false; // right after an "=", where a quote opens a value
  for (; i < html.length; i++) {
    const c = html.charCodeAt(i);
    if (c === 62) return i + 1;
    if (value && (c === 34 || c === 39)) {
      i = html.indexOf(html[i]!, i + 1);
      if (i === -1) return -1;
    }
    if (!isSpace(c)) value = c === 61;
  }
  return -1;
}

/**
 * `html` without the tags nested deeper than `max` and without closing tags
 * that close nothing, in one pass. Each tag it keeps open is closed, so a
 * parser never holds more open than this does. Only for HTML already past the
 * limit: what comes back is parsed and sanitized like any other.
 */
export function flattenNesting(html: string, max = MAX_OPEN_TAGS): string {
  // The open tags, oldest first, those left out included.
  const stack: { name: string; kept: boolean }[] = [];
  const open = new Map<string, number>();
  const out: string[] = [];
  let copied = 0;

  const closeInnermost = (): string => {
    const { name, kept } = stack.pop()!;
    open.set(name, open.get(name)! - 1);
    if (kept) out.push(`</${name}>`);
    return name;
  };

  for (let lt = html.indexOf("<"); lt !== -1;) {
    const next = html.charCodeAt(lt + 1);
    const closing = next === 47;
    const nameAt = closing ? lt + 2 : lt + 1;
    if (!isLetter(html.charCodeAt(nameAt))) {
      // A comment, a doctype, or a "<" that is text.
      const until = html.startsWith("<!--", lt)
        ? "-->"
        : next === 33 || next === 63 || closing
          ? ">"
          : "";
      const at = html.indexOf(until, lt + 1);
      if (at === -1) break; // never ends: nothing after it is a tag
      lt = html.indexOf("<", at + until.length);
      continue;
    }
    let nameEnd = nameAt + 1;
    for (; nameEnd < html.length; nameEnd++) {
      const c = html.charCodeAt(nameEnd);
      if (c === 62 || c === 47 || isSpace(c)) break;
    }
    const end = closing ? html.indexOf(">", nameEnd) + 1 : tagEnd(html, nameEnd);
    if (end <= 0) break;
    const name = html.slice(nameAt, nameEnd).toLowerCase();

    if (!VOID_TAGS.has(name)) {
      out.push(html.slice(copied, lt));
      copied = end;
      if (!closing) {
        const closes = CLOSES.get(name);
        while (closes && stack.length > 0 && closes.includes(stack[stack.length - 1]!.name)) {
          closeInnermost();
        }
        const kept = stack.length < max || TEXT_TAGS.has(name);
        if (kept) copied = lt; // as written
        stack.push({ name, kept });
        open.set(name, (open.get(name) ?? 0) + 1);
      } else if (open.get(name)) {
        while (closeInnermost() !== name);
      }
    }
    lt = html.indexOf("<", end);
  }
  out.push(html.slice(copied));
  while (stack.length > 0) closeInnermost();
  return out.join("");
}
