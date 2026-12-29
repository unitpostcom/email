// Linear-time replacements for regexes on the render path that backtracked on
// long runs of whitespace (F-33, 2026-12-09). Each function reads exactly what
// the regex it replaced read: linear-scans.test.ts compares the two on
// generated input, and times both on long runs. Internal: `public.ts` does not
// re-export this module, so nothing here is part of the npm surface.

const WS = /\s/;

// ----- custom CSS backgrounds -----------------------------------------------------

// One customCss declaration as a background layer: [property, value,
// important], or null for any other declaration. It replaced
//   /^\s*(background(?:-color|-image)?)\s*:\s*(.*?)\s*(!important)?\s*$/i
// which backtracked cubically: "background: red", 8,000 spaces and one more
// character took 100 s to render. The small regexes below have no nested or
// adjacent quantifiers, so each is linear; their `i` flag matches the old
// regex's case rules exactly (ASCII only: "bac\u212Aground", with a Kelvin
// sign, is not a background).
const BG_PROP_RE = /^background(?:-color|-image)?$/i;
const IMPORTANT_END_RE = /!important$/i;
const LINE_TERMINATOR_RE = /[\n\r\u2028\u2029]/;
export function parseBackgroundDecl(
  decl: string,
): [prop: string, value: string, important: boolean] | null {
  const colon = decl.indexOf(":");
  if (colon < 0) return null;
  const prop = decl.slice(0, colon).trim();
  if (!BG_PROP_RE.test(prop)) return null;
  let value = decl.slice(colon + 1).trim();
  let important = false;
  if (IMPORTANT_END_RE.test(value)) {
    important = true;
    value = value.slice(0, -"!important".length).trimEnd();
  }
  // The regex's `.` stops at a line break: a value spanning lines read as no
  // background declaration at all.
  if (LINE_TERMINATOR_RE.test(value)) return null;
  return [prop, value, important];
}

// ----- tag-shaped tokens in Simple text ---------------------------------------------

/** A tag-shaped token: [whole, "/" or "", name, attributes, "/" or ""]. */
export type TagMatch = [
  whole: string,
  closing: string,
  name: string,
  attrs: string,
  selfClosing: string,
] & { index: number };

const NAME_START = /[a-zA-Z]/;
const NAME_CHAR = /[a-zA-Z0-9]/;

/**
 * Every match of
 *   /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*?)?)\s*(\/?)>/g
 * in `text`, as `matchAll` returned them, in linear time. The regex's three
 * whitespace quantifiers backtracked cubically on an unclosed tag: "<a",
 * 4,000 spaces and "<>" took 13.5 s.
 *
 * Why this is the same: no part of the regex can hold "<" or ">", so a match
 * starting at a "<" ends at the first ">" after it, with no "<" between.
 * The name is the whole letter-and-digit run (nothing after it may start
 * with one). The rest, R, up to the ">" matches `(?:\s+[^<>]*?)?\s*\/?`
 * exactly when it is empty, is "/", or starts with whitespace. In the last
 * case the lazy attribute group stops as early as it can, so it takes all of
 * R except its longest tail matching `\s*\/?$`, and never less than R's
 * leading whitespace run.
 */
export function scanTags(text: string): TagMatch[] {
  const out: TagMatch[] = [];
  let from = 0;
  for (;;) {
    const lt = text.indexOf("<", from);
    if (lt < 0) return out;
    from = lt + 1;
    let i = lt + 1;
    const closing = text[i] === "/" ? "/" : "";
    if (closing) i++;
    if (i >= text.length || !NAME_START.test(text[i]!)) continue;
    const nameStart = i;
    i++;
    while (i < text.length && NAME_CHAR.test(text[i]!)) i++;
    const name = text.slice(nameStart, i);
    // The end: the first "<" or ">" after the name.
    let end = i;
    while (end < text.length && text[end] !== "<" && text[end] !== ">") end++;
    if (end >= text.length || text[end] === "<") {
      from = end; // no tag ends before the next "<": resume there
      continue;
    }
    const rest = text.slice(i, end);
    let attrs: string;
    let selfClosing: string;
    if (rest === "") {
      attrs = "";
      selfClosing = "";
    } else if (rest === "/") {
      attrs = "";
      selfClosing = "/";
    } else if (WS.test(rest[0]!)) {
      // Leading whitespace run, kept whole in the attribute group.
      let lead = 0;
      while (lead < rest.length && WS.test(rest[lead]!)) lead++;
      // The longest tail matching \s*\/?$ after that run.
      let cut = rest.length;
      if (cut > lead && rest[cut - 1] === "/") {
        cut--;
        selfClosing = "/";
      } else {
        selfClosing = "";
      }
      while (cut > lead && WS.test(rest[cut - 1]!)) cut--;
      attrs = rest.slice(0, cut);
    } else {
      from = end + 1;
      continue;
    }
    const whole = text.slice(lt, end + 1);
    out.push(Object.assign([whole, closing, name, attrs, selfClosing], { index: lt }) as TagMatch);
    from = end + 1;
  }
}

// ----- a separator left hanging at the end of a footer line --------------------------

const SEP_CHARS = new Set(["·", "|", "•"]);
const NBSP = "&nbsp;";

/**
 * `html.replace(TRAILING_SEP, "$1")` for
 *   TRAILING_SEP = /(?:\s|&nbsp;)*[·|•](?:\s|&nbsp;)*((?:<\/[^>]+>)*)$/
 * in linear time; the regex was quadratic on a long space run ("a", 40,000
 * spaces, " · x" took 3 s).
 *
 * Why this is the same: a match is a separator character followed by
 * whitespace (or `&nbsp;`) and closing tags to the end. Neither whitespace
 * nor `&nbsp;` holds a separator, so a match's start is fixed by its
 * separator: the separator minus the whitespace run before it. The leftmost
 * match is therefore the first separator whose tail fits, and its group is
 * that tail's closing tags.
 */
