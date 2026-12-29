// Changing part of an email without touching the rest.
//
// An author that isn't a person at the canvas (Ask Unit, the API, an agent
// over MCP) reads a template as TSX or text and used to send the WHOLE body
// back to change one line. Two things went wrong (2026-12-22, two customers):
// it retyped what it wasn't asked about, and the parts it did leave alone came
// back slightly different, because TSX can't carry everything a design holds
// (an HTML block's spacing, the exact whitespace of pasted HTML).
//
// So an edit is `find` → `replace` on the text the author read, and the result
// is merged into the STORED document: what the edit didn't change keeps its
// stored JSON, ids included. The same merge runs on a whole re-sent body.
//
//   stored ──print──▶ source ──edit──▶ edited source
//     │                 │                    │
//     │               parse                parse
//     ▼                 ▼                    ▼
//   ours              base                 theirs   ──▶ merge3(ours, base, theirs)
//
// Pure; no I/O.

import { newBlockId } from "./blocks";
import { parseTsxDocument, printTsx } from "./codec";
import { templateEditor } from "./modes";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { SIMPLE_EMAIL_MAX_CHARS } from "./simple";
import { parseSimpleText, printSimpleText } from "./simple-text";

/** One change: `find` is copied from the body as it was read. */
export type DesignEdit = {
  find: string;
  replace: string;
  /** Change every place it appears. Without it, `find` must appear once. */
  all?: boolean;
};

export type DesignEditProblem = "empty" | "not_found" | "ambiguous" | "no_change" | "too_long";

export class DesignEditError extends Error {
  constructor(
    readonly reason: DesignEditProblem,
    /** Which edit, from 0. */
    readonly index: number,
    message: string,
  ) {
    super(message);
    this.name = "DesignEditError";
  }

  /** The part of the request it is about: `edits[2].find`. */
  get field(): string {
    return `edits[${this.index}].${this.reason === "too_long" ? "replace" : "find"}`;
  }
}

export const MAX_DESIGN_EDITS = 50;
/** The longest body edits may build, as for a whole body: `all` can multiply a short one. A Simple email has its own. */
export const MAX_EDITED_CHARS = 1_000_000;

// ------------------------------------------------------------ the source --

/** The body an edit's `find` is matched against: a Simple email's text, else the TSX. */
export function editableSource(doc: EmailDocument): string | null {
  return doc.compositionMode === "simple"
    ? printSimpleText(doc)
    : printTsx(doc, { document: true });
}

/**
 * What an HTML <section> in the body keeps: parseTsxDocument's `htmlSections`.
 * `stored`: it is asked about the body as it was, to compare with.
 */
type BodyOptions = { htmlSections?: (html: string, stored: boolean) => boolean };

function parseSource(
  source: string,
  doc: EmailDocument,
  options: BodyOptions = {},
  stored = false,
): { doc: EmailDocument; warnings: string[] } {
  const { htmlSections } = options;
  if (doc.compositionMode !== "simple")
    return parseTsxDocument(source, doc, {
      ...(htmlSections ? { htmlSections: (html) => htmlSections(html, stored) } : {}),
    });
  return parseSimpleText(source, {
    category: doc.category,
    previewText: doc.previewText,
    logic: true,
  });
}

const QUOTES: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"' };

/** `text` with one space for each run of spaces and `&nbsp;`, and straight quotes; `at` says where each character was. */
function loosely(text: string): { text: string; at: Uint32Array } {
  const at = new Uint32Array(text.length);
  const out: string[] = [];
  let spaced = false;
  for (let i = 0; i < text.length;) {
    const c = text[i]!;
    const space = /\s/.test(c) ? 1 : c === "&" && text.startsWith("&nbsp;", i) ? 6 : 0;
    if (!space || !spaced) {
      at[out.length] = i;
      out.push(space ? " " : (QUOTES[c] ?? c));
    }
    spaced = space > 0;
    i += space || 1;
  }
  return { text: out.join(""), at };
}

