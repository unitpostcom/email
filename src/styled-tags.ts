// An `{% if %}` around styled words in one text block:
//
//   {{ launch.name }}{% if launch.offer %} <strong>{{ launch.offer }}</strong>{% endif %}
//
// A text block is a list of runs, one per style, and every reader (the HTML,
// the text part, the check, the unsubscribe-link rule) fills one run at a
// time. A tag that opens in one run and closes in another would be "never
// closed" in the first. Each run is rewritten here to carry the tags it sits
// in, so it reads the same alone as it does in the line:
//
//   "{{ launch.name }}{% if launch.offer %} {% endif %}"
//   "{% if launch.offer %}{{ launch.offer }}{% endif %}"      (bold)
//   "{% if launch.offer %}{% endif %}"
//
// Only a line that couldn't be read before is rewritten: one whose every run
// closes what it opens comes back as the same array. A `{% for %}` across
// styles is left as it is (its items would come out grouped by style), and
// the check still refuses it.

import type { InlineRun } from "./schema";
import { blockBodyEnd, findClose } from "./template-language/lexer";

/** The tags around a whole run, set on a rewritten run only (never stored). */
export type RunGate = { open: string; close: string };
export type GatedRun = InlineRun & { gate?: RunGate };

const CLOSER: Record<string, string> = {
  if: "{% endif %}",
  unless: "{% endunless %}",
  case: "{% endcase %}",
  for: "{% endfor %}",
};
const CLAUSES: Record<string, readonly string[]> = {
  if: ["elsif", "else"],
  unless: ["elsif", "else"],
  case: ["when", "else"],
  for: ["else"],
};

type Open = { name: string; tags: string[] };
type RunTags = {
  /** Any tag that closes or continues a block opened before this run. */
  reachesBack: boolean;
  /** The blocks open where the run ends. */
  after: Open[];
};

/** The run's tags, read after `before`; null when the line can't be rewritten. */
function readRun(text: string, before: readonly Open[]): RunTags | null {
  const open = before.map((o) => ({ name: o.name, tags: [...o.tags] }));
  // Blocks opened before this run and still open, counted from the outside.
  let inherited = open.length;
  let reachesBack = false;
  let pos = 0;
  for (;;) {
    const out = text.indexOf("{{", pos);
    const tag = text.indexOf("{%", pos);
    if (out === -1 && tag === -1) return { reachesBack, after: open };
    const isOutput = tag === -1 || (out !== -1 && out < tag);
    const start = isOutput ? out : tag;
    const close = findClose(text, start + 2, isOutput ? "}}" : "%}");
    // A tag cut in two by a style: nothing to carry over.
    if (close === -1) return null;
    pos = close + 2;
    if (isOutput) continue;
    const inner = text
      .slice(start + 2, close)
      .replace(/^-/, "")
      .replace(/-$/, "")
      .trim();
    const name = /^[A-Za-z_]+/.exec(inner)?.[0] ?? "";
    const bodyEnd = blockBodyEnd(name, text, pos);
    if (bodyEnd === -1) return null;
    if (bodyEnd !== undefined) {
      pos = bodyEnd;
      continue;
    }
    if (Object.hasOwn(CLOSER, name)) {
      open.push({ name, tags: [`{% ${inner} %}`] });
      continue;
    }
    const last = open.at(-1);
    if (name.startsWith("end")) {
      if (!last || name !== `end${last.name}`) return null;
      open.pop();
      if (open.length < inherited) {
        inherited = open.length;
        reachesBack = true;
      }
    } else if (last && CLAUSES[last.name]!.includes(name)) {
      last.tags.push(`{% ${inner} %}`);
      if (open.length <= inherited) reachesBack = true;
    }
  }
}

const opening = (blocks: readonly Open[]) => blocks.flatMap((b) => b.tags).join("");
const closing = (blocks: readonly Open[]) =>
  [...blocks]
    .reverse()
    .map((b) => CLOSER[b.name]!)
    .join("");

/** The runs of one line, each readable on its own; the same array when they already are. */
export function selfContainedRuns(runs: InlineRun[]): GatedRun[] {
  if (runs.length < 2 || !runs.some((r) => r.text.includes("{%"))) return runs;
  let before: Open[] = [];
  let changed = false;
  const out: GatedRun[] = [];
  for (const run of runs) {
    const tags = readRun(run.text, before);
    // A `{% for %}` left open at the end of a run can't be split by style.
    if (!tags || tags.after.some((b) => b.name === "for")) return runs;
    if (before.length === 0 && tags.after.length === 0) out.push(run);
    else {
      changed = true;
      const open = opening(before);
      const next: GatedRun = { ...run, text: open + run.text + closing(tags.after) };
      if (before.length > 0 && !tags.reachesBack && tags.after.length === before.length)
        next.gate = { open, close: closing(tags.after) };
      out.push(next);
    }
    before = tags.after;
  }
  // Still open at the end of the line: the check says so about the line as written.
  return changed && before.length === 0 ? out : runs;
}

/** Every text line's runs readable on their own; the same value when nothing changes. */
export function withSelfContainedRuns<T>(value: T): T {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((x) => {
      const y = withSelfContainedRuns(x);
      if (y !== x) changed = true;
      return y;
    });
    return changed ? (next as T) : value;
  }
  if (!value || typeof value !== "object") return value;
  let copy: Record<string, unknown> | undefined;
  for (const [k, x] of Object.entries(value)) {
    if (!x || typeof x !== "object") continue;
    const y =
      k === "content" && Array.isArray(x)
        ? selfContainedRuns(x as InlineRun[])
        : withSelfContainedRuns(x);
    if (y !== x) (copy ??= { ...(value as Record<string, unknown>) })[k] = y;
  }
  return (copy as T | undefined) ?? value;
}
