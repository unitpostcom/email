import { test } from "node:test";
import assert from "node:assert/strict";

import { parseTsx } from "./codec";
import { createTemplateLogic } from "./fill";
import { renderToHtml } from "./render";
import { parseDocument, type EmailDocument } from "./schema";
import { textToSimpleDocument } from "./simple-text";
import { renderTemplate } from "./template-language";

// Verifier on #1954: a Design block's plain text (fill.html) rendered as text
// and was escaped as a whole afterwards, so `{{ note | escape }}` in it came
// out escaped twice: "<b>" showed as "&lt;b&gt;" in the inbox. Each value is
// escaped exactly once now; SMS and plain text still escape with `escape`.

function v2(tsx: string): EmailDocument {
  return { ...parseTsx(tsx, parseDocument({ blocks: [] })), language: "v2" };
}

const data = { note: `<b>"Tom" & Jerry</b>` };
const once = "&lt;b&gt;&quot;Tom&quot; &amp; Jerry&lt;/b&gt;";

test("`escape` in a Design block's text escapes once, like the value alone", () => {
  for (const tag of ["{{ note | escape }}", "{{ note }}"]) {
    const doc = v2(
      `<Email><Text>Note: ${tag}</Text><Button href="https://example.com">${tag}</Button><Image src="https://example.com/a.png" alt="${tag}" /></Email>`,
    );
    const html = renderToHtml(doc, {}, { logic: createTemplateLogic(data) });
    assert.ok(!html.includes("&amp;lt;"), `${tag}: escaped twice`);
    assert.ok(!html.includes("<b>"), `${tag}: not escaped at all`);
    assert.equal(html.split(once).length - 1, 3, `${tag}: text, button label and alt each once`);
  }
});

test("`escape` in a Simple email escapes once", () => {
  const doc: EmailDocument = {
    ...textToSimpleDocument("Note: {{ note | escape }}", {}),
    language: "v2",
  };
  const html = renderToHtml(doc, {}, { logic: createTemplateLogic(data) });
  assert.ok(!html.includes("&amp;lt;"), "escaped twice");
  assert.ok(html.includes(once));
});

test("`raw` in a Design block's text stays escaped (unescaped output is for HTML blocks only)", () => {
  const doc = v2(`<Email><Text>{{ note | raw }}</Text></Email>`);
  const html = renderToHtml(doc, {}, { logic: createTemplateLogic(data) });
  assert.ok(html.includes(once));
  assert.ok(!html.includes("<b>"));
});

test("`escape` still escapes plain text and SMS, and a condition reads the escaped value", () => {
  assert.equal(renderTemplate("{{ note | escape }}", data, { output: "text" }).output, once);
  const logic = createTemplateLogic(data);
  logic.fill.html("{{ note | escape }}");
  assert.equal(
    logic.fill.text("{{ note | escape }}"),
    once,
    "the html part leaves no state behind",
  );
  assert.equal(logic.fill.pick([`note | escape == "${once.replace(/"/g, '\\"')}"`]), 0);
});