// Where `find` is, as start, end, start, end… The exact text first. When it
// isn't there, the same words with other spacing or quote marks: an author
// copies "Don't" out of an email that has a curly apostrophe, or a line break
// as a space. Read by position, never by a regex built from `find`: twelve
// `&nbsp;` in one held the server for 47 seconds (review of #2244).
function placesOf(text: string, find: string, replace: string): number[] {
  const out: number[] = [];
  for (let i = text.indexOf(find); i >= 0; i = text.indexOf(find, i + find.length))
    out.push(i, i + find.length);
  if (out.length) return out;
  const asked = loosely(find).text;
  const words = asked.trim();
  if (!words) return out;
  const loose = loosely(text);
  // A space at either end of `find` ends the word there: " art " isn't in "party".
  const inWord = (i: number) => /[\p{L}\p{N}]/u.test(loose.text[i] ?? "");
  for (let i = loose.text.indexOf(words); i >= 0; i = loose.text.indexOf(words, i + words.length)) {
    const end = i + words.length;
    if ((asked.startsWith(" ") && inWord(i - 1)) || (asked.endsWith(" ") && inWord(end))) continue;
    // The spaces around stay, or "of art" could become "ofX". When the new text
    // brings its own where `find` has them, those replace the ones here.
    const before = asked.startsWith(" ") && /^\s/.test(replace) && loose.text[i - 1] === " ";
    const after = asked.endsWith(" ") && /\s$/.test(replace) && loose.text[end] === " ";
    const last = out.at(-1) ?? 0;
    out.push(
      Math.max(last, loose.at[before ? i - 1 : i]!),
      after
        ? end + 1 < loose.text.length
          ? loose.at[end + 1]!
          : text.length
        : loose.at[end - 1]! + 1,
    );
  }
  return out;
}

function swap(text: string, places: readonly number[], replace: string): string {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < places.length; i += 2) {
    out.push(text.slice(from, places[i]), replace);
    from = places[i + 1]!;
  }
  out.push(text.slice(from));
  return out.join("");
}

const preview = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
};

/** The line of `source` sharing most of `find`'s words, when it shares at least half. */
function nearestLine(source: string, find: string): string | null {
  const wanted = new Set(find.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  if (wanted.size === 0) return null;
  let best: string | null = null;
  let most = wanted.size / 2;
  for (const line of source.split("\n")) {
    const has = new Set(
      line
        .slice(0, 2_000)
        .toLowerCase()
        .match(/[\p{L}\p{N}]{3,}/gu) ?? [],
    );
    let n = 0;
    for (const w of has) if (wanted.has(w)) n++;
    if (n >= most && (best === null || n > most)) {
      best = line;
      most = n;
    }
  }
  return best === null ? null : preview(best);
}

/** `source` with every edit made, in order. Throws DesignEditError. */
export function editSource(
  source: string,
  edits: readonly DesignEdit[],
  max = MAX_EDITED_CHARS,
): string {
  let out = source;
  edits.forEach((edit, index) => {
    if (!edit.find.trim())
      throw new DesignEditError("empty", index, "`find` is empty. Copy the text to change.");
    if (edit.find === edit.replace)
      throw new DesignEditError(
        "no_change",
        index,
        `"${preview(edit.find)}" is replaced with itself, so nothing would change.`,
      );
    const places = placesOf(out, edit.find, edit.replace);
    const count = places.length / 2;
    if (count === 0) {
      const near = nearestLine(out, edit.find);
      throw new DesignEditError(
        "not_found",
        index,
        `"${preview(edit.find)}" isn't in the email.${near ? ` The closest text is "${near}".` : ""} Read the template again and copy the text exactly as it is there.`,
      );
    }
    if (count > 1 && !edit.all)
      throw new DesignEditError(
        "ambiguous",
        index,
        `"${preview(edit.find)}" is in the email ${count} times. Include more of the text around the one to change, or set \`all\` to change every one.`,
      );
    let length = out.length + count * edit.replace.length;
    for (let i = 0; i < places.length; i += 2) length -= places[i + 1]! - places[i]!;
    // An email already past it can still be cut shorter.
    if (length > Math.max(max, out.length))
      throw new DesignEditError(
        "too_long",
        index,
        `Replacing "${preview(edit.find)}" would make the email ${length.toLocaleString("en-US")} characters long. The most is ${max.toLocaleString("en-US")}.`,
      );
    out = swap(out, places, edit.replace);
  });
  return out;
}

// --------------------------------------------------------------- diffing --

type Pair = readonly [number, number];

/**
 * Which items of `a` are still in `b`, in order. Common ends first, then
 * items that appear once on both sides as anchors (a patience diff), so a
 * long HTML email is linear in practice; a small gap is matched exactly.
 */
export function matchSequences(a: readonly string[], b: readonly string[]): Pair[] {
  const out: Pair[] = [];
  // Explicit stack: a hostile document must not exhaust the call stack.
  const work: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (work.length) {
    let [a0, a1, b0, b1] = work.pop()!;
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push([a0++, b0++]);
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) out.push([--a1, --b1]);
    if (a0 >= a1 || b0 >= b1) continue;

    const anchors = uniqueAnchors(a, a0, a1, b, b0, b1);
    if (anchors.length) {
      let pa = a0;
      let pb = b0;
      for (const [i, j] of anchors) {
        work.push([pa, i, pb, j]);
        out.push([i, j]);
        pa = i + 1;
        pb = j + 1;
      }
      work.push([pa, a1, pb, b1]);
    } else if ((a1 - a0) * (b1 - b0) <= 250_000) {
      out.push(...longestCommon(a, a0, a1, b, b0, b1));
    }
  }
  return out.sort((x, y) => x[0] - y[0]);
}

