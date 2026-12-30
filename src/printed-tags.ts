// Merge tags that aren't ours: `*|FNAME|*`, `%FIRST_NAME%`, `[[name]]`,
// `{first_name}`. Nothing fills them, so every reader sees the code, and a
// template pasted from another tool is full of them. Said to whoever writes the
// template and by the check before a campaign, never a refusal: the words may
// be meant.

import { decodeCharacterReferences } from "./entities";
import { usesTemplateLogic } from "./fill";
import { stripElements, stripTags } from "./linear-scans";
import type { EmailDocument } from "./schema";
import { DATE_PRESETS } from "./template-language/filters";
import { normalizeDocumentHrefs } from "./unsubscribe-link";

export interface PrintedTag {
  /** As written: `*|FNAME|*`. */
  tag: string;
  /** What to write here, or null when we have nothing that says the same. */
  write: string | null;
  /** `{first_name}`: one brace, where our own tag has two. */
  oneBrace?: boolean;
  /** `date: "MMMM D"`: another tool's date codes, which our `date` prints as text. */
  dateCodes?: boolean;
}

// Every pattern is bounded, so a long hostile text costs one read.
const STAR = /\*\|([^|*<>]{1,80})\|\*/g;
// `%FIRST_NAME%`, `%first_name%`, `%%FirstName%%`, `%recipient.first_name%`; not
// `50% off, 20%` and not the `%E2%80%` of an encoded address.
const PERCENT =
  /(?<![\w%=/&])(?:%([A-Za-z][A-Za-z0-9_]{2,40})%|%%([A-Za-z]\w{2,40})%%|%recipient\.(\w{1,40})%)(?![\w%])/g;
const SQUARE = /\[\[\s*([A-Za-z]\w{1,40})\s*\]\]|\[%\s*([A-Za-z]\w{1,40})[^%[\]]{0,60}%\]/g;
// `{plan}`, `${plan}` and `{$plan}`, not `{{plan}}`, `{% … %}` or `/users/{id}`.
const ONE_BRACE = /(?<![{%/\w])(\$?\{\s*\$?([a-z_]\w*(?:\.\w+)*)\s*\})(?!\})/gi;

// Where a reader sees one text end and the next begin: a paragraph, a cell, a
// line break. Without a space there, "%FNAME%" at the end of a paragraph runs
// into the next one's first word and is no longer a tag of its own. Bold or a
// link inside a word is no such place.
const TEXT_EDGE =
  /<\/?(?:address|article|aside|blockquote|br|button|caption|center|d[dlt]|div|figcaption|figure|footer|form|h[1-6r]|header|li|main|nav|ol|p|section|t(?:able|body|d|foot|h|head|r)|ul)(?=[\s/>])/gi;

