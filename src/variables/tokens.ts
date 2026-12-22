// Splits a subject line, a field or a text block into plain text and the
// `{{ }}` / `{% %}` parts in it, with the engine's own parser, so every
// surface that draws a chip reads the text exactly as the send will. Joining
// the parts' `raw` gives back the input byte for byte: a field can show
// chips and save the text untouched.

import {
  pathToString,
  type Expr,
  type PathSegment,
  type TemplateNode,
} from "../template-language/ast";

import { TemplateError } from "../template-language/errors";
import { blockBodyEnd, findClose } from "../template-language/lexer";
import { parseTemplate } from "../template-language/parser";

// A path as written where its indexes are literal (`items[0].name`); a
// computed index stays `[]` (`items[i]` → `items[]`).
function pathOf(segments: PathSegment[]): string {
  const literal: (string | number)[] = [];
  for (const seg of segments) {
    if (!("index" in seg)) continue;
    const v = seg.index.kind === "literal" ? seg.index.value : undefined;
    if (typeof v === "number" || typeof v === "string") literal.push(v);
    else return pathToString(segments);
  }
  return pathToString(segments, literal);
}

export type TemplateTextPart =
  | { kind: "text"; raw: string }
  /**
   * One value, maybe with a fallback and filters:
   * `{{ first_name | capitalize | default: "you" }}`.
   */
  | {
      kind: "variable";
      raw: string;
      path: string;
      /** `default: "you"`: the text used when the value is empty. */
      fallback?: string;
      /** `default: last_name`: another value used when this one is empty. */
      fallbackPath?: string;
      /** Filters other than `default`, in order. */
      filters: string[];
    }
  /** Any other `{{ }}`: a comparison, a literal, several values. */
  | { kind: "expression"; raw: string; paths: string[] }
  /** A `{% %}` tag; `{% raw %}` and `{% comment %}` include their body. */
  | { kind: "tag"; raw: string; name: string }
  /** Never closed, or the parser refused it. `message` says why. */
  | { kind: "broken"; raw: string; message: string };

export function tokenizeTemplateText(text: string): TemplateTextPart[] {
  const parts: TemplateTextPart[] = [];
  let pos = 0;
  const pushText = (raw: string) => {
    if (raw === "") return;
    const last = parts[parts.length - 1];
    if (last?.kind === "text") last.raw += raw;
    else parts.push({ kind: "text", raw });
  };

  // The next "{{" / "{%" at or after `pos`, found again only once passed
  // (as lexer.ts does), so a long run isn't rescanned for each token.
  let out = -2;
  let tag = -2;
  while (pos < text.length) {
    if (out !== -1 && out < pos) out = text.indexOf("{{", pos);
    if (tag !== -1 && tag < pos) tag = text.indexOf("{%", pos);
    const next = out === -1 ? tag : tag === -1 ? out : Math.min(out, tag);
    if (next === -1) {
      pushText(text.slice(pos));
      break;
    }
    pushText(text.slice(pos, next));
    const isOutput = next === out;
    const close = findClose(text, next + 2, isOutput ? "}}" : "%}");
    if (close === -1) {
      parts.push({
        kind: "broken",
        raw: text.slice(next),
        message: isOutput ? "“{{” is never closed with “}}”." : "“{%” is never closed with “%}”.",
      });
      break;
    }
    let end = close + 2;
    if (isOutput) {
      parts.push(outputPart(text.slice(next, end)));
    } else {
      const inner = text
        .slice(next + 2, close)
        .replace(/^-/, "")
        .replace(/-$/, "")
        .trim();
      const name = /^(#|[A-Za-z_]+)/.exec(inner)?.[1] ?? "";
      const bodyEnd = blockBodyEnd(name, text, end);
      if (bodyEnd !== undefined && bodyEnd > 0) end = bodyEnd;
      parts.push({ kind: "tag", raw: text.slice(next, end), name });
    }
    pos = end;
  }
  return parts;
}

function outputPart(raw: string): TemplateTextPart {
  let node: TemplateNode | undefined;
  try {
    node = parseTemplate(raw).nodes.find((n) => n.type === "output");
  } catch (err) {
    const message = err instanceof TemplateError ? err.message : "This can’t be read.";
    return { kind: "broken", raw, message };
  }
  if (!node || node.type !== "output") {
    return {
      kind: "broken",
      raw,
      message: "{{ }} is empty: put a value inside, like {{ first_name }}.",
    };
  }
  return variableOf(raw, node.expr) ?? { kind: "expression", raw, paths: pathsIn(node.expr) };
}

function variableOf(raw: string, expr: Expr): TemplateTextPart | null {
  if (expr.kind === "path")
    return { kind: "variable", raw, path: pathOf(expr.segments), filters: [] };
  if (expr.kind !== "filtered" || expr.input.kind !== "path") return null;
  const filters: string[] = [];
  let fallback: string | undefined;
  let fallbackPath: string | undefined;
  for (const f of expr.filters) {
    if (f.name !== "default") {
      filters.push(f.name);
      continue;
    }
    // One plain fallback, last in the chain: anything fancier is an expression.
    const arg = f.args[0];
    if (fallback !== undefined || fallbackPath !== undefined || f.args.length !== 1) return null;
    if (Object.keys(f.named).length > 0) return null;
    if (
      arg.kind === "literal" &&
      (typeof arg.value === "string" || typeof arg.value === "number")
    ) {
      fallback = String(arg.value);
    } else if (arg.kind === "path") {
      fallbackPath = pathOf(arg.segments);
    } else return null;
  }
  if (
    expr.filters.at(-1)?.name !== "default" &&
    (fallback !== undefined || fallbackPath !== undefined)
  ) {
    return null;
  }
  return {
    kind: "variable",
    raw,
    path: pathOf(expr.input.segments),
    ...(fallback !== undefined ? { fallback } : {}),
    ...(fallbackPath !== undefined ? { fallbackPath } : {}),
    filters,
  };
}

function pathsIn(expr: Expr, out: string[] = []): string[] {
  switch (expr.kind) {
    case "path":
      out.push(pathToString(expr.segments));
      for (const seg of expr.segments) if ("index" in seg) pathsIn(seg.index, out);
      break;
    case "range":
      pathsIn(expr.from, out);
      pathsIn(expr.to, out);
      break;
    case "binary":
      pathsIn(expr.left, out);
      pathsIn(expr.right, out);
      break;
    case "not":
      pathsIn(expr.expr, out);
      break;
    case "filtered":
      pathsIn(expr.input, out);
      for (const f of expr.filters) {
        for (const a of f.args) pathsIn(a, out);
        for (const a of Object.values(f.named)) pathsIn(a, out);
      }
      break;
  }
  return [...new Set(out)];
}

/**
 * The `{{ }}` the picker writes: `{{ first_name }}`, or with filters and a
 * fallback, `{{ plan | capitalize | default: "your" }}`. Null when the
 * fallback holds both kinds of quote (the language has no escapes).
 */
export function writeVariable(v: {
  path: string;
  filters?: readonly string[];
  fallback?: string;
  fallbackPath?: string;
}): string | null {
  const chain = [v.path, ...(v.filters ?? [])];
  if (v.fallbackPath) chain.push(`default: ${v.fallbackPath}`);
  else if (v.fallback !== undefined && v.fallback !== "") {
    const q = !v.fallback.includes('"') ? '"' : !v.fallback.includes("'") ? "'" : null;
    if (!q) return null;
    chain.push(`default: ${q}${v.fallback}${q}`);
  }
  return `{{ ${chain.join(" | ")} }}`;
}