function uniqueAnchors(
  a: readonly string[],
  a0: number,
  a1: number,
  b: readonly string[],
  b0: number,
  b1: number,
): Pair[] {
  const seen = new Map<string, { a: number; b: number; na: number; nb: number }>();
  for (let i = a0; i < a1; i++) {
    const e = seen.get(a[i]!);
    if (e) e.na++;
    else seen.set(a[i]!, { a: i, b: -1, na: 1, nb: 0 });
  }
  for (let j = b0; j < b1; j++) {
    const e = seen.get(b[j]!);
    if (!e) continue;
    e.nb++;
    e.b = j;
  }
  const once = [...seen.values()].filter((e) => e.na === 1 && e.nb === 1);
  // The longest run of them that keeps b's order (they are in a's order).
  const tails: number[] = [];
  const prev = new Array<number>(once.length).fill(-1);
  once.forEach((e, k) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (once[tails[mid]!]!.b < e.b) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1]!;
    tails[lo] = k;
  });
  const out: Pair[] = [];
  for (let k = tails.length ? tails[tails.length - 1]! : -1; k >= 0; k = prev[k]!)
    out.push([once[k]!.a, once[k]!.b]);
  return out.reverse();
}

function longestCommon(
  a: readonly string[],
  a0: number,
  a1: number,
  b: readonly string[],
  b0: number,
  b1: number,
): Pair[] {
  const n = a1 - a0;
  const m = b1 - b0;
  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      t[i * w + j] =
        a[a0 + i] === b[b0 + j]
          ? t[(i + 1) * w + j + 1]! + 1
          : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!);
  const out: Pair[] = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[a0 + i] === b[b0 + j]) out.push([a0 + i++, b0 + j++]);
    else if (t[(i + 1) * w + j]! >= t[i * w + j + 1]!) i++;
    else j++;
  }
  return out;
}

// --------------------------------------------------------------- merging --

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

// A value as a comparable string. A block's own `id` is left out (a parse
// mints new ones); a component reference's id says which component it is.
function canon(value: unknown, inRef = false): string {
  if (Array.isArray(value)) return `[${value.map((v) => canon(v)).join(",")}]`;
  if (isObject(value))
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined && (inRef || k !== "id"))
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(value[k], k === "componentRef")}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

