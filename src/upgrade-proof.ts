// The proof the template-logic backfill writes nothing without: a saved v1
// document and the v2 document `upgradeToLogic` makes of it render the same
// message. Internal (workspace-only), not part of the published package.
//
// Probes, each rendered by both languages and compared whole (outcome, HTML,
// text, subject, from name, missing data):
//   - "preview": no data, the way the editor and test sends show it;
//   - "values": every name v1 fills, given a value holding markup, quotes, an
//     ampersand and template syntax of both languages, which must come out
//     exactly as v1 printed it (a value is data in both, never run);
//   - "no-data": a real send with no data, which both refuse, naming the same
//     missing paths;
//   - "shapes": one render per value shape a send can carry (empty text,
//     whitespace, a line break, a URL with a query, unicode, numbers, null),
//     rotated so every name meets every shape;
//   - "partial": each name missing on its own while the others have values
//     (the first 40 names);
//   - "sample": real sends, when the caller has them (`samples`): the data,
//     contact, fallbacks, subject and preview text a send actually used. A
//     sample's subject and preview text are the send's own overrides, given
//     to both languages as written (the upgrade never rewrites them), so a
//     tag in one shows up here as a difference.
// The two differences upgrade.test.ts accepts are normalized away: a line
// break a value puts in the subject or from name is a space in v2, and a
// refusal names a list item's path `items[0].title` where v1 said
// `items.0.title`.
import { buildMarketingFooterFragment } from "./marketing-footer-branding";
import type { ContactData } from "./render";
import type { EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";
import { upgradeToLogic, type LogicUpgrade } from "./upgrade";

// v1's whole grammar (util.ts `interpolate`): every name a v1 template fills.
const V1_NAME = /\{\{\s*([\w.]+)\s*\}\}/g;

export const UPGRADE_PROBE_CONTACT = {
  first_name: "Ana",
  last_name: "Lee",
  email: "ana@example.com",
} as const;

export function upgradeProbeValue(name: string): string {
  return `<b>${name}</b> & "q" 'a' {{ ${name} }} {% if x %}y{% endif %} {% endraw %}`;
}

export type UpgradeProbe = "preview" | "values" | "no-data" | "shapes" | "partial" | "sample";

// One real send, replayed through both languages.
export type UpgradeSample = {
  provided?: Record<string, unknown>;
  contact?: ContactData;
  defaults?: Record<string, string | number>;
  // The send's subject override, else the template's own is used.
  subject?: string | null;
  // A campaign's preview-text override, set on the document as the engine
  // does (documentForRecipient).
  previewText?: string | null;
  fromName?: string | null;
  // A made-up recipient (a probe for an override still to be sent), not a
  // real send: every name the template reads that the sample doesn't give
  // gets a value as send data, so both languages render the message and its
  // subject and From name are compared. Without it a template reading a name
  // the probe lacks stops at missing data in both languages, an equal
  // outcome that proves nothing about the override (neon on #2025).
  fill?: true;
};

// What a send's data can be in the old language: text and numbers (v1 takes
// no lists or objects), and null.
const SHAPES: ReadonlyArray<string | number | null> = [
  "",
  " ",
  "two\nlines",
  "https://example.com/a?b=1&c=%20x#top",
  "Zoë 東京 🚀",
  "0",
  0,
  12.5,
  -3,
  1234567890123,
  null,
  '<p>html</p> & "q"',
];
const PARTIAL_MAX = 40;

export type LogicUpgradeProof<D> = {
  upgrade: LogicUpgrade<D>;
  // No problems, and every probe rendered the same message in both languages.
  identical: boolean;
  // The probes that differed (empty when identical, or when the upgrade had
  // problems and nothing was rendered).
  differs: UpgradeProbe[];
};

export function proveLogicUpgrade<D extends EmailDocument>(input: {
  doc: D;
  subject?: string | null;
  fromName?: string | null;
  samples?: readonly UpgradeSample[];
  // Prove this document against `doc` instead of the upgrade's own: the
  // post-run check proves what is stored now against the backup.
  against?: { doc: D; subject?: string | null };
}): LogicUpgradeProof<D> {
  const made = upgradeToLogic({ doc: input.doc, subject: input.subject });
  const upgrade = input.against
    ? { ...made, doc: input.against.doc, subject: input.against.subject, problems: [] }
    : made;
  if (upgrade.problems.length) return { upgrade, identical: false, differs: [] };

  const subjectBefore = input.subject ?? "";
  const subjectAfter = upgrade.subject ?? "";
  const fromName = input.fromName ?? undefined;
  // Read from the document's own text, not its JSON, where a line break
  // inside a tag (`{{\n  first_name\n}}`, which v1 reads) is written `\n`
  // and the tag is missed (pre-push review on #2025).
  const names = new Set<string>();
  for (const text of [...textsOf(input.doc), subjectBefore, fromName ?? ""]) {
    for (const m of text.matchAll(V1_NAME)) names.add(m[1]!);
  }
  const values: Record<string, string> = {};
  for (const name of names) values[name] = upgradeProbeValue(name);

  const list = [...names];
  const differs = new Set<UpgradeProbe>();
  const compare = (probe: UpgradeProbe, run: Omit<Run, "doc" | "subject">, subject?: string) => {
    const before = message({ ...run, doc: input.doc, subject: subject ?? subjectBefore });
    const after = message({ ...run, doc: upgrade.doc, subject: subject ?? subjectAfter });
    if (before !== after) differs.add(probe);
  };
  const base = { fromName, contact: { ...UPGRADE_PROBE_CONTACT } };
  compare("preview", { ...base, provided: {}, preview: true });
  compare("values", { ...base, provided: values, preview: false });
  compare("no-data", { ...base, provided: {}, preview: false });
  for (let k = 0; k < SHAPES.length; k++) {
    const shaped: Record<string, unknown> = {};
    list.forEach((name, i) => (shaped[name] = SHAPES[(k + i) % SHAPES.length]));
    compare("shapes", { ...base, provided: shaped, preview: false });
  }
  for (const missing of list.slice(0, PARTIAL_MAX)) {
    const rest: Record<string, unknown> = {};
    for (const name of list) if (name !== missing) rest[name] = `v-${name}`;
    compare("partial", { ...base, provided: rest, preview: false });
  }
  for (const sample of input.samples ?? []) {
    const preview = sample.previewText?.trim();
    const withPreview = <T extends EmailDocument>(doc: T): T =>
      preview ? { ...doc, previewText: preview } : doc;
    let provided = sample.provided ?? {};
    if (sample.fill) {
      const given = (name: string) =>
        Object.hasOwn(provided, name) || Object.hasOwn(sample.contact ?? {}, name);
      const filled: Record<string, unknown> = {};
      for (const name of names) if (!given(name)) filled[name] = values[name];
      provided = { ...filled, ...provided };
    }
    const run = {
      fromName: sample.fromName ?? fromName,
      provided,
      contact: sample.contact ?? {},
      defaults: sample.defaults ?? {},
      preview: false,
    };
    const override = sample.subject ?? undefined;
    const before = message({
      ...run,
      doc: withPreview(input.doc),
      subject: override ?? subjectBefore,
    });
    const after = message({
      ...run,
      doc: withPreview(upgrade.doc),
      subject: override ?? subjectAfter,
    });
    if (before !== after) differs.add("sample");
  }
  return { upgrade, identical: differs.size === 0, differs: [...differs] };
}

// Every string in a document, at any depth.
function textsOf(value: unknown, out: string[] = [], depth = 0): string[] {
  if (typeof value === "string") out.push(value);
  else if (value && typeof value === "object" && depth < 64) {
    for (const v of Object.values(value)) textsOf(v, out, depth + 1);
  }
  return out;
}

type Run = {
  doc: EmailDocument;
  subject: string;
  fromName: string | undefined | null;
  provided: Record<string, unknown>;
  contact?: ContactData;
  defaults?: Record<string, string | number>;
  preview: boolean;
};

// The system values a send also hands the renderer as `footerVars` (the
// engine's footerBrandingDefaults + the recipient's unsubscribe link): a saved
// footer component and the workspace footer read them in both languages.
const FOOTER_VARS = ["company_name", "company_address", "unsubscribe_url"] as const;
const MARKETING_FOOTER = buildMarketingFooterFragment({}, "tokens");

function message(run: Run): string {
  const footerVars: Record<string, string> = {};
  for (const k of FOOTER_VARS) {
    const v = run.provided[k];
    if (typeof v === "string" || typeof v === "number") footerVars[k] = String(v);
  }
  let out;
  try {
    // The options a send passes (the engine's campaign and single sends).
    out = renderTemplateForSend({
      doc: run.doc,
      subject: run.subject,
      fromName: run.fromName ?? undefined,
      provided: run.provided,
      contact: run.contact ?? {},
      defaults: run.defaults ?? {},
      html: { marketingFooter: MARKETING_FOOTER, showPoweredBy: false, footerVars },
      text: { marketingFooter: MARKETING_FOOTER, showPoweredBy: false, footerVars },
      preview: run.preview,
    });
  } catch (err) {
    return `threw: ${err instanceof Error ? err.message : String(err)}`;
  }
  const oneLine = (s: string | undefined) => s?.replace(/[\r\n]+/g, " ");
  const sent = out.outcome === "rendered";
  return JSON.stringify({
    outcome: out.outcome,
    html: sent ? out.html : null,
    text: sent ? out.text : null,
    subject: sent ? oneLine(out.subject) : null,
    fromName: sent ? oneLine(out.fromName) : null,
    missing: [...new Set(out.missing.map((p) => p.replace(/\[(\d+)\]/g, ".$1")))].sort(),
  });
}
