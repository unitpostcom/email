// Every tag, Condition and Loop in a document, checked without data, each
// problem tied to its block; and the data the document needs, as a schema and
// an example (DYNAMIC_TEMPLATES.md §5). The editor, the API on save, the MCP
// tools and Unit read this one result. No renderer imports here, so the
// renderer's own scans (collectVariables) can use it.

import { usesTemplateLogic } from "./fill";
import { normalizeDocumentHrefs } from "./unsubscribe-link";
import { isLogicBlock, logicChildren } from "./logic-blocks";
import type {
  Block,
  ColumnChild,
  EmailDocument,
  LeafBlock,
  LogicBlock,
  SectionChild,
} from "./schema";
import {
  decodeTagEntities,
  compileExpression,
  compileTemplate,
  hasTemplateSyntax,
  inferDataSchema,
  LIMITS,
  TemplateError,
  rangeErrorAsTemplateError,
  collectComparisons,
  type Comparison,
  type DataSchema,
  type Expr,
  type TemplateErrorJSON,
  type TemplateNode,
} from "./template-language";
import type { GatedRun } from "./styled-tags";

export type DocumentProblem = {
  // The block the problem is in; absent for the subject and preview text.
  blockId?: string;
  // Which of its settings: "text", "href", "src", "alt", "html", "markdown",
  // "code", "items[2]", "each" (a Loop's list), "branches[0].if" (a
  // Condition's), "subject", "previewText"…
  field: string;
  error: TemplateErrorJSON;
};

export type DocumentLogicCheck = {
  ok: boolean;
  problems: DocumentProblem[];
  // The data the document reads, inferred from every tag, Condition and Loop.
  schema: DataSchema;
  // Every `contact.custom_fields…` path it reads, one entry per read (the
  // problems name only the first in each field). A save compares these with
  // the stored version's: a read already there stays a warning, a new one is
  // refused (templateLogicProblems; review R1, 2026-12-21).
  customFieldsReads?: string[];
  // Everything that parsed, a Condition or a Loop as the tags it stands for
  // (documentLogicMistakes reads it).
  nodes?: TemplateNode[];
  // Every value a condition compares a path with, for the check against the
  // contact fields' types (fieldTypeProblems), with the block it is in.
  comparisons?: Comparison[];
};

const LOC = { line: 1, column: 1 };

/**
 * A custom field is read as `{{ contact.<key> }}` or `{{ <key> }}`: there is
 * no `contact.custom_fields`, the shape `contacts_get` returns them in, so a
 * template that reads one never gets a value (F-033). Each such path in the
 * compiled tags or expression, with where it starts; refused at save (every
 * save path reads this check) with the form that works.
 */
type CustomFieldsHit = { key?: string; path: string; loc?: { line: number; column: number } };