type PairUp = (before: unknown[], after: unknown[]) => Map<number, number>;

/** `stored` changed the way `base` became `next`. What didn't change is `stored`'s. */
function merge(stored: unknown, base: unknown, next: unknown, pairUp: PairUp): unknown {
  if (canon(next) === canon(base)) return stored;
  if (Array.isArray(stored) && Array.isArray(base) && Array.isArray(next))
    return mergeList(stored, base, next, pairUp);
  if (isObject(stored) && isObject(base) && isObject(next)) {
    if (stored.type !== next.type || base.type !== next.type) return next;
    const out: Json = {};
    for (const k of new Set([...Object.keys(stored), ...Object.keys(next)])) {
      if (k === "id") out.id = stored.id ?? next.id;
      // Something the source couldn't show (an HTML block's CSS, a run's
      // size): the author never saw it, so it wasn't removed.
      else if (next[k] === undefined) {
        if (base[k] === undefined) out[k] = stored[k];
      } else if (stored[k] === undefined || base[k] === undefined) {
        // A default the parse filled in isn't a change; anything else is new.
        if (canon(next[k]) !== canon(base[k])) out[k] = next[k];
        else if (stored[k] !== undefined) out[k] = stored[k];
      } else out[k] = merge(stored[k], base[k], next[k], pairUp);
    }
    // Styled words the source couldn't show belong to the old text: kept beside
    // a new one, they are what the email would still say.
    if (next.content === undefined && out.content !== undefined && out.text !== stored.text)
      delete out.content;
    return out;
  }
  if (typeof stored === "string" && typeof base === "string" && typeof next === "string")
    return mergeText(stored, base, next);
  return next;
}

function mergeList(stored: unknown[], base: unknown[], next: unknown[], pairUp: PairUp): unknown[] {
  const baseKeys = base.map((v) => canon(v));
  // Which stored item each base item was printed from. The same count reads
  // back one for one; otherwise only the ones that came back exactly are known.
  const from = new Map<number, number>(
    stored.length === base.length
      ? base.map((_, i) => [i, i] as const)
      : matchSequences(
          stored.map((v) => canon(v)),
          baseKeys,
        ).map(([s, b]) => [b, s] as const),
  );
  const ours = (b: number, fallback: unknown) => {
    const s = from.get(b);
    return s === undefined ? fallback : stored[s];
  };

  const kept = new Map(
    matchSequences(
      baseKeys,
      next.map((v) => canon(v)),
    ).map(([b, n]) => [n, b] as const),
  );
  const out: unknown[] = [];
  let b = 0;
  for (let n = 0; n < next.length;) {
    const same = kept.get(n);
    if (same !== undefined) {
      out.push(ours(same, next[n]));
      b = same + 1;
      n++;
      continue;
    }
    // A stretch where something changed: pair what was edited in place.
    let nEnd = n;
    while (nEnd < next.length && !kept.has(nEnd)) nEnd++;
    const bEnd = nEnd < next.length ? kept.get(nEnd)! : base.length;
    const pairs = pairUp(base.slice(b, bEnd), next.slice(n, nEnd));
    for (let k = n; k < nEnd; k++) {
      const p = pairs.get(k - n);
      out.push(
        p === undefined ? next[k] : merge(ours(b + p, base[b + p]), base[b + p], next[k], pairUp),
      );
    }
    n = nEnd;
    b = bEnd;
  }
  return out;
}

const kind = (v: unknown) => (isObject(v) ? String(v.type ?? "object") : typeof v);

/** Which old item each new one was edited from: the same place, else the closest of its type. */
function pairEdited(before: unknown[], after: unknown[]): Map<number, number> {
  const pairs = new Map<number, number>();
  if (before.length === after.length && before.every((v, i) => kind(v) === kind(after[i]))) {
    before.forEach((_, i) => pairs.set(i, i));
    return pairs;
  }
  return pairClosest(before, after, (a, b) => keptWords(canon(a), canon(b)));
}

