// Places in Code mode's text: where a new block can go so the code still
// parses, and what a `{{` typed there may become. Pure; the editor does the
// typing.

import { resolveKnownTag } from "./codec";
import {
  fits,
  isRealTag,
  placeIn,
  readBrokenCode,
  readCode,
  readTokens,
  type CodeNode,
  type CodeToken,
  type CodeTree,
} from "./code-tree";
import { findClose } from "./template-language/lexer";

// ---- A new block -----------------------------------------------------------------

export type CodeInsert = {
  /** Replace the code from `from` to `to` with `text`. */
  from: number;
  to: number;
  text: string;
  /** What to select after it, in the new code: its words, or the empty line inside it. */
  select: [number, number];
};

type Place = {
  /** The containers around it, the whole email first. */
  path: CodeNode[];
  /** Between the end of what is before it and the start of what comes after. */
  gap: [number, number];
  at: number;
  /** The caret stood in a block's own code, not between two blocks. */
  inside: boolean;
};

/**
 * Where `snippet` goes for a selection in `code`: at the caret, between two
 * blocks; after the block the caret is in; or in place of the blocks selected.
 * `band`: a layout. As in Design it goes under the block it was asked for in,
 * never into the middle of it.
 */
export function insertCode(
  code: string,
  selection: { from: number; to: number },
  snippet: string,
  { band = false }: { band?: boolean } = {},
): CodeInsert {
  const tree = readCode(code) ?? readBrokenCode(code);
  const names = topNames(readBrokenCode(snippet).root.children);
  const allowed = (path: readonly CodeNode[]) => {
    const where = placeIn(path);
    return names.every((name) => fits(where, name));
  };
  const chosen = selection.from < selection.to ? wholeBlocks(tree, selection) : null;
  if (chosen && allowed(chosen.path))
    return compose(code, chosen.from, chosen.to, snippet, indentAt(code, chosen.from));
  // As in Design, an empty paragraph makes way.
  const blank = emptyTextAt(tree, selection.to);
  if (blank && allowed(blank.path) && (!band || blank.path.length === 1))
    return compose(code, blank.from, blank.to, snippet, indentAt(code, blank.from));

  let place = placeAt(tree, selection.to);
  while (place.path.length > 1 && ((band && place.inside) || !allowed(place.path))) {
    const node = place.path.at(-1)!;
    place = afterNode(place.path.slice(0, -1), node);
  }
  const { path, gap } = place;
  const at = Math.min(Math.max(place.at, gap[0]), gap[1]);
  return compose(code, at, at, snippet, indentIn(tree, path.at(-1)!));
}

/** The `<Text>` without words that `at` is in, or that is the whole email. */
function emptyTextAt(
  tree: CodeTree,
  at: number,
): { path: CodeNode[]; from: number; to: number } | null {
  const path = [tree.root];
  for (;;) {
    const { children } = path.at(-1)!;
    const only = path.length === 1 && children.length === 1 ? children[0] : undefined;
    const node = children.find((n) => n.from < at && at <= n.to) ?? only;
    if (!node) return null;
    if (node.kind === "container") {
      path.push(node);
      continue;
    }
    const empty =
      node.name === "Text" &&
      node.closeFrom !== null &&
      !tree.code.slice(node.openTo, node.closeFrom).trim();
    return empty ? { path, from: node.from, to: node.to } : null;
  }
}

/** The blocks at the top of a fragment; what a Condition or a Loop holds counts as its parent's. */
function topNames(nodes: readonly CodeNode[]): string[] {
  return nodes.flatMap((n) =>
    n.name === "Condition" || n.name === "Branch" || n.name === "Loop"
      ? [n.name === "Branch" ? "" : n.name, ...topNames(n.children)]
      : [n.name],
  );
}

function afterNode(path: CodeNode[], node: CodeNode): Place {
  const siblings = path.at(-1)!.children;
  const next = siblings[siblings.indexOf(node) + 1];
  const end = path.at(-1)!.closeFrom ?? path.at(-1)!.to;
  return { path, gap: [node.to, Math.max(node.to, next?.from ?? end)], at: node.to, inside: true };
}

function placeAt(tree: CodeTree, at: number): Place {
  const path = [tree.root];
  for (;;) {
    const container = path.at(-1)!;
    const end = container.closeFrom ?? container.to;
    let before = container.openTo;
    let into: CodeNode | null = null;
    for (const child of container.children) {
      if (child.kind === "raw") {
        const spot = rawPlace(tree.code, child, at, before);
        if (spot) return { path, ...spot };
      } else {
        if (at <= child.from) return { path, gap: [before, child.from], at, inside: false };
        if (at < child.to) {
          // `<Section />` has no inside.
          const inside = child.kind === "container" && child.to > child.openTo;
          if (!inside || at > (child.closeFrom ?? child.to)) return afterNode(path, child);
          into = child;
          break;
        }
      }
      before = child.to;
    }
    if (!into) return { path, gap: [before, Math.max(before, end)], at, inside: false };
    path.push(into);
    if (at < into.openTo) {
      const first = into.children[0]?.from ?? into.closeFrom ?? into.to;
      return { path, gap: [into.openTo, first], at: into.openTo, inside: true };
    }
  }
}

