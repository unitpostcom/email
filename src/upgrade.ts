// Giving a template logic (DYNAMIC_TEMPLATES.md §8.3, ADR-0239).
//
// A template without logic (language v1) fills `{{name}}` and prints anything
// else as written. One with logic (v2) runs tags, filters, loops and
// conditions. `upgradeToLogic` moves a template to v2 and rewrites what was
// already in it so every message renders exactly as before:
//
//   - `{{name}}` in an HTML block becomes `{{name | raw}}`: v1 put the value
//     in as HTML, v2 escapes a value unless it says `raw`.
//   - Text v1 printed as written (`{% … %}`, `{{ x | f }}`, Handlebars
//     `{{#each}}` / `{{{x}}}`, `{{first-name}}`) is wrapped in
//     `{% raw %}…{% endraw %}`, so v2 prints it as written too.
//   - A name v1 read only from the caller (not a contact field, not declared)
//     is declared as the caller's input, so v2 doesn't read the contact for it.
//
// "Already in it" is `previous`: the template's v1 content. What the same
// write adds that wasn't there (a Condition block, a typed `{% if %}`) is new
// logic and runs. Without `previous`, everything in `doc` is old.
//
// Some v1 names have no v2 spelling (`{{true}}`, `{{a..b}}`): the upgrade
// reports them as problems and the caller refuses it, naming each one.
// Running it twice changes nothing more.

import { compileTemplate } from "./template-language";
import { attributeQuotesAt } from "./util";
import {
  isBuiltInContactField,
  isSystemVariableName,
  VariableSchema,
  type EmailDocument,
} from "./schema";

export type LogicUpgradeProblem = {
  // Where the text is: "subject", "previewText", or a block path ("blocks.2.html").
  where: string;
  // The text as written.
  text: string;
  message: string;
};

export type LogicUpgrade<D> = {
  doc: D;
  subject: string | null | undefined;
  problems: LogicUpgradeProblem[];
  // Whether anything but the language changed.
  rewritten: boolean;
};

type V1Content = {
  // Text v1 printed as written: each tag-like span, exactly as it appears.
  literalTags: Set<string>;
  // Every `{{name}}` v1 filled, anywhere.
  names: Set<string>;
  // The names v1 filled inside an HTML block.
  markupNames: Set<string>;
};

// v1's whole grammar (util.ts `interpolate`).
const V1_TOKEN = /\{\{\s*([\w.]+)\s*\}\}/g;
const RAW_OPEN = "{% raw %}";
const RAW_CLOSE = "{% endraw %}";
const RAW_END = /\{%-?\s*endraw\s*-?%\}/;

// Fields that are never filled: ids, styles, expressions (`if`, `each`),
// declarations and sample data. Everything else that holds text is.
const NOT_FILLED = new Set([
  "id",
  "type",
  "theme",
  "variables",
  "sampleData",
  "className",
  "language",
  "category",
  "version",
  "compositionMode",
  "if",
  "each",
  "as",
  "max",
  "fontFamily",
  "variable",
  "style",
  "name",
  "from",
]);

export function upgradeToLogic<D extends EmailDocument>(input: {
  doc: D;
  subject?: string | null;
  previous?: { doc: EmailDocument; subject?: string | null };
}): LogicUpgrade<D> {
  const old = readV1Content(
    input.previous?.doc ?? input.doc,
    input.previous ? input.previous.subject : input.subject,
  );
  return upgradeWith(input, old);
}

// The v1 output token `{{name}}` with ` | raw` added, as rewriteToken writes it.
const RAW_TOKEN = /^\{\{\s*([\w.]+)\s*\|\s*raw\s*\}\}$/;

/**
 * Whether `doc` already holds what `upgradeToLogic` makes of `previous`: v2,
 * and a second pass changes nothing. The editor upgrades a body itself and
 * says so; the server checks that here instead of taking its word (verifier
 * on #1955), and upgrades a body that isn't. A pass reads its own
 * `{{name | raw}}` (an HTML block's `{{name}}`) as old text when the v1
 * template also printed that exact text as written, so that one form doesn't
 * count against it.
 */
export function isLogicUpgraded(input: {
  doc: EmailDocument;
  subject?: string | null;
  previous: { doc: EmailDocument; subject?: string | null };
}): boolean {
  if (input.doc.language !== "v2") return false;
  const old = readV1Content(input.previous.doc, input.previous.subject);
  for (const tag of old.literalTags) {
    const name = RAW_TOKEN.exec(tag)?.[1];
    if (name && old.markupNames.has(name)) old.literalTags.delete(tag);
  }
  const again = upgradeWith(input, old);
  return !again.rewritten && again.problems.length === 0;
}