/**
 * The same for a whole new body, where a block in an old one's place may have
 * nothing to do with it: only blocks that still say much the same are paired,
 * so new content never takes on an old block's settings the source can't show.
 */
function pairSameContent(before: unknown[], after: unknown[]): Map<number, number> {
  const words = new Map([...before, ...after].map((v) => [v, contentWords(v)] as const));
  return pairClosest(before, after, (a, b) => {
    const [x, y] = [words.get(a)!, words.get(b)!];
    const most = Math.max(x.length, y.length);
    // A spacer or a divider says nothing: any of its type will do.
    return most === 0 ? 1 : matchSequences(x, y).length / most;
  });
}

// What a reader or a link gets from a block and the blocks inside it.
const wordsOf = (s: string) => s.match(/[\p{L}\p{N}]+/gu);
const CONTENT_KEYS = new Set(["text", "html", "markdown", "label", "href", "src", "alt"]);
function contentWords(value: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown, key?: string) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (isObject(v)) for (const k of Object.keys(v)) walk(v[k], k);
    else if (typeof v === "string" && key !== undefined && CONTENT_KEYS.has(key))
      // HTML that is only images has no words but its markup's.
      out.push(...(wordsOf(v.replace(/<[^>]*>/g, " ")) ?? wordsOf(v) ?? []));
  };
  walk(value);
  return out;
}

function pairClosest(
  before: unknown[],
  after: unknown[],
  alike: (before: unknown, after: unknown) => number,
): Map<number, number> {
  const pairs = new Map<number, number>();
  let from = 0;
  after.forEach((item, i) => {
    let best = -1;
    let score = 0.3;
    for (let k = from; k < Math.min(before.length, from + 50); k++) {
      if (kind(before[k]) !== kind(item)) continue;
      const s = alike(before[k], item);
      if (s > score) {
        score = s;
        best = k;
      }
    }
    if (best >= 0) {
      pairs.set(i, best);
      from = best + 1;
    }
  });
  return pairs;
}

// A text as its words and the spacing around them: gaps[i] is before words[i],
// and the last one is after the end.
function spaced(text: string): { words: string[]; gaps: string[] } {
  const words = text.match(/\S+/g) ?? [];
  const gaps: string[] = [];
  let at = 0;
  for (const w of words) {
    const from = text.indexOf(w, at);
    gaps.push(text.slice(at, from));
    at = from + w.length;
  }
  gaps.push(text.slice(at));
  return { words, gaps };
}

// HTML and long text: the stored words and their spacing, except where the
// edit changed them. Printing indents an HTML block's lines and reading it
// back folds them, so taking the parsed text as it is would reflow pasted HTML
// on every edit.
function mergeText(stored: string, base: string, next: string): string {
  if (stored === base) return next;
  const s = spaced(stored);
  const b = spaced(base);
  if (s.words.length !== b.words.length || s.words.some((w, i) => w !== b.words[i])) return next;
  const n = spaced(next);
  const from = new Map(matchSequences(b.words, n.words).map(([i, j]) => [j, i] as const));
  // A gap is the stored one when the edit left it as the author read it, seen
  // from the word before it or the word after it.
  const gap = (j: number): string => {
    const read = n.gaps[j]!;
    const before = j === 0 ? -1 : from.get(j - 1);
    if (before !== undefined && b.gaps[before + 1] === read) return s.gaps[before + 1]!;
    const after = j === n.words.length ? b.words.length : from.get(j);
    if (after !== undefined && b.gaps[after] === read) return s.gaps[after]!;
    return read;
  };
  return n.words.map((w, j) => gap(j) + w).join("") + gap(n.words.length);
}

