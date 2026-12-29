// Builds the tree from tokens. Every tag is described in TAGS (tags.ts) and
// every filter in FILTERS (filters.ts), so the editor, the docs, the MCP tool
// descriptions and Unit read one list.

import { pathToString, type Expr, type TemplateAst, type TemplateNode } from "./ast";
import { TemplateError, type SourceLocation } from "./errors";
import { ExprParser, checkDepth, parseCondition, parseOutput } from "./expression";
import { FILTERS, filterNames } from "./filters";
import { tokenize, type Token } from "./lexer";
import { LIMITS } from "./limits";
import { tagHint } from "./mistakes";
import { forEachExpr } from "./walk";

// Tags that are recognised but deliberately not supported in v1, with what to
// do instead. A clear refusal beats "unknown tag" for a template an agent or a
// migration wrote in another dialect.
const UNSUPPORTED: Record<string, string> = {
  assign:
    "Variables can't be set inside a template yet. Use a filter, or a Condition or Loop block.",
  capture:
    "Variables can't be set inside a template yet. Use a filter, or a Condition or Loop block.",
  include: "Templates can't include other templates. Use a Component for shared content.",
  render: "Templates can't include other templates. Use a Component for shared content.",
  increment: "Counters aren't supported. Use forloop.index inside a loop.",
  decrement: "Counters aren't supported. Use forloop.index inside a loop.",
  cycle:
    "cycle isn't supported. Use forloop.index with a condition, or forloop.first and forloop.last.",
  tablerow: "tablerow isn't supported. Put a Row in a Loop block: one row per item.",
  liquid: "The liquid tag isn't supported. Write each tag in its own {% %}.",
  echo: "Use {{ value }} instead of echo.",
};

type Frame = {
  tag: "if" | "unless" | "case" | "for";
  loc: SourceLocation;
  node: TemplateNode;
  // Where the next nodes go.
  target: TemplateNode[];
  sawElse: boolean;
};

// Spellings from other template languages, so a template an agent or a
// migration wrote elsewhere gets the right name instead of "unknown filter".
const FILTER_ALIASES: Record<string, string> = {
  fallback: "default",
  upper: "upcase",
  uppercase: "upcase",
  lower: "downcase",
  lowercase: "downcase",
  title: "capitalize",
  titlecase: "capitalize",
  trim: "strip",
  length: "size",
  count: "size",
  currency: "money",
  format_currency: "money",
  format_number: "number",
  format_date: "date",
  date_format: "date",
  striptags: "strip_html",
  linebreaksbr: "newline_to_br",
  safe: "raw",
  add: "plus",
  floatformat: "round",
};