function upgradeWith<D extends EmailDocument>(
  input: { doc: D; subject?: string | null },
  old: V1Content,
): LogicUpgrade<D> {
  const problems: LogicUpgradeProblem[] = [];
  let rewritten = false;
  const rewrite = (source: string, markup: boolean, where: string): string => {
    const next = rewriteText(source, markup, old, (text, message) =>
      problems.push({ where, text, message }),
    );
    if (next !== source) rewritten = true;
    return next;
  };

  const blocks = mapFilled(input.doc.blocks, "blocks", rewrite) as D["blocks"];
  const previewText = rewrite(input.doc.previewText ?? "", false, "previewText");
  const subject =
    typeof input.subject === "string" ? rewrite(input.subject, false, "subject") : input.subject;

  // Names v1 read only from the caller keep that meaning (template-send.ts
  // buildTemplateData: a declared input never reads the contact).
  const declared = new Set(input.doc.variables.map((v) => v.name));
  const added = [...old.names]
    .filter(
      (name) =>
        // A dotted name under `contact.` too: v1 read it from the caller,
        // never from the recipient's contact (template-send.ts).
        (!name.includes(".") || name.startsWith("contact.")) &&
        !declared.has(name) &&
        !isBuiltInContactField(name) &&
        !isSystemVariableName(name),
    )
    .sort()
    .map((name) => VariableSchema.parse({ name, source: "input" }));
  if (added.length) rewritten = true;

  const doc = {
    ...input.doc,
    language: "v2" as const,
    blocks,
    previewText,
    variables: [...input.doc.variables, ...added],
  };
  return { doc, subject, problems, rewritten };
}

// The v1 content a template holds: what v1 printed as written and the names
// it filled. Also what the editor compares against to tell typed logic from
// text that was already there.
export function readV1Content(doc: EmailDocument, subject?: string | null): V1Content {
  const content: V1Content = { literalTags: new Set(), names: new Set(), markupNames: new Set() };
  const read = (source: string, markup: boolean) => {
    if (!source.includes("{")) return source;
    for (const part of splitV1(source)) {
      if (part.kind === "token") {
        content.names.add(part.key);
        if (markup) content.markupNames.add(part.key);
      } else {
        for (const span of tagSpans(part.text)) content.literalTags.add(span.text);
      }
    }
    return source;
  };
  mapFilled(doc.blocks, "blocks", (s, markup) => read(s, markup));
  read(doc.previewText ?? "", false);
  if (typeof subject === "string") read(subject, false);
  return content;
}

// Whether a template holds logic v1 can't run: a Condition or Loop block, or
// a tag or filter that wasn't in its v1 content (`previous`). The editor and
// the API upgrade a v1 template when this turns true.
export function hasNewLogic(
  doc: EmailDocument,
  subject: string | null | undefined,
  previous: V1Content,
): boolean {
  if (hasLogicBlock(doc.blocks)) return true;
  const now = readV1Content(doc, subject);
  for (const tag of now.literalTags) {
    if (!previous.literalTags.has(tag) && isLogicTag(tag)) return true;
  }
  return false;
}

// `{% … %}`, or `{{ … | … }}` (a filter). Handlebars and other text that
// happens to sit in braces isn't logic: it stays text. Plain scans, no
// backtracking regex: a span can be the rest of a long text (REDOS_SWEEP.md).
function isLogicTag(span: string): boolean {
  if (span.startsWith("{%")) return span.endsWith("%}");
  if (span.length < 6 || !span.startsWith("{{") || !span.endsWith("}}")) return false;
  if ("{}#/^>!".includes(span[2]!)) return false;
  const bar = span.indexOf("|", 3);
  return bar !== -1 && bar < span.length - 2;
}

/** The tags in a text that only a template with logic runs: `{% … %}`, `{{ … | … }}`. */
export function logicTags(text: string): string[] {
  if (!text.includes("{")) return [];
  return tagSpans(text)
    .map((span) => span.text)
    .filter(isLogicTag);
}

// Whether a document holds a Condition or Loop block, at any depth.
export function hasLogicBlocks(doc: { blocks: unknown }): boolean {
  return hasLogicBlock(doc.blocks);
}

