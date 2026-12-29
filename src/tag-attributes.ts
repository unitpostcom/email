// Template tags inside HTML attributes, kept whole while the HTML is cleaned.
//
// An HTML parser ends `alt="{% if plan == "pro" %}Pro{% endif %}"` at the
// quote before `pro`, so a cleaned template came back with `plan == " pro"`:
// a condition that is never true, and no error. The template language reads
// `&quot;` inside a tag as the quote it stands for (decodeTagEntities), so a
// tag's quotes are written that way before the parser sees them.

import { blockBodyEnd, findClose } from "./template-language/lexer";
import { attributeQuotesAt } from "./util";

/** Whether a text can hold a template tag at all. */
export function mayHoldTags(text: string): boolean {
  return text.includes("{{") || text.includes("{%");
}

// Where each tag starts and ends, as the lexer reads them: past quotes, and
// never inside a {% raw %} or {% comment %} body. A comment is one span, body
// and all, as none of it is sent; a raw body is text between two. Linear: an
// opener is looked for again only once passed, and one that never closes ends
// the scan.
function tagSpans(source: string): [start: number, end: number][] {
  const spans: [number, number][] = [];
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
    if (close === -1) break;
    const span: [number, number] = [open, close + 2];
    pos = close + 2;
    spans.push(span);
    if (isOutput) continue;
    const name = /^-?\s*([A-Za-z_]+)/.exec(source.slice(open + 2, close))?.[1];
    const bodyEnd = name ? blockBodyEnd(name, source, pos) : undefined;
    if (bodyEnd === -1) break;
    if (bodyEnd === undefined) continue;
    pos = bodyEnd;
    if (name === "comment") span[1] = bodyEnd;
    // From before its end: another tag may open right there.
    else spans.push([source.lastIndexOf("{%", bodyEnd - 1), bodyEnd]);
  }
  return spans;
}

/**
 * The text with each tag taken out: what's left when none prints anything. A
 * `{%-` or `-%}` takes the space beside it, as it does when sent.
 */
export function withoutTags(source: string): string {
  const kept: string[] = [];
  let at = 0;
  let trimNext = false;
  const keep = (text: string) => kept.push(trimNext ? text.trimStart() : text);
  for (const [start, end] of tagSpans(source)) {
    keep(source.slice(at, start));
    if (source[start + 2] === "-") {
      let last = "";
      while (last === "" && kept.length) last = kept.pop()!.trimEnd();
      kept.push(last);
    }
    trimNext = source[end - 3] === "-";
    at = end;
  }
  keep(source.slice(at));
  return kept.join("");
}

/**
 * The markup with every quote that would end the attribute value its tag sits
 * in written as an entity. Tags in text, and quotes of the other kind
 * (`alt="{{ name | default: 'you' }}"`), stay as typed.
 */
export function encodeTagQuotes(markup: string): string {
  if (!mayHoldTags(markup)) return markup;
  const spans = tagSpans(markup);
  // The markup is read with its tags blanked out, so a quote inside one can't
  // look like the end of a value.
  let blanked = "";
  let at = 0;
  for (const [start, end] of spans) {
    blanked += markup.slice(at, start) + "x".repeat(end - start);
    at = end;
  }
  blanked += markup.slice(at);
  const quotes = attributeQuotesAt(blanked, new Set(spans.map(([start]) => start)));
  let out = "";
  at = 0;
  for (const [start, end] of spans) {
    const tag = markup.slice(start, end);
    const quote = quotes.get(start);
    out += markup.slice(at, start);
    if (quote === '"') out += tag.replace(/"/g, "&quot;");
    else if (quote === "'") out += tag.replace(/'/g, "&#39;");
    else out += tag;
    at = end;
  }
  return out + markup.slice(at);
}
