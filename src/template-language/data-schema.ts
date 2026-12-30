// What a template needs from its data, worked out from the template itself
// (docs/product/DYNAMIC_TEMPLATES.md §5). The same answer drives "What this
// template needs" in the editor, `data_schema` and `example_data` on the API,
// the MCP tool output, Unit's send-call writer and validation on send.
//
// A path the template prints, loops over or pipes into a filter is required,
// unless it's handled: inside a condition that tests it (or a parent of it), or
// given a fallback with `default`. A path only tested in conditions is optional,
// and so is a fallback path (`default: nickname`): it is read only when used.

import type { Expr, TemplateAst, TemplateNode } from "./ast";
import { FILTERS } from "./filters";

export type DataType = "text" | "number" | "boolean" | "date" | "list" | "object" | "any";

export type DataPath = {
  // `order.items[].title`: `[]` is "each item of the list".
  path: string;
  type: DataType;
  // The send fails without it. Inside a list, required means "each item has it".
  required: boolean;
  // Not required, but read in a branch that can run without it (`{% if vip %}
  // {{ plan }}{% endif %}`): the send fails for whoever lacks it there.
  mayFail?: true;
  // What shows instead, from `| default: …`.
  fallback?: string;
  // First place the template uses it.
  line?: number;
  column?: number;
};

export type JsonSchema = {
  type?: string | string[];
  format?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: boolean;
};

export type DataSchema = {
  paths: DataPath[];
  jsonSchema: JsonSchema;
  example: Record<string, unknown>;
};

const RANK: Record<DataType, number> = {
  any: 0,
  text: 1,
  boolean: 2,
  number: 2,
  date: 2,
  list: 3,
  object: 3,
};

type Node = {
  type: DataType;
  required: boolean;
  mayFail: boolean;
  referenced: boolean;
  fallback?: string;
  loc?: { line: number; column: number };
  children: Map<string, Node>;
  element?: Node;
};

// "need": a path whose absence alone fails the render, though the read that
// shows it says nothing of its type (see openWhenMissing).
type Use = "print" | "loop" | "test" | "filter" | "need";

type Ref = {
  segs: string[];
  use: Use;
  hint?: DataType;
  // Segments before this index are optional for this reference: the render
  // reaches it only when a condition holds that their presence doesn't imply.
  // Infinity: optional all the way down (inside a branch that may not run).
  guardLen: number;
  // The render can reach this read with the path missing, and fails there.
  mayFail?: boolean;
  fallback?: string;
  loc?: { line: number; column: number };
};

// Templates are scanned together (subject, body, text, SMS) because they share
// one payload.
export function inferDataSchema(asts: TemplateAst | TemplateAst[]): DataSchema {
  const refs: Ref[] = [];
  for (const ast of Array.isArray(asts) ? asts : [asts]) collect(ast.nodes, new Map(), [], refs);

  // `.first`, `.last` and `.size` mean the list's own items or length only for
  // paths used as lists somewhere; elsewhere they're ordinary field names.
  const lists = new Set(refs.filter((r) => r.use === "loop").map((r) => r.segs.join("\u0000")));
  const root: Node = newNode();
  for (const ref of refs) {
    const segs: string[] = [];
    let hint = ref.hint;
    let guardLen = ref.guardLen;
    for (let i = 0; i < ref.segs.length; i++) {
      const s = ref.segs[i];
      if ((s === "first" || s === "last" || s === "size") && lists.has(segs.join("\u0000"))) {
        if (s === "size") {
          hint = "list";
          guardLen = Math.min(guardLen, segs.length);
          break;
        }
        segs.push("[]");
        continue;
      }
      segs.push(s);
    }
    add(root, segs, ref, hint, Math.min(guardLen, segs.length));
  }

  const paths: DataPath[] = [];
  flatten(root, "", paths);
  root.type = "object";
  return {
    paths,
    jsonSchema: toJsonSchema(root, true),
    example: exampleOf(root, "") as Record<string, unknown>,
  };
}

function newNode(): Node {
  return {
    type: "any",
    required: false,
    mayFail: false,
    referenced: false,
    children: new Map(),
  };
}

