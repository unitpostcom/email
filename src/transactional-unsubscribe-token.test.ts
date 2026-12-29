// The transactional-template refusal (prepareSend, ADR-0269 Decisions
// 2026-12-18): a transactional template is refused when it would RENDER
// {{unsubscribe_url}}. Each case is checked against what the send renders
// (renderTemplateForSend), so the check and the engine can't disagree.
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderTemplateForSend } from "./template-send";
import { parseDocument, type EmailDocument } from "./schema";
import {
  documentMentionsUnsubscribeToken,
  templateRendersUnsubscribeToken,
  transactionalUnsubscribeProblem,
  UNSUBSCRIBE_SEND_TEXT,
  withoutUnevaluatedTemplateText,
} from "./unsubscribe-link";
import { cpuNow } from "./testing/cpu-now";

function doc(language: "v1" | "v2", blocks: unknown[]): EmailDocument {
  return parseDocument({
    version: 1,
    category: "transactional",
    language,
    theme: {},
    variables: [],
    blocks,
  });
}
const html = (h: string) => ({ type: "html", id: "h", html: h });
const text = (t: string) => ({ type: "text", id: "t", text: t });

// Does the send itself stop on the token (no link minted on transactional)?
function sendFails(d: EmailDocument, subject = "Hi"): boolean {
  const r = renderTemplateForSend({ doc: d, subject, provided: {}, html: {}, text: {} });
  return r.outcome === "missing_data" && r.missing.includes("unsubscribe_url");
}

const cases: [name: string, d: EmailDocument, subject: string, refused: boolean][] = [
  [
    "v2 with a line break in the tag",
    doc("v2", [html('<a href="{{\n unsubscribe_url\n}}">Unsubscribe</a>')]),
    "Hi",
    true,
  ],
  [
    "v1 with a line break in the tag",
    doc("v1", [html('<a href="{{\nunsubscribe_url\n}}">Unsubscribe</a>')]),
    "Hi",
    true,
  ],
  [
    "v2 raw block in HTML",
    doc("v2", [html("<p>{% raw %}{{unsubscribe_url}}{% endraw %}</p>")]),
    "Hi",
    false,
  ],
  [
    "v2 raw block, trimmed tags",
    doc("v2", [text("Use {%- raw -%}{{ unsubscribe_url }}{%- endraw -%}")]),
    "Hi",
    false,
  ],
  [
    "v2 comment tag",
    doc("v2", [text("Hi {% comment %}{{unsubscribe_url}}{% endcomment %}")]),
    "Hi",
    false,
  ],
  [
    "v2 raw block in the subject",
    doc("v2", [text("Hi")]),
    "{% raw %}{{unsubscribe_url}}{% endraw %}",
    false,
  ],
  ["v2 prose mention", doc("v2", [text("Leave at {{unsubscribe_url}}")]), "Hi", true],
  ["v2 link", doc("v2", [html('<a href="{{unsubscribe_url}}">Leave</a>')]), "Hi", true],
  [
    "v2 link with the raw filter",
    doc("v2", [html('<a href="{{unsubscribe_url | raw}}">Leave</a>')]),
    "Hi",
    true,
  ],
  [
    "v2 mention after a raw block",
    doc("v2", [text("{% raw %}x{% endraw %} {{unsubscribe_url}}")]),
    "Hi",
    true,
  ],
  // An HTML comment is filled like anywhere else (and Outlook shows a
  // conditional comment's body), so it is still refused.
  ["v2 HTML comment", doc("v2", [html("<p>Hi</p><!-- {{unsubscribe_url}} -->")]), "Hi", true],
  [
    "v2 Outlook comment",
    doc("v2", [html('<!--[if mso]><a href="{{unsubscribe_url}}">x</a><![endif]-->')]),
    "Hi",
    true,
  ],
  ["v2 subject mention", doc("v2", [text("Hi")]), "Leave: {{unsubscribe_url}}", true],
  // v1 has no raw blocks: every mention is filled.
  [
    "v1 raw-looking block",
    doc("v1", [html("<p>{% raw %}{{unsubscribe_url}}{% endraw %}</p>")]),
    "Hi",
    true,
  ],
  ["v1 prose mention", doc("v1", [text("Leave at {{unsubscribe_url}}")]), "Hi", true],
];

for (const [name, d, subject, refused] of cases) {
  test(`transactional template, ${name}: ${refused ? "refused" : "sent"}`, () => {
    assert.equal(templateRendersUnsubscribeToken(d, subject), refused);
    assert.equal(sendFails(d, subject), refused);
  });
}

test("the marketing footer rule's scan still sees every mention", () => {
  const d = doc("v2", [html("<p>{% raw %}{{unsubscribe_url}}{% endraw %}</p>")]);
  assert.equal(documentMentionsUnsubscribeToken(d), true);
});

test("withoutUnevaluatedTemplateText: what's left, and unclosed text kept as written", () => {
  assert.equal(withoutUnevaluatedTemplateText("a{% raw %}{{x}}{% endraw %}b"), "ab");
  assert.equal(withoutUnevaluatedTemplateText('{{ "{% raw %}" }}{{u}}'), '{{ "{% raw %}" }}{{u}}');
  assert.equal(withoutUnevaluatedTemplateText("a{% raw %}{{x}}"), "a{% raw %}{{x}}");
  assert.equal(withoutUnevaluatedTemplateText("a{% if x"), "a{% if x");
  assert.equal(withoutUnevaluatedTemplateText("{% if a %}b{% endif %}"), "{% if a %}b{% endif %}");
  // Linear: many openers with no closer return quickly.
  const t0 = cpuNow();
  withoutUnevaluatedTemplateText("{% raw %}".repeat(20000));
  withoutUnevaluatedTemplateText("{{ a }}{%".repeat(20000));
  assert.ok(cpuNow() - t0 < 1000);
});

// Promotion review F4-3: one checker, the send's words, for every earlier
// surface (the type switch, publish, the test send, automation validate).
test("transactionalUnsubscribeProblem: the send's refusal, or null", () => {
  const withLink = doc("v2", [text("Leave at {{unsubscribe_url}}")]);
  assert.equal(
    transactionalUnsubscribeProblem(withLink, "Hi"),
    UNSUBSCRIBE_SEND_TEXT.transactionalTemplate,
  );
  // The subject counts too, as at the send.
  assert.equal(
    transactionalUnsubscribeProblem(doc("v2", [text("Hi")]), "Leave: {{unsubscribe_url}}"),
    UNSUBSCRIBE_SEND_TEXT.transactionalTemplate,
  );
  // A marketing template fills it: never refused.
  assert.equal(transactionalUnsubscribeProblem({ ...withLink, category: "marketing" }, "Hi"), null);
  // A transactional template without it, or with it only where it's never filled.
  assert.equal(transactionalUnsubscribeProblem(doc("v2", [text("Hi")]), "Hi"), null);
  assert.equal(
    transactionalUnsubscribeProblem(
      doc("v2", [html("<p>{% raw %}{{unsubscribe_url}}{% endraw %}</p>")]),
      "Hi",
    ),
    null,
  );
});
