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

import { escapeHtml, legacyFill, type Fill, type LoopSpec } from "./util";
import {
  compileExpression,
  compileTemplate,
  decodeTagEntities,
  hasTemplateSyntax,
  LIMITS,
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
  fill: Fill;
};

export type TemplateLogicOptions = LogicRenderOptions & { strict?: boolean };

export function createTemplateLogic(
  data: unknown,
  options: TemplateLogicOptions = {},
): TemplateLogic {
  const { strict = true, ...renderOptions } = options;
  const session = new RenderSession(data, renderOptions);
  const run = (source: string, mode: "text" | "html", escapedAfter = false) =>
    hasTemplateSyntax(source)
      ? session.render(compileTemplate(source), mode, { escapedAfter })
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
        () => escapeHtml(run(s, "text", true)),
        () => escapeHtml(s),
      ),
    // Markup's tags may hold entities an HTML editor wrote (decodeTagEntities).
    markup: (s) =>
      guard(
        () => run(decodeTagEntities(s), "html"),
        () => s,
      ),
    loop: <T>(spec: LoopSpec, render: () => T): T[] =>
      guard(
        () => {
          const out: T[] = [];
          // A Loop block without `max` shows LIMITS.defaultRepeatItems, as
          // the {% for … limit: 20 %} it prints as in Code and Simple does.
          session.repeat(
            compileExpression(spec.each),
            spec.as || "item",
            spec.max ?? LIMITS.defaultRepeatItems,
            () => {
              out.push(render());
            },
          );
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
  };
  return { session, strict, fill };
}

// Whether a document's text runs through the template language.
export function usesTemplateLogic(doc: { language?: "v1" | "v2" | null }): boolean {
  return doc.language === "v2";
}

// The fill for a document's own content (fill.ts). A v2 document without a
// session from the caller gets a lenient one over `variables`, so every
// renderer that predates v2 (thumbnails, galleries, the inspector) shows it
// the way legacy shows an unknown tag: as written.
export function documentFill(
  doc: { language?: "v1" | "v2" | null },
  variables: Record<string, string>,
  options: { logic?: TemplateLogic } = {},
): Fill {
  if (options.logic) return options.logic.fill;
  if (!usesTemplateLogic(doc)) return legacyFill(variables);
  try {
    return createTemplateLogic(variables, { strict: false, onMissing: "keep" }).fill;
  } catch {
    return legacyFill(variables);
  }
}
