import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { appendPoweredBy, appendPoweredByText } from "./brand-mark";
import { rawSendAsSent, workspaceMarketingFooter } from "./raw-send";
import { prepareRawMarketing } from "./text";

// Render audit 2026-12-23 (F2): pages said "As sent" over a marketing email
// with no footer and a literal {{unsubscribe_url}}.

const LINK = "https://app.test/unsubscribe?preview=1";
const workspace = {
  name: "Acme",
  companyName: "Acme Ltd",
  companyAddress: "1 Main St, Springfield",
  brandAccentColor: "#0a7",
};
const send = {
  envelope: { category: "marketing" },
  showPoweredBy: true,
  workspace,
  unsubscribeUrl: LINK,
};
const count = (s: string | null, re: RegExp) => (s?.match(re) ?? []).length;

test("a marketing email shows its footer, the address, a filled link and one mark", () => {
  const out = rawSendAsSent({ html: "<p>Sale</p>", text: "Sale" }, send);
  assert.equal(out.footerAdded, true);
  for (const part of [out.html, out.text]) {
    assert.match(part!, /1 Main St, Springfield/);
    assert.ok(part!.includes(LINK));
    assert.doesNotMatch(part!, /\{\{/);
  }
  assert.equal(count(out.html, /utm_medium=powered_by/g), 1);
  assert.equal(count(out.text, /Sent with Unitpost/g), 1);
});

test("the sender's own link is filled, and then no footer is added", () => {
  const html = '<p>Sale</p><a href="{{unsubscribe_url}}">Unsubscribe</a>';
  const out = rawSendAsSent({ html, text: null }, send);
  assert.equal(out.footerAdded, false);
  assert.ok(out.html!.includes(`href="${LINK}"`));
  assert.equal(count(out.html, /unsubscribe\?preview=1/g), 1);
  assert.equal(out.text, null);
});

test("it is the engine's calls in the engine's order", () => {
  const html = "<!doctype html><html><body><p>Hi</p></body></html>";
  const prepared = prepareRawMarketing({
    html,
    text: "Hi",
    unsubscribeUrl: LINK,
    ...workspaceMarketingFooter(workspace),
  });
  assert.deepEqual(rawSendAsSent({ html, text: "Hi" }, send), {
    html: appendPoweredBy(prepared.html!, undefined, { always: true }),
    text: appendPoweredByText(prepared.text!, { always: true }),
    footerAdded: true,
  });
  // The public unitpostcom/email repo is this package alone, with no engine to
  // read. Only there: a moved file still fails here.
  const apps = new URL("../../../apps/", import.meta.url);
  if (!existsSync(apps)) return;
  const engine = readFileSync(new URL("engine/src/inngest/functions.ts", apps), "utf8");
  const step = engine.slice(engine.indexOf("// RAW HTML (API / SMTP"));
  const at = [
    "if (!isTransactional && (rawHtml || rawText) && !input.brandingApplied) {",
    "await rawMarketingBody({ ...input, ...body }, filterResult.allowedTo)",
    "const mark = { always: brandingWs?.isProtected !== true };",
    "rawHtml = appendPoweredBy(rawHtml, undefined, mark)",
    "rawText = appendPoweredByText(rawText, mark)",
  ].map((line) => step.indexOf(line));
  assert.ok(
    at.every((n, i) => n > 0 && (i === 0 || n > at[i - 1]!)),
    "the engine's raw step changed: change raw-send.ts with it",
  );
  const body = engine.slice(engine.indexOf("async function rawMarketingBody("));
  assert.match(body, /const companyName = ws\?\.companyName \?\? ws\?\.name \?\? null;/);
  assert.match(body, /prepareRawMarketing\(\{/);
});

test("transactional gets the mark only; a finished body and a hidden mark stay as stored", () => {
  const body = { html: "<p>Code 123456</p>", text: "Code 123456" };
  for (const envelope of [null, {}, { category: "transactional" }]) {
    const out = rawSendAsSent(body, { ...send, envelope });
    assert.equal(out.footerAdded, false);
    assert.equal(out.html, appendPoweredBy(body.html, undefined, { always: true }));
    assert.equal(out.text, appendPoweredByText(body.text, { always: true }));
  }
  const same = { ...body, footerAdded: false };
  assert.deepEqual(rawSendAsSent(body, { ...send, storedAsSent: true }), same);
  assert.deepEqual(
    rawSendAsSent(body, { ...send, envelope: { category: "marketing", brandingApplied: true } }),
    same,
  );
  assert.deepEqual(rawSendAsSent(body, { ...send, envelope: null, showPoweredBy: false }), same);
});

test("our own workspace's body can hold the mark already; a customer's typed one doesn't count", () => {
  const marked = {
    html: appendPoweredBy("<p>Hi</p>"),
    text: appendPoweredByText("Hi"),
  };
  assert.deepEqual(rawSendAsSent(marked, { ...send, envelope: null, isProtected: true }), {
    ...marked,
    footerAdded: false,
  });
  const typed = { html: '<p title="utm_medium=powered_by">Hi</p>', text: null };
  assert.match(rawSendAsSent(typed, { ...send, envelope: null }).html!, /Sent with/);
});
