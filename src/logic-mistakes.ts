// The mistakes a template's logic holds that a save accepts: it parses, and
// then hides a part from everyone, shows it to everyone or prints code
// (template-language/mistakes.ts). Said to whoever writes the template, never
// a refusal: the template is saved as sent.

import { checkDocumentLogic } from "./document-logic";
import type { EmailDocument } from "./schema";
import { usesTemplateLogic } from "./fill";
import { stripElements, stripTags } from "./linear-scans";
import { printedTagNote, printedTags } from "./printed-tags";
import { findLogicMistakes, type FoundMistake } from "./template-language/mistakes";
import { BUILT_IN_VARIABLES } from "./variables/registry";

export function documentLogicMistakes(
  doc: EmailDocument,
  options: { subject?: string | null } = {},
): FoundMistake[] {
  if (!usesTemplateLogic(doc)) return [];
  const names = new Set<string>([
    ...BUILT_IN_VARIABLES.map((v) => v.name),
    ...doc.variables.map((v) => v.name),
    ...Object.keys(doc.sampleData ?? {}),
  ]);
  const known = { names, lists: listsIn(doc.sampleData ?? {}) };
  const { nodes } = checkDocumentLogic(doc, { subject: options.subject ?? undefined });
  const found = [
    ...findLogicMistakes(nodes ?? [], known),
    ...inBlocks(doc.blocks),
    ...printedTags(doc, options).map((t) => ({
      key: t.dateCodes ? "date-codes" : t.oneBrace ? "jsx" : "foreign-tags",
      message: printedTagNote(t),
    })),
  ];
  return [...new Map(found.map((m) => [m.message, m])).values()];
}

/** The paths of the lists in the sample data (`items`, `order.items`). */
function listsIn(data: Record<string, unknown>, at = "", depth = 0): Set<string> {
  const out = new Set<string>();
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) out.add(at + key);
    else if (value && typeof value === "object" && depth < 4)
      for (const path of listsIn(value as Record<string, unknown>, `${at}${key}.`, depth + 1))
        out.add(path);
  }
  return out;
}

// `{vip && ` or `{items.map((item) => (`: what's left as text when a block is
// wrapped in JSX. Both end the text, so only its last characters are read:
// long runs of spaces can't make them slow.
const JSX_TAIL = 160;
const JSX_CONDITION = /\{\s*(!?[\w.]+(?:\s*[!=]==?\s*[^{}&|?]+)?)\s*(?:&&|\?)\s*\(?\s*$/;
const JSX_LOOP = /\{\s*([\w.]+)\.map\(\s*\(?[\w\s,]*\)?\s*=>\s*[({]?\s*$/;

function inBlocks(blocks: unknown): FoundMistake[] {
  const out: FoundMistake[] = [];
  const text = (source: string) => {
    const plain = stripTags(stripElements(source, ["style", "script"]));
    const tail = plain.trimEnd().slice(-JSX_TAIL);
    const loop = JSX_LOOP.exec(tail);
    if (loop)
      out.push({
        key: "jsx",
        message: `\`${loop[0].trim()}\` prints as text: JSX doesn't run here. Write <Loop each="${loop[1]}" as="item">…</Loop>.`,
      });
    const cond = loop ? null : JSX_CONDITION.exec(tail);
    if (cond)
      out.push({
        key: "jsx",
        message: `\`${cond[0].trim()}\` prints as text: JSX doesn't run here. Write <Condition if="…">…</Condition>.`,
      });
  };
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    const block = value as Record<string, unknown>;
    // A code sample shows code on purpose.
    if (block.type === "code") return;
    if (block.type === "condition" && Array.isArray(block.branches)) {
      const branches = block.branches as { if?: string }[];
      if (branches.length > 0 && branches.every((b) => b.if === undefined))
        out.push({
          key: "tags",
          message:
            "A <Condition> has no `if`, so everyone sees what is in it. Write <Condition if=\"plan == 'pro'\">.",
        });
    }
    for (const [key, v] of Object.entries(block)) {
      if (typeof v !== "string") visit(v);
      else if (key === "text" || key === "html" || key === "markdown") text(v);
    }
  };
  visit(blocks);
  return out;
}
