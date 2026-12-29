// What the editor's canvas shows of a v2 template's logic for some data: which
// branch of each Condition shows and how many times each Loop repeats. The
// canvas keeps every block editable and uses this to dim (or hide) a branch
// the data doesn't take, and to say how many items a Loop shows.
//
// One RenderSession, as a send: a Condition inside a Loop is read with the
// Loop's first item in scope (the item the canvas shows). A Condition or Loop
// whose expression can't be read is "error" (the Data panel names the
// problem); the blocks around it are still read.

import { isLogicBlock } from "./logic-blocks";
import type { Block, EmailDocument } from "./schema";
import { RenderSession, SkipSignal, TemplateError, compileExpression } from "./template-language";

export type LogicPreview = {
  /** Per Condition id: the index of the branch that shows, -1 for none. */
  conditions: Record<string, number | "error">;
  /** Per Loop id: how many items it shows (after its max). */
  loops: Record<string, number | "error">;
};

export function previewLogic(
  doc: Pick<EmailDocument, "language" | "blocks">,
  data: unknown,
  options: { now?: Date } = {},
): LogicPreview {
  return readLogic(doc, data, options).preview;
}

/**
 * The Loop blocks with no `max` that leave items of their list out, by the
 * template's own sample data, one sentence each: a receipt with 22 lines shows
 * 20 of them.
 */
export function loopCutNotes(
  doc: Pick<EmailDocument, "language" | "blocks" | "sampleData">,
): string[] {
  if (!doc.sampleData) return [];
  return readLogic(doc, doc.sampleData).cuts.map((note) => `In the sample data, ${note}`);
}

function readLogic(
  doc: Pick<EmailDocument, "language" | "blocks">,
  data: unknown,
  options: { now?: Date } = {},
): { preview: LogicPreview; cuts: readonly string[] } {
  const out: LogicPreview = { conditions: {}, loops: {} };
  if (doc.language !== "v2") return { preview: out, cuts: [] };
  let session: RenderSession;
  try {
    session = new RenderSession(data ?? {}, { now: options.now });
  } catch {
    return { preview: out, cuts: [] };
  }
  const isProblem = (err: unknown) => err instanceof TemplateError || err instanceof SkipSignal;

  const walk = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      if (block.type === "section") walk(block.children as Block[]);
      else if (block.type === "row") for (const col of block.columns) walk(col.children as Block[]);
      else if (isLogicBlock(block)) {
        if (block.type === "loop") {
          let count = 0;
          try {
            session.repeat(compileExpression(block.each), block.as || "item", block.max, () => {
              count++;
              // The canvas shows the first item: its conditions are read with it.
              if (count === 1) walk(block.children);
            });
            out.loops[block.id] = count;
          } catch (err) {
            if (!isProblem(err)) throw err;
            out.loops[block.id] = "error";
          }
          // An empty list still has blocks the canvas shows: read them without an item.
          if (count === 0) walkQuietly(block.children);
        } else {
          let picked: number | "error";
          try {
            picked = block.branches.findIndex(
              (b) => b.if === undefined || session.test(compileExpression(b.if)),
            );
          } catch (err) {
            if (!isProblem(err)) throw err;
            picked = "error";
          }
          out.conditions[block.id] = picked;
          block.branches.forEach((b) => walkQuietly(b.children));
        }
      }
    }
  };
  // Nested logic in a branch or an empty loop: read, never fatal.
  const walkQuietly = (blocks: readonly Block[]) => {
    try {
      walk(blocks);
    } catch (err) {
      if (!isProblem(err)) throw err;
    }
  };
  walkQuietly(doc.blocks);
  return { preview: out, cuts: session.loopCuts };
}
