// Condition and Loop blocks (template language v2, schema.ts "Logic blocks").
//
// Neither has a look of its own: every renderer shows a logic block's
// children in the parent's flow, as if they were written there. A Condition
// shows the first branch whose `if` holds; a Loop shows its children once per
// item, with the item in scope. Without template logic (a v1 document, or one
// shown "as written") every branch and every child shows once, so a link or
// an image inside a condition is still seen by the screens that read it.

import type { Block, ColumnChild, ConditionBlock, LogicBlock, SectionChild } from "./schema";
import type { LogicMark } from "./annotate";
import type { Fill, OutputPart } from "./util";

/** How a renderer measures one child's render, for Fill.output. */
export type OutputMeter<T> = { part: OutputPart; size: (rendered: T) => number };

/** HTML renderers (render.ts, render-simple.ts): a child's markup. */
export const HTML_METER: OutputMeter<string> = { part: "html", size: (s) => s.length };

/** The text part (text.ts): a child's lines. */
export const TEXT_METER: OutputMeter<string[]> = {
  part: "text",
  size: (parts) => parts.reduce((n, p) => n + p.length + 1, 0),
};

export function isLogicBlock(block: { type: string }): block is LogicBlock {
  return block.type === "condition" || block.type === "loop";
}

/** Every child of a logic block: each branch's, in order. */
export function logicChildren(block: LogicBlock): Block[] {
  return block.type === "loop" ? block.children : block.branches.flatMap((b) => b.children);
}

/**
 * A logic block's renders, in order, in its parent's flow. `renderChild`
 * renders one child the way the parent renders its own children (it is
 * called again for a nested logic block's children).
 */
export function expandLogic<T>(
  block: LogicBlock,
  fill: Fill,
  renderChild: (child: Block) => T,
  meter?: OutputMeter<T>,
): T[] {
  // Each child's render is counted as it is made (Fill.output), less what a
  // logic block inside it already counted, so every character counts once.
  const output = meter && fill.output;
  const one = output
    ? (child: Block): T => {
        const before = output.total(meter.part);
        const rendered = renderChild(child);
        const nested = output.total(meter.part) - before;
        output.add(meter.part, Math.max(0, meter.size(rendered) - nested));
        return rendered;
      }
    : renderChild;
  const many = (children: Block[]) => children.map(one);
  // An in-app preview (annotate.ts): the HTML renders go inside one frame
  // that says which branch showed, or how many items repeated: its marks
  // open on the first render and close on the last, so the caller joins them
  // as it always does. Only HTML: the text part and every send render
  // without it (Fill.markLogic).
  const markLogic = meter?.part === "html" ? fill.markLogic : undefined;
  const frame = markLogic
    ? (mark: LogicMark, renders: T[]): T[] => {
        const { open, close } = markLogic(mark);
        const html = renders as unknown as string[];
        if (html.length === 0) return [`${open}${close}`] as unknown as T[];
        const out = html.slice();
        out[0] = `${open}${out[0]}`;
        out[out.length - 1] = `${out[out.length - 1]}${close}`;
        return out as unknown as T[];
      }
    : undefined;
  if (block.type === "loop") {
    if (!fill.loop) return many(block.children);
    const items = fill.loop({ each: block.each, as: block.as ?? "item", max: block.max }, () =>
      many(block.children),
    );
    const renders = items.flat();
    return frame
      ? frame(
          { kind: "loop", as: block.as ?? "item", each: block.each, count: items.length },
          renders,
        )
      : renders;
  }
  if (!fill.pick) return block.branches.flatMap((b) => many(b.children));
  const conditions = block.branches.map((b) => b.if);
  const picked = fill.pick(conditions);
  const renders = picked < 0 ? [] : many(block.branches[picked]!.children);
  return frame ? frame({ kind: "condition", branch: picked, conditions }, renders) : renders;
}

/** A list of children with every logic block replaced by its renders (see expandLogic). */
export function renderChildren<C extends Block | SectionChild | ColumnChild, T>(
  children: readonly C[],
  fill: Fill,
  renderOne: (child: Exclude<C, LogicBlock>) => T,
): T[] {
  const renderChild = (child: Block): T[] =>
    isLogicBlock(child)
      ? expandLogic(child, fill, renderChild).flat()
      : [renderOne(child as Exclude<C, LogicBlock>)];
  return children.flatMap((c) => renderChild(c as Block));
}

/**
 * Every block in a tree, depth first, logic blocks and their children
 * included (each branch in order), rows' columns' children too. For scans
 * that read every block whatever the data (variables, links, images, lint).
 */
export function forEachBlockDeep(
  blocks: readonly (Block | SectionChild | ColumnChild)[],
  visit: (block: Block) => void,
): void {
  for (const raw of blocks) {
    const block = raw as Block;
    visit(block);
    if (block.type === "section") forEachBlockDeep(block.children, visit);
    else if (block.type === "row")
      for (const col of block.columns) forEachBlockDeep(col.children, visit);
    else if (isLogicBlock(block)) forEachBlockDeep(logicChildren(block), visit);
  }
}

/**
 * A list of children with each logic block replaced by its children (every
 * branch's), recursively: the blocks the reader sees "as written".
 */
export function flattenLogic<C extends Block | SectionChild | ColumnChild>(
  children: readonly C[],
): Exclude<C, LogicBlock>[] {
  const out: Exclude<C, LogicBlock>[] = [];
  for (const c of children) {
    if (isLogicBlock(c)) out.push(...(flattenLogic(logicChildren(c)) as Exclude<C, LogicBlock>[]));
    else out.push(c as Exclude<C, LogicBlock>);
  }
  return out;
}

/** The same logic block with each list of children replaced by `map(children)`. */
export function mapLogicChildren<B extends LogicBlock>(
  block: B,
  map: (children: Block[]) => Block[],
): B {
  if (block.type === "loop") return { ...block, children: map(block.children) };
  return {
    ...block,
    branches: (block as ConditionBlock).branches.map((b) => ({ ...b, children: map(b.children) })),
  } as B;
}
