// What an edit took out of an email.
//
// An author (Ask Unit, an API caller) re-sends the WHOLE body on every design
// save. Editing one line, it sometimes re-writes the rest from memory and
// drops what it wasn't looking at: the icons of a feature row vanished when
// the user asked for an unrelated change (owner report 2026-10-26). The save
// route compares the stored design with the new one and reports what's gone,
// so the author can put it back before telling the user it's done.
//
// Counted, not diffed: images by their src (an icon, a logo, a photo is the
// thing a reader misses), buttons, links and top-level bands by number.
// Rewording, restyling and reordering are edits, not removals, and aren't
// reported. HTML counts like components do: a Code email is one HTML block, and
// counting blocks alone called a full rewrite of one "nothing removed"
// (2026-12-22).
// Pure; no I/O.

import type { Block, EmailDocument } from "./schema";
import { stripDelimited } from "./linear-scans";
import { flattenLogic } from "./logic-blocks";

type Tally = { images: string[]; buttons: number; links: number; bands: number };

// Tags of pasted HTML. Comments go first (Outlook's copies of the same image
// would count twice). A tag's length is capped, so an unclosed one can't make
// the scan quadratic.
const IMG_TAG = /<img\b[^>]{0,8000}>/gi;
const SRC_ATTR = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const LINK_TAG = /<a\b[^>]{0,8000}\bhref\s*=/gi;

function tally(doc: EmailDocument): Tally {
  const out: Tally = { images: [], buttons: 0, links: 0, bands: 0 };
  const walk = (blocks: readonly unknown[]) => {
    for (const raw of blocks) {
      const b = raw as Block & {
        children?: unknown[];
        columns?: unknown[];
        branches?: { children?: unknown[] }[];
      };
      if (b.type === "image" && typeof b.src === "string" && b.src.trim())
        out.images.push(b.src.trim());
      else if (b.type === "button") out.buttons += 1;
      else if (b.type === "link") out.links += 1;
      else if (b.type === "html") {
        const html = stripDelimited(b.html, "<!--", "-->");
        for (const [tag] of html.matchAll(IMG_TAG)) {
          const m = SRC_ATTR.exec(tag);
          const src = (m?.[1] ?? m?.[2] ?? "").trim();
          if (src) out.images.push(src);
        }
        out.links += html.match(LINK_TAG)?.length ?? 0;
      }
      if (b.children) walk(b.children);
      if (b.columns) walk(b.columns);
      if (b.branches) for (const branch of b.branches) walk(branch.children ?? []);
    }
  };
  walk(doc.blocks);
  // A section inside a top-level Condition or Loop is still a band of the page.
  out.bands = flattenLogic(doc.blocks).filter(
    (b) => b.type === "section" || b.type === "row",
  ).length;
  return out;
}

/** The last path segment of an image URL ("…/icons/rocket-soft.png" → "rocket-soft.png"). */
function shortSrc(src: string): string {
  const path = src.split(/[?#]/)[0]!;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name || src;
}

/**
 * Plain lines naming what `next` lost from `prev`: images (each src, as often
 * as it went missing), buttons, links and top-level sections. [] when nothing was
 * removed, or when `prev` was empty (a first design removes nothing).
 */
export function designRemovals(
  prev: EmailDocument | null | undefined,
  next: EmailDocument,
): string[] {
  if (!prev || prev.blocks.length === 0) return [];
  const before = tally(prev);
  const after = tally(next);
  const lines: string[] = [];

  const left = new Map<string, number>();
  for (const src of after.images) left.set(src, (left.get(src) ?? 0) + 1);
  const gone: string[] = [];
  for (const src of before.images) {
    const n = left.get(src) ?? 0;
    if (n > 0) left.set(src, n - 1);
    else gone.push(src);
  }
  if (gone.length) {
    const names = [...new Set(gone.map(shortSrc))];
    lines.push(
      `${gone.length} image${gone.length === 1 ? "" : "s"} (${names.slice(0, 6).join(", ")}${names.length > 6 ? ", …" : ""})`,
    );
  }
  // A button is a link in HTML and the other way round: moving one between a
  // component and HTML loses neither.
  const clicks = (t: Tally) => t.buttons + t.links;
  if (after.buttons < before.buttons && clicks(after) < clicks(before)) {
    lines.push(
      `${before.buttons - after.buttons} of ${before.buttons} button${before.buttons === 1 ? "" : "s"}`,
    );
  }
  const lostLinks = clicks(before) - clicks(after) - Math.max(0, before.buttons - after.buttons);
  if (lostLinks > 0) {
    lines.push(`${lostLinks} of ${before.links} link${before.links === 1 ? "" : "s"}`);
  }
  if (after.bands < before.bands) {
    lines.push(
      `${before.bands - after.bands} of ${before.bands} section${before.bands === 1 ? "" : "s"}`,
    );
  }
  return lines;
}
