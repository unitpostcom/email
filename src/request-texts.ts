// The texts a request lays over a template: a send's `subject`, a campaign's
// subject, preview text and From name, an automation step's subject.
//
// They are template text (ADR-0245): they render as logic with their template.
// On a template saved before template logic (language v1) nothing ran them, so
// a campaign's `{% if vip %}…{% endif %}` reached every inbox as code. When a
// request's text holds logic, the template is upgraded in memory for that
// message (upgradeToLogic, which keeps what the template prints), and the text
// runs. The stored template is never touched, and a request with no logic of
// its own renders exactly as it did.
//
// Every path that checks, previews or sends a template with such a text calls
// this one function, so they can't disagree.

import { checkDocumentLogic } from "./document-logic";
import { usesTemplateLogic } from "./fill";
import type { EmailDocument } from "./schema";
import { logicTags, upgradeToLogic } from "./upgrade";

export type RequestTexts = {
  /** The request's subject; null or undefined uses the template's own. */
  subject?: string | null;
  /** The request's preview text; blank or absent uses the template's own. */
  previewText?: string | null;
  /** The From display name. A template has none, so it is always the request's. */
  fromName?: string | null;
};

export type MessageTemplate<D> = {
  doc: D;
  subject: string;
  /**
   * Set when the request's tags run on a template saved before logic: the same
   * message with those tags as written, as it went out before they ran. A send
   * to one person falls back to it when the tags can't be filled for them
   * (a value nobody gave, a render that fails), so such an email still goes
   * out. A campaign doesn't: its check names the missing value before the send.
   */
  asWritten?: { doc: D; subject: string };
  /**
   * Tags in the request's texts that go out as written: the template has no
   * logic, and with these it can't get it (a tag that doesn't parse, a name
   * the upgrade can't carry). Empty when every tag runs.
   */
  unrunTags: string[];
};

export function withRequestTexts<D extends EmailDocument>(input: {
  doc: D;
  /** The template's own subject. A request that repeats it adds no text of its own. */
  templateSubject?: string | null;
  texts: RequestTexts;
}): MessageTemplate<D> {
  const { doc, texts } = input;
  const own = input.templateSubject ?? "";
  const subject = texts.subject ?? own;
  const previewText = texts.previewText?.trim() || undefined;
  const asWritten = {
    doc: previewText === undefined ? doc : { ...doc, previewText },
    subject,
  };
  if (usesTemplateLogic(doc)) return { ...asWritten, unrunTags: [] };

  // An API reply to a received email (`in_reply_to`) puts "Re: " before the
  // template's own subject: still the template's words.
  const newSubject = subject === own || subject === `Re: ${own}` ? undefined : subject;
  const newPreview = previewText === doc.previewText?.trim() ? undefined : previewText;
  const tags = [newSubject, newPreview, texts.fromName ?? undefined].flatMap((text) =>
    text === undefined ? [] : logicTags(text),
  );
  if (tags.length === 0) return { ...asWritten, unrunTags: [] };

  const upgraded = upgradeToLogic({ doc, subject: own });
  const message = {
    doc: newPreview === undefined ? upgraded.doc : { ...upgraded.doc, previewText: newPreview },
    subject: newSubject ?? ownSubject(subject, own, upgraded.subject ?? ""),
  };
  // Today's output rather than a send that fails: the email goes out as it
  // did, and the check says which tags print as written.
  const runs =
    upgraded.problems.length === 0 &&
    checkDocumentLogic(message.doc, {
      subject: message.subject,
      extra: texts.fromName ? [{ field: "fromName", source: texts.fromName }] : [],
    }).ok;
  return runs
    ? { ...message, asWritten, unrunTags: [] }
    : { ...asWritten, unrunTags: [...new Set(tags)] };
}

/** One of `unrunTags`, for the check before a send. */
export function unrunTagNote(tag: string): string {
  return `\`${tag}\` prints as written: it isn't a tag that can run here. Fix it or remove it.`;
}

// The template's own subject after the upgrade, with the reply's "Re: " kept.
function ownSubject(subject: string, own: string, upgraded: string): string {
  return subject === own ? upgraded : `Re: ${upgraded}`;
}