const MARKDOWN_CODE = /```[\s\S]*?```|`[^`\n]*`/g;

// `| date: "MMMM D"`: our codes start with a percent sign, so this prints "MMMM D".
const DATE_FORMAT = /\|\s*date\s*:\s*(?:"([^"{}%\n]{1,60})"|'([^'{}%\n]{1,60})')/g;
const DATE_CODES: Readonly<Record<string, string>> = {
  YYYY: "%Y",
  yyyy: "%Y",
  YY: "%y",
  yy: "%y",
  MMMM: "%B",
  MMM: "%b",
  MM: "%m",
  M: "%-m",
  DD: "%d",
  dd: "%d",
  Do: "%-d",
  D: "%-d",
  d: "%-d",
  dddd: "%A",
  EEEE: "%A",
  ddd: "%a",
  EEE: "%a",
  HH: "%H",
  H: "%-H",
  hh: "%I",
  h: "%-I",
  mm: "%M",
  ss: "%S",
  A: "%p",
  a: "%p",
};

/** The same format in our codes, or null when a word in it is none we know. */
function ourDateFormat(format: string): string | null {
  let known = true;
  const out = format.replace(/[A-Za-z]+/g, (word) => {
    if (Object.hasOwn(DATE_CODES, word)) return DATE_CODES[word]!;
    known = false;
    return word;
  });
  return known ? out : null;
}

const OURS: Readonly<Record<string, string>> = {
  fname: "first_name",
  firstname: "first_name",
  first_name: "first_name",
  lname: "last_name",
  lastname: "last_name",
  last_name: "last_name",
  email: "email",
  email_address: "email",
  emailaddress: "email",
  unsub: "unsubscribe_url",
  unsubscribe: "unsubscribe_url",
  unsubscribe_url: "unsubscribe_url",
  unsubscribelink: "unsubscribe_url",
  "list:company": "company_name",
  "list:address": "company_address",
  "html:list_address_html": "company_address",
};

// What only the other tool can put there: its web copy of the email, its share
// and profile pages. `{{ archive }}` would name a value nobody has.
const ONLY_THEIRS =
  /^(?:archive|archive_page|webversion|web_version|browser_?link|view_?(?:online|in_?browser|as_?web_?page)|mirror_?page|forward|forward_to_a_?friend|update_profile|manage_preferences|rewards|mc_?preview_text|current_year)$/;

/** What to write for another tool's tag name. Logic (`IF:FNAME`) and tags only that tool has: null. */
function ours(name: string): string | null {
  const key = name.trim().toLowerCase();
  if (Object.hasOwn(OURS, key)) return `{{ ${OURS[key]} }}`;
  if (ONLY_THEIRS.test(key)) return null;
  return /^[a-z_]\w*$/.test(key) ? `{{ ${key} }}` : null;
}

/**
 * `source` with another tool's tags in our words where they can mean only one
 * thing: `*|FNAME|*`, `%FIRST_NAME%` and `[[first_name]]` are `{{ first_name }}`.
 * Every other tag stays as written, and `printedTags` names it.
 */
export function withOurTags(source: string): string {
  const known = (tag: string, name: string | undefined) => {
    const key = (name ?? "").trim().toLowerCase();
    return Object.hasOwn(OURS, key) ? `{{ ${OURS[key]} }}` : tag;
  };
  return source
    .replace(STAR, (tag, a) => known(tag, a))
    .replace(PERCENT, (tag, a, b, c) => known(tag, a ?? b ?? c))
    .replace(SQUARE, (tag, a, b) => known(tag, a ?? b));
}

function inSource(source: string, out: Map<string, PrintedTag>): void {
  const add = (tag: string, write: string | null, oneBrace = false) => {
    if (!out.has(tag)) out.set(tag, { tag, write, ...(oneBrace ? { oneBrace } : {}) });
  };
  // Code shown to a reader is shown on purpose, as in a Code block.
  const shown = stripElements(source, ["style", "script", "code", "pre"]);
  // A link's address too: `<a href="*|UNSUB|*">` is a dead link.
  for (const m of shown.matchAll(STAR)) add(m[0], ours(m[1]!));
  const plain = stripTags(shown.replace(TEXT_EDGE, " $&"));
  for (const m of plain.matchAll(PERCENT)) add(m[0], ours((m[1] ?? m[2] ?? m[3])!));
  for (const m of plain.matchAll(SQUARE)) add(m[0], ours((m[1] ?? m[2])!));
  for (const m of plain.matchAll(ONE_BRACE)) add(m[1]!, `{{ ${m[2]} }}`, true);
}

function dateFormats(source: string, out: Map<string, PrintedTag>): void {
  // A quote inside HTML text may be saved as `&quot;`.
  const text = source.includes("&") ? decodeCharacterReferences(source) : source;
  for (const m of text.matchAll(DATE_FORMAT)) {
    const format = (m[1] ?? m[2])!;
    if (Object.hasOwn(DATE_PRESETS, format) || !/[A-Za-z]/.test(format)) continue;
    const ours = ourDateFormat(format);
    const tag = `date: "${format}"`;
    if (!out.has(tag))
      out.set(tag, { tag, write: `date: "${ours ?? "%B %-d, %Y"}"`, dateCodes: true });
  }
}

/** Another tool's merge tags and date codes in the subject, the preview text and the blocks a reader sees, in that order. */
export function printedTags(
  doc: Pick<EmailDocument, "blocks" | "previewText" | "language"> &
    Partial<Pick<EmailDocument, "category">>,
  options: { subject?: string | null } = {},
): PrintedTag[] {
  const out = new Map<string, PrintedTag>();
  const read = (source: string) => {
    inSource(source, out);
    // Without template logic a filter is no filter.
    if (usesTemplateLogic(doc)) dateFormats(source, out);
  };
  if (options.subject) read(options.subject);
  if (doc.previewText) read(doc.previewText);
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    const block = value as Record<string, unknown>;
    // A code sample shows code on purpose.
    if (block.type === "code") return;
    for (const [key, v] of Object.entries(block)) {
      if (typeof v !== "string") visit(v);
      else if (key === "markdown") read(v.replace(MARKDOWN_CODE, " "));
      else if (key === "text" || key === "html" || key === "href") read(v);
    }
  };
  // A marketing link to another tool's unsubscribe tag works (unsubscribe-tags.ts).
  visit(
    doc.category === "marketing" ? normalizeDocumentHrefs(doc as EmailDocument).blocks : doc.blocks,
  );
  return [...out.values()];
}

/** One tag's note, for a write's warnings and the check before a send. */
export function printedTagNote({ tag, write, dateCodes }: PrintedTag): string {
  if (dateCodes) return `\`${tag}\` prints those letters, not the date. Write \`${write}\`.`;
  return write
    ? `\`${tag}\` prints as written. For the value, write \`${write}\`.`
    : `\`${tag}\` prints as written: it's another tool's tag. Remove it, or write what it should say.`;
}

const OWN_TAG = /\{\{\s*([^{}\s][^{}\n]{0,99}?)\s*\}\}|\{%-?\s*([^%{}\s][^%{}\n]{0,99}?)\s*-?%\}/g;

/**
 * An inline send (`html`, `text`, `subject`) is no template: the API sends its
 * `{{ first_name }}` and `{% if %}` as written, except the unsubscribe link.
 * The note for the first one it finds, or null.
 */
export function inlineTagNote(parts: readonly (string | null | undefined)[]): string | null {
  for (const part of parts) {
    if (!part || !(part.includes("{{") || part.includes("{%"))) continue;
    for (const m of part.matchAll(OWN_TAG)) {
      if (m[1] !== undefined && /^unsubscribe_url\b/i.test(m[1])) continue;
      return `tags_sent_as_written: \`${m[0]}\` is sent as written, because tags fill only in templates. Put the value in before you send, or save the email as a template and pass \`template\`.`;
    }
  }
  return null;
}