export function trimTrailingSeparator(html: string): string {
  const n = html.length;
  // nextGt[i]: the first ">" at or after i (-1: none), so a tag body is never
  // scanned twice when many separators sit inside one.
  let nextGt: Int32Array | null = null;
  const gtFrom = (i: number): number => {
    if (!nextGt) {
      nextGt = new Int32Array(n + 1);
      nextGt[n] = -1;
      for (let k = n - 1; k >= 0; k--) nextGt[k] = html[k] === ">" ? k : nextGt[k + 1]!;
    }
    return i > n ? -1 : nextGt[i]!;
  };
  // tagsToEnd(i): html[i..] is zero or more `</…>` tags, each with a
  // non-empty body holding no ">", and nothing else. Memoised, so every
  // position is decided once.
  const memo = new Map<number, boolean>();
  const tagsToEnd = (start: number): boolean => {
    const stack: number[] = [];
    let i = start;
    let result: boolean;
    for (;;) {
      const known = memo.get(i);
      if (known !== undefined) {
        result = known;
        break;
      }
      if (i === n) {
        result = true;
        break;
      }
      if (html[i] !== "<" || html[i + 1] !== "/") {
        result = false;
        break;
      }
      const gt = gtFrom(i + 2);
      if (gt < 0 || gt === i + 2) {
        result = false;
        break;
      }
      stack.push(i);
      i = gt + 1;
    }
    memo.set(i, result);
    for (const p of stack) memo.set(p, result);
    return result;
  };
  for (let s = 0; s < n; s++) {
    if (!SEP_CHARS.has(html[s]!)) continue;
    // Whitespace and &nbsp; after the separator.
    let t = s + 1;
    for (;;) {
      if (t < n && WS.test(html[t]!)) t++;
      else if (html.startsWith(NBSP, t)) t += NBSP.length;
      else break;
    }
    if (!tagsToEnd(t)) continue;
    // Whitespace and &nbsp; before it, back to where the match starts.
    let start = s;
    for (;;) {
      if (start > 0 && WS.test(html[start - 1]!)) start--;
      else if (start >= NBSP.length && html.startsWith(NBSP, start - NBSP.length))
        start -= NBSP.length;
      else break;
    }
    return html.slice(0, start) + html.slice(t);
  }
  return html;
}

// ----- sanitizer scans (send path) ----------------------------------------------------

/** `s` holds the lowercase ASCII word `lower` at `i`, in any ASCII case. */
function hasAsciiWordAt(s: string, i: number, lower: string): boolean {
  if (i + lower.length > s.length) return false;
  for (let k = 0; k < lower.length; k++) {
    const want = lower.charCodeAt(k);
    const got = s.charCodeAt(i + k);
    // The `i` flag without `u` never folds a non-ASCII character onto an ASCII
    // one (a Kelvin sign is not "k"), so only the two ASCII cases match.
    if (got !== want && got !== want - 32) return false;
  }
  return true;
}

const WORD_CHAR = /[A-Za-z0-9_]/;

/**
 * The first match of `/<NAME\b[^>]*>/i` at or after `from`, as [start, end),
 * or null. `name` is lowercase ASCII letters. A null also means no later
 * match exists.
 *
 * Why this is the same: a match starts at a "<" followed by the name and a
 * non-word character, and ends at the first ">" after that; `[^>]*` has no
 * other way to stop. With no ">" after one candidate there is none after any
 * later one either.
 */
function findOpenTag(html: string, name: string, from: number): [number, number] | null {
  for (;;) {
    const lt = html.indexOf("<", from);
    if (lt < 0) return null;
    const after = lt + 1 + name.length;
    if (
      hasAsciiWordAt(html, lt + 1, name) &&
      after < html.length &&
      !WORD_CHAR.test(html[after]!)
    ) {
      const gt = html.indexOf(">", after);
      if (gt < 0) return null;
      return [lt, gt + 1];
    }
    from = lt + 1;
  }
}

/**
 * `html.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_m, css) => fn(css))`
 * in linear time. The regex rescanned to the end of the input from every
 * unclosed "<style": 200 KB of them took 6.6 s in `sanitizeEmailHtml`.
 *
 * Why this is the same: the open tag is fixed (see findOpenTag). The lazy
 * group then ends at the first "</style", optional whitespace, ">" at or
 * after the open tag's end. When there is none, no later "<style" can match
 * either: its open tag ends at or after this one's, so it would need the same
 * missing close. The search never moves backwards, so each character is read
 * a bounded number of times.
 */
export function replaceStyleBlocks(html: string, fn: (css: string) => string): string {
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const open = findOpenTag(html, "style", from);
    if (!open) break;
    let closeStart = -1;
    let closeEnd = -1;
    let q = open[1];
    for (;;) {
      const c = html.indexOf("</", q);
      if (c < 0) break;
      if (hasAsciiWordAt(html, c + 2, "style")) {
        let k = c + 7;
        while (k < html.length && WS.test(html[k]!)) k++;
        if (html[k] === ">") {
          closeStart = c;
          closeEnd = k + 1;
          break;
        }
      }
      q = c + 1;
    }
    if (closeStart < 0) break;
    out += html.slice(copied, open[0]) + fn(html.slice(open[1], closeStart));
    copied = from = closeEnd;
  }
  return out + html.slice(copied);
}

/**
 * Every match of `/<NAME\b[^>]*>/gi`, or of `/<NAME\b[^>]*>(?:\r?\n)?/gi`
 * with `lineBreak`, as [start, end) pairs in linear time. 200 KB of unclosed
 * "<meta " took 5.7 s in `sanitizeEmailHtml({ keepColorScheme: true })`.
 */
export function scanOpenTags(html: string, name: string, lineBreak = false): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (;;) {
    const tag = findOpenTag(html, name, from);
    if (!tag) return out;
    let end = tag[1];
    if (lineBreak) {
      if (html[end] === "\n") end += 1;
      else if (html[end] === "\r" && html[end + 1] === "\n") end += 2;
    }
    out.push([tag[0], end]);
    from = end;
  }
}

