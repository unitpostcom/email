// Expression parsing: what sits inside {{ … }} and after a tag name.
//
//   output     {{ order.total | money: "EUR" }}
//   condition  {% if order.items | size > 3 and customer.vip %}
//   loop       {% for item in order.items | where: "status", "shipped" limit: 4 %}
//
// Precedence: comparisons bind tighter than `and`, which binds tighter than
// `or`; `not` negates what follows it (`not order.paid`, `not (a or b)`);
// parentheses group. (Stock Liquid evaluates and/or right to left with no
// parentheses, so a template that mixes them without brackets can read
// differently there; a lint warning for that is not built yet,
// DYNAMIC_TEMPLATES.md §11.1.) Filters are allowed on any operand.

import {
  COMPARISON_OPS,
  type ComparisonOp,
  type Expr,
  type FilterCall,
  type PathSegment,
} from "./ast";
import { TemplateError, type SourceLocation } from "./errors";
import { LIMITS } from "./limits";
import { syntaxHint } from "./mistakes";

type Tok =
  | { t: "ident"; v: string }
  | { t: "string"; v: string }
  | { t: "number"; v: number }
  | { t: "op"; v: string }
  | { t: "punct"; v: string }
  | { t: "end" };

export const KEYWORD_OPS = new Set(["and", "or", "contains", "not"]);

