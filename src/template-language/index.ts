// Template language v2: a Liquid-compatible subset for subjects, email bodies,
// plain text and SMS (docs/product/DYNAMIC_TEMPLATES.md).
//
//   const result = renderTemplate("Hi {{ first_name | default: 'there' }}", data);
//   result.outcome  // "rendered" | "missing_data" | "skipped" | "render_error" | "render_timeout"
//
// For a message with several parts, create one RenderSession and render each
// part with it, so the clock covers the whole message and missing paths are
// gathered in one list (startPart() gives each part its own loop and step
// budget, as renderDocumentMessage does).

import type { Expr, TemplateAst } from "./ast";
import {
  SkipSignal,
  TemplateError,
  rangeErrorAsTemplateError,
  type TemplateErrorJSON,
} from "./errors";
import { RenderSession, type MissingPath, type OutputMode, type RenderOptions } from "./evaluate";
import { blockBodyEnd, findClose } from "./lexer";
import { LIMITS } from "./limits";
import { parseExpression, parseTemplate } from "./parser";

export type { Expr, TemplateAst, TemplateNode } from "./ast";
export {
  TEMPLATE_ERROR_CODES,
  TemplateError,
  SkipSignal,
  rangeErrorAsTemplateError,
} from "./errors";
export type { TemplateErrorCode, TemplateErrorJSON, SourceLocation } from "./errors";
export { RenderSession } from "./evaluate";
export type { MissingPath, OutputMode, RenderOptions } from "./evaluate";
export { FILTERS, filterNames } from "./filters";
export type { FilterSpec, FilterGroup, FilterArgSpec, ValueType } from "./filters";
export { TAGS, CONDITION_SYNTAX } from "./tags";
export type { TagSpec } from "./tags";
export { LIMITS } from "./limits";
export { LOGIC_MISTAKES, findLogicMistakes } from "./mistakes";
export type { FoundMistake, LogicMistake } from "./mistakes";
export type { Limits } from "./limits";
export { inferDataSchema } from "./data-schema";
export type { DataSchema, DataPath, DataType, JsonSchema } from "./data-schema";
export { parseExpression, parseTemplate } from "./parser";
export {
  templateLanguageGuide,
  LOOP_ITEM_SPACING,
  LOOP_SEE_ALL,
  builtInValueLines,
  CUSTOM_FIELD_RULE,
  FIELD_TYPE_RULE,
  PRICE_TEXT_RULE,
} from "./guide";
export {
  CONDITION_OPERATORS,
  TEMPLATE_CONDITION_OPERATORS,
  conditionOperatorLabel,
  conditionOperatorsFor,
  conditionRowsToExpression,
  expressionToConditionRows,
  fieldsComparedWithNil,
  isConditionField,
  isConditionRowGroup,
} from "./conditions";
export type {
  ConditionOperatorSpec,
  ConditionKindOf,
  ConditionRow,
  ConditionRowGroup,
  ConditionValueKind,
  TemplateConditionOperator,
} from "./conditions";
export { collectComparisons, comparisonText, fieldTypeProblems } from "./field-types";
export type { Comparison, FieldType, FieldTypeProblem } from "./field-types";
export type { GuideFormat } from "./guide";

// The four ways a message can end up not sent, plus success
// (DYNAMIC_TEMPLATES.md §4.4). Every surface filters and reports by these.
export type RenderOutcome =
  | "rendered"
  | "missing_data"
  | "skipped"
  | "render_error"
  | "render_timeout";

export type RenderResult = {
  outcome: RenderOutcome;
  // Present unless the render failed or was skipped. With missing data it's
  // what a preview shows (with onMissing "keep", the unresolved tags as written).
  output?: string;
  missing: MissingPath[];
  warnings: string[];
  error?: TemplateErrorJSON;
  skipReason?: string;
};

