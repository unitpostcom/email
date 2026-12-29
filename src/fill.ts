// How the renderers put a message's data into a template's text.
//
// Two kinds, picked per template by `doc.language` (DYNAMIC_TEMPLATES.md §8.2):
//
// - legacy (language "v1", and every template saved before v2 existed):
//   `{{name}}` swaps in a flat string and an unknown tag stays as written. Each
//   method is exactly the call it replaced in render.ts / text.ts /
//   render-simple.ts, so these templates render byte for byte as before.
// - logic (language "v2"): tags, filters, loops and conditions run through one
//   RenderSession per message, so the clock and the missing-data list cover
//   the whole email (subject, HTML, text); each part has its own loop and step
//   budget (RenderSession.startPart).
//
// The marketing footer and the "Sent with Unitpost" mark always use legacy:
// their tokens are ours, resolved from footer variables, never customer data.

import type { FilledMarkup } from "./html-block-cache";
import { logicBlockMarks, markTag, markVariable } from "./annotate";
import { escapeHtml, interpolate, legacyFill, type Fill, type LoopSpec } from "./util";
import {
  compileExpression,
  compileTemplate,
  decodeTagEntities,
  hasTemplateSyntax,
  RenderSession,
  SkipSignal,
  TemplateError,
  type RenderOptions as LogicRenderOptions,
} from "./template-language";

export { legacyFill };
export type { Fill, LoopSpec };

export type TemplateLogic = {
  session: RenderSession;
  // Strict (a send, a test send, a preview that reports problems): a template
  // or data problem throws TemplateError / SkipSignal to the caller.
  // Lenient (a v2 template reaching a renderer that didn't create a session,
  // like a thumbnail): a part that fails shows as written, as legacy does.
  strict: boolean;
  // An in-app preview (RenderOptions.annotate): the HTML holds marks for
  // annotateHtml. Whoever made the session finishes it (renderDocumentMessage).
  annotate: boolean;
  fill: Fill;
};

export type TemplateLogicOptions = LogicRenderOptions & {
  strict?: boolean;
  /** Fill.checkOnly: run the tags, skip what only shapes the output. */
  checkOnly?: boolean;
};

export function createTemplateLogic(
  data: unknown,
  options: TemplateLogicOptions = {},
): TemplateLogic {
  const { strict = true, checkOnly = false, ...renderOptions } = options;
  const session = new RenderSession(data, renderOptions);
  const annotate = renderOptions.annotate === true;
  // `mark`: the text ends up as visible HTML (html, markup), never a link,
  // a subject or the text part (text).
  const run = (source: string, mode: "text" | "html", escapedAfter = false, mark = false) =>
    hasTemplateSyntax(source)
      ? session.render(compileTemplate(source), mode, { escapedAfter, mark })
      : source;
  const guard = <T>(attempt: () => T, fallback: () => T): T => {
    if (strict) return attempt();
    try {
      return attempt();
    } catch (err) {
      if (err instanceof TemplateError || err instanceof SkipSignal) return fallback();
      throw err;
    }
  };
  const markupPrinted = (s: string): FilledMarkup =>
    guard<FilledMarkup>(
      () => {
        const source = decodeTagEntities(s);
        if (!hasTemplateSyntax(source)) return { html: source, printed: [] };
        const printed: [number, number][] = [];
        return { html: session.render(compileTemplate(source), "html", { printed }), printed };
      },
      () => ({ html: s, printed: [] }),
    );
  const fill: Fill = {
    text: (s) =>
      guard(
        () => run(s, "text"),
        () => s,
      ),
    // Plain text bound for HTML (a Design block's text, a button label, alt
    // text): rendered as text and escaped once here, so `| escape` in it
    // doesn't escape a second time (verifier on #1954).
    html: (s) =>
      guard(
        () => escapeHtml(run(s, "text", true, true)),
        () => escapeHtml(s),
      ),
    // Markup's tags may hold entities an HTML editor wrote (decodeTagEntities).
    markup: (s) =>
      guard(
        () => run(decodeTagEntities(s), "html", false, true),
        () => s,
      ),
    ...(annotate ? {} : { markupPrinted }),
    loop: <T>(spec: LoopSpec, render: () => T): T[] =>
      guard(
        () => {
          const out: T[] = [];
          // Without `max` it shows LIMITS.defaultRepeatItems, as the
          // {% for … limit: 20 %} it prints as in Code and Simple does.
          session.repeat(compileExpression(spec.each), spec.as || "item", spec.max, () => {
            out.push(render());
          });
          return out;
        },
        () => [render()],
      ),
    // Lenient (a thumbnail): a condition that can't be read picks its first
    // branch, so the block still shows as written.
    pick: (conditions) =>
      guard(
        () => conditions.findIndex((c) => c === undefined || session.test(compileExpression(c))),
        () => 0,
      ),
    // Not guarded: past the limit it throws inside a Loop (only there), to the
    // loop's guard; lenient, that Loop shows its blocks once, as written.
    output: {
      add: (part, chars) => session.blockOutput(part, chars),
      total: (part) => session.blockOutputTotal(part),
    },
    ...(annotate ? { marks: true as const, markLogic: logicBlockMarks } : {}),
    ...(checkOnly ? { checkOnly: true } : {}),
  };
  return { session, strict, annotate, fill };
}

// Whether a document's text runs through the template language.
export function usesTemplateLogic(doc: { language?: "v1" | "v2" | null }): boolean {
  return doc.language === "v2";
}

// The fill for a document's own content (fill.ts). A v2 document without a
// session from the caller gets a lenient one over `variables`, so every
// renderer that predates v2 (thumbnails, galleries, the inspector) shows it
// the way legacy shows an unknown tag: as written.
//
// `annotate` (an in-app preview, annotate.ts): the lenient session marks what
// it prints, and a legacy document's {{name}} and {% %} as written.
export function documentFill(
  doc: { language?: "v1" | "v2" | null },
  variables: Record<string, string>,
  options: { logic?: TemplateLogic; annotate?: boolean } = {},
): Fill {
  if (options.logic) return options.logic.fill;
  if (!usesTemplateLogic(doc))
    return options.annotate ? annotatedLegacyFill(variables) : legacyFill(variables);
  try {
    return createTemplateLogic(variables, {
      strict: false,
      onMissing: "keep",
      annotate: options.annotate === true,
    }).fill;
  } catch {
    return options.annotate ? annotatedLegacyFill(variables) : legacyFill(variables);
  }
}

// A legacy document in a preview: the same calls as legacyFill, plus marks
// on a plain-text field's {{name}} (filled or kept) and {% %} tags, which
// legacy prints as written (a v2 document shown "as written"). Links,
// subjects and HTML blocks render exactly as legacyFill renders them.
const LEGACY_TOKEN = /\{\{\s*([\w.]+)\s*\}\}|\{%-?[^%]*?-?%\}/g;
function annotatedLegacyFill(vars: Record<string, string>): Fill {
  const plain = legacyFill(vars);
  return {
    ...plain,
    marks: true,
    html: (s) =>
      escapeHtml(
        s.replace(LEGACY_TOKEN, (match, key: string | undefined) => {
          if (key === undefined) return markTag({ written: match, state: "taken" });
          const filled = interpolate(match, vars);
          return filled === match
            ? markVariable(match, { path: key, state: "missing", written: match })
            : markVariable(filled, { path: key, state: "filled", written: match });
        }),
      ),
  };
}
