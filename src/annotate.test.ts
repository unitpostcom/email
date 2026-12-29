import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ANNOTATION_CLASSES,
  ANNOTATION_SENTINELS,
  annotateHtml,
  hasAnnotations,
  markTag,
  markVariable,
  PREVIEW_ANNOTATION_CSS,
  stripAnnotations,
  withPreviewAnnotationStyles,
} from "./annotate";
import { renderDocumentMessage } from "./dynamic";
import { createTemplateLogic } from "./fill";
import { CORPUS_RENDER, V1_CORPUS } from "./fixtures/template-corpus";
import { renderToHtml } from "./render";
import { parseDocument, type EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";
import { renderToText } from "./text";
import { upgradeToLogic } from "./upgrade";
import { cpuNow } from "./testing/cpu-now";

// In-app preview marks (annotate.ts, ADR-0275): what a preview shows, and the
// line it never crosses. A send renders without them, byte for byte, and the
// send path refuses the option.

const NOW = new Date("2026-12-21T10:00:00Z");

function doc(blocks: unknown[], extra: Record<string, unknown> = {}): EmailDocument {
  return parseDocument({
    version: 1,
    category: "marketing",
    from: "news@acme.test",
    previewText: "",
    theme: {},
    variables: [],
    language: "v2",
    blocks,
    ...extra,
  });
}

// Every kind of mark in one email: values (filled, fallback, missing; contact,
// company, plain), inline tags, Condition and Loop blocks, a value in a link,
// an alt text and an HTML block's table.
const kitchenSink = () =>
  doc([
    { type: "heading", id: "h", text: "Hi {{ first_name | default: 'there' }}" },
    { type: "text", id: "plan", text: "Plan: {{ contact.plan }} · {{ order.number }}" },
    { type: "text", id: "addr", text: "{{ company_address }}" },
    {
      type: "text",
      id: "inline",
      text: "{% if vip %}VIP{% else %}Regular{% endif %} · {% for t in tags %}{{ t }} {% endfor %}",
    },
    {
      type: "condition",
      id: "cond",
      branches: [
        { if: "vip", children: [{ type: "text", id: "c1", text: "Thanks for being VIP" }] },
        { children: [{ type: "text", id: "c2", text: "Upgrade today" }] },
      ],
    },
    {
      type: "loop",
      id: "loop",
      each: "items",
      as: "item",
      children: [{ type: "text", id: "l1", text: "{{ item.title }}" }],
    },
    { type: "button", id: "b", text: "Open {{ first_name }}", href: "{{ url }}" },
    {
      type: "image",
      id: "i",
      src: "https://img.acme.test/a.png",
      alt: "Photo of {{ first_name }}",
    },
    {
      type: "html",
      id: "code",
      html: '<table><tr>{% for i in items %}<td>{{ i.title }}</td>{% endfor %}</tr></table><a href="{{ url }}">go</a>',
    },
  ]);

const DATA = {
  first_name: "Ada",
  vip: true,
  tags: ["a", "b"],
  items: [{ title: "Shirt" }, { title: "Tote" }],
  url: "https://acme.test/x?a=1&b=2",
  company_address: "1 Main St, Oslo",
  contact: { first_name: "Ada", plan: "pro" },
  order: { number: "1042" },
};

function preview(d: EmailDocument, data: Record<string, unknown>, annotate: boolean) {
  return renderDocumentMessage({
    doc: d,
    subject: "Hi {{ first_name }}",
    data,
    html: { showPoweredBy: false },
    logic: { onMissing: "keep", now: NOW },
    annotate,
  });
}

// 2026-12-22: a card showed `{% if launch.medal %}` inside each line, which
// moved the words onto extra lines the email doesn't have.
test("asLaidOut: a card's marks add no words and no height to the email", () => {
  const words = (html: string) =>
    html
      .replace(/<div class="up-logic-tab"[\s\S]*?<\/div>/g, "")
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ");
  for (const data of [DATA, { ...DATA, vip: false, items: [], tags: [] }]) {
    const card = (annotate: boolean | { asLaidOut: true }) =>
      renderDocumentMessage({
        doc: kitchenSink(),
        data,
        html: { showPoweredBy: false },
        logic: { onMissing: "keep", now: NOW },
        annotate,
      }).html!;
    const marked = card({ asLaidOut: true });
    assert.equal(words(marked), words(card(false)));
    assert.match(marked, /class="up-var"/);
    assert.match(marked, /class="up-logic" data-kind="condition" data-state="taken"/);
    assert.ok(!marked.includes('data-state="skipped"') && !marked.includes("up-tag"));
  }
  assert.match(preview(kitchenSink(), DATA, true).html!, /class="up-tag"/);
});

test("values are marked by kind and state; missing ones keep their tag in a chip", () => {
  const { html = "" } = preview(kitchenSink(), { ...DATA, first_name: undefined }, true);
  // A fallback, the person's own value under contact.*, a company detail.
  assert.match(
    html,
    /<span class="up-var" data-kind="contact" data-state="fallback" data-path="first_name" title="\{\{ first_name \| default: &#39;there&#39; \}\}">there<\/span>/,
  );
  assert.match(
    html,
    /<span class="up-var" data-kind="contact" data-state="filled" data-path="contact.plan"[^>]*>pro<\/span>/,
  );
  assert.match(
    html,
    /<span class="up-var" data-kind="plain" data-state="filled" data-path="order.number"[^>]*>1042<\/span>/,
  );
  assert.match(
    html,
    /<span class="up-var" data-kind="company" data-state="filled" data-path="company_address"[^>]*>1 Main St, Oslo<\/span>/,
  );
  // Missing (kept as written): the tag itself inside the chip.
  assert.match(
    html,
    /<span class="up-var" data-kind="contact" data-state="missing" data-path="first_name"[^>]*>\{\{ first_name \}\}<\/span>/,
  );
});

test("inline tags show which branch held and how many times a loop ran", () => {
  const { html = "" } = preview(kitchenSink(), DATA, true);
  assert.match(
    html,
    /<span class="up-tag" data-tag="if" data-state="taken"[^>]*>.*?if.*?<\/span>VIP/,
  );
  assert.match(html, /<span class="up-tag" data-tag="endif" data-state="end"/);
  assert.match(
    html,
    /<span class="up-tag" data-tag="for" data-state="taken" title="\{% for t in tags %\} · repeats 2 times">/,
  );
  assert.match(html, /<span class="up-tag-note">· 2 items<\/span>/);
  const regular = preview(kitchenSink(), { ...DATA, vip: false }, true).html ?? "";
  assert.match(
    regular,
    /<span class="up-tag" data-tag="else" data-state="taken"[^>]*>.*?<\/span>Regular/,
  );
});

test("Condition and Loop blocks are framed with their branch and item count", () => {
  const { html = "" } = preview(kitchenSink(), DATA, true);
  assert.match(
    html,
    /<div class="up-logic" data-kind="condition" data-state="taken" data-branch="0" data-branches="2"><div class="up-logic-tab" title="If vip">/,
  );
  assert.match(html, /<div class="up-logic" data-kind="loop" data-state="taken" data-count="2">/);
  assert.match(html, /For every item in<\/span> <span class="up-logic-expr">items<\/span>/);
  const empty = preview(kitchenSink(), { ...DATA, vip: false, items: [] }, true).html ?? "";
  assert.match(
    empty,
    /data-kind="condition" data-state="taken" data-branch="1"[^>]*><div class="up-logic-tab" title="Otherwise">/,
  );
  assert.match(empty, /data-kind="loop" data-state="skipped" data-count="0"/);
  // A Condition whose branches all fail still shows where it is.
  const none = doc([
    {
      type: "condition",
      id: "c",
      branches: [{ if: "vip", children: [{ type: "text", id: "t", text: "x" }] }],
    },
  ]);
  const skipped = preview(none, {}, true).html ?? "";
  assert.match(skipped, /data-kind="condition" data-state="skipped" data-branch="-1"/);
  assert.match(skipped, /· nothing shows/);
});

test("a link, an alt text, a table between rows and the subject keep no mark", () => {
  const r = preview(kitchenSink(), DATA, true);
  const html = r.html ?? "";
  assert.ok(!hasAnnotations(html), "no sentinel survives");
  assert.match(html, /href="https:\/\/acme.test\/x\?a=1&amp;b=2"/);
  assert.match(html, /href="https:\/\/acme.test\/x\?a=1&amp;b=2">go<\/a>/);
  assert.match(html, /alt="Photo of Ada"/);
  // Between <tr> and <td> a span would be moved out of the table: dropped there.
  assert.match(html, /<tr><td>/);
  assert.doesNotMatch(html, /<tr>(?!<td>)[^<]*<span class="up-tag"/);
  // Inside a cell the value is marked.
  assert.match(html, /<td><span class="up-var"[^>]*>Shirt<\/span><\/td>/);
  assert.equal(r.subject, "Hi Ada");
});

test("marks are the only difference: removed, the HTML is the send's, byte for byte", () => {
  const cases: Record<string, unknown>[] = [
    DATA,
    { ...DATA, vip: false, items: [] },
    { ...DATA, first_name: undefined, url: undefined },
    {},
  ];
  for (const data of cases) {
    for (const d of [kitchenSink(), { ...kitchenSink(), compositionMode: "simple" as const }]) {
      const plain = createTemplateLogic(data, { onMissing: "keep", now: NOW });
      const marked = createTemplateLogic(data, { onMissing: "keep", now: NOW, annotate: true });
      const a = renderToHtml(d, {}, { logic: plain });
      const b = renderToHtml(d, {}, { logic: marked });
      assert.ok(hasAnnotations(b), "the preview session marks");
      assert.equal(stripAnnotations(b), a);
      assert.deepEqual(marked.session.missing, plain.session.missing);
      assert.deepEqual(marked.session.warnings, plain.session.warnings);
      // The text part never carries one.
      plain.session.startPart();
      marked.session.startPart();
      assert.equal(
        stripAnnotations(renderToText(d, {}, { logic: marked })),
        renderToText(d, {}, { logic: plain }),
      );
    }
  }
});

test("a preview reports what the send reports: outcome, missing, warnings, subject, text", () => {
  for (const data of [DATA, { ...DATA, first_name: undefined }, {}]) {
    const a = renderDocumentMessage({
      doc: kitchenSink(),
      subject: "Hi {{ first_name }}",
      data,
      logic: { onMissing: "keep", now: NOW },
    });
    const b = renderDocumentMessage({
      doc: kitchenSink(),
      subject: "Hi {{ first_name }}",
      data,
      logic: { onMissing: "keep", now: NOW },
      annotate: true,
    });
    assert.equal(b.outcome, a.outcome);
    assert.deepEqual(b.missing, a.missing);
    assert.deepEqual(b.warnings, a.warnings);
    assert.equal(b.subject, a.subject);
    assert.equal(b.text, a.text);
    assert.notEqual(b.html, a.html);
  }
});

test("a lenient render (a thumbnail without a session) marks too, a legacy document included", () => {
  const html = renderToHtml(kitchenSink(), {}, { annotate: true });
  assert.ok(!hasAnnotations(html));
  assert.match(html, /class="up-var" data-kind="contact" data-state="missing"/);
  const legacy = doc(
    [{ type: "text", id: "t", text: "Hi {{first_name}}, {{ shop }} {% if x %}" }],
    {
      language: undefined,
    },
  );
  const v1 = renderToHtml(legacy, { first_name: "Ada" }, { annotate: true });
  assert.match(
    v1,
    /<span class="up-var" data-kind="contact" data-state="filled" data-path="first_name"[^>]*>Ada<\/span>/,
  );
  assert.match(
    v1,
    /<span class="up-var" data-kind="plain" data-state="missing" data-path="shop"[^>]*>\{\{ shop \}\}<\/span>/,
  );
  assert.match(v1, /<span class="up-tag" data-tag="if"/);
  // Without the option, the legacy render is untouched.
  assert.equal(
    renderToHtml(legacy, { first_name: "Ada" }),
    stripAnnotations(renderToHtml(legacy, { first_name: "Ada" }, { logic: undefined })),
  );
  assert.doesNotMatch(renderToHtml(legacy, { first_name: "Ada" }), /up-var|up-tag/);
});

test("a declared contact variable gets the person icon; any other bare name is plain", () => {
  const d = doc([{ type: "text", id: "t", text: "{{ plan }} {{ coupon }}" }], {
    variables: [{ name: "plan", source: "contact" }],
  });
  const html = preview(d, { plan: "pro", coupon: "X1" }, true).html ?? "";
  assert.match(html, /data-kind="contact" data-state="filled" data-path="plan"/);
  assert.match(html, /data-kind="plain" data-state="filled" data-path="coupon"/);
  const told = renderDocumentMessage({
    doc: d,
    data: { plan: "pro", coupon: "X1" },
    annotate: { isContactField: (k) => k === "coupon" },
  }).html;
  assert.match(told ?? "", /data-kind="contact" data-state="filled" data-path="coupon"/);
});

test("annotateHtml drops marks in comments, raw text and tags, and never opens what it can't close", () => {
  const v = markVariable("Ada", {
    path: "first_name",
    state: "filled",
    written: "{{ first_name }}",
  });
  const t = markTag({ written: "{% if x %}", state: "taken" });
  const html =
    `<html><head><title>${v}</title><style>.a{content:"${v}"}</style></head><body>` +
    `<!--[if mso]>${v}<![endif]--><a title="${v}">${v}</a>${t}` +
    `${markVariable("<b>raw</b>", { path: "x", state: "filled", written: "{{ x | raw }}" })}` +
    `\uFDD2 stray \uFDD0 no end</body></html>`;
  const out = annotateHtml(html);
  assert.ok(!hasAnnotations(out));
  assert.match(out, /<title>Ada<\/title>/);
  assert.match(out, /content:"Ada"/);
  assert.match(out, /<!--\[if mso\]>Ada<!\[endif\]-->/);
  assert.match(out, /<a title="Ada"><span class="up-var"[^>]*>Ada<\/span><\/a>/);
  assert.match(out, /<span class="up-tag" data-tag="if"/);
  // Markup a value printed is left as it is, unwrapped.
  assert.match(out, /<b>raw<\/b>/);
  assert.equal((out.match(/<span/g) ?? []).length, (out.match(/<\/span>/g) ?? []).length);
});

test("annotateHtml is linear: long runs of < and of unclosed marks finish at once", () => {
  for (const input of [
    "<".repeat(200_000),
    "\uFDD0".repeat(50_000),
    `<a title="${"\uFDD3x".repeat(50_000)}`,
    `<style>${"\uFDD0".repeat(50_000)}`,
  ]) {
    const started = cpuNow();
    annotateHtml(input);
    stripAnnotations(input);
    assert.ok(cpuNow() - started < 1000, `took ${cpuNow() - started} ms`);
  }
});

test("the preview stylesheet goes in the head, and only where a frame adds it", () => {
  const html = withPreviewAnnotationStyles(
    "<html><head><title></title></head><body>x</body></html>",
  );
  assert.match(html, /<style data-up-preview>[\s\S]*\.up-var[\s\S]*<\/style><\/head>/);
  assert.equal(withPreviewAnnotationStyles("<p>x</p>").startsWith("<style data-up-preview>"), true);
  // No fixed colour of the email's own: the chip is a tint of the text's colour.
  assert.match(PREVIEW_ANNOTATION_CSS, /currentColor 10%/);
  const sent = renderToHtml(kitchenSink(), {}, {});
  assert.doesNotMatch(sent, /data-up-preview/);
});

// ---- the line a preview never crosses ------------------------------------------

const MARK_RE = new RegExp(
  `[${ANNOTATION_SENTINELS.join("")}]|class="(?:${ANNOTATION_CLASSES.join("|")})`,
);

function assertUnmarked(label: string, parts: (string | undefined)[]): void {
  for (const part of parts) {
    if (part === undefined) continue;
    assert.doesNotMatch(part, MARK_RE, label);
  }
}

test("annotate never reaches a send: the corpus through the send path carries no mark", () => {
  const logicDocs = [kitchenSink(), { ...kitchenSink(), compositionMode: "simple" as const }];
  let checked = 0;
  for (const c of V1_CORPUS) {
    const up = upgradeToLogic({ doc: c.doc, subject: c.subject });
    for (const [d, subject] of [
      [c.doc, c.subject],
      [up.doc, up.subject ?? c.subject],
    ] as const) {
      for (const data of c.data) {
        for (const preview of [false, true]) {
          const r = renderTemplateForSend({
            doc: d,
            subject,
            fromName: c.fromName,
            provided: data.provided,
            contact: data.contact,
            defaults: data.defaults,
            html: CORPUS_RENDER.html,
            text: CORPUS_RENDER.text,
            preview,
          });
          assertUnmarked(`${c.name} (preview: ${preview})`, [
            r.html,
            r.text,
            r.subject,
            r.fromName,
          ]);
          checked++;
        }
      }
    }
  }
  for (const d of logicDocs) {
    for (const preview of [false, true]) {
      const { contact, ...provided } = DATA;
      const r = renderTemplateForSend({
        doc: d,
        subject: "Hi {{ first_name }}",
        provided,
        contact,
        html: CORPUS_RENDER.html,
        text: CORPUS_RENDER.text,
        preview,
      });
      assert.equal(r.outcome, "rendered");
      assertUnmarked(`kitchen sink (preview: ${preview})`, [r.html, r.text, r.subject]);
      checked++;
    }
  }
  assert.ok(checked > 50, `checked ${checked}`);
});

test("the send path refuses annotate, even past the type", () => {
  const base = {
    doc: kitchenSink(),
    subject: "Hi",
    provided: DATA,
    text: CORPUS_RENDER.text,
  };
  assert.throws(
    () =>
      renderTemplateForSend({
        ...base,
        html: { ...CORPUS_RENDER.html, annotate: true } as typeof CORPUS_RENDER.html,
      }),
    /in-app previews only/,
  );
  assert.throws(
    () =>
      renderTemplateForSend({
        ...base,
        html: CORPUS_RENDER.html,
        logic: { annotate: true } as Record<string, never>,
      }),
    /in-app previews only/,
  );
});