function add(
  root: Node,
  segs: string[],
  ref: Ref,
  hint: DataType | undefined,
  guardLen: number,
): void {
  let node = root;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    let next: Node;
    if (s === "[]") {
      setType(node, "list");
      next = node.element ??= newNode();
    } else {
      setType(node, "object");
      next = node.children.get(s) ?? newNode();
      node.children.set(s, next);
      // Required within its parent when the template needs it and nothing
      // up to here handles its absence.
      if (ref.use !== "test" && i >= guardLen) next.required = true;
    }
    node = next;
  }
  node.referenced = true;
  if (ref.mayFail) node.mayFail = true;
  if (!node.loc && ref.loc) node.loc = ref.loc;
  if (ref.fallback !== undefined && node.fallback === undefined) node.fallback = ref.fallback;
  if (ref.use === "loop") setType(node, "list");
  else if (hint) setType(node, hint);
  else if (ref.use === "print" || ref.use === "filter") setType(node, "text");
}

function setType(node: Node, t: DataType): void {
  if (RANK[t] > RANK[node.type] || (RANK[t] === RANK[node.type] && node.type === "any"))
    node.type = t;
}

// ---- collecting references ------------------------------------------------------

// scope: loop item name → canonical segments of the list's items (["order", "items", "[]"]);
// null for names that aren't data (range counters, forloop).
export type Scope = Map<string, string[] | null>;

// One enclosing branch: the paths its condition proves are present when it
// runs (`if a and b.c` proves a and b.c; `if a or b` proves nothing; an else
// proves nothing; a loop body proves its list).
type Cond = string[][];

function collect(
  nodes: TemplateNode[] | undefined,
  scope: Scope,
  guards: Cond[],
  refs: Ref[],
): void {
  for (const n of nodes ?? []) {
    switch (n.type) {
      case "output":
        expr(n.expr, "print", scope, guards, refs, n.loc);
        break;
      case "if": {
        // What a missing path makes of each branch: the paths whose absence
        // alone runs it (its own test holds and every earlier one fails), and
        // the paths whose absence alone fails it.
        const holds = (b: (typeof n.branches)[number]) => whenMissing(b.cond, scope, !b.negate);
        const fails = (b: (typeof n.branches)[number]) => whenMissing(b.cond, scope, !!b.negate);
        let earlierFail: string[][] | null = null;
        // The paths whose absence alone runs an earlier branch instead.
        let earlierHold: string[][] = [];
        for (const b of n.branches) {
          const own = pathsIn(b.cond, scope);
          expr(b.cond, "test", scope, guards, refs, n.loc);
          const open = earlierFail ? intersectPaths(holds(b), earlierFail) : holds(b);
          // The body of `if x` runs only when x is there; `unless x` guards its else.
          const never = unionPaths(earlierHold, fails(b));
          collect(b.body, scope, [...guards, guard(b.negate ? [] : own, open, never)], refs);
          earlierHold = unionPaths(earlierHold, holds(b));
          earlierFail = earlierFail ? intersectPaths(earlierFail, fails(b)) : fails(b);
        }
        const unless =
          n.branches.length === 1 && n.branches[0].negate ? pathsIn(n.branches[0].cond, scope) : [];
        const otherwise = guard(unless, earlierFail ?? [], earlierHold);
        collect(n.otherwise, scope, [...guards, otherwise], refs);
        break;
      }
      case "case": {
        expr(n.subject, "test", scope, guards, refs, n.loc);
        const subject = pathsIn(n.subject, scope);
        for (const w of n.whens) {
          for (const v of w.values) expr(v, "test", scope, guards, refs, n.loc);
          collect(w.body, scope, [...guards, subject], refs);
        }
        collect(n.otherwise, scope, [...guards, []], refs);
        break;
      }
      case "for": {
        // A loop's limit: and offset: are numbers the render needs, as a
        // range's bounds are: required (unless guarded) and typed, so
        // example_data renders (verifier on #1955).
        if (n.limit) expr(n.limit, "print", scope, guards, refs, n.loc, "number");
        if (n.offset) expr(n.offset, "print", scope, guards, refs, n.loc, "number");
        expr(n.collection, "loop", scope, guards, refs, n.loc);
        // `tags | split: ","` loops over pieces of a text: no list in the data.
        const list = listFromText(n.collection)
          ? null
          : canonical(n.collection.kind === "filtered" ? n.collection.input : n.collection, scope);
        const inner = new Map(scope);
        // `list | batch: 2` loops over groups of the list's items: each group
        // is the list's shape, so an inner loop over it reads the items.
        const batched =
          n.collection.kind === "filtered" && n.collection.filters.some((f) => f.name === "batch");
        inner.set(n.item, list ? (batched ? list : [...list, "[]"]) : null);
        inner.set("forloop", null);
        // Inside the loop, the list is known to have items.
        collect(n.body, inner, [...guards, list ? [list] : []], refs);
        collect(n.otherwise, scope, [...guards, []], refs);
        break;
      }
      case "skip":
        expr(n.reason, "test", scope, guards, refs, n.loc);
        break;
    }
  }
}

