// A template rendered for one message, the same way on every path that sends
// or previews it: the API pre-flight, the engine, a test send, the render
// endpoint, a campaign recipient (DYNAMIC_TEMPLATES.md §4.1, §8.1).
//
// A v1 document runs exactly the calls the send paths made before v2
// (resolveVariablesWithContact, then renderToHtml / renderToText /
// interpolate with the resolved strings), so its output is unchanged. The one
// addition: a JSON value in `provided` (a list, an object) reaches it as
// dotted keys (`order.total`, `items.0.title`), which `{{order.total}}`
// already spells.

import { renderDocumentMessage } from "./dynamic";
import { usesTemplateLogic } from "./fill";
import { isBuiltInContactField, type EmailDocument } from "./schema";
import {
  renderToHtml,
  resolveVariablesWithContact,
  type ContactData,
  type RenderOptions,
} from "./render";
import { renderToText, type TextRenderOptions } from "./text";
import type {
  MissingPath,
  RenderOutcome,
  RenderOptions as LogicOptions,
  TemplateErrorJSON,
} from "./template-language";
import { LIMITS } from "./template-language/limits";
import { interpolate } from "./util";

// Names the system owns in v2 data: a caller value under them is replaced.
export const TEMPLATE_DATA_NAMESPACES = ["contact"] as const;

