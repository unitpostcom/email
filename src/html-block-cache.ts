// An HTML block is cleaned (sanitizeEmailHtml) for the HTML part and turned
// into words (htmlToPlainText) for the text part once per message. Both read
// the whole block with a parser several times, and a campaign's recipients
// differ only in the few values its tags print: a 23 KB pasted email took
// 14 ms of CPU a recipient, about 90 % of it here (2026-12-25).
//
// So the block is worked on once with a stand-in token for each printed value,
// and every recipient whose block is the same around the values gets that
// result with their own values put in. It must be exactly what cleaning that
// recipient's own block gives, so a value is stood in for only when neither
// pass can tell it from its token:
//
// - The value is plain (PLAIN_TEXT, PLAIN_ADDRESS): no character that either
//   pass escapes, decodes, trims, collapses or reads as markup.
// - Its token came back from the sanitizer as often as it went in, where the
//   output is text, or in an `href` / `src` whose scheme and host were settled
//   before it (placesOf). That output is escaped, so in it a raw `<` always
//   opens a tag and the next `>` ends it. A value in a tag's name, a style, a
//   comment or any other attribute doesn't pass.
//
// Anything else is cleaned on its own, as before.

import { newNonce, sanitizeEmailHtml } from "./sanitize";

/** A block with its tags filled, and where each value they printed sits in it (start, end). */
export type FilledMarkup = { html: string; printed: readonly (readonly [number, number])[] };

// The sanitizer escapes `& < > "`; htmlToPlainText collapses and trims
// whitespace and reads "•" as a bullet and U+0001 as a block's start; a
// preview's marks are in the private use area (annotate.ts). One space between
// words is kept by both.
const PLAIN = "[^\\s&<>\"'`\\u0000-\\u001f\\u007f-\\u009f•\\ue000-\\uf8ff]+";
const PLAIN_TEXT = new RegExp(`^${PLAIN}(?: ${PLAIN})*$`);
// A whole web address as markup holds it (`&` escaped).
const PLAIN_ADDRESS =
  /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/(?:[A-Za-z0-9._~:/?@$()*+,;=%-]|&amp;)*$/;
// Part of an address, after its host.
const ADDRESS_PART = /^[A-Za-z0-9._~@-]+$/;
// The words htmlToPlainText looks for in an address (POWERED_BY_SENTINEL).
const POWERED_BY = "powered_by";

// A process sends a few campaigns at once, each with a few branches. More
// printed values than MAX_VALUES is a long loop, whose rows differ for everyone.
const MAX_ENTRIES = 64;
const MAX_CHARS = 16 * 1024 * 1024;
const MAX_VALUES = 200;

const PREFIX = `uqslot${newNonce()}n`;
// The letter says which kind of value stands there ("a" a whole address, "t"
// text). The source is the cache key, so without it `href="{{ url }}"` and
// `href="https://{{ host }}/"` would share an entry, and a host would go in
// under the rules for an address, which don't look at it again.
const tokens = () => new RegExp(`${PREFIX}[at](\\d+)q`, "g");

type Slot = { address: boolean; token: string };
type Skeleton = { source: string; slots: Slot[]; values: string[] };
type Cut = { parts: string[]; order: number[] };
type Place = { slot: number; inAddress: boolean; inLink: boolean };
type Entry = {
  skeleton: Pick<Skeleton, "source" | "slots">;
  places: Place[];
  /** What the block sits on, when the sanitizer asked for it (SanitizeOptions.bodyTextOn). */
  surface: string | null | undefined;
  html: Cut;
  /** Made when a text part first asks for it. */
  text?: Cut;
  chars: number;
};

function skeletonOf({ html, printed }: FilledMarkup): Skeleton | null {
  if (printed.length > MAX_VALUES || html.includes(PREFIX)) return null;
  const slots: Slot[] = [];
  const values: string[] = [];
  const known = new Map<string, number>();
  let source = "";
  let at = 0;
  for (const [start, end] of printed) {
    const value = html.slice(start, end);
    if (value === "") continue;
    let slot = known.get(value);
    if (slot === undefined) {
      const address = PLAIN_ADDRESS.test(value);
      if (value.includes(POWERED_BY) || !(address || PLAIN_TEXT.test(value))) return null;
      // One token per value, not per place: two places that hold the same
      // text for this recipient hold the same token.
      slot = slots.length;
      const token = `${PREFIX}${address ? "a" : "t"}${slot}q`;
      slots.push({ address, token: address ? `https://${token}/` : token });
      values.push(value);
      known.set(value, slot);
    }
    source += html.slice(at, start) + slots[slot]!.token;
    at = end;
  }
  return { source: source + html.slice(at), slots, values };
}