/** `doc` with an id of its own on every block (an inserted copy brings its original's). */
function withUniqueIds<T>(doc: T): T {
  const seen = new Set<string>();
  const walk = (v: unknown, inRef = false): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (!isObject(v)) return v;
    const out: Json = {};
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, k === "componentRef");
    if (!inRef && typeof v.type === "string" && typeof v.id === "string") {
      if (seen.has(v.id)) out.id = newBlockId();
      seen.add(out.id as string);
    }
    return out;
  };
  return walk(doc) as T;
}

// What `tsx` shows of single words now and didn't before 2026-12-26 (their
// font a day longer): a copy read then may still be sent back.
const WORD_STYLES = { fontFamily: "font", fontSize: "size" } as const;
type WordStyle = keyof typeof WORD_STYLES;
const ALL_WORD_STYLES = Object.keys(WORD_STYLES) as WordStyle[];

const hasWordStyle = (value: unknown, style: WordStyle): boolean =>
  Array.isArray(value)
    ? value.some((v) => hasWordStyle(v, style))
    : isObject(value) &&
      ((isObject(value.marks) && value.marks[style] !== undefined) ||
        Object.values(value).some((v) => hasWordStyle(v, style)));

/**
 * A design as an older TSX showed it, without the `styles` of single words;
 * null when it has none. Whoever sends that copy back didn't take them out:
 * they never saw them.
 */
export function withoutWordStyles<T extends Pick<EmailDocument, "blocks" | "compositionMode">>(
  doc: T,
  styles: readonly WordStyle[] = ALL_WORD_STYLES,
): T | null {
  const gone = styles.filter((s) => hasWordStyle(doc.blocks, s));
  if (doc.compositionMode === "simple" || gone.length === 0) return null;
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (!isObject(value)) return value;
    const out: Json = {};
    for (const [k, v] of Object.entries(value))
      if (k === "marks" && isObject(v)) {
        const marks = Object.entries(v).filter(([m]) => !gone.includes(m as WordStyle));
        if (marks.length > 0) out.marks = Object.fromEntries(marks);
      } else out[k] = strip(v);
    return out;
  };
  return { ...doc, blocks: strip(doc.blocks) as T["blocks"] };
}

const notShownIn = (next: EmailDocument) =>
  ALL_WORD_STYLES.filter((s) => !hasWordStyle(next.blocks, s));

/** What to say when words of `merged` keep a font or a size the body written for it, `next`, doesn't show. */
export function keptWordStylesNote(next: EmailDocument, merged: EmailDocument): string | null {
  if (merged.compositionMode === "simple") return null;
  const kept = notShownIn(next).filter((s) => hasWordStyle(merged.blocks, s));
  if (kept.length === 0) return null;
  const what = kept.map((s) => `a ${WORD_STYLES[s]}`).join(" and ");
  return `Some words keep ${what} of their own, which this \`tsx\` doesn't show. To take ${kept.length > 1 ? "them" : "it"} off, read the template again and send \`edits\`.`;
}

/**
 * `next` (a body written from what the author read of `stored`) as a change to
 * `stored`: blocks it left alone are the stored ones, byte for byte. A block it
 * replaced with other content is exactly what the new body says.
 */
export function mergeIntoStored(
  stored: EmailDocument,
  next: EmailDocument,
  options?: BodyOptions,
): EmailDocument {
  // Another kind of email (Simple ↔ Designed) is a new body, not an edit.
  if ((stored.compositionMode ?? "designed") !== (next.compositionMode ?? "designed")) return next;
  if (stored.blocks.length === 0) return next;
  try {
    const shown = withoutWordStyles(stored, notShownIn(next)) ?? stored;
    const source = editableSource(shown);
    if (source === null) return next;
    const base = parseSource(source, shown, options, true).doc;
    const blocks = merge(stored.blocks, base.blocks, next.blocks, pairSameContent);
    const theme = merge(stored.theme, base.theme, next.theme, pairSameContent);
    const merged = EmailDocumentSchema.safeParse(withUniqueIds({ ...next, blocks, theme }));
    return merged.success ? merged.data : next;
  } catch {
    // A stored body that doesn't print or read back: nothing to compare with.
    return next;
  }
}