// Parsed results keyed by source, the least recently used out first. A
// campaign renders one template for every recipient; parsing it once is most
// of the saving. Bounded by count and by the keys' total length: a key is the
// whole source, so 500 refused multi-megabyte bodies would otherwise stay in
// the heap (verifier on #1955). A source over the template size limit is
// never kept: it's refused before any parsing, so keeping it saves nothing.
class SourceCache<T> {
  private readonly map = new Map<string, T>();
  private chars = 0;
  constructor(
    private readonly maxEntries: number,
    private readonly maxChars: number,
  ) {}
  get(source: string): T | undefined {
    const hit = this.map.get(source);
    if (hit !== undefined) {
      this.map.delete(source);
      this.map.set(source, hit);
    }
    return hit;
  }
  set(source: string, value: T): void {
    if (source.length > LIMITS.maxTemplateBytes) return;
    if (this.map.delete(source)) this.chars -= source.length;
    this.map.set(source, value);
    this.chars += source.length;
    while (this.map.size > this.maxEntries || this.chars > this.maxChars) {
      const oldest = this.map.keys().next().value as string;
      this.map.delete(oldest);
      this.chars -= oldest.length;
    }
  }
  get size(): number {
    return this.map.size;
  }
  get totalChars(): number {
    return this.chars;
  }
}

const CACHE_SIZE = 500;
const CACHE_CHARS = 8 * 1024 * 1024;
const cache = new SourceCache<TemplateAst | TemplateError>(CACHE_SIZE, CACHE_CHARS);

/** For tests: how much the template cache holds. */
export function templateCacheStats(): { entries: number; chars: number } {
  return { entries: cache.size, chars: cache.totalChars };
}

export function compileTemplate(source: string): TemplateAst {
  const hit = cache.get(source);
  if (hit) {
    if (hit instanceof TemplateError) throw hit;
    return hit;
  }
  let result: TemplateAst | TemplateError;
  try {
    result = parseTemplate(source);
  } catch (err) {
    const known = err instanceof TemplateError ? err : rangeErrorAsTemplateError(err);
    if (!known) throw err;
    result = known;
  }
  cache.set(source, result);
  if (result instanceof TemplateError) throw result;
  return result;
}

// A Loop block's list or a Condition branch's condition, parsed once.
const exprCache = new SourceCache<Expr | TemplateError>(CACHE_SIZE, CACHE_CHARS);

export function compileExpression(source: string): Expr {
  const hit = exprCache.get(source);
  if (hit) {
    if (hit instanceof TemplateError) throw hit;
    return hit;
  }
  let result: Expr | TemplateError;
  try {
    result = parseExpression(source);
  } catch (err) {
    const known = err instanceof TemplateError ? err : rangeErrorAsTemplateError(err);
    if (!known) throw err;
    result = known;
  }
  exprCache.set(source, result);
  if (result instanceof TemplateError) throw result;
  return result;
}

// Tags inside HTML markup (an Html block, a Code template) as they were typed.
// An HTML editor or sanitizer stores `{% if total > 5 %}` as
// `{% if total &gt; 5 %}` and `default: 'x'` as `default: &#39;x&#39;`; inside
// {{ }} and {% %} those entities are put back before the tag is read. Text
// outside tags is left as it is.
const TAG_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#34;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&apos;": "'",
};

