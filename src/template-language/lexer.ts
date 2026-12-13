// Splits template source into text, output ({{ … }}) and tag ({% … %}) tokens.
//
// Handles Liquid's whitespace control (`{{-`, `-}}`, `{%-`, `-%}`), quoted
// strings that contain the closing delimiter, `{% raw %}` and `{% comment %}`
// bodies (never parsed), and records a line and column for every token so an
// error can point at it.

import { TemplateError, type SourceLocation } from "./errors";

export type Token =
  | { kind: "text"; value: string; loc: SourceLocation }
  | { kind: "output"; source: string; written: string; loc: SourceLocation }
  | { kind: "tag"; name: string; args: string; loc: SourceLocation };

export function locator(source: string): (index: number) => SourceLocation {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") starts.push(i + 1);
  return (index: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: index - starts[lo] + 1 };
  };
}

// Index of `close` at or after `from`, skipping over quoted strings; -1 if none.
export function findClose(source: string, from: number, close: string): number {
  let quote: string | null = null;
  for (let i = from; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (source.startsWith(close, i)) return i;
  }
  return -1;
}

const BLOCK_BODY_TAGS: Record<string, RegExp> = {
  raw: /\{%-?\s*endraw\s*-?%\}/g,
  comment: /\{%-?\s*endcomment\s*-?%\}/g,
};

/**
 * Where the body of a {% raw %} or {% comment %} that ends at `from` stops:
 * the index after its {% endraw %} / {% endcomment %}, -1 when it's never
 * closed, undefined for any other tag. The body is never read as tags.
 */
export function blockBodyEnd(name: string, source: string, from: number): number | undefined {
  const bodyEnd = Object.hasOwn(BLOCK_BODY_TAGS, name) ? BLOCK_BODY_TAGS[name] : undefined;
  if (!bodyEnd) return undefined;
  bodyEnd.lastIndex = from;
  const found = bodyEnd.exec(source);
  return found ? found.index + found[0].length : -1;
}

export function tokenize(source: string): Token[] {
  const loc = locator(source);
  const tokens: Token[] = [];
  let pos = 0;
  let trimNextText = false;

  const pushText = (value: string, at: number) => {
    let v = value;
    if (trimNextText) v = v.replace(/^\s+/, "");
    trimNextText = false;
    if (v !== "") tokens.push({ kind: "text", value: v, loc: loc(at) });
  };
  const trimPreviousText = () => {
    const last = tokens[tokens.length - 1];
    if (last && last.kind === "text") {
      last.value = last.value.trimEnd();
      if (last.value === "") tokens.pop();
    }
  };

  // The next "{{" and "{%" at or after pos, each searched for again only once
  // pos passes it: a template full of one kind (and none of the other) would
  // otherwise rescan to the end for the missing one at every tag.
  let nextOut = -2;
  let nextTag = -2;
  while (pos < source.length) {
    if (nextOut !== -1 && nextOut < pos) nextOut = source.indexOf("{{", pos);
    if (nextTag !== -1 && nextTag < pos) nextTag = source.indexOf("{%", pos);
    const next = nextOut === -1 ? nextTag : nextTag === -1 ? nextOut : Math.min(nextOut, nextTag);
    if (next === -1) {
      pushText(source.slice(pos), pos);
      break;
    }
    pushText(source.slice(pos, next), pos);

    const isOutput = next === nextOut;
    const open = isOutput ? "{{" : "{%";
    const close = isOutput ? "}}" : "%}";
    let innerStart = next + 2;
    if (source[innerStart] === "-") {
      trimPreviousText();
      innerStart += 1;
    }
    const end = findClose(source, innerStart, close);
    if (end === -1) {
      throw new TemplateError("syntax_error", `"${open}" is never closed with "${close}".`, {
        location: loc(next),
      });
    }
    let innerEnd = end;
    if (source[end - 1] === "-" && end - 1 >= innerStart) {
      innerEnd = end - 1;
      trimNextText = true;
    }
    const inner = source.slice(innerStart, innerEnd).trim();
    pos = end + 2;

    if (isOutput) {
      tokens.push({
        kind: "output",
        source: inner,
        written: source.slice(next, pos),
        loc: loc(next),
      });
      continue;
    }

    const m = /^(#|[A-Za-z_]+)\s*([\s\S]*)$/.exec(inner);
    if (!m) {
      throw new TemplateError("syntax_error", "A tag needs a name, like {% if … %}.", {
        location: loc(next),
      });
    }
    const name = m[1];
    if (name === "#") continue; // inline comment: {% # note %}

    // An own key only: `{% __proto__ %}` or `{% constructor %}` would
    // otherwise read Object.prototype (verifier on #1955).
    const bodyEnd = Object.hasOwn(BLOCK_BODY_TAGS, name) ? BLOCK_BODY_TAGS[name] : undefined;
    if (bodyEnd) {
      bodyEnd.lastIndex = pos;
      const found = bodyEnd.exec(source);
      if (!found) {
        throw new TemplateError(
          "syntax_error",
          `{% ${name} %} is never closed with {% end${name} %}.`,
          {
            location: loc(next),
          },
        );
      }
      if (name === "raw") pushText(source.slice(pos, found.index), pos);
      pos = found.index + found[0].length;
      trimNextText = /-%\}$/.test(found[0]);
      continue;
    }
    tokens.push({ kind: "tag", name, args: m[2].trim(), loc: loc(next) });
  }
  return tokens;
}