function expr(
  e: Expr,
  use: Use,
  scope: Scope,
  guards: Cond[],
  refs: Ref[],
  loc: { line: number; column: number },
  hint?: DataType,
  fallback?: string,
  handled = false,
): void {
  switch (e.kind) {
    case "path": {
      const segs = canonical(e, scope);
      for (const s of e.segments) if ("index" in s) expr(s.index, "test", scope, guards, refs, loc);
      if (!segs) return;
      // Outside the loop the template reads list items by position, so the
      // list itself is what's needed.
      const guardLen = handled ? Infinity : guardLevel(segs, guards);
      const mayFail = !handled && use !== "test" && !neverMissing(segs, guards);
      refs.push({ segs, use, hint, guardLen, mayFail, fallback, loc: e.loc ?? loc });
      if (!handled && use !== "test") needWhenOpen(segs, guards, refs, e.loc ?? loc);
      return;
    }
    case "range":
      expr(e.from, use === "loop" ? "print" : use, scope, guards, refs, loc, "number");
      expr(e.to, use === "loop" ? "print" : use, scope, guards, refs, loc, "number");
      return;
    case "not":
      expr(e.expr, "test", scope, guards, refs, loc);
      return;
    case "binary": {
      if (e.op === "and" || e.op === "or") {
        expr(e.left, "test", scope, guards, refs, loc);
        expr(e.right, "test", scope, guards, refs, loc);
        return;
      }
      expr(e.left, "test", scope, guards, refs, loc, literalType(e.right));
      expr(e.right, "test", scope, guards, refs, loc, literalType(e.left));
      return;
    }
    case "filtered": {
      const first = FILTERS.get(e.filters[0]?.name ?? "");
      const handles = e.filters.some((f) => FILTERS.get(f.name)?.handlesMissing);
      const fb = e.filters.find((f) => FILTERS.get(f.name)?.handlesMissing)?.args[0];
      let inputHint: DataType | undefined;
      if (first && first.input.length === 1 && first.input[0] !== "any") inputHint = first.input[0];
      if (first?.name === "date") inputHint = "date";
      const loops = use === "loop" && !listFromText(e);
      if (loops) inputHint = "list";
      expr(
        e.input,
        loops ? "loop" : use === "test" ? "test" : "filter",
        scope,
        guards,
        refs,
        loc,
        inputHint,
        fb && fb.kind === "literal" && fb.value !== null ? String(fb.value) : undefined,
        handles,
      );
      for (const f of e.filters) {
        const spec = FILTERS.get(f.name);
        f.args.forEach((a, i) => {
          const t = spec?.args.filter((x) => !x.named)[i]?.type;
          expr(
            a,
            // A fallback is read only when it is used (evaluate.ts applyFilter).
            use === "test" || (spec?.handlesMissing && i === 0) ? "test" : "print",
            scope,
            guards,
            refs,
            loc,
            t && t !== "any" ? t : undefined,
          );
        });
        for (const [k, a] of Object.entries(f.named)) {
          const t = spec?.args.find((x) => x.named && x.name === k)?.type;
          expr(
            a,
            use === "test" ? "test" : "print",
            scope,
            guards,
            refs,
            loc,
            t && t !== "any" ? t : undefined,
          );
        }
      }
      return;
    }
  }
}

// Whether a loop's list is made from a text, as `split` makes one.
function listFromText(e: Expr): boolean {
  const takes = e.kind === "filtered" ? FILTERS.get(e.filters[0]?.name ?? "")?.input : undefined;
  return !!takes && !takes.some((t) => t === "list" || t === "any");
}

