// TEMPLATE LOGIC ACROSS LINES (language v2).
//
// Each line of a Simple email is its own block, and a block's tags are read on
// their own. So a loop or a condition written across lines, the way Liquid is
// usually written,
//
//   {% for item in order.items %}
//   {{ item.quantity }} × {{ item.title }}
//   {% endfor %}
//
// becomes what the editor shows for those lines: a Loop block (or a Condition
// block, with a branch per {% elsif %} / {% else %}) holding the lines between,
// and the tag lines go. A tag line must hold the tag alone, unformatted. What a
// block can't say ({% case %}, a loop's {% else %}, offset:, reversed, a range)
// is left as written, and the save names the tag that isn't closed.
//
// A conversion reads HTML too, where one line can hold two tags
// (`{% endfor %} {% if … %}` between a table and a link): convertedLogicBlocks.

import { newBlockId } from "./blocks";
import { isLogicBlock, mapLogicChildren } from "./logic-blocks";
import { readForHead, readTagLine } from "./logic-scans";
import { ConditionBlockSchema, LoopBlockSchema, type Block, type InlineRun } from "./schema";
import { blockBodyEnd, findClose } from "./template-language/lexer";
import { LIMITS } from "./template-language/limits";

// Tag lines are read without backtracking regexes (logic-scans.ts): a line can
// hold a long run of spaces.
const OPEN_KEYWORDS = ["for", "if", "unless"] as const;
const TAG_CLOSE_RE = /^\{%-?\s*end(for|if|unless)\s*-?%\}$/;
const TAG_ELSE_RE = /^\{%-?\s*else\s*-?%\}$/;
const TAG_OTHER_RE = /^\{%-?\s*(when|case|endcase)\b/;
// A Loop block with no max shows 20; a {% for %} with no limit shows up to 100.
export const LOOP_DEFAULT_MAX = LIMITS.defaultRepeatItems;
export const FOR_DEFAULT_LIMIT = LIMITS.maxItemsPerLoop;

// The tag a line holds alone, or null.
function loneTag(block: Block): string | null {
  if (block.type !== "text") return null;
  if (block.content?.some((r) => r.marks && Object.keys(r.marks).length)) return null;
  const t = block.text.trim();
  if (!t.startsWith("{%") || !t.endsWith("%}")) return null;
  // One tag: no other tag or {{ }} inside it.
  if (t.indexOf("%}") !== t.length - 2 || t.lastIndexOf("{%") !== 0 || t.includes("{{")) {
    return null;
  }
  return t;
}

// Where the tags of `text` sit that a tag on another line opens or closes. A
// tag whose partner is here too stays, with what it holds: `{% if a %}A{%
// endif %}`, {% raw %} and {% comment %} bodies. Empty when a tag is broken.
function tagsWithoutPartner(text: string): [start: number, end: number][] {
  const alone: [number, number][] = [];
  const open: { name: string; spans: [number, number][] }[] = [];
  const next = /\{[{%]/g;
  for (let m = next.exec(text); m; m = next.exec(text)) {
    const inside = m.index + 2;
    const isTag = m[0] === "{%";
    const close = findClose(text, inside, isTag ? "%}" : "}}");
    if (close < 0) return [];
    next.lastIndex = close + 2;
    if (!isTag) continue;
    const span: [number, number] = [m.index, close + 2];
    const name = /^-?\s*([a-z]+)/.exec(text.slice(inside, close))?.[1] ?? "";
    const bodyEnd = blockBodyEnd(name, text, close + 2);
    if (bodyEnd === -1) return [];
    if (bodyEnd !== undefined) next.lastIndex = bodyEnd;
    else if (/^(for|if|unless|case)$/.test(name)) open.push({ name, spans: [span] });
    else if (/^(elsif|else|when)$/.test(name)) (open.at(-1)?.spans ?? alone).push(span);
    else if (/^end(for|if|unless|case)$/.test(name)) {
      const own = open.pop();
      if (own && own.name !== name.slice(3)) return [];
      if (!own) alone.push(span);
    }
  }
  return [...alone, ...open.flatMap((o) => o.spans)].sort((a, b) => a[0] - b[0]);
}

// HTML turned into lines joins tags with what stands next to them:
// `{% endfor %} {% if note %}`, `{% for item in items %}{{ item.name }}`. Each
// tag whose partner is on another line gets a line of its own, as
// lineLogicBlocks reads them. Any other line is returned as it is.
function splitTagLine(block: Block): Block[] {
  if (block.type !== "text") return [block];
  const { text } = block;
  const runs = block.content?.length ? block.content : [{ text }];
  if (runs.map((r) => r.text).join("") !== text) return [block];
  const tags = tagsWithoutPartner(text);
  const pieces: { from: number; to: number; tag: boolean }[] = [];
  const words = (from: number, to: number) => {
    const s = text.slice(from, to);
    const start = from + s.length - s.trimStart().length;
    if (s.trim()) pieces.push({ from: start, to: start + s.trim().length, tag: false });
  };
  let at = 0;
  for (const [from, to] of tags) {
    words(at, from);
    pieces.push({ from, to, tag: true });
    at = to;
  }
  words(at, text.length);
  if (!tags.length) return [block];
  // The pieces and the runs are both in order: one pass over the runs.
  let i = 0;
  let runStart = 0;
  return pieces.map(({ from, to, tag }) => {
    const content: InlineRun[] = [];
    for (; i < runs.length; i++) {
      const run = runs[i]!;
      const part = run.text.slice(Math.max(0, from - runStart), to - runStart);
      if (part) content.push({ ...run, text: part });
      if (runStart + run.text.length > to) break;
      runStart += run.text.length;
    }
    const written = text.slice(from, to);
    return {
      ...block,
      id: newBlockId(),
      text: written,
      content: tag ? [{ text: written }] : content,
    };
  });
}

/**
 * The lines an email in another editor turned into, with its loops and
 * conditions as blocks: lineLogicBlocks, once tags that share a line have
 * their own, in a Loop's or a Condition's children too. Unchanged when a tag
 * has no block form.
 */
export function convertedLogicBlocks(blocks: Block[]): Block[] {
  const kept = blocks.map((b) => (isLogicBlock(b) ? mapLogicChildren(b, convertedLogicBlocks) : b));
  const lines = kept.flatMap(splitTagLine);
  const built = lineLogicBlocks(lines);
  return built === lines ? kept : built;
}

type LineFrame =
  | { kind: "for"; parent: Block[]; children: Block[]; each: string; as: string; max?: number }
  | {
      kind: "if" | "unless";
      parent: Block[];
      branches: { if?: string; children: Block[] }[];
    };

// The lines with each tag-line pair turned into a Loop or a Condition block;
// the same array when a tag can't be (see above).
export function lineLogicBlocks(blocks: Block[]): Block[] {
  const top: Block[] = [];
  let out = top;
  const stack: LineFrame[] = [];
  for (const block of blocks) {
    const tag = loneTag(block);
    if (tag === null) {
      out.push(block);
      continue;
    }
    const frame = stack[stack.length - 1];
    const open = readTagLine(tag, OPEN_KEYWORDS);
    if (open) {
      // Deeper than the language reads: as written, and the save says so.
      if (stack.length >= LIMITS.maxNesting) return blocks;
      const head = open.head.trim();
      if (open.keyword === "for") {
        const m = readForHead(head);
        // reversed, offset: and ranges (1..5) have no Loop setting: as written.
        if (!m || /\s(reversed|offset:)|\.\./.test(m[1])) return blocks;
        const limit = m[2] === undefined ? FOR_DEFAULT_LIMIT : Number(m[2]);
        if (limit < 1 || limit > FOR_DEFAULT_LIMIT) return blocks;
        const next: LineFrame = {
          kind: "for",
          parent: out,
          children: [],
          each: m[1].trim(),
          as: m[0],
          max: limit,
        };
        stack.push(next);
        out = next.children;
      } else {
        const cond = open.keyword === "unless" ? `not (${head})` : head;
        const next: LineFrame = {
          kind: open.keyword,
          parent: out,
          branches: [{ if: cond, children: [] }],
        };
        stack.push(next);
        out = next.branches[0]!.children;
      }
      continue;
    }
    const elsif = readTagLine(tag, ["elsif"]);
    if (elsif) {
      if (!frame || frame.kind !== "if") return blocks;
      const last = frame.branches[frame.branches.length - 1]!;
      if (last.if === undefined) return blocks;
      const branch = { if: elsif.head.trim(), children: [] as Block[] };
      frame.branches.push(branch);
      out = branch.children;
      continue;
    }
    if (TAG_ELSE_RE.test(tag)) {
      // A loop's {% else %} (shown when the list is empty) has no block form.
      if (!frame || frame.kind === "for") return blocks;
      const last = frame.branches[frame.branches.length - 1]!;
      if (last.if === undefined) return blocks;
      const branch = { children: [] as Block[] };
      frame.branches.push(branch);
      out = branch.children;
      continue;
    }
    const close = TAG_CLOSE_RE.exec(tag);
    if (close) {
      if (!frame || frame.kind !== close[1]) return blocks;
      stack.pop();
      out = frame.parent;
      const built =
        frame.kind === "for"
          ? LoopBlockSchema.safeParse({
              type: "loop",
              id: newBlockId(),
              each: frame.each,
              as: frame.as,
              max: frame.max,
              children: frame.children,
            })
          : ConditionBlockSchema.safeParse({
              type: "condition",
              id: newBlockId(),
              branches: frame.branches,
            });
      // One its block can't hold (a list or condition over 1,000 characters,
      // an item name over 40, more than 10 branches) is left as written too.
      // It threw, and a save answered 500.
      if (!built.success) return blocks;
      out.push(built.data);
      continue;
    }
    if (TAG_OTHER_RE.test(tag)) return blocks;
    out.push(block);
  }
  return stack.length ? blocks : top;
}
