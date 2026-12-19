// A whole email under template language v2 (DYNAMIC_TEMPLATES.md).
//
// - renderDocumentMessage: one RenderSession renders the subject, the HTML and
//   the text, so the clock and the missing-data list cover the whole message
//   (each part has its own loop and step budget: RenderSession.startPart), and
//   the outcome says whether it can go out.
// - checkDocumentLogic: every tag, Condition and Loop in a document, checked
//   without data, each problem tied to its block; and the data the document
//   needs, as a schema and an example. The editor, the API (on save), the MCP
//   tools and Unit all read this one result.
//
// A v1 (legacy) document goes through the renderers exactly as before.

import { createTemplateLogic, usesTemplateLogic, type TemplateLogicOptions } from "./fill";
import { renderToHtml, type RenderOptions } from "./render";
import { normalizeDocumentHrefs } from "./unsubscribe-link";
import type { EmailDocument } from "./schema";
import { renderToText, type TextRenderOptions } from "./text";
import {
  failure,
  LIMITS,
  TemplateError,
  type MissingPath,
  type RenderOutcome,
  type TemplateErrorJSON,
} from "./template-language";
import { interpolate } from "./util";

export type DocumentMessage = {
  outcome: RenderOutcome;
  // Present unless the render failed or was skipped.
  subject?: string;
  fromName?: string;
  html?: string;
  text?: string;
  missing: MissingPath[];
  warnings: string[];
  error?: TemplateErrorJSON;
  skipReason?: string;
};

export type DocumentMessageInput = {
  doc: EmailDocument;
  subject?: string;
  // The From display name ("{{ store.name }} Orders"): one more text of the message.
  fromName?: string;
  // The message's data (v2): any JSON under top-level names.
  data?: Record<string, unknown>;
  // Flat strings: every value for a v1 document, and the footer's own tokens.
  variables?: Record<string, string>;
  html?: Omit<RenderOptions, "logic">;
  // false: no text part.
  text?: Omit<TextRenderOptions, "logic"> | false;
  logic?: Omit<TemplateLogicOptions, "strict">;
};

export function renderDocumentMessage(input: DocumentMessageInput): DocumentMessage {
  const { variables = {} } = input;
  // A `{{variable}}` link typed or imported in a mangled form fills like the
  // plain one (normalizeDocumentHrefs, ADR-0269).
  const doc = normalizeDocumentHrefs(input.doc);
  // The text part follows the HTML's footer decision (ADR-0269).
  let unitpostFooter: boolean | undefined;
  const onUnitpostFooter = (added: boolean) => {
    unitpostFooter = added;
    input.html?.onUnitpostFooter?.(added);
  };
  if (!usesTemplateLogic(doc)) {
    const html = renderToHtml(doc, variables, { ...input.html, onUnitpostFooter });
    return {
      outcome: "rendered",
      subject: input.subject === undefined ? undefined : interpolate(input.subject, variables),
      fromName: input.fromName === undefined ? undefined : interpolate(input.fromName, variables),
      html,
      text:
        input.text === false
          ? undefined
          : renderToText(doc, variables, { ...input.text, unitpostFooter }),
      missing: [],
      warnings: [],
    };
  }
  let logic: ReturnType<typeof createTemplateLogic> | undefined;
  try {
    logic = createTemplateLogic(input.data ?? {}, { ...input.logic, strict: true });
    // A subject is one line: a line break from a value becomes a space, so a
    // value can't start a header line ("…\nBcc: x@y.z"). Nothing else changes
    // (no trim), so a template that gets logic keeps its subject as v1 sent
    // it (DYNAMIC_TEMPLATES.md §8.3: the one difference, a safety one).
    const filled = (source: string | undefined) =>
      source === undefined ? undefined : logic!.fill.text(source).replace(/[\r\n]+/g, " ");
    const subject = filled(input.subject);
    const fromName = filled(input.fromName);
    // Each part has its own loop and step budget (RenderSession.startPart).
    logic.session.startPart();
    const html = renderToHtml(doc, variables, { ...input.html, logic, onUnitpostFooter });
    let text: string | undefined;
    if (input.text !== false) {
      logic.session.startPart();
      text = renderToText(doc, variables, { ...input.text, logic, unitpostFooter });
    }
    const bytes = new TextEncoder().encode(html).length;
    if (bytes > LIMITS.maxOutputBytes) {
      throw new TemplateError(
        "limit_exceeded",
        `This email is ${Math.round(bytes / 1024)} KB after rendering, over the ${LIMITS.maxOutputBytes / 1024 / 1024} MB limit. Show fewer items.`,
      );
    }
    if (bytes > LIMITS.htmlWarnBytes) {
      logic.session.warn(
        `The HTML is ${Math.round(bytes / 1024)} KB. Gmail clips an email over about 102 KB behind "View entire message".`,
      );
    }
    return {
      outcome: logic.session.missing.length ? "missing_data" : "rendered",
      subject,
      fromName,
      html,
      text,
      missing: logic.session.missing,
      warnings: logic.session.warnings,
    };
  } catch (err) {
    return failure(err, logic?.session);
  }
}

// A v2 document with every branch showing: each block once, whatever Condition
// or Loop holds it, and every tag left as written. A render with data shows
// only the branches that data picks, so the publish screens (link check,
// content judge) and the stored copy read this one instead: a link inside a
// condition or a loop is still read. A v1 document is returned unchanged.
export function documentAsWritten<T extends { language?: "v1" | "v2" | null }>(doc: T): T {
  if (!usesTemplateLogic(doc)) return doc;
  const { language: _language, ...rest } = doc;
  void _language;
  return rest as T;
}

export { checkDocumentLogic, documentReadsVariable, documentRequiredNames } from "./document-logic";
export type { DocumentLogicCheck, DocumentProblem } from "./document-logic";
