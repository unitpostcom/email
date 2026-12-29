// What the editor's Preview and a template's thumbnail show: the email a send
// would make of the template's sample data. The sample's `contact` is read as
// the recipient's record and goes through the send's own data rules
// (buildTemplateData, footerValues), so a preview can't fill a name a send
// leaves missing, or the other way round. `npm run render:compare` holds the
// two against each other (.claude/skills/check-wysiwyg).

import { renderDocumentMessage, type DocumentMessage, type DocumentMessageInput } from "./dynamic";
import type { ContactData } from "./render";
import type { EmailDocument } from "./schema";
import { LIMITS } from "./template-language/limits";
import { buildTemplateData, footerValues, workClock } from "./template-send";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

export function renderTemplatePreview(input: {
  doc: EmailDocument;
  subject?: string;
  sample: Record<string, unknown>;
  /** `footerVars`: the company lines and the placeholder unsubscribe link. */
  html: NonNullable<DocumentMessageInput["html"]>;
  text?: DocumentMessageInput["text"];
  annotate?: DocumentMessageInput["annotate"];
}): DocumentMessage {
  const { doc, sample } = input;
  const footerVars = input.html.footerVars ?? {};
  // A send gives these to a marketing email only, and its unsubscribe link is
  // never the caller's.
  const provided =
    doc.category === "marketing"
      ? {
          ...footerVars,
          ...sample,
          ...(footerVars.unsubscribe_url ? { unsubscribe_url: footerVars.unsubscribe_url } : {}),
        }
      : sample;
  const record = isRecord(sample.contact) ? sample.contact : {};
  const contact: ContactData = {};
  // A sample can spell a dotted field key as an object ({ address: { city } }).
  const nested: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") contact[k] = v;
    else if (v !== null && v !== undefined) nested[k] = v;
  }
  const data = buildTemplateData({
    doc,
    provided,
    contact,
    contactTags: Array.isArray(record.tags) ? record.tags.map(String) : undefined,
    contactCommerce: isRecord(record.commerce) ? record.commerce : undefined,
  });
  data.contact = { ...nested, ...(data.contact as Record<string, unknown>) };
  const variables = footerValues(doc, provided, contact, undefined);
  const render = (retry?: { limits: { maxRenderMs: number }; clock: () => number }) =>
    renderDocumentMessage({
      doc,
      subject: input.subject,
      data,
      variables,
      html: input.html,
      text: input.text ?? false,
      // Missing data stays as written, so the email still shows; `missing` says
      // what a send would refuse.
      logic: { onMissing: "keep", ...retry },
      annotate: input.annotate,
    });
  const result = render();
  // A pause in the browser can pass the clock on an email that sends: the
  // send tries again with more time, so the preview does too.
  return result.outcome === "render_timeout"
    ? render({ limits: { maxRenderMs: LIMITS.retryRenderMs }, clock: workClock })
    : result;
}
