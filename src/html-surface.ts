import { opaqueHex } from "./color";
import { darkModeEnabled } from "./dark-mode";
import { isLogicBlock, logicChildren } from "./logic-blocks";
import type { Block, EmailDocument } from "./schema";

// WHAT AN HTML BLOCK SITS ON. Pasted HTML keeps the text color its sender set
// on <body> (sanitize.ts), but the page color it was picked for goes to the
// theme, which only a whole pasted email fills in. Beside other blocks, or on a
// card somebody recolored, light text was left on a white card (2026-12-23). So
// that color is used only where it reads. The canvas and the send ask here, so
// they can't disagree.

type Painted = {
  backgroundColor?: string | null;
  backgroundImage?: { src?: string } | null;
  customCss?: string | null;
  className?: string;
};

/** The solid color `block` gives its content, or null when it can't be told. */
function surfaceOf(block: Painted, under: string | null): string | null {
  if (block.backgroundImage?.src) return null;
  if (/background/i.test(block.customCss ?? "") || /(?:^|[\s:])bg-/.test(block.className ?? ""))
    return null;
  return block.backgroundColor ? opaqueHex(block.backgroundColor) : under;
}

/**
 * The color under each Html block that has a solid one, by block id. None for
 * the rest: a picture, a see-through color, or the card of an email with dark
 * mode, which changes color.
 */
export function htmlBlockSurfaces(
  doc: Pick<EmailDocument, "blocks" | "theme">,
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const walk = (blocks: readonly unknown[], under: string | null): void => {
    for (const raw of blocks) {
      const block = raw as Block;
      if (isLogicBlock(block)) {
        walk(logicChildren(block), under);
        continue;
      }
      const surface = surfaceOf(block as Painted, under);
      if (block.type === "html" && surface) found.set(block.id, surface);
      else if (block.type === "section") walk(block.children, surface);
      else if (block.type === "row")
        for (const col of block.columns) walk(col.children, surfaceOf(col as Painted, surface));
    }
  };
  walk(doc.blocks, darkModeEnabled(doc.theme) ? null : opaqueHex(doc.theme.bodyColor));
  return found;
}