/** The place at `at` in or before a run of raw HTML, or null when it is after it. */
function rawPlace(
  code: string,
  node: CodeNode,
  at: number,
  before: number,
): Omit<Place, "path"> | null {
  const { pieces } = node;
  // Past an element nobody closes, everything is read as part of it.
  const endless = pieces.at(-1)?.endless ? pieces.length - 1 : null;
  const last = endless ?? pieces.length;
  let wanted = pieces.findIndex((p) => at <= p.from);
  let inside = false;
  if (wanted === -1) {
    const within = pieces.findIndex((p) => at < p.to);
    if (within === -1 && endless === null) return null;
    inside = true;
    wanted = within === -1 ? last : within + 1;
  }
  const gapBefore = (i: number): [number, number] => [
    i === 0 ? before : pieces[i - 1]!.to,
    pieces[i]!.from,
  ];
  // Between `{% if %}` and its `{% endif %}` a block would cut the two apart.
  for (let i = wanted; i < last; i++)
    if (i === 0 || tagsBalance(code.slice(node.from, pieces[i - 1]!.to)))
      return { gap: gapBefore(i), at: inside || i !== wanted ? pieces[i - 1]!.to : at, inside };
  if (endless === null) return { gap: [node.to, node.to], at: node.to, inside: true };
  const i = tagsBalance(code.slice(node.from, pieces[last]!.from)) ? last : 0;
  return { gap: gapBefore(i), at: gapBefore(i)[1], inside: true };
}