/**
 * `s.replace(/OPEN[\s\S]*?CLOSE/g, "")` for two literal delimiters, in linear
 * time: HTML comments ("<!--", "-->") and CSS comments. The regex rescanned
 * to the end of the input from every unclosed opener.
 *
 * Why this is the same: a match is an opener and the first closer that starts
 * at or after the opener's end. With no such closer for one opener, there is
 * none for any later opener.
 */
export function stripDelimited(s: string, open: string, close: string): string {
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const p = s.indexOf(open, from);
    if (p < 0) break;
    const e = s.indexOf(close, p + open.length);
    if (e < 0) break;
    out += s.slice(copied, p);
    copied = from = e + close.length;
  }
  return copied === 0 ? s : out + s.slice(copied);
}

/**
 * `html.replace(/(<[^>]*>)|([^<]+)/g, (_m, tag, text) => …)` in linear time:
 * `onTag` for each tag, `onText` for each run of text. The regex rescanned to
 * the end of the input from every "<" after the last ">".
 *
 * Why this is the same: at a "<" with a ">" somewhere after it, the first
 * alternative takes everything to the first such ">". At a "<" with none, no
 * alternative matches and the character stays as it is. Anywhere else the
 * second alternative takes the whole run up to the next "<".
 */
export function mapTagsAndText(
  html: string,
  onTag: (tag: string) => string,
  onText: (text: string) => string,
): string {
  const lastGt = html.lastIndexOf(">");
  const n = html.length;
  let out = "";
  let i = 0;
  while (i < n) {
    if (html[i] === "<") {
      if (i < lastGt) {
        const gt = html.indexOf(">", i);
        out += onTag(html.slice(i, gt + 1));
        i = gt + 1;
      } else {
        // No ">" after this "<": every remaining "<" stays, text runs between
        // them still go through onText.
        out += "<";
        i++;
      }
    } else {
      let j = html.indexOf("<", i);
      if (j < 0) j = n;
      out += onText(html.slice(i, j));
      i = j;
    }
  }
  return out;
}

// ----- markdown (plain-text part, markdown blocks) -------------------------------------

/**
 * Markdown links `[text](href)` in linear time. The text runs from a "[" to the
 * first "]" after it (at least one character), then "(" must follow. The href
 * runs to the ")" that closes it, with balanced parentheses allowed inside and
 * no whitespace, as CommonMark reads it: `[Read](https://en.wikipedia.org/wiki/
 * Mercury_(planet))` keeps `Mercury_(planet)`. When the parentheses after the
 * "(" don't balance, the href is what the old regex read,
 * /\[([^\]]+)\]\(([^)\s]+)\)/g: everything up to the first ")". So the only
 * change from that regex is a longer href where it used to stop inside a pair.
 *
 * Linear: every "[" before the same "]" shares that "]" and what follows it, so
 * the leftmost one matches if any does, and a failed tail moves the scan past
 * the "]". Where each href stops is read once for every position, by
 * hrefStops, rather than rescanned from every "](".
 */
export function replaceMarkdownLinks(
  s: string,
  fn: (text: string, href: string) => string,
): string {
  let out = "";
  let copied = 0;
  let from = 0;
  let stops: Int32Array | undefined;
  for (;;) {
    const open = s.indexOf("[", from);
    if (open < 0) break;
    const close = s.indexOf("]", open + 1);
    if (close < 0) break;
    if (close === open + 1) {
      from = open + 1;
      continue;
    }
    from = close + 1;
    if (s[close + 1] !== "(") continue;
    const hrefStart = close + 2;
    stops ??= hrefStops(s);
    const stop = stops[hrefStart]!;
    if (stop === hrefStart || s[stop] !== ")") continue;
    out += s.slice(copied, open) + fn(s.slice(open + 1, close), s.slice(hrefStart, stop));
    copied = from = stop + 1;
  }
  return copied === 0 ? s : out + s.slice(copied);
}

/**
 * For each position p, where an href starting at p stops: the ")" closing it
 * at depth 0 when the parentheses between balance, else the first ")" or
 * whitespace (a stop on whitespace, or at the end, is no link).
 *
 * Pairs come from one stack pass, cleared at whitespace because an href never
 * spans it. Read from p at depth 0, a matched "(" is skipped to just past its
 * ")", any ")" landed on closes the href (its "(" is before p), and an
 * unmatched "(" can never close, so the href falls back to the first ")".
 * The right-to-left pass memoizes that walk, so the whole read is O(n).
 */
function hrefStops(s: string): Int32Array {
  const n = s.length;
  const pair = new Int32Array(n).fill(-1);
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    const c = s[i]!;
    if (c === "(") stack.push(i);
    else if (c === ")") {
      const o = stack.pop();
      if (o !== undefined) pair[o] = i;
    } else if (WS.test(c)) stack.length = 0;
  }
  const balanced = new Int32Array(n + 1);
  const first = new Int32Array(n + 1);
  balanced[n] = n;
  first[n] = n;
  for (let i = n - 1; i >= 0; i--) {
    const c = s[i]!;
    if (c === ")" || WS.test(c)) {
      balanced[i] = first[i] = i;
      continue;
    }
    first[i] = first[i + 1]!;
    if (c !== "(") balanced[i] = balanced[i + 1]!;
    else balanced[i] = pair[i]! < 0 ? i : balanced[pair[i]! + 1]!;
  }
  for (let i = 0; i <= n; i++) if (s[balanced[i]!] !== ")") balanced[i] = first[i]!;
  return balanced;
}

const isLineTerminator = (c: string | undefined) =>
  c === "\n" || c === "\r" || c === " " || c === " ";
const BULLET = /[-*+]/;
const DIGIT = /[0-9]/;