function lex(src: string, loc: SourceLocation): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const fail = (msg: string): never => {
    throw new TemplateError("syntax_error", msg, { location: loc });
  };
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = src.indexOf(ch, i + 1);
      if (end === -1) fail(`A text value starting with ${ch} is never closed.`);
      out.push({ t: "string", v: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    const num = /^-?\d+(?:\.\d+)?/.exec(src.slice(i));
    if (num && (ch !== "-" || /\d/.test(src[i + 1] ?? ""))) {
      out.push({ t: "number", v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const ident = /^[A-Za-z_][\w-]*\??/.exec(src.slice(i));
    if (ident) {
      const v = ident[0];
      out.push(KEYWORD_OPS.has(v) ? { t: "op", v } : { t: "ident", v });
      i += v.length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["==", "!=", "<>", "<=", ">=", ".."].includes(two)) {
      out.push(two === ".." ? { t: "punct", v: ".." } : { t: "op", v: two === "<>" ? "!=" : two });
      i += 2;
      continue;
    }
    if (ch === "<" || ch === ">") {
      out.push({ t: "op", v: ch });
      i++;
      continue;
    }
    if (".[]()|:,".includes(ch)) {
      out.push({ t: "punct", v: ch });
      i++;
      continue;
    }
    if (ch === "=") fail('Use "==" to compare, not "=".');
    fail(`Unexpected character "${ch}".`);
  }
  out.push({ t: "end" });
  return out;
}

export class ExprParser {
  private toks: Tok[];
  private p = 0;
  // Parentheses, `not` and [index] open inside one another; capped before
  // the recursive descent can run out of stack.
  private depth = 0;
  readonly loc: SourceLocation;
  private readonly source: string;

  constructor(source: string, loc: SourceLocation) {
    this.source = source;
    this.loc = loc;
    this.toks = lex(source, loc);
  }

  private peek(offset = 0): Tok {
    return this.toks[Math.min(this.p + offset, this.toks.length - 1)];
  }
  private next(): Tok {
    return this.toks[this.p++] ?? { t: "end" };
  }
  private is(t: Tok["t"], v?: string, offset = 0): boolean {
    const k = this.peek(offset);
    return k.t === t && (v === undefined || ("v" in k && k.v === v));
  }
  private expect(t: Tok["t"], v?: string, what?: string): Tok {
    if (!this.is(t, v)) this.fail(`Expected ${what ?? v ?? t} in "${this.source}".`);
    return this.next();
  }
  fail(msg: string): never {
    throw new TemplateError("syntax_error", msg, { location: this.loc });
  }
  private nested<T>(parse: () => T): T {
    if (++this.depth > LIMITS.maxNesting) tooDeep(this.loc);
    try {
      return parse();
    } finally {
      this.depth--;
    }
  }
  atEnd(): boolean {
    return this.is("end");
  }
  // Consume a bare word if it's next (`in`, `reversed`, `limit` before ":").
  takeWord(word: string): boolean {
    if (this.is("ident", word)) {
      this.p++;
      return true;
    }
    return false;
  }
  // Consume a keyword operator if it's next (`or` between when-values, as
  // in Liquid). The lexer makes `and`, `or`, `contains` and `not`
  // operators, never words, so takeWord can't see them (verifier on #1955).
  takeOp(op: string): boolean {
    if (this.is("op", op)) {
      this.p++;
      return true;
    }
    return false;
  }
  // Consume a punctuation mark if it's next ("," between when-values, ":" after limit).
  takePunct(v: string): boolean {
    if (this.is("punct", v)) {
      this.p++;
      return true;
    }
    return false;
  }
  isNamedParam(name: string): boolean {
    return this.is("ident", name) && this.is("punct", ":", 1);
  }
  identifier(what: string): string {
    const t = this.next();
    if (t.t !== "ident") this.fail(`Expected ${what} in "${this.source}".`);
    return t.v;
  }
  finish(): void {
    if (!this.atEnd()) {
      // `{{ first name }}`: the field's label, where its key goes. Not
      // `plan is pro`, a condition in words.
      const name = this.source.trim();
      if (
        /^[a-z_]\w*(?: +[a-z_]\w*)+$/i.test(name) &&
        !/ (?:is|not|equals|in|has|like|then) |^not /i.test(name)
      ) {
        this.fail(
          `A name can't have a space in it: write ${name.toLowerCase().replace(/ +/g, "_")}, not ${name}.`,
        );
      }
      const t = this.peek();
      this.fail(`Unexpected "${"v" in t ? t.v : ""}" in "${this.source}".`);
    }
  }

  // condition := or
  condition(): Expr {
    return this.orExpr();
  }
  private orExpr(): Expr {
    let left = this.andExpr();
    while (this.is("op", "or")) {
      this.p++;
      left = { kind: "binary", op: "or", left, right: this.andExpr() };
    }
    return left;
  }
  private andExpr(): Expr {
    let left = this.notExpr();
    while (this.is("op", "and")) {
      this.p++;
      left = { kind: "binary", op: "and", left, right: this.notExpr() };
    }
    return left;
  }
  // `not` binds tighter than and / or, looser than a comparison:
  // `not a contains "x"` is `not (a contains "x")`.
  private notExpr(): Expr {
    if (this.is("op", "not")) {
      this.p++;
      return { kind: "not", expr: this.nested(() => this.notExpr()) };
    }
    return this.comparison();
  }
  private comparison(): Expr {
    const left = this.operand();
    const t = this.peek();
    if (t.t === "op" && (COMPARISON_OPS as readonly string[]).includes(t.v)) {
      this.p++;
      return { kind: "binary", op: t.v as ComparisonOp, left, right: this.operand() };
    }
    return left;
  }

  // operand := primary filters*
  operand(): Expr {
    const input = this.primary();
    const filters: FilterCall[] = [];
    while (this.is("punct", "|")) {
      this.p++;
      const name = this.identifier("a filter name after |");
      const call: FilterCall = { name, args: [], named: {}, loc: this.loc };
      if (this.is("punct", ":")) {
        this.p++;
        do {
          if (this.is("ident") && this.is("punct", ":", 1)) {
            const key = this.identifier("an argument name");
            this.p++; // ':'
            // Defined, not assigned: `__proto__: 1` would set the object's
            // prototype and slip past the argument-name check (verifier on #1955).
            Object.defineProperty(call.named, key, {
              value: this.primary(),
              enumerable: true,
              writable: true,
              configurable: true,
            });
          } else {
            call.args.push(this.primary());
          }
        } while (this.is("punct", ",") && this.next());
      }
      filters.push(call);
    }
    return filters.length ? { kind: "filtered", input, filters } : input;
  }

  primary(): Expr {
    const t = this.peek();
    if (t.t === "string") {
      this.p++;
      return { kind: "literal", value: t.v };
    }
    if (t.t === "number") {
      this.p++;
      return { kind: "literal", value: t.v };
    }
    if (t.t === "punct" && t.v === "(") {
      this.p++;
      const first = this.nested(() => this.condition());
      if (this.is("punct", "..")) {
        this.p++;
        // Inside the depth guard too, so a right-nested range counts (verifier on #1955).
        const to = this.nested(() => this.operand());
        this.expect("punct", ")", '")" to close the range');
        return { kind: "range", from: first, to };
      }
      this.expect("punct", ")", '")"');
      return first;
    }
    if (t.t === "ident") {
      switch (t.v) {
        case "true":
          this.p++;
          return { kind: "literal", value: true };
        case "false":
          this.p++;
          return { kind: "literal", value: false };
        case "nil":
        case "null":
          this.p++;
          return { kind: "literal", value: null };
        case "blank":
          this.p++;
          return { kind: "blank" };
        case "empty":
          this.p++;
          return { kind: "empty" };
      }
      return this.path();
    }
    this.fail(`Expected a value in "${this.source}".`);
  }

  private path(): Expr {
    const segments: PathSegment[] = [{ key: this.identifier("a name") }];
    for (;;) {
      if (this.is("punct", ".") && this.is("ident", undefined, 1)) {
        this.p++;
        segments.push({ key: this.identifier("a field name after .") });
      } else if (this.is("punct", ".") && this.peek(1).t === "number") {
        // order.items.0 — tolerated (Klaviyo and Handlebars spell indexes this way)
        this.p++;
        segments.push({ index: { kind: "literal", value: (this.next() as { v: number }).v } });
      } else if (this.is("punct", "[")) {
        this.p++;
        const idx = this.nested(() => this.condition());
        this.expect("punct", "]", '"]"');
        segments.push(
          idx.kind === "literal" && typeof idx.value === "string"
            ? { key: idx.value }
            : { index: idx },
        );
      } else break;
    }
    return { kind: "path", segments, loc: this.loc };
  }
}

export function parseCondition(source: string, loc: SourceLocation): Expr {
  return withHint(source, "condition", loc, () => {
    const p = new ExprParser(source, loc);
    if (p.atEnd()) p.fail("This tag needs a condition.");
    const e = p.condition();
    p.finish();
    return checkDepth(e, loc);
  });
}

export function parseOutput(source: string, loc: SourceLocation): Expr {
  return withHint(source, "output", loc, () => {
    const p = new ExprParser(source, loc);
    if (p.atEnd()) p.fail("{{ }} is empty: put a value inside, like {{ first_name }}.");
    const e = p.condition();
    p.finish();
    return checkDepth(e, loc);
  });
}

// A source that doesn't parse is refused as before; when it looks like another
// language's syntax, the message also says what to write (mistakes.ts).
function withHint(
  source: string,
  where: "output" | "condition",
  loc: SourceLocation,
  parse: () => Expr,
): Expr {
  try {
    return parse();
  } catch (err) {
    if (!(err instanceof TemplateError) || err.code !== "syntax_error") throw err;
    // Another tag after the start of this one: its own end is missing, and it
    // was read up to the next tag's. (`{{ … }}` in a condition has a hint.)
    const code = source.replace(/"[^"]*"|'[^']*'/g, "");
    if ((where === "output" ? /\S\s*\{[{%]/ : /\S\s*\{%/).test(code)) {
      const [open, close] = where === "output" ? ["{{", "}}"] : ["{%", "%}"];
      throw new TemplateError(err.code, `"${open}" is never closed with "${close}".`, {
        location: loc,
      });
    }
    const hint = syntaxHint(source, where);
    throw hint ? new TemplateError(err.code, err.message + hint, { location: loc }) : err;
  }
}

function tooDeep(loc: SourceLocation): never {
  throw new TemplateError(
    "limit_exceeded",
    `An expression can nest ${LIMITS.maxNesting} levels deep (parentheses, not, and chains of and / or). Split it up.`,
    { location: loc },
  );
}

// The parsed tree's depth, without recursion: a chain like `a or b or c …`
// parses in a loop but nests one level per operator, and every walk over the
// tree (the renderer, the schema, the linter) recurses on it.
export function checkDepth(root: Expr, loc: SourceLocation): Expr {
  const stack: [Expr, number][] = [[root, 1]];
  while (stack.length) {
    const [e, depth] = stack.pop()!;
    if (depth > LIMITS.maxNesting) tooDeep(loc);
    const next = depth + 1;
    switch (e.kind) {
      case "path":
        for (const s of e.segments) if ("index" in s) stack.push([s.index, next]);
        break;
      case "range":
        stack.push([e.from, next], [e.to, next]);
        break;
      case "binary":
        stack.push([e.left, next], [e.right, next]);
        break;
      case "not":
        stack.push([e.expr, next]);
        break;
      case "filtered":
        stack.push([e.input, next]);
        for (const f of e.filters) {
          for (const a of f.args) stack.push([a, next]);
          for (const a of Object.values(f.named)) stack.push([a, next]);
        }
        break;
    }
  }
  return root;
}