/** `text` cut at its tokens: what stands between them, and whose value goes at each. Null when one was altered. */
function cut(text: string, slots: readonly Slot[]): Cut | null {
  const parts: string[] = [];
  const order: number[] = [];
  let at = 0;
  for (const m of text.matchAll(tokens())) {
    const slot = Number(m[1]);
    const known = slots[slot];
    if (!known) return null;
    const { address, token } = known;
    const start = address ? m.index - "https://".length : m.index;
    if (start < at || !text.startsWith(token, start)) return null;
    parts.push(text.slice(at, start));
    order.push(slot);
    at = start + token.length;
  }
  parts.push(text.slice(at));
  return { parts, order };
}

function join({ parts, order }: Cut, values: readonly string[]): string {
  let out = parts[0]!;
  for (let i = 0; i < order.length; i++) out += values[order[i]!]! + parts[i + 1]!;
  return out;
}

// A reference left open right before a value would take its first characters
// into it: `&{{ x }}` with "copy" is "©".
const OPEN_REFERENCE = /&[#\w]*$/;
const SETTLED_ADDRESS = /^https?:\/\/[^\s"/?#\\]+[/?#]/i;
const ADDRESS_ATTRIBUTE = /\s(?:href|src)="([^"]*)$/;

const within = (text: string, at: number, open: string, close: string) =>
  text.lastIndexOf(open, at) > text.lastIndexOf(close, at);

/** Where the tokens sit in the sanitizer's output, or null when one sits where its value could matter. */
function placesOf(source: string, cleaned: string, slots: readonly Slot[]): Place[] | null {
  const went = cut(source, slots);
  const came = cut(cleaned, slots);
  if (!went || !came) return null;
  if ([...went.order].sort().join() !== [...came.order].sort().join()) return null;
  // The parts end where the tokens start.
  if (went.parts.slice(0, -1).some((p) => OPEN_REFERENCE.test(p.slice(-40)))) return null;
  const links = [...cleaned.matchAll(/<a(?=[\s>])[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({
    from: m.index,
    to: m.index + m[0].length,
    tag: m[0].slice(0, m[0].indexOf(">") + 1),
    words: m[1]!.replace(/<[^>]*>/g, ""),
  }));
  const hrefOf = (tag: string) => /\shref="([^"]*)"/.exec(tag)?.[1] ?? "";
  const places: Place[] = [];
  let at = 0;
  for (const [i, slot] of came.order.entries()) {
    at += came.parts[i]!.length;
    const { address, token } = slots[slot]!;
    if (within(cleaned, at, "<!--", "-->") || within(cleaned, at, "<style", "</style")) return null;
    const inTag = within(cleaned, at, "<", ">");
    if (inTag) {
      const prefix = ADDRESS_ATTRIBUTE.exec(cleaned.slice(cleaned.lastIndexOf("<", at), at))?.[1];
      if (prefix === undefined) return null;
      if (!SETTLED_ADDRESS.test(prefix) && !(address && prefix === "")) return null;
    }
    // htmlToPlainText prints a link's address unless the link's words are that
    // address, so the two must differ whatever the value is: an address with a
    // value in it starts "https://", and words with a value in them hold none
    // of an address's punctuation (fits checks the value itself).
    const link = links.find((l) => l.from <= at && at < l.to);
    // It drops the hidden parts of the words first, so ":" and "/" anywhere in
    // them could come together. It also reads the last `href=` in the tag, a
    // `data-href` too: with more than one, it may not be the one read here.
    if (link) {
      if ((link.tag.match(/\bhref\s*=/gi)?.length ?? 0) > 1) return null;
      if (inTag && link.words.includes(":") && link.words.includes("/")) return null;
      if (!inTag && (address || !/[:/]/.test(hrefOf(link.tag)) || /[:/]/.test(link.words)))
        return null;
    }
    places.push({ slot, inAddress: inTag, inLink: Boolean(link) && !inTag });
    at += token.length;
  }
  return places;
}