// An own property, whatever the key: `data["__proto__"] = v` would set the
// object's prototype instead, hiding the value from own-key reads and the
// data size check (verifier on #1955).
function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}
const own = (o: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(o, key) ? o[key] : undefined;

/**
 * The data a v2 template renders with. Precedence, highest first (the v1
 * resolver's, MESSAGING_MODEL.md §4.2): the caller's values (`provided`:
 * template.variables, branding, unsubscribe_url) → the recipient's contact
 * (every field at the top level, so a bare `{{ first_name }}` keeps meaning
 * the contact's, and a declared variable's mapped field) → fill-only
 * `defaults`. The whole contact is also under `contact`.
 *
 * Two rules keep a v1 template's values when it gets logic (DYNAMIC_TEMPLATES.md
 * §8.3): a variable declared as the caller's input (any source but `contact`)
 * never reads the contact, and a `contact` object the caller passes fills the
 * `contact.*` inputs the upgrade declared, as `{{contact.plan}}` read it in v1
 * (its values sit under dotted keys, which a path reads first). Any other
 * `contact.*` path is the recipient's: send data can't set it, nested or as a
 * dotted key (TEMPLATE_DATA_NAMESPACES; verifier on #1955).
 *
 * A fill-only default for `contact.x` (a campaign fallback for the path a
 * template reads, as its missing-data report names it) fills `contact.x` when
 * the recipient has no `x`. As a dotted key on the data it was read first, so
 * it replaced every recipient's real value (verifier on #1955). It fills that
 * path only: a bare `{{ x }}` has its own fallback, as in v1, where a
 * `contact.x` default never filled `{{x}}`.
 *
 * `contactTags` (M6-R7): the recipient's tag names, read as the list
 * `{{ contact.tags }}` (a Loop, `contains` in a condition, `join`). Only
 * under `contact`: a bare `{{ tags }}` stays what it was. A contact with a
 * grandfathered custom field `tags` keeps that value there until the field
 * is converted, so no template changes under a workspace that had one.
 *
 * `contactCommerce` (M5-R16): the recipient's shopping totals, read-only, as
 * `{{ contact.commerce.net_spent }}` and the rest of the API's `commerce`
 * block (every store together). Only under `contact`, and like `tags` a
 * grandfathered custom field `commerce` keeps its value there.
 */
export function buildTemplateData(input: {
  doc: Pick<EmailDocument, "variables">;
  provided?: Record<string, unknown>;
  contact?: ContactData;
  defaults?: Record<string, string | number>;
  contactTags?: readonly string[];
  contactCommerce?: Readonly<Record<string, unknown>>;
}): Record<string, unknown> {
  const contact: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(input.contact ?? {})) {
    if (v === null || v === undefined || String(v) === "") continue;
    put(contact, k, v);
  }
  const callerInput = new Set(
    input.doc.variables.filter((d) => d.source !== "contact").map((d) => d.name),
  );
  const data: Record<string, unknown> = {};
  // A declared input under `contact.` ({{contact.plan}} in a v1 template) is
  // the caller's: a key of its own, so the path never reads the recipient.
  for (const name of callerInput) if (name.startsWith("contact.")) put(data, name, undefined);
  // A contact field's key can hold dots ("order.total"), and a flat key wins
  // a lookup over a nested one. It never takes a path the send's own data
  // gives a value at ({order: {total}} or "order.total"), as in v1 where the
  // caller's value won, nor one under `contact.`, which is the recipient's
  // record itself. Data that only starts the path ({order: "x"}, {order:
  // {number}}) or holds null there gives no value, so the field still fills,
  // as in v1 (verifier on #2025).
  const provided = input.provided ?? {};
  // Read as the evaluator reads data (template-language/evaluate.ts
  // `resolve`): the longest flat dotted key at the top level first, then one
  // own key at a time, a list by its index. A list's or text's size, first
  // and last are computed, not given, so they don't count, and in v1 a
  // contact field named so filled it (verifier on #2025).
  const givesValue = (data: Record<string, unknown>, parts: string[]): boolean => {
    let at = 1;
    for (let j = 2; j <= parts.length; j++) {
      if (Object.hasOwn(data, parts.slice(0, j).join("."))) at = j;
    }
    const top = parts.slice(0, at).join(".");
    let value: unknown = Object.hasOwn(data, top) ? data[top] : undefined;
    for (let i = at; i < parts.length && value !== null && value !== undefined; i++) {
      const key = parts[i]!;
      if (Array.isArray(value)) value = /^\d+$/.test(key) ? value[Number(key)] : undefined;
      else if (typeof value === "object") {
        value = Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
      } else value = undefined;
    }
    return value !== null && value !== undefined;
  };
  const callerReaches = (key: string): boolean => givesValue(provided, key.split("."));
  const contactFallbacks: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(input.defaults ?? {})) {
    if (k.startsWith("contact.") && !callerInput.has(k)) {
      const field = k.slice("contact.".length);
      if (field && String(v) !== "" && own(contact, field) === undefined) {
        put(contactFallbacks, field, v);
      }
      continue;
    }
    // A fallback is for a value the send doesn't give: a dotted one never
    // takes a path the send's data gives a value at (verifier on #2025).
    if (k.includes(".") && callerReaches(k)) continue;
    put(data, k, v);
  }
  for (const [k, v] of Object.entries(contact)) {
    if (callerInput.has(k)) continue;
    if (k.includes(".") && (k.startsWith("contact.") || callerReaches(k))) continue;
    put(data, k, v);
  }
  for (const decl of input.doc.variables) {
    if (decl.source !== "contact") continue;
    // The send's own value at a dotted name wins, as it does for a raw
    // contact field above (verifier on #2025).
    if (decl.name.includes(".") && callerReaches(decl.name)) continue;
    const value = own(contact, decl.contactField ?? decl.name);
    if (value !== undefined) put(data, decl.name, value);
  }
  for (const [k, v] of Object.entries(provided)) {
    // A null is no value (as in v1): the contact's value or a fallback under
    // it still shows. With nothing under it, it stays null (printed, it's
    // missing; number and date filters print nothing for it).
    if (v === undefined || (v === null && own(data, k) !== undefined)) continue;
    if (k.startsWith("contact.") && !callerInput.has(k)) continue;
    put(data, k, v);
  }
  // Spread defines own properties, so a "__proto__" field stays a field.
  const contactRecord: Record<string, unknown> = { ...contact, ...contactFallbacks };
  if (own(contactRecord, "tags") === undefined) {
    put(contactRecord, "tags", [...(input.contactTags ?? [])]);
  }
  if (input.contactCommerce && own(contactRecord, "commerce") === undefined) {
    put(contactRecord, "commerce", { ...input.contactCommerce });
  }
  put(data, "contact", contactRecord);
  const callerContact = provided.contact;
  if (callerContact !== null && typeof callerContact === "object") {
    for (const [k, v] of dottedLeaves("contact", callerContact)) {
      if (callerInput.has(k) && !Object.hasOwn(provided, k)) put(data, k, v);
    }
  }
  return data;
}