/**
 * List markers at line starts, in linear time:
 *   "bullet":   `s.replace(/^\s*[-*+]\s+/gm, () => fn(""))`
 *   "numbered": `s.replace(/^\s*(\d+)\.\s+/gm, (_m, n) => fn(n))`
 * Both regexes rescanned a run of blank lines from every line start in it
 * (`\s` takes line breaks too).
 *
 * Why this is the same: from a line start the leading `\s*` can only end at
 * the first non-whitespace character, because the marker is not whitespace.
 * A match is therefore that character being a marker (for "numbered": the
 * whole digit run, then "."), then at least one whitespace character, and it
 * takes the whole whitespace run after the marker. Every line start inside
 * one whitespace run reaches the same character, so the first of them
 * matches if any does, and if it fails the scan resumes after that
 * character.
 */
export function replaceListMarkers(
  s: string,
  kind: "bullet" | "numbered",
  fn: (digits: string) => string,
): string {
  const n = s.length;
  let out = "";
  let copied = 0;
  let i = 0;
  while (i < n) {
    // The next line start at or after i.
    if (i > 0 && !isLineTerminator(s[i - 1])) {
      i++;
      continue;
    }
    let w = i;
    while (w < n && WS.test(s[w]!)) w++;
    let markerEnd = -1;
    if (kind === "bullet") {
      if (w < n && BULLET.test(s[w]!)) markerEnd = w + 1;
    } else {
      let d = w;
      while (d < n && DIGIT.test(s[d]!)) d++;
      if (d > w && s[d] === ".") markerEnd = d + 1;
    }
    if (markerEnd < 0 || markerEnd >= n || !WS.test(s[markerEnd]!)) {
      i = w + 1;
      continue;
    }
    let end = markerEnd + 1;
    while (end < n && WS.test(s[end]!)) end++;
    out += s.slice(copied, i) + fn(kind === "numbered" ? s.slice(w, markerEnd - 1) : "");
    copied = i = end;
  }
  return copied === 0 ? s : out + s.slice(copied);
}

// ----- dangerous CSS (sanitizer) ---------------------------------------------------------

