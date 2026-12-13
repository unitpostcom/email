import { test } from "node:test";
import assert from "node:assert/strict";

import { createBlock } from "./blocks";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";
import { proveLogicUpgrade, upgradeProbeValue } from "./upgrade-proof";

function v1(blocks: ReturnType<typeof createBlock>[], extra: Partial<EmailDocument> = {}) {
  return EmailDocumentSchema.parse({ blocks, ...extra });
}

test("a v1 template with markup values and literal tags upgrades with the same message", () => {
  const doc = v1([
    createBlock("text", { text: "Hi {{first_name}}, your {% order %} is {{status}}" }),
    createBlock("html", { html: '<a href="{{link}}">{{label}}</a>{{rows}}' }),
    createBlock("button", { text: "Open {{label}}", href: "https://example.com/{{id}}" }),
  ]);
  const proof = proveLogicUpgrade({ doc, subject: "{{first_name}}: {% hello %}" });
  assert.equal(proof.identical, true, `differs: ${proof.differs.join(", ")}`);
  assert.equal(proof.upgrade.rewritten, true);
  assert.equal(proof.upgrade.doc.language, "v2");
});

test("a value is data in both languages: template syntax in it is printed, not run", () => {
  const doc = v1([createBlock("text", { text: "Hi {{name}}" })]);
  const value = upgradeProbeValue("name");
  const proof = proveLogicUpgrade({ doc, subject: "x" });
  const out = renderTemplateForSend({
    doc: proof.upgrade.doc,
    subject: "x",
    provided: { name: value },
    html: {},
    text: {},
  });
  assert.equal(out.outcome, "rendered");
  assert.match(out.text ?? "", /\{\{ name \}\} \{% if x %\}y\{% endif %\} \{% endraw %\}/);
});

test("a name v2 reads another way is a problem: no proof, nothing to write", () => {
  const proof = proveLogicUpgrade({ doc: v1([createBlock("text", { text: "{{true}}" })]) });
  assert.equal(proof.identical, false);
  assert.equal(proof.upgrade.problems.length, 1);
  assert.deepEqual(proof.differs, []);
});

test("a from name with a tag v1 printed as written counts against the proof", () => {
  const doc = v1([createBlock("text", { text: "Hi" })]);
  const plain = proveLogicUpgrade({ doc, subject: "x", fromName: "{{brand}} team" });
  assert.equal(plain.identical, true);
  const literal = proveLogicUpgrade({ doc, subject: "x", fromName: "Shop {% sale %}" });
  assert.equal(literal.identical, false);
  assert.ok(literal.differs.length > 0);
});

// Negative controls: a proof that can't fail proves nothing. Each of these
// is a wrong upgrade, and the probes must catch it.
test("the proof catches an upgrade that forgot `| raw` on an HTML value", () => {
  const doc = v1([createBlock("html", { html: '<a href="{{link}}">{{label}}</a>' })]);
  const wrong = EmailDocumentSchema.parse({ ...doc, language: "v2" });
  const proof = proveLogicUpgrade({ doc, subject: "x", against: { doc: wrong, subject: "x" } });
  assert.equal(proof.identical, false);
  assert.ok(proof.differs.includes("values"), proof.differs.join(","));
});

test("the proof catches literal text the upgrade left to run", () => {
  const doc = v1([createBlock("text", { text: "Save {% if %} now {{ price | money }}" })]);
  const wrong = EmailDocumentSchema.parse({ ...doc, language: "v2" });
  const proof = proveLogicUpgrade({ doc, subject: "x", against: { doc: wrong, subject: "x" } });
  assert.equal(proof.identical, false);
});

test("the proof catches a send-only name the upgrade forgot to declare", () => {
  // v1 fills {{plan}} only from send data; v2 would also read the contact's
  // `plan` field. A real send whose contact has one shows the difference.
  const doc = v1([createBlock("text", { text: "Plan: {{plan}}" })]);
  const wrong = EmailDocumentSchema.parse({ ...doc, language: "v2" });
  const proof = proveLogicUpgrade({
    doc,
    subject: "x",
    against: { doc: wrong, subject: "x" },
    samples: [{ provided: {}, contact: { email: "a@example.com", plan: "Pro" } }],
  });
  assert.equal(proof.identical, false);
  assert.ok(proof.differs.includes("sample"), proof.differs.join(","));
});

test("a real send's subject override with a tag in it shows as a difference", () => {
  const doc = v1([createBlock("text", { text: "Hi {{first_name}}" })]);
  const ok = proveLogicUpgrade({
    doc,
    subject: "x",
    samples: [{ contact: { first_name: "Ana" }, subject: "Hello {{first_name}}" }],
  });
  assert.equal(ok.identical, true, ok.differs.join(","));
  const tagged = proveLogicUpgrade({
    doc,
    subject: "x",
    samples: [{ contact: { first_name: "Ana" }, subject: "50% {% off %} for {{first_name}}" }],
  });
  assert.equal(tagged.identical, false);
  assert.deepEqual(tagged.differs, ["sample"]);
});

// neon on #2025: a made-up recipient for an override still to be sent lacked
// the names the body reads, so both languages stopped at missing data and the
// override was never compared.
test("a made-up recipient for an override gets every other name the template reads", () => {
  const doc = v1([createBlock("text", { text: "Hi {{first_name}}, your {{plan}} plan" })]);
  const probe = {
    contact: { email: "probe@example.com" },
    subject: "Save {% if vip %}more{% endif %} today",
  };
  // As a sample from a real send, it proves nothing here: missing in both.
  assert.equal(proveLogicUpgrade({ doc, subject: "x", samples: [probe] }).identical, true);
  // Filled, the subject renders in both and the tag shows as a difference.
  const filled = proveLogicUpgrade({ doc, subject: "x", samples: [{ ...probe, fill: true }] });
  assert.equal(filled.identical, false);
  assert.deepEqual(filled.differs, ["sample"]);
  // A plain override stays the same once filled.
  const plain = proveLogicUpgrade({
    doc,
    subject: "x",
    samples: [{ contact: { email: "probe@example.com" }, subject: "Save more today", fill: true }],
  });
  assert.equal(plain.identical, true, plain.differs.join(","));
  // A name the override reads, on the recipient as a contact field it wasn't
  // declared as: the old language never read it, logic does. Filling the
  // body's names doesn't hide that.
  const named = proveLogicUpgrade({
    doc,
    subject: "x",
    samples: [
      {
        contact: { email: "probe@example.com", company: "Acme" },
        subject: "{{company}} deals",
        fill: true,
      },
    ],
  });
  assert.deepEqual(named.differs, ["sample"]);
});

// Pre-push review on #2025: names were read from the document's JSON, where a
// line break inside a tag is `\n`, so a tag written across lines wasn't filled
// and the override was never compared.
test("a made-up recipient is filled for a tag written across lines", () => {
  const doc = v1([createBlock("html", { html: "<p>Hi {{\n  first_name\n}}</p>" })]);
  const filled = proveLogicUpgrade({
    doc,
    subject: "x",
    samples: [
      {
        contact: { email: "probe@example.com" },
        subject: "Save {% if vip %}more{% endif %} today",
        fill: true,
      },
    ],
  });
  assert.deepEqual(filled.differs, ["sample"]);
});