// Every leaf under `value` as [dotted key, value]: {a: {b: 1}} → ["p.a.b", 1].
function dottedLeaves(prefix: string, value: unknown, depth = 0): [string, unknown][] {
  if (value === null || value === undefined || depth > 12) return [];
  if (typeof value !== "object") return [[prefix, value]];
  const out: [string, unknown][] = [];
  const entries = Array.isArray(value)
    ? value.map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  for (const [k, v] of entries) out.push(...dottedLeaves(`${prefix}.${k}`, v, depth + 1));
  return out;
}

/**
 * Template values as the flat strings a v1 template reads: scalars as text,
 * objects and lists as dotted keys (`order.total`, `items.0.title`). A list of
 * plain values is also its text under its own name, joined with ", " (`tags`:
 * "a, b"; an empty list ""), as an automation's mapping sent it before M1.
 * Null is no value, as before.
 */
export function flattenTemplateVariables(
  values: Record<string, unknown> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (key: string, v: unknown, depth: number) => {
    if (v === null || v === undefined || depth > 12) return;
    if (typeof v === "string") put(out, key, v);
    else if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint")
      put(out, key, String(v));
    else if (Array.isArray(v)) {
      if (v.every((x) => ["string", "number", "boolean"].includes(typeof x))) {
        put(out, key, v.join(", "));
      }
      v.forEach((item, i) => walk(`${key}.${i}`, item, depth + 1));
    } else if (typeof v === "object") {
      for (const [k, child] of Object.entries(v as Record<string, unknown>))
        walk(`${key}.${k}`, child, depth + 1);
    }
  };
  for (const [k, v] of Object.entries(values ?? {})) walk(k, v, 0);
  return out;
}

// A message's second try after a render_timeout has LIMITS.retryRenderMs, 2 s of
// CPU time (workClock). It was 1 s by the clock, which a busy server passed on
// emails that render fine, and the recipient's email failed. A render that ended
// within that second used at most 1 s of CPU, so every email that went out still
// does. It isn't higher because the thread serves nobody else meanwhile: the
// steps and the 1 MB size alone would allow 2.4 s on an M-series Mac (2026-12-25;
// a 95 KB order email takes 26 ms), and more on a slower server.

type CpuProcess = {
  threadCpuUsage?: () => { user: number; system: number };
  cpuUsage?: () => { user: number; system: number };
};

/**
 * Milliseconds of CPU this thread has used, so time a render spends waiting
 * for a busy CPU doesn't count. The whole process's where a thread's own isn't
 * available (Node before 23.9), and the plain clock in a browser.
 */
export function workClock(): number {
  const proc = (globalThis as { process?: CpuProcess }).process;
  const used = proc?.threadCpuUsage?.() ?? proc?.cpuUsage?.();
  if (used) return (used.user + used.system) / 1000;
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

// The flat values a workspace footer's tokens fill from, as v1 resolved them
// (resolveVariablesWithContact): the send's own, then the contact's built-in
// fields and the fields declared as contact variables, then fallbacks.
export function footerValues(
  doc: EmailDocument,
  provided: Record<string, unknown> | undefined,
  contact: ContactData | undefined,
  defaults: Record<string, string | number> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(defaults ?? {})) put(out, k, String(v));
  const fields = contact ?? {};
  const fill = (name: string, field: string) => {
    const v = own(fields as Record<string, unknown>, field);
    if (v !== undefined && v !== null && String(v) !== "") put(out, name, String(v));
  };
  for (const name of Object.keys(fields)) if (isBuiltInContactField(name)) fill(name, name);
  for (const d of doc.variables) {
    if (d.source === "contact") fill(d.name, d.contactField ?? d.name);
  }
  for (const [k, v] of Object.entries(flattenTemplateVariables(provided))) put(out, k, v);
  return out;
}

export type TemplateSendRender = {
  outcome: RenderOutcome;
  subject?: string;
  // The From display name with its tags filled (when `fromName` was given).
  fromName?: string;
  html?: string;
  text?: string;
  // Paths with no value: v1 variable names, v2 data paths. With `preview`
  // they stay visible in the output as written; otherwise the outcome is
  // missing_data and there is no output.
  missing: string[];
  missingPaths: MissingPath[];
  warnings: string[];
  error?: TemplateErrorJSON;
  skipReason?: string;
  // The HTML's size, as the 1 MB limit counts it (DocumentMessage.htmlBytes).
  htmlBytes?: number;
  language: "v1" | "v2";
};