const TAG_ENTITY = /&(?:amp|lt|gt|quot|#34|#39|#x27|apos);/g;

// The entities an HTML editor writes inside a tag (`{% if total &gt; 5 %}`),
// decoded in exactly the spans the lexer reads as tags (tokenize), in its one
// pass: a tag runs to its closer outside quotes (findClose), and the body of a
// {% raw %} or {% comment %} is skipped, so text kept as written stays as
// written (verifier on #1955). Every character is scanned once: an opener
// with no closer ends the scan (the template doesn't parse, and no tag can
// follow), as does a raw body that's never closed. The regex this replaced
// looked for a closer from every opener to the end: seconds on "&" and 40,000
// "{{".
export function decodeTagEntities(markup: string): string {
  if (!markup.includes("&") || !hasTemplateSyntax(markup)) return markup;
  let out = "";
  let copied = 0;
  let pos = 0;
  // The next "{{" and "{%", each searched for again only once pos passes it.
  let nextOut = -2;
  let nextTag = -2;
  while (pos < markup.length) {
    if (nextOut !== -1 && nextOut < pos) nextOut = markup.indexOf("{{", pos);
    if (nextTag !== -1 && nextTag < pos) nextTag = markup.indexOf("{%", pos);
    const open = nextOut === -1 ? nextTag : nextTag === -1 ? nextOut : Math.min(nextOut, nextTag);
    if (open === -1) break;
    const isOutput = open === nextOut;
    const close = findClose(markup, open + 2, isOutput ? "}}" : "%}");
    if (close === -1) break;
    const end = close + 2;
    out += markup.slice(copied, open);
    out += markup.slice(open, end).replace(TAG_ENTITY, (e) => TAG_ENTITIES[e] ?? e);
    copied = end;
    pos = end;
    if (isOutput) continue;
    const name = /^-?\s*([A-Za-z_]+)/.exec(markup.slice(open + 2, close))?.[1];
    const bodyEnd = name ? blockBodyEnd(name, markup, end) : undefined;
    if (bodyEnd === undefined) continue;
    if (bodyEnd === -1) break;
    out += markup.slice(copied, bodyEnd);
    copied = bodyEnd;
    pos = bodyEnd;
  }
  return copied === 0 ? markup : out + markup.slice(copied);
}

// Whether a text uses the language at all. Plain text with no {{ or {% renders
// as itself, and skipping the parse keeps the common case free.
export function hasTemplateSyntax(source: string): boolean {
  return source.includes("{{") || source.includes("{%");
}

// Check a template without data: syntax, filter names and arguments, nesting.
export function validateTemplate(
  source: string,
): { ok: true } | { ok: false; error: TemplateErrorJSON } {
  try {
    compileTemplate(source);
    return { ok: true };
  } catch (err) {
    if (err instanceof TemplateError) return { ok: false, error: err.toJSON() };
    throw err;
  }
}

// Render one template with its data. Never throws for a template or data
// problem: the outcome says what happened.
export function renderTemplate(
  source: string,
  data: unknown,
  options: RenderOptions & { output?: OutputMode } = {},
): RenderResult {
  let session: RenderSession | undefined;
  try {
    session = new RenderSession(data, options);
    const output = hasTemplateSyntax(source)
      ? session.render(compileTemplate(source), options.output ?? "text")
      : source;
    return {
      outcome: session.missing.length ? "missing_data" : "rendered",
      output,
      missing: session.missing,
      warnings: session.warnings,
    };
  } catch (err) {
    return failure(err, session);
  }
}

// The log tag of a render that failed for a reason that is neither the
// template's nor the data's: a bug to fix, searchable in the logs.
export const RENDER_FAILED_LOG_TAG = "[template:render_failed]";

// What renderTemplate returns for a thrown TemplateError or SkipSignal; for a
// caller driving a RenderSession through several parts. A RangeError from
// nesting or text too large for the runtime is limit_exceeded. Anything else
// thrown while rendering (a bug in a renderer, an Intl error a filter didn't
// catch) is logged here with its stack and answered with a generic
// render_error: the runtime's own words never reach a client. Either way it is
// this message's outcome, never a throw: one message never fails the batch
// it's in, and a send records it instead of retrying.
export function failure(err: unknown, session?: RenderSession): RenderResult {
  const missing = session?.missing ?? [];
  const warnings = session?.warnings ?? [];
  if (err instanceof SkipSignal)
    return { outcome: "skipped", skipReason: err.reason, missing, warnings };
  let error = err instanceof TemplateError ? err : rangeErrorAsTemplateError(err);
  if (!error) {
    // The stack starts with the error's name and message.
    const detail =
      err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
    console.error(`${RENDER_FAILED_LOG_TAG} ${detail}`);
    error = new TemplateError("render_error", "The template couldn't be rendered.");
  }
  return {
    outcome: error.code === "render_timeout" ? "render_timeout" : "render_error",
    error: error.toJSON(),
    missing,
    warnings,
  };
}