/** Whether this recipient's values can stand where the tokens do. */
function fits(
  places: readonly Place[],
  slots: readonly Slot[],
  values: readonly string[],
): boolean {
  return places.every(
    ({ slot, inAddress, inLink }) =>
      (!inAddress || slots[slot]!.address || ADDRESS_PART.test(values[slot]!)) &&
      (!inLink || !/[:/]/.test(values[slot]!)),
  );
}

// Per process, the most recently used last. Null: a value sits where it can
// matter, so every recipient's block is cleaned on its own.
const entries = new Map<string, Entry | null>();
let held = 0;
const sizeOf = (key: string, entry: Entry | null) => entry?.chars ?? key.length;

function drop(key: string): void {
  const entry = entries.get(key);
  if (entry === undefined) return;
  entries.delete(key);
  held -= sizeOf(key, entry);
}

function keep(key: string, entry: Entry | null): void {
  drop(key);
  entries.set(key, entry);
  held += sizeOf(key, entry);
  for (const oldest of entries.keys()) {
    if (entries.size <= MAX_ENTRIES && held <= MAX_CHARS) break;
    drop(oldest);
  }
}

/** The entry for a block and this recipient's values, or null to clean it on its own. */
function entryFor(
  filled: FilledMarkup,
  bodyTextOn?: () => string | null,
): { entry: Entry; values: string[] } | null {
  const skeleton = skeletonOf(filled);
  if (!skeleton) return null;
  const { source, slots, values } = skeleton;
  let entry = entries.get(source);
  // The text part doesn't ask what the block sits on: the words don't depend on it.
  const moved =
    entry && bodyTextOn && entry.surface !== undefined && entry.surface !== bodyTextOn();
  if (entry === undefined || moved) {
    // Only the HTML part makes an entry: it runs first and knows the surface.
    if (!bodyTextOn) return null;
    let surface: string | null | undefined;
    const html = sanitizeEmailHtml(source, { bodyTextOn: () => (surface = bodyTextOn()) }).html;
    const places = placesOf(source, html, slots);
    const parts = places && cut(html, slots);
    entry = parts
      ? {
          skeleton: { source, slots },
          places,
          surface,
          html: parts,
          chars: source.length + html.length,
        }
      : null;
    keep(source, entry);
  } else {
    entries.delete(source);
    entries.set(source, entry);
  }
  return entry && fits(entry.places, entry.skeleton.slots, values) ? { entry, values } : null;
}

/**
 * `sanitizeEmailHtml(dropMarks(filled.html), { bodyTextOn }).html`, worked out
 * once for all recipients where it can be. `dropMarks` (dropMarkupMarks) only
 * changes a block that holds a preview's mark characters.
 */
export function cleanFilledMarkup(
  filled: FilledMarkup,
  bodyTextOn: () => string | null,
  dropMarks: (html: string) => string,
): string {
  const unmarked = dropMarks(filled.html);
  const found = unmarked === filled.html ? entryFor(filled, bodyTextOn) : null;
  if (!found) return sanitizeEmailHtml(unmarked, { bodyTextOn }).html;
  return join(found.entry.html, found.values);
}

/** `toText(filled.html)` (htmlToPlainText), worked out once for all recipients where it can be. */
export function filledMarkupText(filled: FilledMarkup, toText: (html: string) => string): string {
  const found = entryFor(filled);
  if (!found) return toText(filled.html);
  const { entry, values } = found;
  if (!entry.text) {
    const { source, slots } = entry.skeleton;
    const text = toText(source);
    const parts = cut(text, slots);
    if (!parts) return toText(filled.html);
    entry.text = parts;
    entry.chars += text.length;
    if (entries.get(source) === entry) held += text.length;
  }
  // Words hold an address decoded; plain text is the same either way.
  const words = join(
    entry.text,
    values.map((v) => v.replace(/&amp;/g, "&")),
  );
  // A value can finish it: `utm_medium=powered_{{ x }}` with "by".
  return words.includes(POWERED_BY) ? toText(filled.html) : words;
}
