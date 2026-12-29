/**
 * Markdown blocks read `*…*`, `**…**`, `_…_` and backticks as emphasis and code,
 * with plain regexes over the whole line. Inside a URL those characters are
 * part of the address: `utm_source=email&utm_medium=newsletter`, Google's
 * `?_gl=1*abc*_ga*MTIz`, a `new_arrivals` path. Read as emphasis, they put
 * `<em>` inside an href or dropped the underscores from the text part's URL,
 * and the link went somewhere else.
 *
 * `editOutsideUrls` hides every URL behind a marker while `edit` runs, then
 * puts each one back exactly as it was. The URLs are the hrefs the `links` pass
 * hands to `keep`, plus every bare `http(s)://` run left in the text. Emphasis
 * marks right after a bare URL stay outside it, so `*https://acme.com*` still
 * loses its stars.
 */

import { replaceMarkdownLinks } from "./linear-scans";

// Private-use characters, written as escapes so they show in a diff.
const OPEN = "\uE000";
const CLOSE = "\uE001";
const MARKER = /\uE000(\d+)\uE001/g;
// A bare URL: no whitespace, no tag or attribute punctuation (the HTML side
// runs this over its own generated <a> tags), and no marker characters.
const BARE_URL = /https?:\/\/[^\s<>"\uE000\uE001]+/g;
const EMPHASIS_MARKS = "*_`";

export function editOutsideUrls(
  text: string,
  links: (s: string, keep: (url: string) => string) => string,
  edit: (s: string) => string,
): string {
  // Text that already holds a marker character can't be masked safely: read it
  // the old way rather than guess which markers are ours.
  if (text.includes(OPEN) || text.includes(CLOSE)) return edit(links(text, (url) => url));
  const kept: string[] = [];
  const keep = (url: string) => `${OPEN}${kept.push(url) - 1}${CLOSE}`;
  const masked = links(text, keep).replace(BARE_URL, (url) => {
    let end = url.length;
    while (end > 0 && EMPHASIS_MARKS.includes(url[end - 1]!)) end--;
    return keep(url.slice(0, end)) + url.slice(end);
  });
  if (kept.length === 0) return edit(masked);
  // What was kept can hold a marker of its own (a tag inside an address).
  const restore = (s: string): string =>
    s.replace(MARKER, (marker, i: string) => {
      const whole = kept[Number(i)];
      return whole === undefined ? marker : restore(whole);
    });
  return restore(edit(masked));
}

// `_italic_` and `__bold__`, for the HTML and the plain text alike. Read in the
// author's own words, before any value is filled in: a coupon `_VIP_` or a
// `SAVE_20_NOW` keeps its underscores, and so do code, addresses and tags.
// `markUnderscores` puts a mark where each one starts and ends, and
// `readUnderscores` turns the marks into tags, or takes them out for text.
// Never inside a word. Bounded, so a long run of underscores costs one read.
const UNDERSCORE_BOLD = /(?<!\w)__([^\s_](?:[^_\n]{0,400}[^\s_])?)__(?!\w)/g;
const UNDERSCORE_ITALIC = /(?<!\w)_([^\s_](?:[^_\n]{0,400}[^\s_])?)_(?!\w)/g;
// Noncharacters, which no text holds (annotate.ts uses the eight before them).
const MARKS = ["\uFDD8", "\uFDD9", "\uFDDA", "\uFDDB"] as const;
const ANY_MARK = /[\uE000\uE001\uFDD8-\uFDDB]/;
const EMPHASIS_MARK = /[\uFDD8-\uFDDB]/g;
// Whole on one line: `{{ first_name }}`, `{% if a_b %}`, `` `__init__` ``.
const TAG_OR_CODE = /\{\{[^{}\n]*\}\}\}?|\{%[^{}\n]*%\}|`[^`\n]+`/g;

/** What readUnderscores writes for each mark: bold's start and end, then italic's. */
export type EmphasisTags = readonly [string, string, string, string];
export const EMPHASIS_TAGS: EmphasisTags = ["<strong>", "</strong>", "<em>", "</em>"];
export const NO_EMPHASIS_TAGS: EmphasisTags = ["", "", "", ""];

export function markUnderscores(markdown: string): string {
  if (!markdown.includes("_") || ANY_MARK.test(markdown)) return markdown;
  const logic: string[] = [];
  return editOutsideUrls(
    markdown,
    (s, keep) =>
      replaceMarkdownLinks(s, (text, href) => `[${text}](${keep(href)})`).replace(
        TAG_OR_CODE,
        (whole) => {
          const kept = keep(whole);
          if (whole.startsWith("{%")) logic.push(kept);
          return kept;
        },
      ),
    (s) => {
      // Half of an emphasis inside an `{% if %}` would open a tag and never close it.
      const mark = (open: string, close: string) => (whole: string, inner: string) =>
        logic.some((tag) => inner.includes(tag)) ? whole : `${open}${inner}${close}`;
      return s
        .replace(UNDERSCORE_BOLD, mark(MARKS[0], MARKS[1]))
        .replace(UNDERSCORE_ITALIC, mark(MARKS[2], MARKS[3]));
    },
  );
}

export function readUnderscores(text: string, tags: EmphasisTags): string {
  return text.replace(
    EMPHASIS_MARK,
    (mark) => tags[MARKS.indexOf(mark as (typeof MARKS)[number])] ?? "",
  );
}