// A Code email is one block of HTML: edited as it is, character for character.
// Null for any other email, and for text only its TSX has (`<Email …>`).
function editRawHtml(doc: EmailDocument, edits: readonly DesignEdit[]): EmailDocument | null {
  const only = doc.blocks[0];
  if (templateEditor(doc) !== "code" || doc.blocks.length !== 1 || only?.type !== "html")
    return null;
  try {
    const html = editSource(only.html, edits);
    return EmailDocumentSchema.parse({ ...doc, blocks: [{ ...only, html }] });
  } catch (err) {
    if (err instanceof DesignEditError && err.reason === "not_found") return null;
    throw err;
  }
}

/**
 * `doc` with `edits` made, everything else as stored. Throws DesignEditError
 * when an edit doesn't match, and the codec's own errors when the edited body
 * doesn't parse. An edit that turns out to change nothing is refused.
 */
export function applyDesignEdits(
  doc: EmailDocument,
  edits: readonly DesignEdit[],
  options?: BodyOptions,
): { doc: EmailDocument; warnings: string[] } {
  const raw = editRawHtml(doc, edits);
  if (raw) return { doc: raw, warnings: [] };
  const max = doc.compositionMode === "simple" ? SIMPLE_EMAIL_MAX_CHARS : MAX_EDITED_CHARS;
  const source = editableSource(doc);
  if (source === null || (doc.compositionMode === "simple" && source.length > max))
    throw new DesignEditError(
      "not_found",
      0,
      "This email's body can't be edited by text. Send the whole body.",
    );
  const base = parseSource(source, doc, options, true).doc;
  // What the author read has every setting on <Email>, so one that is gone was
  // taken out. The others go back to a default; this one has none.
  const { headingFontFamily: _heading, ...theme } = doc.theme;
  void _heading;
  const parsed = parseSource(editSource(source, edits, max), { ...doc, theme }, options);
  const next = parsed.doc;
  const merged = merge(doc, base, next, pairEdited) as EmailDocument;
  if (canon(merged) === canon(doc))
    throw new DesignEditError("no_change", 0, "The edits don't change anything in the email.");
  return {
    doc: EmailDocumentSchema.parse(withUniqueIds(merged)),
    warnings: parsed.warnings,
  };
}

// --------------------------------------------------------- what it changed --

function keptWords(before: string, after: string): number {
  const a = before.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (a.length === 0) return 1;
  const b = after.match(/[\p{L}\p{N}]+/gu) ?? [];
  return matchSequences(a, b).length / a.length;
}

export type DesignChange = {
  /** Content blocks of the old email still there exactly, and how many it had. */
  kept: number;
  total: number;
  /** 0–1: how much of the old email is still in the new one, words and markup. */
  keptShare: number;
};

type Leaf = Json & { type: string };
function leavesOf(blocks: readonly unknown[]): Leaf[] {
  const out: Leaf[] = [];
  const walk = (list: readonly unknown[]) => {
    for (const raw of list) {
      if (!isObject(raw)) continue;
      const nested = [raw.children, raw.columns, raw.branches].filter(Array.isArray) as unknown[][];
      if (nested.length) nested.forEach(walk);
      else if (raw.type !== "spacer") out.push(raw as Leaf);
    }
  };
  walk(blocks);
  return out;
}

/** How much of `prev` is still in `next`, for telling an edit from a rewrite. */
export function designChange(prev: EmailDocument, next: EmailDocument): DesignChange {
  const before = leavesOf(prev.blocks).map((b) => canon(b));
  const after = leavesOf(next.blocks).map((b) => canon(b));
  return {
    kept: matchSequences(before, after).length,
    total: before.length,
    keptShare: before.length ? keptWords(before.join(" "), after.join(" ")) : 1,
  };
}