function literalType(e: Expr): DataType | undefined {
  if (e.kind !== "literal") return undefined;
  if (typeof e.value === "number") return "number";
  if (typeof e.value === "boolean") return "boolean";
  if (typeof e.value === "string") return "text";
  return undefined;
}

// The data path an expression reads, with loop items rewritten to their list
// (`item.title` → order.items[].title). Null when it isn't data.
export function canonical(e: Expr, scope: Scope): string[] | null {
  if (e.kind !== "path") return null;
  const [first, ...rest] = e.segments;
  const root = (first as { key: string }).key;
  let segs: string[];
  if (scope.has(root)) {
    const base = scope.get(root);
    if (!base) return null;
    segs = [...base];
  } else {
    segs = [root];
  }
  for (const s of rest) {
    if ("key" in s) segs.push(s.key);
    else if (s.index.kind === "literal" && typeof s.index.value === "number") segs.push("[]");
    else break; // a computed key: we know the parent, not the field
  }
  return segs;
}

function pathsIn(e: Expr, scope: Scope): string[][] {
  const out: string[][] = [];
  const visit = (x: Expr) => {
    switch (x.kind) {
      case "path": {
        const c = canonical(x, scope);
        if (c) out.push(c);
        return;
      }
      case "not":
        // `not a` holds when a is missing: it proves nothing.
        return;
      case "binary":
        // `a or b` proves neither; `a and b` proves both; a comparison proves
        // its path is there unless it's compared with nil or blank.
        if (x.op === "or") return;
        if (x.op === "and") {
          visit(x.left);
          visit(x.right);
          return;
        }
        if (x.op === "==" && (isNil(x.left) || isNil(x.right))) return;
        // `a != "x"`, `a != empty` and `a != b` hold when a is missing:
        // they prove nothing (verifier on #1955). `a != nil` and `a != blank` do.
        if (x.op === "!=" && !(isNilOrBlank(x.left) || isNilOrBlank(x.right))) return;
        visit(x.left);
        visit(x.right);
        return;
      case "filtered":
        visit(x.input);
        return;
    }
  };
  visit(e);
  return out;
}

function isNil(e: Expr): boolean {
  return e.kind === "blank" || e.kind === "empty" || (e.kind === "literal" && e.value === null);
}

function isNilOrBlank(e: Expr): boolean {
  return e.kind === "blank" || (e.kind === "literal" && e.value === null);
}

// The data paths whose absence alone makes `e` true (want) or false (!want).
// A missing value reads as nil: nil != "x", nil != empty, nil == nil and
// nil == blank hold; nil == "x", nil == empty, nil > 1, nil contains "x" and
// a bare nil don't (compareOp, values.ts).
function whenMissing(e: Expr, scope: Scope, want: boolean): string[][] {
  switch (e.kind) {
    case "path": {
      if (want) return [];
      const c = canonical(e, scope);
      return c ? [c] : [];
    }
    case "not":
      return whenMissing(e.expr, scope, !want);
    case "binary": {
      const l = () => whenMissing(e.left, scope, want);
      const r = () => whenMissing(e.right, scope, want);
      // `a and b` is true only when both are, false when either is.
      if (e.op === "and") return want ? intersectPaths(l(), r()) : unionPaths(l(), r());
      if (e.op === "or") return want ? unionPaths(l(), r()) : intersectPaths(l(), r());
      const path = e.left.kind === "path" ? e.left : e.right.kind === "path" ? e.right : null;
      const other = path === e.left ? e.right : e.left;
      if (!path || !(other.kind === "literal" || other.kind === "blank" || other.kind === "empty"))
        return [];
      const c = canonical(path, scope);
      if (!c) return [];
      const nilLike = isNilOrBlank(other);
      const whenGone = e.op === "==" ? nilLike : e.op === "!=" ? !nilLike : false;
      return whenGone === want ? [c] : [];
    }
    default:
      return [];
  }
}

const pathKey = (p: string[]) => p.join("\u0000");

function intersectPaths(a: string[][], b: string[][]): string[][] {
  const keys = new Set(b.map(pathKey));
  return a.filter((p) => keys.has(pathKey(p)));
}

function unionPaths(a: string[][], b: string[][]): string[][] {
  const keys = new Set(a.map(pathKey));
  return [...a, ...b.filter((p) => !keys.has(pathKey(p)))];
}

