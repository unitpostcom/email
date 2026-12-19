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
  return edit(masked).replace(MARKER, (marker, i: string) => kept[Number(i)] ?? marker);
}
