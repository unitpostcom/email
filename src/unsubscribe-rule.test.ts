// The simpler own-footer rule (ADR-0269, owner 2026-12-18) over the
// promotion audit's F5 probe corpus (unsubscribe-edges.fixture.json): every
// raw-HTML case and every document case, with the outcome the rule gives,
// and the check that every surface decides the same (E-09): the send's
// per-recipient render, the static answer the editor, the API's
// `unsubscribe_link_found` and the campaign summary read, the save check
// under `own`, and the raw-HTML send. Plus the scans' timing on hostile input
// (E-12, F6-3).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { renderToHtml } from "./render";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { prepareRawMarketing, renderToText } from "./text";
import {
  anchorHrefs,
  cloneDocumentForSend,
  documentAddsUnitpostFooter,
  documentHasUnsubscribeLink,
  hasUnsubscribeLink,
  labelShows,
  normalizeDocumentHrefs,
  prepareDocumentForSends,
  rawMarketingAddsFooter,
  unitpostFooterProblem,
  visibleAnchors,
} from "./unsubscribe-link";

const HERE = dirname(fileURLToPath(import.meta.url));
type RawCase = { case: string; html: string; ownLink: boolean };
type DocCase = {
  case: string;
  blocks: unknown[];
  doc: Record<string, unknown>;
  variables: Record<string, string>;
  autoAdds: boolean;
  ownAdds: boolean | null;
};
const FIXTURE = JSON.parse(readFileSync(join(HERE, "unsubscribe-edges.fixture.json"), "utf8")) as {
  raw: RawCase[];
  docs: DocCase[];
};

const URL = "https://www.unitpost.com/unsubscribe?token=eyJ3IjoiYSJ9.c2ln";

function build(c: DocCase, mode: "auto" | "own"): EmailDocument {
  return EmailDocumentSchema.parse({
    category: "marketing",
    unitpostFooter: mode,
    blocks: c.blocks,
    ...c.doc,
  });
}

function send(doc: EmailDocument, variables: Record<string, string>) {
  let added: boolean | undefined;
  const vars = { unsubscribe_url: URL, ...variables };
  const html = renderToHtml(doc, vars, {
    footerVars: { unsubscribe_url: URL },
    onUnitpostFooter: (a) => (added = a),
  });
  const text = renderToText(doc, vars, { footerVars: { unsubscribe_url: URL } });
  return { html, text, added: added! };
}

// F6-4: a campaign readies its document once and copies it per recipient; a
// copy renders exactly as a fresh parse does, in every mode, legacy (no
// setting) included, and the renderer finds it already normalized.
describe("a document readied once per campaign renders like a fresh one", () => {
  for (const c of FIXTURE.docs) {
    for (const mode of ["auto", "own", "always", undefined] as const) {
      test(`${c.case} (${mode ?? "no setting"})`, () => {
        const fresh = () =>
          EmailDocumentSchema.parse({
            category: "marketing",
            ...(mode ? { unitpostFooter: mode } : {}),
            blocks: c.blocks,
            ...c.doc,
          });
        const prepared = prepareDocumentForSends(fresh());
        const copy = cloneDocumentForSend(prepared);
        assert.equal(normalizeDocumentHrefs(copy), copy);
        assert.deepEqual(send(copy, c.variables), send(fresh(), c.variables));
        // The next recipient's copy too: nothing leaks between copies.
        assert.deepEqual(
          send(cloneDocumentForSend(prepared), c.variables),
          send(fresh(), c.variables),
        );
      });
    }
  }
});

describe("raw-HTML marketing sends (the F5 raw corpus)", () => {
  assert.equal(FIXTURE.raw.length, 122);
  for (const c of FIXTURE.raw) {
    test(`${c.case}: ours unless own + a real link (${c.ownLink ? "has one" : "none"})`, () => {
      // Without `own`, ours is always added: raw HTML is never guessed at.
      assert.equal(prepareRawMarketing({ html: c.html, unsubscribeUrl: URL }).footerAdded, true);
      assert.equal(rawMarketingAddsFooter(c.html, "auto"), true);
      const own = prepareRawMarketing({ html: c.html, unsubscribeUrl: URL, unitpostFooter: "own" });
      assert.equal(own.footerAdded, !c.ownLink);
    });
  }
});

