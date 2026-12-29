import assert from "node:assert/strict";
import { test } from "node:test";

import { appendPoweredBy, appendPoweredByText, poweredByHtml, poweredByRow } from "./brand-mark";

// The mark is rendered into the dashboard document itself (editor preview),
// so a theme font value must never be able to leave the style attribute, nor
// add a declaration that hides the mark (2026-12-22).
test("poweredByHtml: a theme font that is more than a font list is not used", () => {
  const usual = poweredByHtml({ fontFamily: "Arial; color: red" });
  assert.match(usual, /font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI'/);
  for (const fontFamily of [
    'Arial"><img src=x onerror=alert(1)>',
    "Arial;display:none!important;x:(",
    "Arial(",
    "Arial{",
    "'Arial",
    "Arial/*",
    "",
  ])
    assert.equal(poweredByHtml({ fontFamily }), usual, fontFamily);
});

test("poweredByHtml: an ordinary quoted font stack is left as valid CSS", () => {
  const html = poweredByHtml({ fontFamily: "'Segoe UI', Roboto, \"Helvetica Neue\", sans-serif" });
  assert.ok(
    html.includes("font-family:'Segoe UI', Roboto, 'Helvetica Neue', sans-serif !important"),
    html,
  );
});

test("every element of the mark resets itself, rows included, and has no hook to select by", () => {
  const row = poweredByRow({ fontFamily: "Arial", contentWidth: 640 });
  const tags = row.match(/<[a-z]+[^>]*>/g)!;
  assert.deepEqual(
    tags.map((t) => /^<([a-z]+)/.exec(t)![1]),
    ["table", "tbody", "tr", "td", "a", "span", "img", "span"],
  );
  for (const tag of tags) {
    assert.match(tag, /style="all:initial !important;visibility:visible !important;/, tag);
    assert.match(tag, /;display:[a-z-]+ !important/, tag);
    assert.doesNotMatch(tag, / (?:class|id)=/, tag);
    const style = /style="([^"]*)"/.exec(tag)![1]!;
    for (const d of style.split(";")) assert.match(d, / !important$/, d);
  }
  assert.match(row, /max-width:640px !important;margin:0 auto !important/);
  assert.ok(row.length < 3_200, `${row.length} characters`);
});

// The engine's raw path (API, SMTP, batch): a customer's own body. The mark's
// URL or words in it prove nothing.
test("`always`: a body that only mentions the mark still gets it", () => {
  const always = { always: true };
  for (const html of [
    '<div title="utm_medium=powered_by">Hi</div>',
    "<style>.utm_medium=powered_by{}</style><p>Hi</p>",
    `<p>Thanks</p><blockquote>${appendPoweredBy("<p>Hi</p>")}</blockquote>`,
  ]) {
    assert.equal(appendPoweredBy(html), html, "our own bodies: once");
    assert.equal(appendPoweredBy(html, undefined, always).length > html.length, true, html);
  }
  for (const text of [
    "Hi\n?utm_medium=powered_by",
    "Not Sent with Unitpost",
    "> Sent with Unitpost",
  ])
    assert.match(appendPoweredByText(text, always), /\n\nSent with Unitpost\n$/, text);
  const marked = appendPoweredByText("Hi", always);
  assert.equal(appendPoweredByText(marked, always), marked, "the mark itself: once");
});

// The library renders other people's email with any provider, so the mark is
// opt-in: only the Unitpost platform turns it on (from the plan entitlement).
test("renderToHtml / renderToText / render: no mark unless showPoweredBy is true", async () => {
  const { parseTsx } = await import("./codec");
  const { renderToHtml } = await import("./render");
  const { renderToText } = await import("./text");
  const { render, Section, Text } = await import("./react");
  const { createElement: h } = await import("react");
  const doc = parseTsx(`<Section><Text>Hi</Text></Section>`);
  const simple = { ...doc, compositionMode: "simple" as const };
  for (const html of [
    renderToHtml(doc),
    renderToHtml(simple),
    render(h(Section, null, h(Text, null, "Hi"))),
  ]) {
    assert.ok(!html.includes("powered_by"), html);
  }
  assert.ok(!renderToText(doc).includes("Unitpost"));
  assert.ok(renderToHtml(doc, {}, { showPoweredBy: true }).includes("utm_medium=powered_by"));
  assert.ok(renderToHtml(simple, {}, { showPoweredBy: true }).includes("powered_by_simple"));
  assert.ok(renderToText(doc, {}, { showPoweredBy: true }).includes("Unitpost"));
});
