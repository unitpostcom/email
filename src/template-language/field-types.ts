// Conditions that don't fit the type of the contact field they read
// (Mike 2026-12-22): `vip == "yes"` on a Yes/No field is never true, and
// nothing said so: the email went out with the wrong branch. Said to whoever
// writes the template, never a refusal: the send still runs.
//
// Only what is wrong whatever the contacts hold is reported, or, for a Text
// field, what depends on how the text happens to be written.

import type { Expr, LiteralValue, TemplateNode } from "./ast";
import { canonical, type Scope } from "./data-schema";
import { isCalendarDay, toNumber } from "./values";

/** A contact field's type, as the workspace registers it (contracts' CustomFieldType). */
export type FieldType = "TEXT" | "NUMBER" | "BOOLEAN" | "DATE";

/** One comparison of a data path with a written value. */
export type Comparison = {
  // `contact.vip`, `vip`: loop items are `list[].field`, so never a field's name.
  path: string;
  op: "==" | "!=" | "<" | ">" | "<=" | ">=" | "contains";
  value: LiteralValue;
  // The block it is in, when the reader of the document says which.
  blockId?: string;
};

export type FieldTypeProblem = {
  path: string;
  blockId?: string;
  type: FieldType;
  // The comparison as the template language writes it.
  written: string;
  // What happens, and what to write instead.
  message: string;
};

const FLIPPED: Record<string, Comparison["op"]> = {
  "==": "==",
  "!=": "!=",
  "<": ">",
  ">": "<",
  "<=": ">=",
  ">=": "<=",
};

/** Every comparison of a path with a literal, `{% when %}` values included. */
export function collectComparisons(
  nodes: TemplateNode[] | undefined,
  blockOf: (n: TemplateNode) => string | undefined = () => undefined,
): Comparison[] {
  const out: Comparison[] = [];
  let blockId: string | undefined;
  const add = (path: Expr, op: Comparison["op"], value: Expr, scope: Scope) => {
    if (value.kind !== "literal" || value.value === null) return;
    const segs = canonical(path, scope);
    if (!segs) return;
    out.push({ path: segs.join("."), op, value: value.value, ...(blockId ? { blockId } : {}) });
  };
  const expr = (e: Expr | undefined, scope: Scope): void => {
    if (!e) return;
    if (e.kind === "not") return expr(e.expr, scope);
    if (e.kind === "filtered") return expr(e.input, scope);
    if (e.kind !== "binary") return;
    if (e.op === "and" || e.op === "or") {
      expr(e.left, scope);
      expr(e.right, scope);
      return;
    }
    if (e.left.kind === "path") add(e.left, e.op, e.right, scope);
    else if (e.right.kind === "path" && FLIPPED[e.op]) add(e.right, FLIPPED[e.op]!, e.left, scope);
  };
  const walk = (list: TemplateNode[] | undefined, scope: Scope): void => {
    const outer = blockId;
    for (const n of list ?? []) {
      blockId = blockOf(n) ?? outer;
      if (n.type === "if") {
        for (const b of n.branches) {
          expr(b.cond, scope);
          walk(b.body, scope);
        }
        walk(n.otherwise, scope);
      } else if (n.type === "case") {
        for (const w of n.whens) {
          for (const v of w.values) add(n.subject, "==", v, scope);
          walk(w.body, scope);
        }
        walk(n.otherwise, scope);
      } else if (n.type === "for") {
        const list = canonical(
          n.collection.kind === "filtered" ? n.collection.input : n.collection,
          scope,
        );
        const inner: Scope = new Map(scope);
        inner.set(n.item, list ? [...list, "[]"] : null);
        inner.set("forloop", null);
        walk(n.body, inner);
        walk(n.otherwise, scope);
      }
    }
    blockId = outer;
  };
  walk(nodes, new Map());
  return out;
}

const TYPE_NAME: Record<FieldType, string> = {
  TEXT: "Text",
  NUMBER: "Number",
  BOOLEAN: "Yes/No",
  DATE: "Date",
};

/** A comparison as the template language writes it: `contact.plan == "pro"`. */
export const comparisonText = (c: Comparison) =>
  `${c.path} ${c.op} ${typeof c.value === "string" ? `"${c.value.slice(0, 40)}"` : String(c.value)}`;

const YES = new Set(["yes", "y", "1", "true", "on"]);
const NO = new Set(["no", "n", "0", "false", "off"]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function problemWith(c: Comparison, type: FieldType): string | null {
  const { op, value, path } = c;
  const equality = op === "==" || op === "!=";
  // What a comparison that can't match does to the condition.
  const result = op === "!=" ? "is always true" : "is never true";
  switch (type) {
    case "BOOLEAN": {
      if (equality && (typeof value === "boolean" || value === "true" || value === "false"))
        return null;
      const word = String(value).trim().toLowerCase();
      const meant = YES.has(word) ? "true" : NO.has(word) ? "false" : null;
      const fix =
        equality && meant ? `Write \`${path} ${op} ${meant}\`.` : "Compare it with true or false.";
      return `holds true or false, so this ${result}. ${fix}`;
    }
    case "NUMBER":
      if (op === "contains")
        return `holds a number, so this ${result}. Compare it with ==, > or <.`;
      return toNumber(value) === null
        ? `holds a number, so this ${result}. Compare it with a number, like \`${path} ${op} 100\`.`
        : null;
    case "DATE":
      if (op === "contains") return null;
      return typeof value === "string" && (ISO_DATE.test(value.trim()) || isCalendarDay(value))
        ? null
        : `holds a date, so this ${equality ? result : "doesn't compare days"}. Write the day as YYYY-MM-DD, like \`${path} ${op} "2026-12-31"\`.`;
    case "TEXT":
      if (equality && typeof value === "boolean")
        return `holds text, so this matches only the exact text "${value}", not "Yes" or "TRUE". Make it a Yes/No field, or compare with its own words.`;
      if (!equality && op !== "contains") {
        if (toNumber(value) !== null)
          return `holds text, so this works only for contacts whose value is a plain number (1200, not "1,200" or "$1200"). Make it a Number field.`;
        if (typeof value === "string" && ISO_DATE.test(value.trim()))
          return `holds text, so this works only for contacts whose value is written YYYY-MM-DD. Make it a Date field.`;
      }
      return null;
  }
}

/** The comparisons that don't fit their field's type, each once. */
export function fieldTypeProblems(
  comparisons: readonly Comparison[],
  typeOf: (path: string) => FieldType | undefined,
): FieldTypeProblem[] {
  const out = new Map<string, FieldTypeProblem>();
  for (const c of comparisons) {
    const type = typeOf(c.path);
    if (!type) continue;
    const text = comparisonText(c);
    if (out.has(text)) continue;
    const why = problemWith(c, type);
    if (why)
      out.set(text, {
        path: c.path,
        ...(c.blockId ? { blockId: c.blockId } : {}),
        type,
        written: text,
        message: `\`${text}\`: ${c.path} is a ${TYPE_NAME[type]} field. It ${why}`,
      });
  }
  return [...out.values()];
}
