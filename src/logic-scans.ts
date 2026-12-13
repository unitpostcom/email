// Linear readers for template-logic text, in place of regexes that backtracked
// quadratically on a long run of spaces (100,000 took about 6.5 s): a Simple
// email's tag lines, a {% for %} head, and a tag a preview keeps as written.
// Each answers exactly as the regex it replaces did; logic-scans.test.ts keeps
// those regexes as the oracle.

const isSpace = (ch: string | undefined): boolean => ch !== undefined && /\s/.test(ch);

/**
 * A lone tag line `{%- keyword head -%}` (the caller has checked it starts
 * with `{%`, ends with `%}` and holds one tag): the keyword and its head as
 * `/^\{%-?\s*(kw…)\s+([\s\S]+?)\s*-?%\}$/` captured them, or null.
 */
export function readTagLine<K extends string>(
  tag: string,
  keywords: readonly K[],
): { keyword: K; head: string } | null {
  if (!tag.startsWith("{%") || !tag.endsWith("%}") || tag.length < 4) return null;
  let s = tag.slice(2, -2);
  if (s.startsWith("-")) s = s.slice(1);
  let i = 0;
  while (isSpace(s[i])) i++;
  const keyword = keywords.find((k) => s.startsWith(k, i) && isSpace(s[i + k.length]));
  if (!keyword) return null;
  let start = i + keyword.length;
  while (isSpace(s[start])) start++;
  // The head is at least one character: with only spaces after the keyword,
  // it's the last of them (the regex's \s+ gives one back).
  if (start === s.length) {
    if (s.length - (i + keyword.length) < 2) return null;
    return { keyword, head: s[s.length - 1]! };
  }
  // The shortest head the rest of the tag (spaces and one optional "-") ends.
  let end = s.length;
  if (s[end - 1] === "-") end--;
  while (end > start && isSpace(s[end - 1])) end--;
  if (end === start) end = start + 1;
  return { keyword, head: s.slice(start, end) };
}

/**
 * A {% for %} head, `item in list limit: 4`, as
 * `/^([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([\s\S]+?)(?:\s+limit:\s*(\d+))?$/`
 * captured it: [name, list, limit?], or null.
 */
export function readForHead(head: string): [string, string, string | undefined] | null {
  const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(head)?.[0];
  if (!name) return null;
  let i = name.length;
  if (!isSpace(head[i])) return null;
  while (isSpace(head[i])) i++;
  if (!head.startsWith("in", i) || !isSpace(head[i + 2])) return null;
  const inEnd = i + 2;
  i = inEnd;
  while (isSpace(head[i])) i++;
  if (i === head.length) {
    // Only spaces after "in": the list is the last of them.
    if (head.length - inEnd < 2) return null;
    return [name, head[head.length - 1]!, undefined];
  }
  const rest = head.slice(i);
  // ` limit: N` at the very end, after at least one space and a list.
  let e = rest.length;
  while (e > 0 && rest[e - 1]! >= "0" && rest[e - 1]! <= "9") e--;
  if (e < rest.length) {
    let k = e;
    while (k > 0 && isSpace(rest[k - 1])) k--;
    if (k >= 6 && rest.slice(k - 6, k) === "limit:") {
      let s0 = k - 6;
      while (s0 > 0 && isSpace(rest[s0 - 1])) s0--;
      if (s0 < k - 6 && s0 >= 1) return [name, rest.slice(0, s0), rest.slice(e)];
    }
  }
  return [name, rest, undefined];
}

/**
 * `{{ x | raw }}` as `{{ x }}`: what
 * `written.replace(/\s*\|\s*raw(\s*)\}\}$/, "$1}}")` gave.
 */
export function withoutRawFilter(written: string): string {
  if (!written.endsWith("}}")) return written;
  let s1 = written.length - 2;
  const close = s1;
  while (s1 > 0 && isSpace(written[s1 - 1])) s1--;
  if (s1 < 3 || written.slice(s1 - 3, s1) !== "raw") return written;
  let k = s1 - 3;
  while (k > 0 && isSpace(written[k - 1])) k--;
  if (written[k - 1] !== "|") return written;
  let q = k - 1;
  while (q > 0 && isSpace(written[q - 1])) q--;
  return `${written.slice(0, q)}${written.slice(s1, close)}}}`;
}