describe("documents (the F5 document corpus)", () => {
  assert.equal(FIXTURE.docs.length, 123);
  for (const c of FIXTURE.docs) {
    const perRecipient = Object.keys(c.variables).length > 0;
    test(`auto · ${c.case} → ${c.autoAdds ? "our footer" : "theirs only"}`, () => {
      const doc = build(c, "auto");
      const out = send(doc, c.variables);
      assert.equal(out.added, c.autoAdds);
      // Every surface agrees (E-09). A label filled from a variable is
      // decided per recipient; the static answer reads it as written.
      if (!perRecipient) {
        assert.equal(documentAddsUnitpostFooter(doc), out.added, "static vs send");
        if (doc.category === "marketing" && doc.unitpostFooter === "auto")
          assert.equal(documentHasUnsubscribeLink(doc), !out.added, "link found vs send");
      }
    });
    if (c.ownAdds !== null) {
      test(`own · ${c.case} → ${c.ownAdds ? "our footer (no link for this recipient)" : "theirs only"}`, () => {
        const doc = build(c, "own");
        const out = send(doc, c.variables);
        assert.equal(out.added, c.ownAdds);
        // A save the API accepts never ships without a link.
        if (unitpostFooterProblem(doc) === null) assert.equal(out.added, false);
      });
    }
  }

  test("a label filled blank for this recipient: our footer for them", () => {
    const c = FIXTURE.docs.find((d) => d.case === "button text {{blankvar}}")!;
    const doc = build(c, "auto");
    assert.equal(send(doc, { cta: "" }).added, true);
    assert.equal(send(doc, { cta: "Leave" }).added, false);
    assert.equal(documentHasUnsubscribeLink(doc), true);
  });

  test("labelShows: spaces and invisible characters are blank (E-01)", () => {
    for (const blank of [
      "",
      "  ",
      "\u00a0",
      "\u200b",
      "\u200d\ufeff",
      "\u00ad",
      "\u2800",
      "\u3164",
    ])
      assert.equal(labelShows(blank), false, JSON.stringify(blank));
    for (const shown of [".", "Unsubscribe", "{{cta}}"]) assert.equal(labelShows(shown), true);
  });
});

// E-12 / F6-3: the HTML scans keep no element stack, so malformed HTML costs
// one pass. 512 KB of each hostile shape, under a generous bound.
describe("linear on hostile HTML", () => {
  const KB512 = 512 * 1024;
  const fill = (unit: string) => unit.repeat(Math.ceil(KB512 / 2 / unit.length));
  const shapes: [string, string][] = [
    ["unclosed opens + unmatched closes", fill("<b>") + fill("</i>")],
    ["<p>a … </div>", fill("<p>a") + fill("</div>")],
    ["unclosed anchors", fill('<a href="x">')],
    ["comment opens never closed", fill("<!--")],
    ["CDATA never closed", "<![CDATA[" + fill("<a href=x>")],
    ["script never closed", "<script>" + fill("<a href=x>")],
    ["quote never closed", '<a title="' + fill("<a href=x>")],
    ["href and spaces, no =", fill(" href ")],
    ["< flood", fill("<")],
  ];
  for (const [name, html] of shapes) {
    test(name, () => {
      const t = performance.now();
      anchorHrefs(html);
      hasUnsubscribeLink(html, URL);
      visibleAnchors(html);
      prepareRawMarketing({ html, unsubscribeUrl: URL, unitpostFooter: "own" });
      const ms = performance.now() - t;
      assert.ok(ms < 1500, `${name}: ${ms.toFixed(0)} ms`);
    });
  }
});
