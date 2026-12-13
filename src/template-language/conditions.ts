// Conditions as rows: the bridge between a condition written in the template
// language (`order.total > 100 and order.discount_code != blank`) and the
// all/any rows the dashboard's ConditionBuilder edits (the same builder, and
// the same operator ids, as automation conditions and segment filters:
// contracts/segment-filter.ts). One dictionary of operators serves the
// builder, the docs, the MCP guide and Unit (guide.ts prints it).
//
// Only what a row can say round-trips: a condition the rows can't show (a
// filter chain, a bare value tested for truth, two paths compared) stays text,
// and the editor shows it as an expression instead of guessing.

import type { Expr, PathSegment } from "./ast";
import { TemplateError } from "./errors";
import { KEYWORD_OPS } from "./expression";
import { parseExpression } from "./parser";

/** The operator ids a template condition row can use (a subset of contracts' ConditionFilterOperator). */
export const TEMPLATE_CONDITION_OPERATORS = [
  "eq",
  "neq",
  "contains",
  "not_contains",
  "gt",
  "gte",
  "lt",
  "lte",
  "is_set",
  "is_not_set",
] as const;
export type TemplateConditionOperator = (typeof TEMPLATE_CONDITION_OPERATORS)[number];

export type ConditionValueKind = "text" | "number" | "boolean" | "date" | "list" | "unknown";

export type ConditionOperatorSpec = {
  id: TemplateConditionOperator;
  // The builder's label (the same words as an automation condition's).
  label: string;
  // Other words for some kinds of value: a list "has items".
  labelFor?: Partial<Record<ConditionValueKind, string>>;
  // The kinds of value it suits.
  kinds: readonly ConditionValueKind[];
  takesValue: boolean;
  // How it's written: `{field}` and `{value}` stand for the row's.
  written: string;
  summary: string;
};

export const CONDITION_OPERATORS: readonly ConditionOperatorSpec[] = [
  {
    id: "eq",
    label: "is",
    kinds: ["text", "number", "boolean", "date", "unknown"],
    takesValue: true,
    written: "{field} == {value}",
    summary: "Equal to the value. Text matches exactly (case counts).",
  },
  {
    id: "neq",
    label: "is not",
    kinds: ["text", "number", "boolean", "date", "unknown"],
    takesValue: true,
    written: "{field} != {value}",
    summary: "Anything but the value, a missing one included.",
  },
  {
    id: "contains",
    label: "contains",
    kinds: ["text", "list", "unknown"],
    takesValue: true,
    written: "{field} contains {value}",
    summary: "Text that includes the value, or a list with the value as one of its items.",
  },
  {
    id: "not_contains",
    label: "does not contain",
    kinds: ["text", "list", "unknown"],
    takesValue: true,
    written: "not {field} contains {value}",
    summary: "The opposite of contains.",
  },
  {
    id: "gt",
    label: "is greater than",
    labelFor: { date: "is after" },
    kinds: ["number", "date", "unknown"],
    takesValue: true,
    written: "{field} > {value}",
    summary: "A number above the value; a date (YYYY-MM-DD) after it.",
  },
  {
    id: "gte",
    label: "is at least",
    labelFor: { date: "is on or after" },
    kinds: ["number", "date", "unknown"],
    takesValue: true,
    written: "{field} >= {value}",
    summary: "The value or above.",
  },
  {
    id: "lt",
    label: "is less than",
    labelFor: { date: "is before" },
    kinds: ["number", "date", "unknown"],
    takesValue: true,
    written: "{field} < {value}",
    summary: "A number below the value; a date before it.",
  },
  {
    id: "lte",
    label: "is at most",
    labelFor: { date: "is on or before" },
    kinds: ["number", "date", "unknown"],
    takesValue: true,
    written: "{field} <= {value}",
    summary: "The value or below.",
  },
  {
    id: "is_set",
    label: "is known",
    labelFor: { list: "has items" },
    kinds: ["text", "number", "boolean", "date", "list", "unknown"],
    takesValue: false,
    written: "{field} != blank",
    summary: "Has a value: not missing, null, empty text or an empty list.",
  },
  {
    id: "is_not_set",
    label: "is not known",
    labelFor: { list: "is empty" },
    kinds: ["text", "number", "boolean", "date", "list", "unknown"],
    takesValue: false,
    written: "{field} == blank",
    summary: "Missing, null, empty text or an empty list.",
  },
];

