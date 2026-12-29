import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDocumentLogic } from "./document-logic";
import { renderDocumentMessage } from "./dynamic";
import { parseDocument, type EmailDocument, type InlineRun } from "./schema";
import { selfContainedRuns } from "./styled-tags";
import { unsubscribeLinkIsConditional } from "./unsubscribe-link";

// An {% if %} around styled words in one line (styled-tags.ts): the line reads
// as it would with no styles, in the HTML, the text part and the check.

const docOf = (content: InlineRun[], extra: Record<string, unknown> = {}): EmailDocument =>
  parseDocument({
    language: "v2",
    blocks: [{ type: "text", id: "t", text: content.map((r) => r.text).join(""), content }],
    ...extra,
  });

const render = (doc: EmailDocument, data: Record<string, unknown>) =>
  renderDocumentMessage({
    doc,
    data,
    html: { baseUrl: "https://example.com", showPoweredBy: false },
    text: true,
  });

const lineOf = (html: string) => {
  const p = /<p\b[^>]*data-?[^>]*>|<p\b[^>]*>/.exec(html)!;
  return html.slice(p.index + p[0].length, html.indexOf("</p>", p.index));
};
const words = (html: string) =>
  lineOf(html)
    .replace(/<[^>]*>/g, "")
    .replaceAll("&nbsp;", "");

test("a label shown only when there is one, in its own colour", () => {
  const doc = docOf([
    { text: "{{ launch.name }}", marks: { bold: true } },
    { text: "{% if launch.offer %} " },
    { text: "{{ launch.offer | upcase }}", marks: { color: "#22a35a", background: "#eefaf2" } },
    { text: "{% endif %}" },
  ]);
  assert.deepEqual(checkDocumentLogic(doc).problems, []);
  const withOffer = render(doc, { launch: { name: "Mix", offer: "30% off" } });
  assert.equal(
    lineOf(withOffer.html!),
    '<strong>Mix</strong> <span style="color:#22a35a;background-color:#eefaf2">30% OFF</span>',
  );
  const without = render(doc, { launch: { name: "Mix" } });
  assert.equal(without.outcome, "rendered");
  assert.equal(lineOf(without.html!), "<strong>Mix</strong>");
  assert.equal(without.text!.trim(), "Mix");
});

test("else, elsif, unless and case carry over a change of style", () => {
  const doc = docOf([
    { text: "{% if n > 9 %}many{% elsif n > 1 %}" },
    { text: "some", marks: { italic: true } },
    { text: "{% else %}" },
    { text: "one", marks: { bold: true } },
    { text: "{% endif %}, {% unless paid %}" },
    { text: "due", marks: { color: "#ff0000" } },
    { text: '{% endunless %}{% case s %}{% when "a" %}' },
    { text: "A", marks: { bold: true } },
    { text: '{% when "b", "c" %}' },
    { text: "BC", marks: { italic: true } },
    { text: "{% else %}?{% endcase %}" },
  ]);
  assert.deepEqual(checkDocumentLogic(doc).problems, []);
  const line = (data: Record<string, unknown>) => lineOf(render(doc, data).html!);
  assert.equal(line({ n: 12, paid: true, s: "a" }), "many, <strong>A</strong>");
  assert.equal(
    line({ n: 3, paid: false, s: "c" }),
    '<em>some</em>, <span style="color:#ff0000">due</span><em>BC</em>',
  );
  assert.equal(line({ n: 1, paid: true, s: "z" }), "<strong>one</strong>, ?");
});

test("a hidden link leaves nothing behind, and what only it reads isn't required", () => {
  const doc = docOf([
    { text: "Hi{% if order.url %} " },
    { text: "Track it", marks: { link: "{{ order.url }}" } },
    { text: "{% endif %}" },
  ]);
  const path = checkDocumentLogic(doc).schema.paths.find((p) => p.path === "order.url");
  assert.ok(path && !path.required);
  const none = render(doc, { order: {} });
  assert.equal(none.outcome, "rendered");
  assert.equal(lineOf(none.html!), "Hi");
  assert.equal(none.text!.trim(), "Hi");
  assert.match(
    render(doc, { order: { url: "https://a.co/1" } }).html!,
    /href="https:\/\/a\.co\/1"/,
  );
});

test("an unsubscribe link only some readers see: the others get our footer", () => {
  const doc = docOf(
    [
      { text: "News{% if vip %} " },
      { text: "Unsubscribe", marks: { link: "{{unsubscribe_url}}" } },
      { text: "{% endif %}" },
    ],
    { category: "marketing" },
  );
  assert.equal(unsubscribeLinkIsConditional(doc), true);
  const send = (vip: boolean) =>
    renderDocumentMessage({
      doc,
      data: { vip, unsubscribe_url: "https://u.example/x" },
      variables: { unsubscribe_url: "https://u.example/x" },
      html: {
        baseUrl: "https://example.com",
        footerVars: { unsubscribe_url: "https://u.example/x" },
      },
      text: true,
    });
  for (const vip of [true, false]) {
    const links = send(vip).html!.match(/href="https:\/\/u\.example\/x"/g) ?? [];
    assert.equal(links.length, 1, `vip ${vip}: one way out`);
  }
});