function tagsBalance(source: string): boolean {
  let open = 0;
  for (const m of source.matchAll(/\{%-?\s*(end)?(if|unless|case|for|raw|comment)\b/g))
    open += m[1] ? -1 : 1;
  return open === 0;
}

/** The blocks a selection holds from end to end, side by side, or null. */
function wholeBlocks(
  tree: CodeTree,
  selection: { from: number; to: number },
): { path: CodeNode[]; from: number; to: number } | null {
  const { code } = tree;
  let { from, to } = selection;
  while (from < to && /\s/.test(code[from]!)) from++;
  while (from < to && /\s/.test(code[to - 1]!)) to--;
  if (from === to) return null;
  const path = [tree.root];
  for (;;) {
    const { children } = path.at(-1)!;
    const into: CodeNode | undefined = children.find(
      (c) => c.kind === "container" && c.openTo <= from && to <= (c.closeFrom ?? c.openTo),
    );
    if (into) {
      path.push(into);
      continue;
    }
    // A run of raw HTML can be taken piece by piece.
    const parts = children.flatMap((c): { from: number; to: number }[] =>
      c.kind === "raw" ? c.pieces : [c],
    );
    const first = parts.findIndex((p) => p.from === from);
    const last = parts.findIndex((p) => p.to === to);
    if (first === -1 || last < first) return null;
    return tagsBalance(code.slice(from, to)) ? { path, from, to } : null;
  }
}

const lineStart = (code: string, at: number) => code.lastIndexOf("\n", at - 1) + 1;

/** The spaces before `at` when nothing else stands on its line, else those of the line. */
const indentAt = (code: string, at: number) =>
  /^[ \t]*/.exec(code.slice(lineStart(code, at), at))![0];

/** The indent of what a container holds: as its blocks have it, or two more than its own. */
function indentIn(tree: CodeTree, container: CodeNode): string {
  const { code } = tree;
  for (const child of container.children) {
    const start = lineStart(code, child.from);
    if (!code.slice(start, child.from).trim()) return code.slice(start, child.from);
  }
  if (container === tree.root) return tree.email && !tree.email.open.selfClose ? "  " : "";
  return `${indentAt(code, container.from)}  `;
}

function compose(
  code: string,
  from: number,
  to: number,
  snippet: string,
  indent: string,
): CodeInsert {
  const space = (at: number) => code[at] === " " || code[at] === "\t";
  while (from > 0 && space(from - 1)) from--;
  while (space(to)) to++;
  const lead = from > 0 && code[from - 1] !== "\n" ? "\n" : "";
  const follows = to < code.length && code[to] !== "\n" && code[to] !== "\r";
  // What came after on the same line goes under it. A closing tag lines up
  // with its own opening tag, one step out.
  const tail = follows ? `\n${code.startsWith("</", to) ? indent.slice(2) : indent}` : "";
  const body = snippet
    .trim()
    .split("\n")
    .map((line) => (line.trim() ? indent + line : line))
    .join("\n");
  const empty = emptySpot(body);
  const start = from + lead.length;
  if (empty) {
    // `<Section>` with nothing in it: a line of its own to write on.
    const [a, b] = empty.gap;
    const line = `\n${empty.indent}  \n${empty.indent}`;
    const at = start + a + 1 + empty.indent.length + 2;
    return {
      from,
      to,
      text: lead + body.slice(0, a) + line + body.slice(b) + tail,
      select: [at, at],
    };
  }
  const words = sampleWords(body);
  const end = body.length;
  return {
    from,
    to,
    text: lead + body + tail,
    select: words ? [start + words[0], start + words[1]] : [start + end, start + end],
  };
}

/** The first container of a new block that is still empty. */
function emptySpot(body: string): { gap: [number, number]; indent: string } | null {
  const find = (nodes: readonly CodeNode[]): CodeNode | null => {
    for (const n of nodes) {
      if (n.kind !== "container" || n.closeFrom === null) continue;
      if (n.children.length === 0) return n;
      const inner = find(n.children);
      if (inner) return inner;
    }
    return null;
  };
  const node = find(readBrokenCode(body).root.children);
  if (!node) return null;
  return { gap: [node.openTo, node.closeFrom!], indent: indentAt(body, node.from) };
}

/** The words of a single new Text, Heading or Button: typing replaces them. */
function sampleWords(body: string): [number, number] | null {
  const { children } = readBrokenCode(body).root;
  const [node] = children;
  if (children.length !== 1 || node!.kind !== "leaf" || node!.closeFrom === null) return null;
  if (!["Text", "Heading", "Button", "Link"].includes(node!.name)) return null;
  const words = body.slice(node!.openTo, node!.closeFrom);
  if (!words.trim() || /[<{]/.test(words)) return null;
  const from = node!.openTo + words.length - words.trimStart().length;
  return [from, from + words.trim().length];
}

// ---- A variable --------------------------------------------------------------------

export type VariableSpot = {
  /**
   * tag: `{{ first_name }}`. name: `first_name` alone, where the braces would
   * be refused (`<Condition if="…">`, `<Loop each="…">`, `{% if … %}`).
   */
  write: "tag" | "name";
  /** The lists repeated around it, the outermost first. */
  loops: { as: string; each: string }[];
  /** The mark its setting is quoted with: what is written there can't hold it. */
  quote: string | null;
  /** `<Loop each="…">`: only a list goes there. */
  list: boolean;
};

/** Our components' settings a variable is filled in; the others are read as written. */
const FILLED: ReadonlySet<string> = new Set(["href", "src", "alt", "preview-text"]);

/**
 * What a `{{` at `at` can become, or null where no variable goes (a tag's
 * name, a color, a closing tag). `code` is the text without that `{{`.
 */
export function variableSpot(code: string, at: number): VariableSpot | null {
  const tokens = readTokens(code);
  const i = tokens.findIndex((t) => (t.kind === "text" ? at <= t.to : at < t.to) && at >= t.from);
  const token = tokens[i];
  const atTagStart = token && token.kind !== "text" && at === token.from;
  const inTag =
    token &&
    !atTagStart &&
    (token.kind !== "text"
      ? isRealTag(code, token)
      : /^<\/?[A-Za-z]/.test(code.slice(token.from, at)));
  if (inTag) {
    const from = valueStart(code, token, at);
    if (from === null) return null;
    const write = from.expression ? "name" : inLanguageTag(code.slice(from.at, at));
    if (write === null) return null;
    const { quote, list } = from;
    return { write, loops: loopsAround(code, tokens, at, from.at), quote, list };
  }
  const tree = readBrokenCode(code, tokens);
  const path = pathTo(tree, at);
  const last = path.at(-1)!;
  if (last.kind === "container") {
    const where = placeIn(path);
    if (where === "row" || where === "branches") return null;
  }
  const from = last.kind === "container" ? at : last.kind === "raw" ? last.from : last.openTo;
  const write = inLanguageTag(code.slice(from, at));
  return write && { write, loops: loopsAround(code, tokens, at, from), quote: null, list: false };
}

/** Whether the end of `before` is in a `{% … %}` (a bare name goes there) or a `{{ … }}` (nothing does). */
function inLanguageTag(before: string): VariableSpot["write"] | null {
  const open = Math.max(before.lastIndexOf("{{"), before.lastIndexOf("{%"));
  if (open === -1) return "tag";
  const output = before[open + 1] === "{";
  if (findClose(before, open + 2, output ? "}}" : "%}") !== -1) return "tag";
  // A `{{` left open on an earlier line is a mistake of its own.
  if (before.slice(open).includes("\n")) return "tag";
  return output ? null : "name";
}

/** Where the value starts that `at` is in, or null when it isn't in one a variable fills. */
function valueStart(
  code: string,
  token: CodeToken,
  at: number,
): { at: number; expression: boolean; quote: string | null; list: boolean } | null {
  if (code[token.from + 1] === "/") return null;
  const name = /^<([A-Za-z][\w:-]*)/.exec(code.slice(token.from, at))?.[1];
  if (!name || token.from + 1 + name.length >= at) return null;
  const ours = resolveKnownTag(name) ?? (name.toLowerCase() === "email" ? "Email" : null);
  let quote: { mark: string; at: number } | null = null;
  // The setting a `{ … }` belongs to: `background-image={{ src: "…" }}`.
  let depth = 0;
  let braces = "";
  let start = token.from + 1 + name.length;
  for (let i = start; i < at; i++) {
    const ch = code[i]!;
    if (!ours && ch === "{" && (code[i + 1] === "{" || code[i + 1] === "%")) {
      const close = findClose(code, i + 2, code[i + 1] === "{" ? "}}" : "%}");
      if (close !== -1 && close + 2 <= at) {
        i = close + 1;
        continue;
      }
    }
    if (quote) {
      if (ch === quote.mark) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = { mark: ch, at: i };
    else if (ours && ch === "{") {
      if (depth++ === 0) braces = settingBefore(code.slice(start, i));
    } else if (ours && ch === "}") depth = Math.max(0, depth - 1);
  }
  if (!ours) {
    if (quote) return { at: quote.at + 1, expression: false, quote: quote.mark, list: false };
    // `<a href=`: HTML takes a value without quotes.
    start = Math.max(start, code.lastIndexOf("=", at - 1) + 1);
    return /=[^\s"'<>]*$/.test(code.slice(token.from, at))
      ? { at: start, expression: false, quote: null, list: false }
      : null;
  }
  if (!quote) return null;
  const value = { at: quote.at + 1, expression: false, quote: quote.mark, list: false };
  if (depth > 0) {
    const src = /\bsrc\s*:\s*$/.test(code.slice(start, quote.at));
    return braces === "background-image" && src ? value : null;
  }
  const setting = settingBefore(code.slice(start, quote.at));
  const list = ours === "Loop" && setting === "each";
  const expression = list || ((ours === "Condition" || ours === "Branch") && setting === "if");
  if (!expression && !FILLED.has(setting)) return null;
  return { ...value, expression, list };
}

const settingBefore = (before: string) => /([\w-]+)\s*=\s*$/.exec(before.slice(-80))?.[1] ?? "";

/** The nodes `at` is in, the whole email first. */
function pathTo(tree: CodeTree, at: number): CodeNode[] {
  const path = [tree.root];
  for (;;) {
    const next = path
      .at(-1)!
      .children.find(
        (c) =>
          at >= (c.kind === "raw" ? c.from : c.openTo) &&
          at <= (c.kind === "raw" ? c.to : (c.closeFrom ?? c.to)) &&
          (c.kind === "raw" || c.closeFrom !== null || c.to > c.openTo),
      );
    if (!next) return path;
    path.push(next);
  }
}

function loopsAround(
  code: string,
  tokens: readonly CodeToken[],
  at: number,
  textFrom: number,
): VariableSpot["loops"] {
  const loops: VariableSpot["loops"] = [];
  for (const node of pathTo(readBrokenCode(code, [...tokens]), at)) {
    if (node.name !== "Loop") continue;
    const { each, as } = node.attrs;
    if (typeof each === "string" && each.trim())
      loops.push({ each: each.trim(), as: typeof as === "string" && as ? as : "item" });
  }
  const inText: VariableSpot["loops"] = [];
  const tags = /\{%-?\s*(?:for\s+(\w+)\s+in\s+([\w.[\]]+)|(endfor)\b)/g;
  for (const m of code.slice(textFrom, at).matchAll(tags)) {
    if (m[3]) inText.pop();
    else inText.push({ as: m[1]!, each: m[2]! });
  }
  return [...loops, ...inText];
}

/** Where `at` is after the spaces around it changed (code-format.ts moves nothing else). */
export function sameSpot(before: string, after: string, at: number): number {
  let count = 0;
  for (let i = 0; i < at; i++) if (!/\s/.test(before[i]!)) count++;
  if (count === 0) return 0;
  for (let i = 0; i < after.length; i++) if (!/\s/.test(after[i]!) && --count === 0) return i + 1;
  return after.length;
}