// Script-capable CSS in an inline `style` value (DANGEROUS_STYLE) and in a
// <style> block's declaration (DANGEROUS_CSS_DECL, which adds the vendor
// behavior bindings). Only ever used with `.test`, so what matters is the set
// of strings each accepts.
//
// Both ended their url() branch with `\s*['"]?\s*`: two whitespace runs side
// by side, which backtracked quadratically ("url(" and 100,000 spaces in a
// style attribute took 7.5 s to sanitize). `\s*(?:['"]\s*)?` accepts exactly
// the same strings (whitespace, then optionally a quote and more whitespace)
// with one way to read each, so a failed match costs one pass.
export const DANGEROUS_STYLE =
  /(?:expression\s*\(|behaviou?r\s*:|javascript\s*:|vbscript\s*:|url\s*\(\s*(?:['"]\s*)?(?:javascript|vbscript|data:text\/html))/i;
export const DANGEROUS_CSS_DECL =
  /(?:expression\s*\(|(?:-(?:ms|moz|webkit)-)?behaviou?r\s*:|-moz-binding\s*:|javascript\s*:|vbscript\s*:|url\s*\(\s*(?:['"]\s*)?(?:javascript|vbscript|data:text\/html))/i;

// ----- shared pieces for the import, lint and Simple-text scans ----------------------------

/**
 * `s` holds `lit` at `i`, ASCII letters in either case and every other
 * character exactly, as a regex with the `i` flag and no `u` flag reads a
 * literal (it never folds a non-ASCII character onto an ASCII one).
 */
function hasAsciiCiAt(s: string, i: number, lit: string): boolean {
  if (i < 0 || i + lit.length > s.length) return false;
  for (let k = 0; k < lit.length; k++) {
    const want = lit.charCodeAt(k);
    const got = s.charCodeAt(i + k);
    if (got === want) continue;
    // `lit` is written in lower case: a-z also matches A-Z.
    if (want >= 97 && want <= 122 && got === want - 32) continue;
    return false;
  }
  return true;
}

/** The first "<" or ">" at or after `from`, or `s.length`. */
function firstAngle(s: string, from: number): number {
  let i = from;
  while (i < s.length && s[i] !== "<" && s[i] !== ">") i++;
  return i;
}

/** The end of the run of whitespace that starts at `i`. */
function skipWs(s: string, i: number): number {
  while (i < s.length && WS.test(s[i]!)) i++;
  return i;
}

/**
 * Every match of a global regex, as `exec` in a loop (or `matchAll`) found
 * them, trying the regex only where a match can start. `sticky` is the same
 * regex with the `y` flag instead of `g`. Used for regexes whose matches all
 * open with characters of one class (`inRun`) and whose readings all end
 * that opening at the same place in a run of the class, whichever position
 * of the run they start from. A start inside a run then matches exactly
 * when the run's own start does, with the same tail, so only the search
 * position and the first character of each later run need a try. The
 * regex rescanned the whole run from every position in it. Matches are
 * never empty.
 */
export function matchAtRunStarts(
  s: string,
  sticky: RegExp,
  inRun: (c: string) => boolean,
): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  const n = s.length;
  let i = 0;
  while (i < n) {
    if (!inRun(s[i]!)) {
      i++;
      continue;
    }
    sticky.lastIndex = i;
    const m = sticky.exec(s);
    if (m) {
      out.push(m);
      i = sticky.lastIndex;
      continue;
    }
    while (i < n && inRun(s[i]!)) i++;
  }
  return out;
}

/** `s.replace(global, "")` for a regex matchAtRunStarts can emulate. */
export function removeAtRunStarts(
  s: string,
  sticky: RegExp,
  inRun: (c: string) => boolean,
): string {
  let out = "";
  let copied = 0;
  for (const m of matchAtRunStarts(s, sticky, inRun)) {
    out += s.slice(copied, m.index);
    copied = m.index + m[0].length;
  }
  return copied === 0 ? s : out + s.slice(copied);
}

const WORD_OR_DASH = /[A-Za-z0-9_-]/;
const LETTER_OR_DASH = /[A-Za-z-]/;
/** A character of `[\w-]` (`\w` without the `u` flag is ASCII). */
export const isWordOrDash = (c: string) => WORD_OR_DASH.test(c);
/** A character of `[a-zA-Z-]`, which is also `[a-z-]` under the `i` flag. */
export const isLetterOrDash = (c: string) => LETTER_OR_DASH.test(c);

// ----- template import (codec.ts, html-import.ts) -----------------------------------------

/** One token: [whole, tag name, attributes, text]; a tag has no text, text no name. */
export type InlineToken = [
  whole: string,
  tagName: string | undefined,
  attrs: string | undefined,
  text: string | undefined,
];

const ASCII_LETTER = /[a-zA-Z]/;

/**
 * Every match of `/<\/?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g`, as `exec` in a
 * loop found them, in linear time. The tag name and the attributes overlap,
 * so the regex rescanned to the end of the input from every "<" with no ">"
 * after it: "</", 100,000 letters and a line break took 3.9 s.
 *
 * Why this is the same: at a "<", the "/" is taken only when a letter
 * follows it (without it the name would have to start at the "/"). The name
 * is that letter and the longest `[\w-]` run after it; the attributes run to
 * the first ">" after the name, which is the first ">" after the "<" since a
 * name holds none. With no ">" after the letter there is no match at this
 * "<", and the text alternative cannot start at a "<": the "<" belongs to no
 * token. Anywhere else the text alternative takes the run up to the next "<".
 */
export function scanInlineTokens(html: string): InlineToken[] {
  const out: InlineToken[] = [];
  const n = html.length;
  const lastGt = html.lastIndexOf(">");
  let i = 0;
  while (i < n) {
    if (html[i] !== "<") {
      let j = html.indexOf("<", i);
      if (j < 0) j = n;
      const text = html.slice(i, j);
      out.push([text, undefined, undefined, text]);
      i = j;
      continue;
    }
    let name = i + 1;
    if (html[name] === "/" && name + 1 < n && ASCII_LETTER.test(html[name + 1]!)) name++;
    if (name < n && ASCII_LETTER.test(html[name]!) && lastGt > name) {
      let k = name + 1;
      while (k < n && WORD_OR_DASH.test(html[k]!)) k++;
      const gt = html.indexOf(">", k);
      out.push([html.slice(i, gt + 1), html.slice(name, k), html.slice(k, gt), undefined]);
      i = gt + 1;
    } else {
      i++;
    }
  }
  return out;
}

const TAG_RE = /<[^>]*>/g;

/**
 * `s.replace(/<[^>]*>/g, "")` in linear time. The regex rescanned to the end
 * of the input from every "<" after the last ">": "<", 50,000 " <" and a
 * quote took seconds.
 *
 * Why this is the same: every match ends at a ">", so all of them lie in the
 * input up to its last ">", and inside that prefix every "<" finds its ">"
 * on the first try. A "<" after the last ">" matches nothing and stays.
 */
export function stripTags(s: string): string {
  const last = s.lastIndexOf(">");
  if (last < 0) return s;
  return s.slice(0, last + 1).replace(TAG_RE, "") + s.slice(last + 1);
}

/**
 * `s.replace(/OPEN[\s\S]*?CLOSE/gi, "")` for two literal delimiters that
 * start with a character other than a letter, in linear time (stripDelimited
 * with the regex's `i` flag): `<style` … `</style>` in html-import.ts.
 */
export function stripDelimitedAsciiCi(s: string, open: string, close: string): string {
  const find = (lit: string, from: number): number => {
    for (let p = s.indexOf(lit[0]!, from); p >= 0; p = s.indexOf(lit[0]!, p + 1))
      if (hasAsciiCiAt(s, p, lit)) return p;
    return -1;
  };
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const p = find(open, from);
    if (p < 0) break;
    const e = find(close, p + open.length);
    if (e < 0) break;
    out += s.slice(copied, p);
    copied = from = e + close.length;
  }
  return copied === 0 ? s : out + s.slice(copied);
}

/**
 * `html.replace(/<!doctype[^>]*>/gi, "")` in linear time. With no ">" after
 * one "<!doctype" there is none after a later one either; the regex
 * rescanned to the end from each.
 */
export function stripDoctypes(html: string): string {
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const p = html.indexOf("<!", from);
    if (p < 0) break;
    if (!hasAsciiCiAt(html, p + 2, "doctype")) {
      from = p + 1;
      continue;
    }
    const gt = html.indexOf(">", p + 9);
    if (gt < 0) break;
    out += html.slice(copied, p);
    copied = from = gt + 1;
  }
  return copied === 0 ? html : out + html.slice(copied);
}

/**
 * `html.replace(/<(NAME1|NAME2|…)\b[\s\S]*?<\/\1\s*>/gi, "")` for lowercase
 * ASCII names none of which starts another, in linear time:
 * `<head>`, `<style>`, `<script>`, `<title>` elements in htmlToBlocks. The
 * regex rescanned to the end of the input from every unclosed "<style".
 *
 * Why this is the same: at a "<" at most one name fits. The element then
 * ends at the first "</", that name in any case, optional whitespace and
 * ">" at or after the end of the name (the lazy part starts there, not at a
 * ">"). When a name has no such close after one of its opens, it has none
 * after any later open either, so that name is never tried again.
 */
export function stripElements(html: string, names: readonly string[]): string {
  const closeOf = (name: string, from: number): number => {
    for (let c = html.indexOf("</", from); c >= 0; c = html.indexOf("</", c + 1)) {
      if (!hasAsciiWordAt(html, c + 2, name)) continue;
      const k = skipWs(html, c + 2 + name.length);
      if (html[k] === ">") return k + 1;
    }
    return -1;
  };
  const unclosed = new Set<string>();
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const lt = html.indexOf("<", from);
    if (lt < 0) break;
    from = lt + 1;
    const name = names.find((nm) => hasAsciiWordAt(html, lt + 1, nm));
    if (!name || unclosed.has(name)) continue;
    const after = lt + 1 + name.length;
    if (after < html.length && WORD_CHAR.test(html[after]!)) continue;
    const end = closeOf(name, after);
    if (end < 0) {
      unclosed.add(name);
      continue;
    }
    out += html.slice(copied, lt);
    copied = from = end;
  }
  return copied === 0 ? html : out + html.slice(copied);
}

/**
 * The bodies of `/<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi`, in order, in linear
 * time. Every "<li " with no "</li>" after it rescanned to the end.
 *
 * Why this is the same: an open tag is "<li" then ">", or "<li", whitespace
 * and everything up to the first ">". The body ends at the first "</li>" at
 * or after the open tag's end. A later "<li" ends its open tag at or after
 * this one's, so when this one finds no ">" or no "</li>", no later one can.
 */
export function scanListItems(inner: string): string[] {
  return listItemSpans(inner).map(([, open, close]) => inner.slice(open, close));
}

/** What a list holds before, between and after the items scanListItems reads. */
export function outsideListItems(inner: string): string {
  let out = "";
  let at = 0;
  for (const [from, , , to] of listItemSpans(inner)) {
    out += `${inner.slice(at, from)} `;
    at = to;
  }
  return out + inner.slice(at);
}

/** Each item: its `<li`, its body's start and end, and what follows its `</li>`. */
function listItemSpans(inner: string): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  const n = inner.length;
  let from = 0;
  for (;;) {
    const lt = inner.indexOf("<", from);
    if (lt < 0) return out;
    from = lt + 1;
    if (!hasAsciiWordAt(inner, lt + 1, "li") || lt + 3 >= n) continue;
    let open: number;
    if (inner[lt + 3] === ">") open = lt + 4;
    else if (WS.test(inner[lt + 3]!)) {
      const gt = inner.indexOf(">", lt + 4);
      if (gt < 0) return out;
      open = gt + 1;
    } else continue;
    let close = -1;
    for (let c = inner.indexOf("</", open); c >= 0; c = inner.indexOf("</", c + 1)) {
      if (hasAsciiWordAt(inner, c + 2, "li") && inner[c + 4] === ">") {
        close = c;
        break;
      }
    }
    if (close < 0) return out;
    out.push([lt, open, close, close + 5]);
    from = close + 5;
  }
}

/** findOpenTag for any of `names` (lowercase letters, none starting another). */
function findOpenTagOf(
  html: string,
  names: readonly string[],
  from: number,
): [number, number] | null {
  for (;;) {
    const lt = html.indexOf("<", from);
    if (lt < 0) return null;
    const name = names.find((nm) => hasAsciiWordAt(html, lt + 1, nm));
    const after = name ? lt + 1 + name.length : -1;
    if (name && after < html.length && !WORD_CHAR.test(html[after]!)) {
      const gt = html.indexOf(">", after);
      if (gt < 0) return null;
      return [lt, gt + 1];
    }
    from = lt + 1;
  }
}

/**
 * Every match of `/<(?:NAME1|NAME2|…)\b[^>]*>/gi` as [start, end) pairs, in
 * linear time (scanOpenTags for several names; see findOpenTag). `names`
 * are lowercase letters, none of which starts another, so at most one fits
 * at a "<".
 */
export function scanOpenTagsOf(html: string, names: readonly string[]): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (;;) {
    const tag = findOpenTagOf(html, names, from);
    if (!tag) return out;
    out.push(tag);
    from = tag[1];
  }
}

/** The first match of `/<NAME\b[^>]*>/i` as [start, end), or null (see findOpenTag). */
export function firstOpenTag(html: string, name: string): [number, number] | null {
  return findOpenTag(html, name, 0);
}

const BG_HEX_RE = /(?:^|[;\s])background(?:-color)?\s*:\s*(#[0-9a-f]{3,8}\b)/i;
const BG_RGB_RE = /(?:^|[;\s])background(?:-color)?\s*:\s*(rgba?\([^)]*\))/i;

/**
 * Group 1 of the first match of
 *   /(?:^|[;\s])background(?:-color)?\s*:\s*(#[0-9a-f]{3,8}\b|rgba?\([^)]*\))/i
 * in linear time. The `rgba?\(` branch rescanned to the end of the input from
 * every "background:rgb(" with no ")" after it.
 *
 * Why this is the same: at one start the declaration reads one way, and the
 * value starts with "#" or "r", so at most one branch can match there; the
 * first match is the earlier of each branch's first match. Every match of the
 * rgb branch ends at a ")", so it lies in the input up to its last ")", where
 * the first candidate that reaches "(" finds its ")".
 */
export function firstBackgroundValue(style: string): string | undefined {
  const hex = BG_HEX_RE.exec(style);
  const last = style.lastIndexOf(")");
  const rgb = last < 0 ? null : BG_RGB_RE.exec(style.slice(0, last + 1));
  if (hex && (!rgb || hex.index < rgb.index)) return hex[1];
  return rgb?.[1];
}

const IMG_SRC_RE = /\ssrc\s*=\s*(["'])([^"']*)\1/iy;

/**
 * `html.replace(/(<img\b[^>]*?\ssrc\s*=\s*)(["'])([^"']*)\2/gi, fn)` in linear
 * time, `fn` called as the regex's replacer is: (match, head, quote, src).
 * Every "<img" before the same ">" rescanned to it.
 *
 * Why this is the same: from "<img" the lazy part stops at the first place
 * before the next ">" where ` src="…"` (any whitespace, either quote, the
 * same quote closing) can be read, and whether it can be read there does not
 * depend on where the "<img" was. So when one "<img" finds none, no "<img"
 * before the same ">" can, and the search resumes at that ">".
 */
export function replaceImgSrcAttrs(
  html: string,
  fn: (match: string, head: string, quote: string, src: string) => string,
): string {
  const n = html.length;
  let out = "";
  let copied = 0;
  let from = 0;
  for (;;) {
    const lt = html.indexOf("<", from);
    if (lt < 0) break;
    from = lt + 1;
    if (!hasAsciiWordAt(html, lt + 1, "img") || lt + 4 >= n || WORD_CHAR.test(html[lt + 4]!))
      continue;
    let bound = html.indexOf(">", lt + 4);
    if (bound < 0) bound = n;
    let m: RegExpExecArray | null = null;
    for (let k = lt + 4; k < bound && !m; k++) {
      if (!WS.test(html[k]!)) continue;
      IMG_SRC_RE.lastIndex = k;
      m = IMG_SRC_RE.exec(html);
    }
    if (!m) {
      from = bound;
      continue;
    }
    const end = m.index + m[0].length;
    const quoteAt = end - m[2]!.length - 2;
    const whole = html.slice(lt, end);
    out += html.slice(copied, lt) + fn(whole, html.slice(lt, quoteAt), m[1]!, m[2]!);
    copied = from = end;
  }
  return copied === 0 ? html : out + html.slice(copied);
}

// ----- small trims and tokens --------------------------------------------------------------

/**
 * `s.replace(/[CHARS]+$/, "")` for single code-unit characters, in linear
 * time: a backwards trim. The regex retried every position of a long run
 * that did not reach the end ("/" 20,000 times and one more character took
 * 170 ms).
 */
export function trimEndChars(s: string, chars: string): string {
  let e = s.length;
  while (e > 0 && chars.includes(s[e - 1]!)) e--;
  return e === s.length ? s : s.slice(0, e);
}

/**
 * `s.replace(/(\{\{[^}]*\}\})|([^{]+|\{)/g, (_m, v, t) => v ?? onText(t))`
 * in linear time. Every "{{" with no "}}" after it rescanned to the next "}".
 *
 * Why this is the same: at "{{" the variable takes everything to the first
 * "}" after it, which must be followed by another "}". Otherwise a "{" is
 * text on its own, and anything else is text up to the next "{". The first
 * "}" after a position is remembered, so a run of "{" reads it once.
 */
export function mapOutsideVariables(s: string, onText: (text: string) => string): string {
  const n = s.length;
  let out = "";
  let close = -1; // the first "}" at or after an earlier position; Infinity: none
  let i = 0;
  while (i < n) {
    if (s[i] === "{") {
      if (s[i + 1] === "{") {
        if (close < i + 2) {
          const c = s.indexOf("}", i + 2);
          close = c < 0 ? Infinity : c;
        }
        if (close < n && s[close + 1] === "}") {
          out += s.slice(i, close + 2);
          i = close + 2;
          continue;
        }
      }
      out += onText("{");
      i++;
      continue;
    }
    let j = s.indexOf("{", i);
    if (j < 0) j = n;
    out += onText(s.slice(i, j));
    i = j;
  }
  return out;
}

/**
 * `value.replace(/\s*!important$/i, "")` in linear time: the regex retried
 * every position of a whitespace run that did not end the value. The match
 * starts where the whitespace before a final "!important" (ASCII case only,
 * as the `i` flag reads it without `u`) starts, which is what trimEnd finds:
 * `\s` and trim share one set of whitespace.
 */
export function stripTrailingImportant(value: string): string {
  return IMPORTANT_END_RE.test(value) ? value.slice(0, -"!important".length).trimEnd() : value;
}

// ----- lines: markdown blocks (render.ts) and Simple text -----------------------------------

/**
 * Where `(.*)$` starts in `\s+(.*)$` read from `at`, or -1 when it does not
 * match. The whitespace run is taken whole: after it comes a character that
 * is not whitespace, and `.` stops at a line terminator, which is
 * whitespace too, so no shorter run can help. The rest matches when it holds
 * no line terminator. The regex retried every split of the run: "#", 100,000
 * spaces, "x", U+2028 and "y" took 4.2 s.
 */
function restAfterWs(s: string, at: number): number {
  if (at >= s.length || !WS.test(s[at]!)) return -1;
  const e = skipWs(s, at + 1);
  for (let k = e; k < s.length; k++) if (isLineTerminator(s[k])) return -1;
  return e;
}

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";

/** The end of the run of ASCII digits (`\d` without `u`) that starts at `i`. */
function skipDigits(s: string, i: number): number {
  while (i < s.length && isDigit(s[i])) i++;
  return i;
}

/**
 * A markdown block line, as `exec` read it (whole line, then the groups):
 *   "heading": /^(#{1,3})\s+(.*)$/  → [line, hashes, text]
 *   "bullet":  /^[-*]\s+(.*)$/      → [line, text]
 *   "number":  /^\d+\.\s+(.*)$/     → [line, text]
 * or null, in linear time (see restAfterWs). A heading's "#" run must be one
 * to three long and end at whitespace; a longer run fails at every length.
 */
export function matchMarkdownLine(
  line: string,
  kind: "heading" | "bullet" | "number",
): string[] | null {
  if (kind === "heading") {
    let r = 0;
    while (line[r] === "#") r++;
    if (r < 1 || r > 3) return null;
    const e = restAfterWs(line, r);
    return e < 0 ? null : [line, line.slice(0, r), line.slice(e)];
  }
  let markerEnd: number;
  if (kind === "bullet") markerEnd = line[0] === "-" || line[0] === "*" ? 1 : -1;
  else {
    const d = skipDigits(line, 0);
    markerEnd = d > 0 && line[d] === "." ? d + 1 : -1;
  }
  const e = markerEnd < 0 ? -1 : restAfterWs(line, markerEnd);
  return e < 0 ? null : [line, line.slice(e)];
}

/**
 * A Simple-text list line, as `exec` read it ([line, text]) or null, in
 * linear time:
 *   "bullet": /^\s*[-*•]\s+(.*)$/
 *   "number": /^\s*\d+[.)]\s+(.*)$/
 * The leading whitespace ends at the marker (it is not whitespace); the rest
 * is restAfterWs.
 */
export function matchSimpleListLine(line: string, kind: "bullet" | "number"): string[] | null {
  const w = skipWs(line, 0);
  let markerEnd = -1;
  if (kind === "bullet") {
    if (line[w] === "-" || line[w] === "*" || line[w] === "•") markerEnd = w + 1;
  } else {
    const d = skipDigits(line, w);
    if (d > w && (line[d] === "." || line[d] === ")")) markerEnd = d + 1;
  }
  const e = markerEnd < 0 ? -1 : restAfterWs(line, markerEnd);
  return e < 0 ? null : [line, line.slice(e)];
}

/**
 * `exec` of the Simple-text image line
 *   /^\s*(?:<a(\s[^<>]*)>\s*)?<img(\s[^<>]*?)\s*\/?>\s*(?:<\/a>)?\s*$/i
 * as [line, link attributes or undefined, image attributes], or null, in
 * linear time. Its whitespace quantifiers retried every split: "<img", 20,000
 * spaces and a line break took 220 ms.
 *
 * Why this is the same: nothing before the image's ">" can hold "<" or ">",
 * so the link tag ends at the first of them after "<a", which must be ">",
 * and the image tag likewise. If the line reads as a link but the image
 * after it fails, it fails without the link too: it starts with "<a", not
 * "<img". What follows the image's ">" is whitespace, an optional "</a>"
 * and whitespace, whatever the attributes took. The lazy attribute group
 * takes the shortest start (one character at least) whose rest is
 * whitespace and an optional final "/".
 */
export function matchSimpleImageLine(line: string): [string, string | undefined, string] | null {
  const n = line.length;
  const image = (p: number): string | null => {
    if (!hasAsciiCiAt(line, p, "<img") || p + 4 >= n || !WS.test(line[p + 4]!)) return null;
    const gt = firstAngle(line, p + 5);
    if (gt >= n || line[gt] !== ">") return null;
    let t = skipWs(line, gt + 1);
    if (hasAsciiCiAt(line, t, "</a>")) t = skipWs(line, t + 4);
    if (t !== n) return null;
    const start = p + 4;
    let end = gt - 1 > start && line[gt - 1] === "/" ? gt - 1 : gt;
    while (end > start && WS.test(line[end - 1]!)) end--;
    return line.slice(start, Math.max(end, start + 1));
  };
  const p = skipWs(line, 0);
  if (hasAsciiCiAt(line, p, "<a") && p + 2 < n && WS.test(line[p + 2]!)) {
    const gt = firstAngle(line, p + 3);
    if (gt < n && line[gt] === ">") {
      const img = image(skipWs(line, gt + 1));
      return img === null ? null : [line, line.slice(p + 2, gt), img];
    }
  }
  const img = image(p);
  return img === null ? null : [line, undefined, img];
}

/**
 * True when some "[", at least one character that is neither "]" nor a line
 * break, and "]" are followed by what `tailAt` accepts at the position right
 * after the "]": the `\[[^\]\n]+\]` opening of a markdown link, in linear
 * time. Every "[" before the same "]" shares that "]" and its tail, so each
 * "]" is tried once; the regexes rescanned to it from every "[".
 */
function someBracketTail(s: string, tailAt: (at: number) => boolean): boolean {
  let from = 0;
  for (;;) {
    const open = s.indexOf("[", from);
    if (open < 0) return false;
    let stop = open + 1;
    while (stop < s.length && s[stop] !== "]" && s[stop] !== "\n") stop++;
    if (stop >= s.length) return false;
    if (s[stop] === "]" && stop > open + 1 && tailAt(stop + 1)) return true;
    from = stop + 1;
  }
}

/**
 * `/\[[^\]\n]+\]\((?:https?:|mailto:|\/|\{\{)/.test(line)` in linear time
 * (Simple text's markdown-link warning; see someBracketTail).
 */
export function hasMarkdownLinkStart(line: string): boolean {
  return someBracketTail(
    line,
    (at) =>
      line[at] === "(" &&
      (line.startsWith("http:", at + 1) ||
        line.startsWith("https:", at + 1) ||
        line.startsWith("mailto:", at + 1) ||
        line.startsWith("/", at + 1) ||
        line.startsWith("{{", at + 1)),
  );
}

const MD_BOLD_RE = /\*\*[^*\n]+\*\*/;
const MD_HEADING_RE = /^#{1,4}\s/m;

/**
 * `MARKDOWN.test(t)` for the lint's
 *   /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:[^)\s]+\)|^#{1,4}\s|^\s*[-*]\s+\S/m
 * in linear time. A test of an alternation is true when any branch matches
 * somewhere, so each branch is tested on its own. The bold and heading
 * branches are linear as regexes and stay regexes. The link branch rescanned
 * to the next "]" from every "["; the list branch rescanned a run of blank
 * lines from every line start in it ("]", 20,000 line breaks and "{" took
 * 220 ms).
 */
export function hasLintMarkdown(t: string): boolean {
  if (MD_BOLD_RE.test(t) || MD_HEADING_RE.test(t)) return true;
  // The `[^)\s]+` run after "(https:" stops at the same place for every start
  // inside it: remembered, so a long run is read once.
  let runFrom = -1;
  let runStop = -1;
  const link = someBracketTail(t, (at) => {
    if (t[at] !== "(" || !t.startsWith("http", at + 1)) return false;
    let h = at + 5;
    if (t[h] === "s") h++;
    if (t[h] !== ":") return false;
    const start = h + 1;
    let stop: number;
    if (runFrom >= 0 && start >= runFrom && start <= runStop) stop = runStop;
    else {
      stop = start;
      while (stop < t.length && t[stop] !== ")" && !WS.test(t[stop]!)) stop++;
      runFrom = start;
      runStop = stop;
    }
    return stop > start && t[stop] === ")";
  });
  if (link) return true;
  // ^\s*[-*]\s+\S: from a line start the whitespace ends at the first other
  // character, which must be the marker; then whitespace and something that
  // is not. Line starts in one whitespace run reach the same character.
  const n = t.length;
  let i = 0;
  while (i < n) {
    if (i > 0 && !isLineTerminator(t[i - 1])) {
      i++;
      continue;
    }
    const w = skipWs(t, i);
    if ((t[w] === "-" || t[w] === "*") && w + 1 < n && WS.test(t[w + 1]!)) {
      if (skipWs(t, w + 1) < n) return true;
    }
    i = w + 1;
  }
  return false;
}