export function renderTemplateForSend(input: {
  doc: EmailDocument;
  subject: string;
  fromName?: string;
  // template.variables (any JSON), branding and system values. They win.
  provided?: Record<string, unknown>;
  contact?: ContactData;
  /** The recipient's tag names, for `{{ contact.tags }}` (buildTemplateData). */
  contactTags?: readonly string[];
  /** The recipient's shopping totals, for `{{ contact.commerce.* }}` (buildTemplateData). */
  contactCommerce?: Readonly<Record<string, unknown>>;
  defaults?: Record<string, string | number>;
  // No `annotate`: the in-app preview marks (annotate.ts) never reach a
  // message this renders (ADR-0275). The type leaves it out and the render
  // refuses it at run time too, for a caller that gets past the type.
  html: Omit<RenderOptions, "logic" | "annotate">;
  text: Omit<TextRenderOptions, "logic">;
  // A test send or a preview: render with what there is, missing data shown
  // as written. A send: missing data stops the message.
  preview?: boolean;
  // Only the outcome matters (the API pre-flight): a v2 template renders
  // both parts as the send does, and neither is returned. "logic": the same
  // outcome and the same missing data, without sanitizing an HTML block or
  // turning it into text (Fill.checkOnly). The tags run exactly as on a
  // send; what is skipped only shapes output this check throws away.
  checkOnly?: boolean | "logic";
  logic?: Omit<LogicOptions, "onMissing" | "annotate">;
}): TemplateSendRender {
  refusePreviewMarks(input.html, input.logic);
  const { doc } = input;
  if (!usesTemplateLogic(doc)) {
    const { values, missing } = resolveVariablesWithContact(
      doc,
      flattenTemplateVariables(input.provided),
      input.contact ?? {},
      input.defaults ?? {},
      [input.subject, input.fromName],
    );
    const base = {
      missing,
      missingPaths: missing.map((path) => ({ path })),
      warnings: [],
      language: "v1" as const,
    };
    if (missing.length && !input.preview) return { ...base, outcome: "missing_data" };
    if (input.checkOnly) return { ...base, outcome: "rendered" };
    return {
      ...base,
      outcome: "rendered",
      ...renderBothParts(doc, values, input.html, input.text),
      subject: interpolate(input.subject, values),
      fromName: input.fromName === undefined ? undefined : interpolate(input.fromName, values),
    };
  }

  const data = buildTemplateData({
    doc,
    provided: input.provided,
    contact: input.contact,
    defaults: input.defaults,
    contactTags: input.contactTags,
    contactCommerce: input.contactCommerce,
  });
  const render = (retry?: Pick<LogicOptions, "limits" | "clock">) =>
    renderDocumentMessage({
      doc,
      subject: input.subject,
      fromName: input.fromName,
      data,
      // The footer fills its tokens from these and footerVars as v1 did:
      // the send's values, then the contact's fields v1 read (built-in and
      // declared contact ones), then fill-only fallbacks. With the send's
      // values alone, a workspace footer's {{first_name}} printed as written
      // once its template had logic (independent review on #2025).
      variables: footerValues(doc, input.provided, input.contact, input.defaults),
      html: input.html,
      // A check renders the text part too: it is what the send renders, so a
      // send the check takes is never refused for the text (verifier on #1955).
      text: input.text,
      logic: {
        ...input.logic,
        ...retry,
        onMissing: input.preview ? "keep" : "empty",
        ...(input.checkOnly === "logic" ? { checkOnly: true } : {}),
      },
    });
  let result = render();
  // The step budget bounds the work a message does whatever the clock says;
  // the clock is its backstop. A pause outside the render (garbage
  // collection, a throttled or busy CPU) can pass it on an ordinary message,
  // which the old language never timed, so a timeout gets one more try that
  // counts only the CPU time it uses. Whether an email goes out then depends
  // on the email, not on how busy the server is, and the check agrees with
  // the send (independent review on #2025; 2026-12-25).
  if (result.outcome === "render_timeout") {
    result = render({
      limits: { ...input.logic?.limits, maxRenderMs: LIMITS.retryRenderMs },
      clock: workClock,
    });
  }
  const missingPaths = result.missing;
  const outcome = result.outcome === "missing_data" && input.preview ? "rendered" : result.outcome;
  return {
    outcome,
    subject: result.subject,
    fromName: result.fromName,
    html: input.checkOnly ? undefined : result.html,
    text: input.checkOnly ? undefined : result.text,
    missing: [...new Set(missingPaths.map((m) => m.path))],
    missingPaths,
    warnings: result.warnings,
    error: result.error,
    skipReason: result.skipReason,
    htmlBytes: result.htmlBytes,
    language: "v2",
  };
}