// A branch that runs whenever these paths are missing (`if a != "x"`,
// `unless a`, the else of `if a == empty`). Printing one of them, or
// something below one, inside it fails the send when the path is missing,
// though the branch proves nothing about it: the path is needed as though the
// branch weren't there (verifier on #1955). What lies below it stays as
// guarded as before, since the branch may not run when the path is there.
const openWhenMissing = new WeakMap<Cond, string[][]>();

// A branch that never runs while one of these paths is missing (`if a`, the
// else of `if a == blank`), whatever else it depends on.
const closedWhenMissing = new WeakMap<Cond, string[][]>();

function guard(proven: string[][], open: string[][], closed: string[][]): Cond {
  const g: Cond = [...proven];
  if (open.length) openWhenMissing.set(g, open);
  if (closed.length) closedWhenMissing.set(g, closed);
  return g;
}

// Whether an enclosing branch keeps the render from here while `segs` is missing.
function neverMissing(segs: string[], guards: Cond[]): boolean {
  return guards.some((g) =>
    [...g, ...(closedWhenMissing.get(g) ?? [])].some((p) => isPrefix(segs, p)),
  );
}

function needWhenOpen(
  segs: string[],
  guards: Cond[],
  refs: Ref[],
  loc: { line: number; column: number },
): void {
  // A branch open for a path at or below p runs whenever p is missing too.
  const runsWithout = (g: Cond, p: string[]) =>
    (openWhenMissing.get(g) ?? []).some((o) => isPrefix(p, o));
  for (const g of guards) {
    for (const p of openWhenMissing.get(g) ?? []) {
      if (!isPrefix(p, segs)) continue;
      const others = guards.filter((h) => !runsWithout(h, p));
      refs.push({ segs: p, use: "need", guardLen: guardLevel(p, others), loc });
    }
  }
}

// A field is required within its parent when the parent's presence alone
// gets the render there: every enclosing branch's proven paths lie on the
// way to it. Returns the first segment index that is required.
function guardLevel(segs: string[], conds: Cond[]): number {
  let level = 0;
  for (const proven of conds) {
    if (proven.length === 0 || !proven.every((g) => isPrefix(g, segs))) return Infinity;
    level = Math.max(level, ...proven.map((g) => g.length));
  }
  return level;
}

function isPrefix(prefix: string[], segs: string[]): boolean {
  return prefix.length <= segs.length && prefix.every((p, i) => p === segs[i]);
}

// ---- output ---------------------------------------------------------------------

function flatten(node: Node, path: string, out: DataPath[]): void {
  for (const [key, child] of node.children) {
    const p =
      path === "" ? key : /^[A-Za-z_][\w-]*$/.test(key) ? `${path}.${key}` : `${path}["${key}"]`;
    if (child.referenced || child.type === "list") {
      out.push({
        path: p,
        type: child.type,
        required: child.required,
        ...(child.mayFail && !child.required ? { mayFail: true as const } : {}),
        ...(child.fallback !== undefined ? { fallback: child.fallback } : {}),
        ...(child.loc ? { line: child.loc.line, column: child.loc.column } : {}),
      });
    }
    descend(child, p, out);
  }
}

function descend(node: Node, path: string, out: DataPath[]): void {
  if (node.element) {
    const p = `${path}[]`;
    if (node.element.children.size === 0 && node.element.referenced) {
      out.push({ path: p, type: node.element.type, required: true });
    }
    flatten(node.element, p, out);
  }
  if (node.children.size) flatten(node, path, out);
}

function toJsonSchema(node: Node, isRoot = false): JsonSchema {
  if (isRoot || node.type === "object") {
    // fromEntries defines each key: a path named `__proto__` is a property,
    // not the object's prototype.
    const properties: Record<string, JsonSchema> = Object.fromEntries(
      [...node.children].map(([key, child]) => [key, toJsonSchema(child)]),
    );
    const required = [...node.children].filter(([, c]) => c.required).map(([key]) => key);
    return { type: "object", properties, ...(required.length ? { required } : {}) };
  }
  const described = (s: JsonSchema): JsonSchema =>
    node.fallback !== undefined
      ? { ...s, description: `Optional. Shows "${node.fallback}" when missing.` }
      : s;
  switch (node.type) {
    case "list":
      return { type: "array", items: node.element ? toJsonSchema(node.element) : {} };
    case "number":
      return described({ type: "number" });
    case "boolean":
      return described({ type: "boolean" });
    case "date":
      return described({ type: "string", format: "date-time" });
    case "text":
      return described({ type: ["string", "number"] });
    default:
      return described({});
  }
}