export function parseTemplate(source: string): TemplateAst {
  if (byteLength(source) > LIMITS.maxTemplateBytes) {
    throw new TemplateError(
      "limit_exceeded",
      `This template is over ${LIMITS.maxTemplateBytes / 1024} KB. Move repeated content into a loop.`,
    );
  }
  const tokens = tokenize(source);
  const root: TemplateNode[] = [];
  const stack: Frame[] = [];
  const current = () => (stack.length ? stack[stack.length - 1].target : root);
  // Tags inside tags, capped so the renderer and every walk over the tree
  // stay far inside the call stack.
  const open = (frame: Frame) => {
    if (stack.length >= LIMITS.maxNesting) {
      throw new TemplateError(
        "limit_exceeded",
        `Tags can go ${LIMITS.maxNesting} levels deep, one inside another. Simplify the template.`,
        { location: frame.loc },
      );
    }
    stack.push(frame);
  };
  let loopDepth = 0;

  for (const tok of tokens) {
    if (tok.kind === "text") {
      current().push({ type: "text", value: tok.value });
      continue;
    }
    if (tok.kind === "output") {
      current().push({
        type: "output",
        expr: parseOutput(tok.source, tok.loc),
        source: tok.source,
        written: tok.written,
        loc: tok.loc,
      });
      continue;
    }
    handleTag(tok);
  }
  if (stack.length) {
    const open = stack[stack.length - 1];
    throw new TemplateError(
      "syntax_error",
      `{% ${open.tag} %} is never closed with {% end${open.tag} %}.`,
      {
        location: open.loc,
      },
    );
  }
  checkFilters(root);
  return { version: 1, nodes: root };

  function handleTag(tok: Extract<Token, { kind: "tag" }>) {
    const { name, args, loc } = tok;
    const fail = (msg: string): never => {
      throw new TemplateError("syntax_error", msg, { location: loc });
    };
    const top = stack[stack.length - 1];

    switch (name) {
      case "if":
      case "unless": {
        const node: TemplateNode = {
          type: "if",
          branches: [{ cond: parseCondition(args, loc), negate: name === "unless", body: [] }],
          tags: [tagAsWritten(name, args)],
          loc,
        };
        current().push(node);
        open({ tag: name, loc, node, target: node.branches[0].body, sawElse: false });
        return;
      }
      case "elsif": {
        if (!top || top.node.type !== "if") fail("{% elsif %} needs an {% if %} before it.");
        if (top.sawElse) fail("{% elsif %} can't come after {% else %}.");
        const branch = {
          cond: parseCondition(args, loc),
          negate: false,
          body: [] as TemplateNode[],
        };
        (top.node as Extract<TemplateNode, { type: "if" }>).branches.push(branch);
        (top.node as Extract<TemplateNode, { type: "if" }>).tags?.push(tagAsWritten(name, args));
        top.target = branch.body;
        return;
      }
      case "when": {
        if (!top || top.node.type !== "case") fail("{% when %} needs a {% case %} before it.");
        if (top.sawElse) fail("{% when %} can't come after {% else %}.");
        const p = new ExprParser(args, loc);
        const values: Expr[] = [];
        do values.push(checkDepth(p.operand(), loc));
        while (p.takeOp("or") || p.takePunct(","));
        p.finish();
        const when = { values, body: [] as TemplateNode[] };
        (top.node as Extract<TemplateNode, { type: "case" }>).whens.push(when);
        (top.node as Extract<TemplateNode, { type: "case" }>).tags?.push(tagAsWritten(name, args));
        top.target = when.body;
        return;
      }
      case "else": {
        if (!top)
          fail("{% else %} needs an {% if %}, {% unless %}, {% case %} or {% for %} before it.");
        if (top.sawElse) fail(`{% ${top.tag} %} already has an {% else %}.`);
        if (args) fail("{% else %} takes no condition. Did you mean {% elsif … %}?");
        top.sawElse = true;
        const otherwise: TemplateNode[] = [];
        (top.node as { otherwise?: TemplateNode[] }).otherwise = otherwise;
        (top.node as { tags?: string[] }).tags?.push(tagAsWritten(name, args));
        top.target = otherwise;
        return;
      }
      case "case": {
        const node: TemplateNode = {
          type: "case",
          subject: parseCondition(args, loc),
          whens: [],
          tags: [tagAsWritten(name, args)],
          loc,
        };
        current().push(node);
        // Text between {% case %} and the first {% when %} is discarded, as in Liquid.
        open({ tag: "case", loc, node, target: [], sawElse: false });
        return;
      }
      case "for": {
        const p = new ExprParser(args, loc);
        const item = p.identifier("a name for each item, like {% for item in order.items %}");
        if (!p.takeWord("in")) p.fail('A loop reads "{% for item in list %}".');
        const collection = checkDepth(p.operand(), loc);
        let limit: Expr | undefined;
        let offset: Expr | undefined;
        let reversed = false;
        while (!p.atEnd()) {
          if (p.takeWord("reversed")) {
            reversed = true;
            continue;
          }
          if (p.isNamedParam("limit") || p.isNamedParam("offset")) {
            const key = p.identifier("limit or offset");
            p.takePunct(":");
            const value = checkDepth(p.primary(), loc);
            if (key === "limit") limit = value;
            else offset = value;
            continue;
          }
          p.fail(
            `Unexpected words after the list in {% for ${args} %}. A loop takes limit:, offset: and reversed.`,
          );
        }
        if (item === "forloop")
          p.fail(
            '"forloop" is taken: it describes the loop. Name the item something else, like item.',
          );
        if (loopDepth >= LIMITS.maxLoopNesting) {
          throw new TemplateError(
            "limit_exceeded",
            `Loops can go ${LIMITS.maxLoopNesting} levels deep (like shipments, then the items in each). Flatten the data or split the content.`,
            { location: loc },
          );
        }
        const node: TemplateNode = {
          type: "for",
          item,
          collection,
          limit,
          offset,
          reversed,
          body: [],
          tags: [tagAsWritten(name, args)],
          loc,
        };
        current().push(node);
        loopDepth++;
        open({ tag: "for", loc, node, target: node.body, sawElse: false });
        return;
      }
      case "break":
      case "continue":
        if (loopDepth === 0) fail(`{% ${name} %} only works inside a {% for %} loop.`);
        current().push({ type: name, loc });
        return;
      case "skip": {
        const reason = args ? parseOutput(args, loc) : ({ kind: "literal", value: "" } as Expr);
        current().push({ type: "skip", reason, loc });
        return;
      }
      case "endif":
      case "endunless":
      case "endcase":
      case "endfor": {
        const opener = name.slice(3);
        if (!top || top.tag !== opener) {
          fail(
            top
              ? `Found {% ${name} %} but {% ${top.tag} %} is still open.`
              : `{% ${name} %} has no {% ${opener} %} to close.`,
          );
        }
        if (top.tag === "for") loopDepth--;
        stack.pop();
        return;
      }
      case "endraw":
      case "endcomment":
        fail(`{% ${name} %} has no matching opening tag.`);
    }
    if (Object.hasOwn(UNSUPPORTED, name)) fail(`{% ${name} %}: ${UNSUPPORTED[name]}`);
    fail(`Unknown tag {% ${name} %}.${tagHint(name, top?.tag)}`);
  }
}

