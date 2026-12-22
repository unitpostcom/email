// The parsed form of a template (Template language v2).
//
// Text tags and the logic blocks of a design (a Loop's list, a Condition's
// branches) compile to this one tree, and one interpreter runs it. The tree is plain
// JSON (no classes, no functions) so it can be cached, sent to the editor and
// walked by the schema inference without the parser.

import type { SourceLocation } from "./errors";

// ---- Expressions ------------------------------------------------------------

export type LiteralValue = string | number | boolean | null;

export type Expr =
  | { kind: "literal"; value: LiteralValue }
  // `blank` and `empty` (Liquid): compare against them to test for absence.
  | { kind: "blank" }
  | { kind: "empty" }
  // `order.line_items[0].title`, `item["Product name"]`. The first segment is
  // the root name; later segments are property names or computed indexes.
  | { kind: "path"; segments: PathSegment[]; loc: SourceLocation }
  | { kind: "range"; from: Expr; to: Expr }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr }
  // `not x`: true when x is false or nil (our addition; stock Liquid has none).
  | { kind: "not"; expr: Expr }
  | { kind: "filtered"; input: Expr; filters: FilterCall[] };

export type PathSegment = { key: string } | { index: Expr };

export const COMPARISON_OPS = ["==", "!=", "<", ">", "<=", ">=", "contains"] as const;
export type ComparisonOp = (typeof COMPARISON_OPS)[number];
export type BinaryOp = ComparisonOp | "and" | "or";

export type FilterCall = {
  name: string;
  args: Expr[];
  named: Record<string, Expr>;
  loc: SourceLocation;
};

// ---- Nodes --------------------------------------------------------------------

export type TemplateNode =
  | { type: "text"; value: string }
  // `source` is the tag as written, so a preview can show an unresolved
  // `{{ order.total }}` instead of a gap.
  | {
      type: "output";
      expr: Expr;
      source: string;
      // The tag exactly as written ("{{name}}", "{{ name }}"): what a preview
      // shows for a value that's missing, as v1 does.
      written?: string;
      loc: SourceLocation;
    }
  | {
      type: "if";
      // `unless` is an `if` whose first branch is negated.
      branches: { cond: Expr; negate: boolean; body: TemplateNode[] }[];
      otherwise?: TemplateNode[];
      // Each branch's tag as written, then the {% else %}: a preview shows
      // the one that held (RenderOptions.annotate). Absent from a tree
      // cached before it existed.
      tags?: string[];
      loc: SourceLocation;
    }
  | {
      type: "case";
      subject: Expr;
      whens: { values: Expr[]; body: TemplateNode[] }[];
      otherwise?: TemplateNode[];
      // {% case %}, each {% when %}, then the {% else %}, as written.
      tags?: string[];
      loc: SourceLocation;
    }
  | {
      type: "for";
      item: string;
      collection: Expr;
      limit?: Expr;
      offset?: Expr;
      reversed: boolean;
      body: TemplateNode[];
      // `{% else %}` inside a for: rendered when the list is empty.
      otherwise?: TemplateNode[];
      // {% for %}, then the {% else %}, as written.
      tags?: string[];
      loc: SourceLocation;
    }
  | { type: "break"; loc: SourceLocation }
  | { type: "continue"; loc: SourceLocation }
  | { type: "skip"; reason: Expr; loc: SourceLocation };

export type TemplateAst = {
  // Bumped when the tree's shape changes in a way a cached tree can't survive.
  version: 1;
  nodes: TemplateNode[];
};

// A readable spelling of a path, for messages and the data schema:
// order.line_items[2].title, item["Product name"].
export function pathToString(segments: PathSegment[], indexValues?: (string | number)[]): string {
  let out = "";
  let i = 0;
  for (const seg of segments) {
    if ("key" in seg) {
      out +=
        out === "" ? seg.key : /^[A-Za-z_][\w-]*$/.test(seg.key) ? `.${seg.key}` : `["${seg.key}"]`;
    } else {
      const v = indexValues?.[i++];
      out += v === undefined ? "[]" : typeof v === "number" ? `[${v}]` : `["${v}"]`;
    }
  }
  return out;
}