// Example values shaped by name, so a generated preview reads like a real
// message ("Eve", "19.90", a date) rather than "string". `owner` is the object
// a value sits in, so a product's `name` isn't a person's, and `nth` its place
// in a list, so two products aren't one twice.
function exampleOf(node: Node, key: string, owner = "", nth = 0): unknown {
  switch (node.type) {
    case "object": {
      return Object.fromEntries(
        [...node.children].map(([k, child]) => [k, exampleOf(child, k, key, nth)]),
      );
    }
    case "list": {
      const el = node.element;
      if (!el) return [];
      const two = [0, 1].map((i) => exampleOf(el, singular(key), owner, i));
      return el.type === "text" && two[0] === two[1] ? two.map((v, i) => `${v} ${i + 1}`) : two;
    }
    case "number":
      return exampleNumber(key);
    case "boolean":
      return true;
    case "date":
      return "2026-12-08T10:00:00Z";
    default:
      return exampleText(key, owner, nth);
  }
}

function singular(key: string): string {
  return key.endsWith("ies") ? `${key.slice(0, -3)}y` : key.endsWith("s") ? key.slice(0, -1) : key;
}

function exampleNumber(key: string): number {
  const k = key.toLowerCase();
  if (/(qty|quantity|count|number_of|items?_count)/.test(k)) return 2;
  if (/(price|total|amount|subtotal|tax|shipping|discount|cost|balance|value)/.test(k)) return 19.9;
  if (/(cents)/.test(k)) return 1990;
  if (/(percent|pct|rate)/.test(k)) return 10;
  if (/(points|score)/.test(k)) return 120;
  return 1;
}

const EXAMPLE_PRODUCTS = ["Merino sweater", "Canvas tote"];
const PRODUCT_KEY = /(product|item|variant|title|merch)/;
const COMPANY_KEY = /(company|store|shop|brand|workspace|organization|team)/;

function exampleText(key: string, owner: string, nth: number): string {
  const k = key.toLowerCase();
  const of = owner.toLowerCase();
  if (k === "name" || k === "title") {
    if (PRODUCT_KEY.test(of)) return EXAMPLE_PRODUCTS[nth] ?? EXAMPLE_PRODUCTS[0]!;
    if (COMPANY_KEY.test(of)) return "Acme";
  }
  if (/^(full|customer|contact|recipient|user)_?name$/.test(k)) return "Eve Silva";
  if (k === "first_name" || k === "firstname" || k === "name") return "Eve";
  if (k === "last_name" || k === "lastname") return "Silva";
  if (k.includes("email")) return "eve@example.com";
  if (k.includes("phone")) return "+15555550123";
  if (/(image|img|photo|thumbnail|logo)/.test(k)) return "https://example.com/image.png";
  if (/(url|link|href)$/.test(k) || k.endsWith("_url")) return "https://example.com";
  if (/(_at|date|time)$/.test(k)) return "2026-12-08T10:00:00Z";
  if (k === "currency" || k.endsWith("_currency")) return "USD";
  if (/(code|coupon|promo)/.test(k)) return "SAVE10";
  if (/(discount|percent|_off)$/.test(k)) return "20%";
  if (/(price|total|amount|tax|cost|balance)$/.test(k)) return "19.90";
  if (/(qty|quantity|count)$/.test(k)) return "2";
  if (k === "id" || k.endsWith("_id") || k.endsWith("number")) return "1001";
  if (/(sku)/.test(k)) return "SKU-1001";
  if (/(size)/.test(k)) return "M";
  if (/(color|colour)/.test(k)) return "Blue";
  if (/(status)/.test(k)) return "shipped";
  if (/(city)/.test(k)) return "Lisbon";
  if (/(country)/.test(k)) return "Portugal";
  if (/(company|store|shop|brand)/.test(k)) return "Acme";
  if (/(title|product|item|variant)/.test(k)) return EXAMPLE_PRODUCTS[nth] ?? EXAMPLE_PRODUCTS[0]!;
  return key ? key.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "Example";
}