const SPEC = new Map(CONDITION_OPERATORS.map((o) => [o.id, o]));

/** The operators that suit a kind of value, in the dictionary's order. */
export function conditionOperatorsFor(
  kind: ConditionValueKind | undefined,
): TemplateConditionOperator[] {
  const k = kind ?? "unknown";
  return CONDITION_OPERATORS.filter((o) => o.kinds.includes(k)).map((o) => o.id);
}

export function conditionOperatorLabel(
  id: TemplateConditionOperator,
  kind?: ConditionValueKind,
): string {
  const spec = SPEC.get(id);
  if (!spec) return id;
  return (kind && spec.labelFor?.[kind]) ?? spec.label;
}

// ---------------------------------------------------------------------------
// Rows (structurally the same as contracts' ConditionFilter)
// ---------------------------------------------------------------------------

export type ConditionRow = {
  field: string;
  operator: TemplateConditionOperator;
  value?: string | number | boolean;
};
export type ConditionRowGroup = {
  match: "all" | "any";
  conditions: (ConditionRow | ConditionRowGroup)[];
};

export function isConditionRowGroup(n: ConditionRow | ConditionRowGroup): n is ConditionRowGroup {
  return "conditions" in n;
}

const IDENT = /^[A-Za-z_][\w-]*\??$/;
// A row's field: a path like order.items[0].title, item["Product name"], items.size.
const FIELD = /^[A-Za-z_][\w-]*\??(?:\.[A-Za-z_][\w-]*\??|\[\d+\]|\["[^"]*"\])*$/;

export function isConditionField(field: string): boolean {
  return FIELD.test(field.trim());
}

function literal(value: string | number | boolean): string {
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (!value.includes('"')) return `"${value}"`;
  if (!value.includes("'")) return `'${value}'`;
  throw new TemplateError(
    "syntax_error",
    "A value can't hold both a double and a single quote. Write the condition as text instead.",
  );
}

function rowExpression(row: ConditionRow): string {
  const field = row.field.trim();
  if (!isConditionField(field)) {
    throw new TemplateError(
      "syntax_error",
      `"${field}" isn't a field name. Pick one from the data.`,
    );
  }
  const spec = SPEC.get(row.operator);
  if (!spec)
    throw new TemplateError("syntax_error", `There's no operator called "${row.operator}".`);
  // Function replacements: a value's `$&` or `$$` is text, not a
  // replacement pattern (verifier on #1955).
  if (!spec.takesValue) return spec.written.replace("{field}", () => field);
  if (row.value === undefined || row.value === "") {
    throw new TemplateError("syntax_error", `"${field} ${spec.label}" needs a value.`);
  }
  const value = literal(row.value);
  return spec.written.replace("{field}", () => field).replace("{value}", () => value);
}

/**
 * The template-language condition for a group of rows, or "" when it has no
 * complete row. Nested groups are bracketed: `a and (b or c)`.
 */
export function conditionRowsToExpression(group: ConditionRowGroup): string {
  const parts = group.conditions
    .map((n) => {
      if (!isConditionRowGroup(n)) return rowExpression(n);
      const inner = conditionRowsToExpression(n);
      return inner && n.conditions.length > 1 ? `(${inner})` : inner;
    })
    .filter(Boolean);
  return parts.join(group.match === "any" ? " or " : " and ");
}

// ---------------------------------------------------------------------------
// Expression → rows
// ---------------------------------------------------------------------------

function fieldOf(e: Expr): string | null {
  if (e.kind === "path") return pathText(e.segments);
  // items | size → items.size (the same value, readable as a field).
  if (
    e.kind === "filtered" &&
    e.input.kind === "path" &&
    e.filters.length === 1 &&
    ["size", "first", "last"].includes(e.filters[0]!.name) &&
    e.filters[0]!.args.length === 0
  ) {
    // A path rows can't name (`orders[idx] | size`) stays text.
    const base = pathText(e.input.segments);
    return base ? `${base}.${e.filters[0]!.name}` : null;
  }
  return null;
}

// Only paths a row prints back as the same path (verifier on #1955): a key
// that is an operator word (`and`, `not`…) goes in brackets, and an index
// other than 0, 1, 2… (`[-1]`, the last item) keeps the condition as text.
function pathText(segments: PathSegment[]): string | null {
  let out = "";
  for (const s of segments) {
    if ("key" in s) {
      const word = KEYWORD_OPS.has(s.key.replace(/\?$/, ""));
      if (IDENT.test(s.key) && !word) out += out ? `.${s.key}` : s.key;
      else if (!s.key.includes('"') && out) out += `["${s.key}"]`;
      else return null;
    } else if (
      s.index.kind === "literal" &&
      typeof s.index.value === "number" &&
      Number.isInteger(s.index.value) &&
      s.index.value >= 0
    ) {
      out += `[${s.index.value}]`;
    } else return null;
  }
  return out || null;
}

function literalOf(e: Expr): string | number | boolean | undefined {
  if (e.kind !== "literal") return undefined;
  const v = e.value;
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : undefined;
}

// Only `blank` is what "is set" / "is not set" write back: `== empty` and
// `== nil` test something else (empty is false for nil, false and spaces;
// nil only for nil), so they stay text rather than change on a round trip.
const isBlank = (e: Expr) => e.kind === "blank";

const COMPARE: Record<string, TemplateConditionOperator> = {
  "==": "eq",
  "!=": "neq",
  contains: "contains",
  ">": "gt",
  ">=": "gte",
  "<": "lt",
  "<=": "lte",
};

function toRows(e: Expr): ConditionRow | ConditionRowGroup | null {
  if (e.kind === "binary" && (e.op === "and" || e.op === "or")) {
    const match = e.op === "and" ? "all" : "any";
    const conditions: (ConditionRow | ConditionRowGroup)[] = [];
    // a and b and c parses left-nested: flatten the same joiner into one group.
    const collect = (x: Expr): boolean => {
      if (x.kind === "binary" && x.op === e.op) return collect(x.left) && collect(x.right);
      const n = toRows(x);
      if (!n) return false;
      conditions.push(n);
      return true;
    };
    return collect(e) ? { match, conditions } : null;
  }
  if (e.kind === "not") {
    const inner = e.expr;
    if (inner.kind === "binary" && inner.op === "contains") {
      const field = fieldOf(inner.left);
      const value = literalOf(inner.right);
      if (field && value !== undefined) return { field, operator: "not_contains", value };
    }
    return null;
  }
  if (e.kind === "binary") {
    const op = Object.hasOwn(COMPARE, e.op) ? COMPARE[e.op] : undefined;
    if (!op) return null;
    const field = fieldOf(e.left);
    if (!field) return null;
    if (isBlank(e.right) && (e.op === "==" || e.op === "!=")) {
      return { field, operator: e.op === "==" ? "is_not_set" : "is_set" };
    }
    const value = literalOf(e.right);
    return value === undefined ? null : { field, operator: op, value };
  }
  return null;
}

/**
 * The rows for a condition, or null when it says something rows can't (it is
 * then edited as text). An empty or unreadable condition is null too.
 */
export function expressionToConditionRows(source: string): ConditionRowGroup | null {
  if (!source.trim()) return null;
  let expr: Expr;
  try {
    expr = parseExpression(source);
  } catch {
    return null;
  }
  const rows = toRows(expr);
  if (!rows) return null;
  return isConditionRowGroup(rows) ? rows : { match: "all", conditions: [rows] };
}