function hasLogicBlock(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasLogicBlock);
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  if (obj.type === "condition" || obj.type === "loop") return true;
  return Object.values(obj).some((v) => v !== null && typeof v === "object" && hasLogicBlock(v));
}

// Map every filled text field of `value` (blocks and what they hold). `markup`
// is true for an HTML block's `html`.
function mapFilled(
  value: unknown,
  path: string,
  fn: (source: string, markup: boolean, where: string) => string,
): unknown {
  if (Array.isArray(value)) return value.map((v, i) => mapFilled(v, `${path}.${i}`, fn));
  if (!value || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  for (const [key, v] of Object.entries(obj)) {
    if (NOT_FILLED.has(key)) continue;
    const where = `${path}.${key}`;
    let next: unknown = v;
    if (typeof v === "string") next = fn(v, key === "html" && obj.type === "html", where);
    else if (v && typeof v === "object") next = mapFilled(v, where, fn);
    if (next !== v) {
      out ??= { ...obj };
      out[key] = next;
    }
  }
  return out ?? obj;
}

type Part =
  | { kind: "text"; text: string }
  | { kind: "token"; text: string; key: string; at: number };

// Split text the way v1 reads it: its `{{name}}` tokens and the text between.
function splitV1(source: string): Part[] {
  const parts: Part[] = [];
  let last = 0;
  for (const m of source.matchAll(V1_TOKEN)) {
    if (m.index > last) parts.push({ kind: "text", text: source.slice(last, m.index) });
    parts.push({ kind: "token", text: m[0], key: m[1], at: m.index });
    last = m.index + m[0].length;
  }
  if (last < source.length) parts.push({ kind: "text", text: source.slice(last) });
  return parts;
}

// The spans of v1 text that v2 would read as a tag, found the way the v2
// lexer finds them (template-language/lexer.ts): `{{` or `{%` to its close,
// skipping quoted strings; a `{% raw %}` or `{% comment %}` body to its end
// tag. One that never closes runs to the end of the text.
function tagSpans(text: string): { start: number; end: number; text: string }[] {
  const spans: { start: number; end: number; text: string }[] = [];
  let pos = 0;
  while (pos < text.length) {
    const out = text.indexOf("{{", pos);
    const tag = text.indexOf("{%", pos);
    const start = out === -1 ? tag : tag === -1 ? out : Math.min(out, tag);
    if (start === -1) break;
    const isOutput = start === out;
    const close = findClose(text, start + 2, isOutput ? "}}" : "%}");
    let end = close === -1 ? text.length : close + 2;
    if (!isOutput && close !== -1) {
      const name = /^\{%-?\s*(raw|comment)\b/.exec(text.slice(start, end))?.[1];
      if (name) {
        const endTag = new RegExp(`\\{%-?\\s*end${name}\\s*-?%\\}`, "g");
        endTag.lastIndex = end;
        const found = endTag.exec(text);
        end = found ? found.index + found[0].length : text.length;
      }
    }
    spans.push({ start, end, text: text.slice(start, end) });
    pos = end;
  }
  return spans;
}

// lexer.ts findClose: the index of `close` at or after `from`, past quotes.
function findClose(source: string, from: number, close: string): number {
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

function rewriteText(
  source: string,
  markup: boolean,
  old: V1Content,
  problem: (text: string, message: string) => void,
): string {
  if (!source.includes("{")) return source;
  const parts = splitV1(source);
  // An HTML block's token inside an attribute value: v1 escapes it for the
  // attribute (interpolateMarkup), so v2 escapes it too (no `| raw`).
  const quotes = markup
    ? attributeQuotesAt(source, new Set(parts.flatMap((p) => (p.kind === "token" ? [p.at] : []))))
    : null;
  // The blocks opened by new tags, innermost last, across the whole field.
  const live: string[] = [];
  let out = "";
  parts.forEach((part, i) => {
    if (part.kind === "token") {
      out += rewriteToken(part, markup && quotes?.get(part.at) == null, old, problem);
      return;
    }
    let text = wrapOldTags(part.text, old, live, problem);
    // A "{" right before a token would join it ("{{{name}}}" is "{" + the
    // token in v1, an unreadable tag in v2): kept as text.
    if (text.endsWith("{") && parts[i + 1]?.kind === "token") {
      text = `${text.slice(0, -1)}${RAW_OPEN}{${RAW_CLOSE}`;
    }
    out += text;
  });
  return out;
}

// The block tags, and for each tag that continues or closes a block, the
// blocks it belongs to.
const OPENS = new Set(["if", "unless", "case", "for"]);
const CONTINUES: Record<string, readonly string[]> = {
  elsif: ["if", "unless"],
  else: ["if", "unless", "case", "for"],
  when: ["case"],
  endif: ["if"],
  endunless: ["unless"],
  endcase: ["case"],
  endfor: ["for"],
};

function tagName(span: string): string | null {
  return /^\{%-?\s*([a-z]+)/.exec(span)?.[1] ?? null;
}

// Wraps each tag v1 printed as written in {% raw %}, except one that
// continues or closes a block a new tag opened: rewriting an imported
// `{% if subscriber.first_name %}` keeps its `{% else %}` and `{% endif %}`
// with it, so the rewritten tag runs and closes (verifier on #1955). An old
// tag is known by its text alone: without this, an `{% endif %}` anywhere in
// the v1 text would wrap the one closing a new `{% if %}`. `live` carries the
// open blocks across a field's parts.
function wrapOldTags(
  text: string,
  old: V1Content,
  live: string[],
  problem: (text: string, message: string) => void,
): string {
  let out = "";
  let last = 0;
  for (const span of tagSpans(text)) {
    const name = tagName(span.text);
    let isOld = old.literalTags.has(span.text);
    if (name === "break" || name === "continue") {
      if (live.includes("for")) isOld = false;
    } else if (name && Object.hasOwn(CONTINUES, name)) {
      // Own keys only: `{% constructor %}` would read Object.prototype
      // (verifier on #1955).
      const top = live[live.length - 1];
      if (top !== undefined && CONTINUES[name]!.includes(top)) {
        isOld = false;
        if (name.startsWith("end")) live.pop();
      }
    } else if (!isOld && name && OPENS.has(name)) {
      live.push(name);
    }
    if (!isOld) continue;
    out += text.slice(last, span.start);
    if (RAW_END.test(span.text)) {
      problem(
        span.text,
        `"${span.text}" holds {% endraw %}, which ends the text kept as written. Remove it to add logic.`,
      );
      out += span.text;
    } else {
      out += `${RAW_OPEN}${span.text}${RAW_CLOSE}`;
    }
    last = span.end;
  }
  return out + text.slice(last);
}

function rewriteToken(
  part: Extract<Part, { kind: "token" }>,
  markup: boolean,
  old: V1Content,
  problem: (text: string, message: string) => void,
): string {
  if (!old.names.has(part.key)) return part.text;
  if (!readsTheSame(part.key)) {
    problem(
      part.text,
      `${part.text} can't keep its meaning with logic on: template logic reads "${part.key}" differently. Rename the variable (letters, numbers and _ , parts joined with dots) to add logic.`,
    );
    return part.text;
  }
  // `markup`: an HTML block's token outside any attribute value.
  // " | raw" goes before the close, keeping the token's own spacing:
  // {{rows}} → {{rows | raw}}, {{ rows }} → {{ rows | raw }}. Found by a scan
  // back from the close, not a regex: a token's spacing has no length limit.
  if (!markup || !old.markupNames.has(part.key)) return part.text;
  let at = part.text.length - 2;
  while (at > 0 && /\s/.test(part.text[at - 1]!)) at--;
  return `${part.text.slice(0, at)} | raw${part.text.slice(at)}`;
}

// Whether v2 reads `{{ key }}` as the path v1 looked up: dotted names, number
// parts as indexes (`items.0.title`), nothing v2 reads as a word of its own
// (`true`, `nil`, `blank`) or can't read (`a..b`).
function readsTheSame(key: string): boolean {
  let expr: unknown;
  try {
    const ast = compileTemplate(`{{ ${key} }}`) as unknown as { nodes?: unknown[] } | unknown[];
    const nodes = Array.isArray(ast) ? ast : (ast.nodes ?? []);
    expr = (nodes[0] as { expr?: unknown } | undefined)?.expr;
  } catch {
    return false;
  }
  const path = expr as { kind?: string; segments?: unknown[] } | undefined;
  if (path?.kind !== "path" || !Array.isArray(path.segments)) return false;
  const parts = key.split(".");
  if (parts.length !== path.segments.length) return false;
  return path.segments.every((seg, i) => {
    const s = seg as { key?: string; index?: { kind?: string; value?: unknown } };
    if (typeof s.key === "string") return s.key === parts[i];
    return (
      s.index?.kind === "literal" &&
      typeof s.index.value === "number" &&
      String(s.index.value) === parts[i]
    );
  });
}