// A tag as a preview labels it: `{% if plan == "pro" %}`, spacing made even.
function tagAsWritten(name: string, args: string): string {
  const rest = args.trim();
  return `{% ${name}${rest ? ` ${rest}` : ""} %}`;
}

// One expression on its own: a Loop block's list (`each`) and a Condition
// branch's `if`. Same grammar and filter checks as inside a tag.
export function parseExpression(source: string): Expr {
  const loc: SourceLocation = { line: 1, column: 1 };
  const trimmed = source.trim();
  if (trimmed.startsWith("{{") || trimmed.startsWith("{%")) {
    throw new TemplateError(
      "syntax_error",
      "Write the condition or list without {{ }} or {% %}, like order.items.",
      {
        location: loc,
      },
    );
  }
  const expr = parseCondition(trimmed, loc);
  checkFilters([{ type: "output", expr, source: trimmed, loc }]);
  return expr;
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

// Every filter must exist and get arguments it can use, so a typo fails at
// save with a suggestion rather than on the thousandth send.
function checkFilters(nodes: TemplateNode[]): void {
  forEachExpr(nodes, (e) => {
    if (e.kind !== "filtered") return;
    for (const call of e.filters) {
      const spec = FILTERS.get(call.name);
      const fail = (msg: string): never => {
        throw new TemplateError("syntax_error", msg, { location: call.loc });
      };
      if (!spec) {
        const hint =
          (Object.hasOwn(FILTER_ALIASES, call.name) ? FILTER_ALIASES[call.name] : undefined) ??
          closest(call.name, filterNames());
        // `{{ first_name | there }}`: a word after a name is often a fallback.
        const fallback =
          !hint && e.input.kind === "path" && e.filters.length === 1 && call.args.length === 0
            ? ` For a fallback, write {{ ${pathToString(e.input.segments)} | default: "${call.name}" }}.`
            : "";
        return fail(
          `There's no filter called "${call.name}".${hint ? ` Did you mean ${hint}?` : ""}${fallback}`,
        );
      }
      const positional = spec.args.filter((a) => !a.named);
      const required = positional.filter((a) => !a.optional).length;
      if (call.args.length < required) {
        fail(
          `${call.name} needs ${positional
            .slice(0, required)
            .map((a) => a.name)
            .join(" and ")}, like ${spec.example.template.replace(/^\{\{\s*|\s*\}\}$/g, "")}.`,
        );
      }
      if (call.args.length > positional.length) {
        fail(
          positional.length === 0
            ? `${call.name} takes no arguments.`
            : `${call.name} takes at most ${positional.length} argument${positional.length === 1 ? "" : "s"} (${positional.map((a) => a.name).join(", ")}).`,
        );
      }
      for (const key of Object.keys(call.named)) {
        if (!spec.args.some((a) => a.named && a.name === key)) {
          const names = spec.args.filter((a) => a.named).map((a) => `${a.name}:`);
          fail(
            `${call.name} has no "${key}:" option.${names.length ? ` It takes ${names.join(", ")}.` : ""}`,
          );
        }
      }
    }
  });
}

const letters = (word: string) => [...word].sort().join("");

// The nearest name within two edits, for "did you mean". Of a short word two
// edits leave little: "shout" isn't "sort". Two letters swapped still count.
export function closest(name: string, candidates: string[]): string | undefined {
  const swapped = candidates.find((c) => c[0] === name[0] && letters(c) === letters(name));
  if (swapped) return swapped;
  let best: string | undefined;
  let bestDistance = name.length > 5 ? 3 : 2;
  for (const c of candidates) {
    // A typo keeps the first letter: "there" isn't "where".
    if (c[0] !== name[0]) continue;
    const d = editDistance(name, c);
    if (d < bestDistance) {
      best = c;
      bestDistance = d;
    }
  }
  return best;
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}