// A quote as a template's text, the document's JSON or HTML may hold it.
const QUOTE = /\\?["']|&(?:quot|apos|#0*3[49]|#x0*2[27]);/.source;

/** `contact.<name>`, also spelled `contact["<name>"]`. */
const contactPath = (name: "tags" | "commerce"): RegExp =>
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- `name` is one of the two literals of its type; no template text or request value reaches the pattern.
  new RegExp(`\\bcontact(?:\\.|\\[\\s*(?:${QUOTE}))${name}\\b`);

const CONTACT_TAGS_PATH = contactPath("tags");

/** The texts a message has beside its document: the subject and the From name. */
type MessageTexts = readonly (string | null | undefined)[];

const mentions = (path: RegExp, doc: EmailDocument, texts: MessageTexts): boolean =>
  usesTemplateLogic(doc) &&
  (texts.some((text) => path.test(text ?? "")) || path.test(JSON.stringify(doc)));

/**
 * Whether a v2 template may read the recipient's tags (`contact.tags`), so a
 * send loads them only for one that does. `texts` is every text that renders
 * with the document: the subject and the From name. Over-inclusive on purpose
 * (a mention anywhere in them): loading the tags for nothing costs one read;
 * missing them would print an empty list, and take a condition's other branch.
 */
export function templateReadsContactTags(doc: EmailDocument, ...texts: MessageTexts): boolean {
  return mentions(CONTACT_TAGS_PATH, doc, texts);
}

const CONTACT_COMMERCE_PATH = contactPath("commerce");

/**
 * Whether a v2 template may read the recipient's shopping totals
 * (`contact.commerce.*`), so a send loads them only for one that does.
 * Over-inclusive, as templateReadsContactTags is.
 */
export function templateReadsContactCommerce(doc: EmailDocument, ...texts: MessageTexts): boolean {
  return mentions(CONTACT_COMMERCE_PATH, doc, texts);
}

// `"now" | date`, `'today' | date`, with the quote as HTML may hold it, and the
// filters that count from today. Not the word in the copy: "Shop now" and
// "Today only" read no clock (toDate takes the exact words).
const READS_CLOCK = new RegExp(`(?:${QUOTE})(?:now|today)(?:${QUOTE})|\\bdays_(?:until|since)\\b`);

/**
 * Whether a template may read the time it renders at, so a check of a later
 * send belongs to that send's time. `extra` is what else can hold the word: the
 * From name, fallback values. Over-inclusive, as templateReadsContactTags is: a
 * quoted "now" in the copy costs one more check when the send time changes.
 */
export function templateReadsClock(doc: EmailDocument, ...extra: unknown[]): boolean {
  if (!usesTemplateLogic(doc)) return false;
  return [doc, ...extra].some((part) => READS_CLOCK.test(JSON.stringify(part ?? "")));
}

// The send path's guard on the preview/send line (ADR-0275): an `annotate`
// that got past the type (a cast, a spread of a preview's options) is a bug,
// and a message must never carry the marks.
function refusePreviewMarks(html: object | undefined, logic: object | undefined): void {
  if (
    (html && "annotate" in html && (html as { annotate?: unknown }).annotate) ||
    (logic && "annotate" in logic && (logic as { annotate?: unknown }).annotate)
  ) {
    throw new Error(
      "renderTemplateForSend: `annotate` is for in-app previews only and never reaches a send.",
    );
  }
}

// HTML, then text with the HTML's footer decision (ADR-0269).
function renderBothParts(
  doc: EmailDocument,
  values: Record<string, string>,
  html: RenderOptions,
  text: TextRenderOptions,
): { html: string; text: string } {
  let unitpostFooter: boolean | undefined;
  const out = renderToHtml(doc, values, {
    ...html,
    onUnitpostFooter: (added) => {
      unitpostFooter = added;
      html.onUnitpostFooter?.(added);
    },
  });
  return { html: out, text: renderToText(doc, values, { ...text, unitpostFooter }) };
}