test("a line that already read on its own is the same array", () => {
  const same: InlineRun[][] = [
    [{ text: "plain" }, { text: "bold", marks: { bold: true } }],
    [{ text: "{% if a %}x{% endif %}" }, { text: "y", marks: { bold: true } }],
    [{ text: "{% raw %}{% if %}{% endraw %}" }, { text: "y" }],
    // Not ours to fix: left for the check to refuse.
    [
      { text: "{% for i in l %}" },
      { text: "{{ i }}", marks: { bold: true } },
      { text: "{% endfor %}" },
    ],
    [{ text: "{% if a %}" }, { text: "never closed" }],
    [{ text: "{% endif %}" }, { text: "never opened" }],
    [{ text: "{{ fir" }, { text: "st }}{% if a %}x{% endif %}" }],
  ];
  for (const runs of same) assert.equal(selfContainedRuns(runs), runs);
});

test("a loop across styles is refused, and so is a tag cut in two, which names the tag", () => {
  for (const [content, says] of [
    [
      [
        { text: "{% for i in l %}" },
        { text: "{{ i }}", marks: { bold: true } },
        { text: "{% endfor %}" },
      ],
      /A \{% for %\} here opens and closes in text with different formatting/,
    ],
    [
      [{ text: "{% if a" }, { text: " %}x{% endif %}", marks: { bold: true } }],
      /cuts the tag `\{% if a %\}` in two\. Give the whole tag one formatting\.$/,
    ],
    [
      [{ text: "Hi {{ first" }, { text: "_name }}", marks: { bold: true } }],
      /cuts the tag `\{\{ first_name \}\}` in two/,
    ],
  ] as const) {
    const { ok, problems } = checkDocumentLogic(docOf(content));
    assert.equal(ok, false);
    assert.equal(problems.length, 1);
    assert.match(problems[0]!.error.message, says);
  }
});

// Dev audit 2026-12-23: a missing "}" in a bold piece also said the {% if %}
// around it, closed in the next piece, is never closed.
test("a tag without its end is named, once, in styles or not", () => {
  const never = /^"\{\{" is never closed with "\}\}"\.$/;
  for (const content of [
    [
      { text: "{% if vip %}Hi " },
      { text: "{{ name }", marks: { bold: true } },
      { text: "{% endif %}" },
    ],
    [{ text: "{% if vip %}Hi {{ name }{% endif %}, see {{ order }}" }],
    [{ text: "Hi {{ name {% if vip %}!{% endif %} {{ order }}" }],
  ]) {
    const { problems } = checkDocumentLogic(docOf(content));
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0]!.error.message, never);
  }
  const tag = checkDocumentLogic(docOf([{ text: "{% if vip Hi {% endif %}" }])).problems;
  assert.match(tag[0]!.error.message, /^"\{%" is never closed with "%\}"/);
});

// Any line, cut into styles anywhere outside a tag, prints the words it prints
// uncut.
test("random lines: cut into styles or not, the same words", () => {
  let seed = 20261222;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const conds = ["a", "b", "n > 2", 's == "x"', "a and not b", "missing"];
  const piece = (depth: number): string[] => {
    const k = rnd(depth > 0 ? 7 : 3);
    if (k === 0) return ["w", "ord ", "é"];
    if (k === 1) return ["{{ n }}"];
    if (k === 2) return [" & ", "{{ s | upcase }}"];
    const body = () => [...piece(depth - 1), ...(rnd(2) ? piece(depth - 1) : [])];
    if (k === 3) return [`{% if ${conds[rnd(6)]} %}`, ...body(), "{% endif %}"];
    if (k === 4)
      return [
        `{% if ${conds[rnd(6)]} %}`,
        ...body(),
        `{% elsif ${conds[rnd(6)]} %}`,
        ...body(),
        "{% else %}",
        ...body(),
        "{% endif %}",
      ];
    if (k === 5) return [`{% unless ${conds[rnd(6)]} %}`, ...body(), "{% endunless %}"];
    return ["{% case s %}", '{% when "x" %}', ...body(), "{% else %}", ...body(), "{% endcase %}"];
  };
  const marks = [undefined, { bold: true }, { italic: true }, { color: "#ff0000" }];
  let rewritten = 0;
  for (let i = 0; i < 4000; i++) {
    const parts = [...piece(3), ...piece(2)];
    const runs: InlineRun[] = [];
    for (const part of parts) {
      if (!runs.length || rnd(3) === 0) runs.push({ text: part, marks: marks[rnd(4)] });
      else runs[runs.length - 1]!.text += part;
    }
    if (selfContainedRuns(runs) !== runs) rewritten++;
    const data = { a: rnd(2) === 0, b: rnd(2) === 0, n: rnd(5), s: rnd(2) ? "x" : "y" };
    const cut = render(docOf(runs), data);
    const whole = render(docOf([{ text: parts.join("") }]), data);
    assert.equal(words(cut.html!), words(whole.html!), JSON.stringify({ runs, data }));
    assert.equal(cut.text, whole.text, JSON.stringify({ runs, data }));
  }
  assert.ok(rewritten > 1000, `${rewritten} lines needed the rewrite`);
});