/** Every `contact.custom_fields…` path in compiled tags or an expression, in order. */
function customFieldsPathHits(found: unknown): CustomFieldsHit[] {
  const hits: CustomFieldsHit[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > 200 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    // `{% for contact in team %}`: inside, `contact` is the loop's item, not
    // the recipient. Its list, limit, offset and `{% else %}` are outside.
    if (o.type === "for" && o.item === "contact") {
      for (const x of [o.collection, o.limit, o.offset, o.otherwise]) walk(x, depth + 1);
      return;
    }
    if (o.kind === "path" && Array.isArray(o.segments)) {
      const segs = o.segments as { key?: unknown }[];
      if (segs[0]?.key === "contact" && segs[1]?.key === "custom_fields") {
        const key = typeof segs[2]?.key === "string" ? segs[2].key : undefined;
        hits.push({
          key,
          path: key ? `contact.custom_fields.${key}` : "contact.custom_fields",
          loc: o.loc as { line: number; column: number } | undefined,
        });
        return;
      }
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(found, 0);
  return hits;
}

export function customFieldsPathError(found: unknown): TemplateErrorJSON | null {
  const hit = customFieldsPathHits(found)[0];
  return hit ? customFieldsHitError(hit) : null;
}

function customFieldsHitError({ key, path, loc }: CustomFieldsHit): TemplateErrorJSON {
  return {
    code: "syntax_error",
    message: key
      ? `Custom fields are read as {{ contact.${key} }}, not {{ contact.custom_fields.${key} }}.`
      : "Custom fields are read one at a time as {{ contact.<key> }}; there is no contact.custom_fields.",
    path,
    ...(loc ? { line: loc.line, column: loc.column } : {}),
  };
}

type CheckOptions = { subject?: string; extra?: { field: string; source: string }[] };

// What a source that doesn't parse answers. A tag that opens in one block and
// closes in another: say how a block spans more than itself, rather than only
// "never closed".
function parseError(err: unknown, blockId?: string): TemplateErrorJSON {
  if (!(err instanceof TemplateError)) throw err;
  const error = err.toJSON();
  if (blockId && /is never closed with \{% end|has no \{% \w+ %\} to close/.test(error.message)) {
    error.message +=
      " Each block (in a Simple email, each line) is read on its own: close the tag in the same block, or put the blocks in a Condition or a Loop block.";
  }
  return error;
}

/**
 * Why a save refuses a Loop with this name. One saved before still sends, with
 * our footer under it, so a check of what is sent doesn't stop at it.
 */
export const LOOP_NAMED_UNSUBSCRIBE_URL =
  "unsubscribe_url is the unsubscribe link. Name the item something else, like item.";

/** The first tag that starts in one styled piece of a text and ends in another, or null. */
function cutTag(pieces: readonly string[]): string | null {
  const ends = new Set<number>();
  let length = 0;
  for (const piece of pieces) ends.add((length += piece.length));
  for (const m of pieces.join("").matchAll(/\{\{[^{}]{0,200}\}\}|\{%[^{}]{0,200}%\}/g))
    for (let i = m.index + 1; i < m.index + m[0].length; i++) if (ends.has(i)) return m[0];
  return null;
}

// A document too deep for the call stack (blocks or tags nested thousands of
// levels; the parser's own caps stop tags at 100) is one problem the API
// returns as a 422, not a crash.
export function checkDocumentLogic(
  doc: EmailDocument,
  options: CheckOptions = {},
): DocumentLogicCheck {
  try {
    // A link typed as `{{{unsubscribe_url}}}`, percent-encoded or escaped is
    // read as the plain `{{…}}` the render uses (normalizeDocumentHrefs).
    return checkDocument(normalizeDocumentHrefs(doc), options);
  } catch (err) {
    const known = rangeErrorAsTemplateError(err);
    if (!known) throw err;
    return {
      ok: false,
      problems: [{ field: "document", error: known.toJSON() }],
      schema: inferDataSchema({ version: 1, nodes: [] }),
    };
  }
}

function checkDocument(doc: EmailDocument, options: CheckOptions): DocumentLogicCheck {
  const problems: DocumentProblem[] = [];
  const nodes: TemplateNode[] = [];
  // The block each node came from, for the comparisons.
  const blockOf = new Map<TemplateNode, string>();
  const v2 = usesTemplateLogic(doc);
  // A name the template declares as the caller's input (a v1 `{{contact.x}}`
  // upgraded) is the send's own data, so it does get a value.
  const callerInput = doc.variables.filter((d) => d.source !== "contact").map((d) => d.name);
  // Inside a Loop block whose items are named `contact`, `contact.…` reads
  // the item, not the recipient.
  let contactShadowed = 0;
  const customFieldsReads: string[] = [];
  const wrongPath = (source: string, compiled: unknown): TemplateErrorJSON | null => {
    // The walk visits every node; a source that never says `custom_fields`
    // can't read it (the language has no string escapes).
    if (contactShadowed > 0 || !source.includes("custom_fields")) return null;
    const hits = customFieldsPathHits(compiled).filter(
      ({ path }) => !callerInput.some((n) => path === n || path.startsWith(`${n}.`)),
    );
    customFieldsReads.push(...hits.map((h) => h.path));
    return hits[0] ? customFieldsHitError(hits[0]) : null;
  };
  const parse = (source: string | undefined, field: string, blockId?: string): TemplateNode[] => {
    if (!source || !hasTemplateSyntax(source)) return [];
    // A v1 document prints its text as written; only {{name}} is a tag there.
    if (!v2) return [];
    try {
      const compiled = compileTemplate(source).nodes;
      const wrong = wrongPath(source, compiled);
      if (wrong) problems.push({ blockId, field, error: wrong });
      return compiled;
    } catch (err) {
      problems.push({ blockId, field, error: parseError(err, blockId) });
      return [];
    }
  };

  nodes.push(...parse(options.subject, "subject"));
  nodes.push(...parse(doc.previewText, "previewText"));
  for (const extra of options.extra ?? []) nodes.push(...parse(extra.source, extra.field));

  const runsNodes = (runs: GatedRun[], field: string, blockId: string): TemplateNode[] => {
    const before = problems.length;
    // A link inside an {% if %} is read under it, like its words, so what only
    // the link reads is optional too.
    const linkOf = (r: GatedRun) =>
      r.gate && r.marks?.link && hasTemplateSyntax(r.marks.link)
        ? `${r.gate.open}${r.marks.link}${r.gate.close}`
        : r.marks?.link;
    const out = runs.flatMap((r) => [
      ...parse(r.text, field, blockId),
      ...parse(linkOf(r), `${field}.link`, blockId),
    ]);
    // Not a `contact.custom_fields` read: its run parsed, and its own message
    // says how to write it.
    const readsCustomFields = (p: DocumentProblem) =>
      p.error.path?.startsWith("contact.custom_fields") ?? false;
    // A mistake in a link's address is its own: no formatting cuts that text.
    const isPiece = (p: DocumentProblem) => p.field === field && !readsCustomFields(p);
    const unparsed = problems.slice(before).find(isPiece);
    if (unparsed) {
      // A {% for %} that opens in one style and closes in another (an {% if %}
      // may: styled-tags.ts), or a tag cut in two by a style: each run parses
      // alone, so say what to do rather than "never closed".
      const joined = runs.map((r) => r.text).join("");
      let whole: TemplateErrorJSON | null = null;
      try {
        compileTemplate(joined);
      } catch (err) {
        whole = parseError(err, blockId);
      }
      if (whole) {
        // Two pieces that don't parse: what is wrong with the text as a whole,
        // not that an {% if %} closed in the next piece is "never closed".
        const own = problems.slice(before);
        if (own.filter(isPiece).length > 1)
          problems.splice(
            before,
            own.length,
            { blockId, field, error: whole },
            ...own.filter((p) => !isPiece(p)),
          );
      } else {
        const cut = cutTag(runs.map((r) => r.text));
        const others = problems.slice(before).filter((p) => p.field !== field);
        problems.splice(before, problems.length - before, {
          ...unparsed,
          error: {
            ...unparsed.error,
            message: cut
              ? `Formatting (bold, a link, a color) cuts the tag \`${cut}\` in two. Give the whole tag one formatting.`
              : "A {% for %} here opens and closes in text with different formatting (bold, a link, a color). Keep the whole loop in one formatting, or use a Loop block.",
          },
        });
        problems.push(...others);
      }
    }
    return out;
  };

  const leafNodes = (block: LeafBlock): TemplateNode[] => {
    const id = block.id;
    switch (block.type) {
      case "text":
      case "heading":
        return block.content?.length
          ? runsNodes(block.content, "text", id)
          : parse(block.text, "text", id);
      case "list":
        return block.items.flatMap((item, i) =>
          item.content?.length
            ? runsNodes(item.content, `items[${i}]`, id)
            : parse(item.text, `items[${i}]`, id),
        );
      case "button":
      case "link":
        return [...parse(block.text, "text", id), ...parse(block.href, "href", id)];
      case "image":
        return [
          ...parse(block.src, "src", id),
          ...parse(block.alt, "alt", id),
          ...parse(block.href, "href", id),
        ];
      case "markdown":
        return parse(block.markdown, "markdown", id);
      case "code":
        return parse(block.code, "code", id);
      case "html":
        // Read as the renderer reads it (fill.ts): entities inside tags decoded.
        return parse(decodeTagEntities(block.html), "html", id);
      default:
        return [];
    }
  };

  const expr = (source: string, field: string, blockId: string): Expr | undefined => {
    try {
      const compiled = compileExpression(source);
      const wrong = wrongPath(source, compiled);
      if (wrong) problems.push({ blockId, field, error: wrong });
      return compiled;
    } catch (err) {
      if (!(err instanceof TemplateError)) throw err;
      problems.push({ blockId, field, error: err.toJSON() });
      return undefined;
    }
  };
  const tooDeep = (blockId: string, field: string): DocumentProblem => ({
    blockId,
    field,
    error: {
      code: "limit_exceeded",
      message: `Loops can go ${LIMITS.maxLoopNesting} levels deep, counting Loop blocks and the {% for %} tags inside them.`,
    },
  });

  // A Condition or a Loop as the tags it stands for, so the schema sees a
  // loop's item fields under its list and a branch's fields as optional.
  const logicNodes = (block: LogicBlock, loopDepthSoFar: number): TemplateNode[] => {
    const id = block.id;
    if (!v2) {
      problems.push({
        blockId: id,
        field: block.type === "loop" ? "each" : "branches[0].if",
        error: {
          code: "syntax_error",
          message: `A ${block.type === "loop" ? "Loop" : "Condition"} block can't run in a template saved before template logic. Save the template again to use it.`,
        },
      });
      return logicChildren(block).flatMap((c) => blockNodes(c, loopDepthSoFar));
    }
    if (block.type === "loop") {
      const as = block.as || "item";
      if (as === "forloop") {
        problems.push({
          blockId: id,
          field: "as",
          error: {
            code: "syntax_error",
            message: "forloop is reserved. Name the item something else, like item.",
          },
        });
      }
      // An Unsubscribe button inside would go to the item, not to the opt-out.
      if (as === "unsubscribe_url") {
        problems.push({
          blockId: id,
          field: "as",
          error: {
            code: "syntax_error",
            message: LOOP_NAMED_UNSUBSCRIBE_URL,
          },
        });
      }
      if (loopDepthSoFar + 1 > LIMITS.maxLoopNesting) problems.push(tooDeep(id, "each"));
      const collection = expr(block.each, "each", id);
      if (as === "contact") contactShadowed++;
      const body = block.children.flatMap((c) => blockNodes(c, loopDepthSoFar + 1));
      if (as === "contact") contactShadowed--;
      if (!collection) return body;
      return [
        {
          type: "for",
          item: as,
          collection,
          // Unset is LIMITS.defaultRepeatItems, as the renderer shows it.
          limit: { kind: "literal", value: block.max ?? LIMITS.defaultRepeatItems },
          reversed: false,
          body,
          loc: LOC,
        },
      ];
    }
    const branches: { cond: Expr; negate: boolean; body: TemplateNode[] }[] = [];
    let otherwise: TemplateNode[] | undefined;
    block.branches.forEach((branch, i) => {
      const body = branch.children.flatMap((c) => blockNodes(c, loopDepthSoFar));
      if (branch.if === undefined) {
        otherwise = body;
        return;
      }
      const cond = expr(branch.if, `branches[${i}].if`, id);
      // An unreadable condition: its fields still count, as optional.
      branches.push({ cond: cond ?? { kind: "literal", value: false }, negate: false, body });
    });
    if (!branches.length) return otherwise ?? [];
    return [{ type: "if", branches, otherwise, loc: LOC }];
  };

  const blockNodes = (
    block: Block | SectionChild | ColumnChild,
    loopDepthSoFar: number,
  ): TemplateNode[] => {
    if (isLogicBlock(block)) {
      const out = logicNodes(block, loopDepthSoFar);
      for (const n of out) if (!blockOf.has(n)) blockOf.set(n, block.id);
      return out;
    }
    if (block.type === "section") {
      return [
        ...parse(block.backgroundImage?.src, "backgroundImage", block.id),
        ...block.children.flatMap((c) => blockNodes(c, loopDepthSoFar)),
      ];
    }
    if (block.type === "row") {
      return block.columns.flatMap((col) =>
        col.children.flatMap((c) => blockNodes(c, loopDepthSoFar)),
      );
    }
    const inner = leafNodes(block);
    for (const n of inner) if (!blockOf.has(n)) blockOf.set(n, block.id);
    if (v2 && loopDepthSoFar + loopDepth(inner) > LIMITS.maxLoopNesting) {
      problems.push(tooDeep(block.id, "text"));
    }
    return inner;
  };

  for (const block of doc.blocks) nodes.push(...blockNodes(block, 0));
  return {
    ok: problems.length === 0,
    problems,
    schema: inferDataSchema({ version: 1, nodes }),
    customFieldsReads,
    nodes,
    comparisons: collectComparisons(nodes, (n) => blockOf.get(n)),
  };
}

function loopDepth(nodes: TemplateNode[]): number {
  let max = 0;
  for (const n of nodes) {
    switch (n.type) {
      case "for":
        max = Math.max(max, 1 + loopDepth(n.body), loopDepth(n.otherwise ?? []));
        break;
      case "if":
        for (const b of n.branches) max = Math.max(max, loopDepth(b.body));
        max = Math.max(max, loopDepth(n.otherwise ?? []));
        break;
      case "case":
        for (const w of n.whens) max = Math.max(max, loopDepth(w.body));
        max = Math.max(max, loopDepth(n.otherwise ?? []));
        break;
    }
  }
  return max;
}

// The top-level names a v2 document can't render without (its required
// paths' first segments), for the scans that predate v2: the campaign
// pre-send report, automation dependencies, the editor's variable list.
// `contact.*` is filled by the system for a recipient, so it isn't one.
export function documentRequiredNames(
  doc: EmailDocument,
  extraTexts: (string | undefined)[] = [],
): string[] {
  const check = checkDocumentLogic(doc, {
    extra: extraTexts.flatMap((source, i) => (source ? [{ field: `extra[${i}]`, source }] : [])),
  });
  const names = new Set<string>();
  for (const p of check.schema.paths) {
    if (!p.required) continue;
    const root = p.path.split(/[.[]/)[0];
    if (root && root !== "contact" && root !== "forloop") names.add(root);
  }
  return [...names].sort();
}

// Whether a v2 document still reads a declared variable `name` (a root such
// as `tier`, or a dotted name such as `contact.plan`): any path it reads, at,
// under or above the name, required or not (inside a Condition, behind
// `default`). The editor keeps such a declaration when it saves. Pruning by
// documentRequiredNames dropped the `contact.*` inputs a v1 upgrade declares
// and a contact-mapped variable a Condition reads (verifier on #1955).
export function documentReadsVariable(
  doc: EmailDocument,
  extraTexts: (string | undefined)[] = [],
): (name: string) => boolean {
  const check = checkDocumentLogic(doc, {
    extra: extraTexts.flatMap((source, i) => (source ? [{ field: `extra[${i}]`, source }] : [])),
  });
  const paths = check.schema.paths.map((p) => p.path);
  return (name) =>
    paths.some(
      (p) =>
        p === name ||
        p.startsWith(`${name}.`) ||
        p.startsWith(`${name}[`) ||
        name.startsWith(`${p}.`),
    );
}
