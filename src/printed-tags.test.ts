import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SECTION_LAYOUTS } from "./layouts";
import { inlineTagNote, printedTagNote, printedTags, withOurTags } from "./printed-tags";
import { SAMPLE_TEMPLATES } from "./samples";
import { parseDocument } from "./schema";
import { cpuNow } from "./testing/cpu-now";

const html = (source: string) =>
  parseDocument({ blocks: [{ type: "html", id: "h1", html: source }] });
const text = (source: string) =>
  parseDocument({ blocks: [{ type: "text", id: "t1", text: source }] });
const found = (source: string) => printedTags(html(source)).map((t) => [t.tag, t.write]);

describe("another tool's merge tags print as written", () => {
  it("each kind, with what to write here", () => {
    for (const [source, tag, write] of [
      ["<p>Hi *|FNAME|*</p>", "*|FNAME|*", "{{ first_name }}"],
      ["<p>*|LNAME|*</p>", "*|LNAME|*", "{{ last_name }}"],
      ['<a href="*|UNSUB|*">Leave</a>', "*|UNSUB|*", "{{ unsubscribe_url }}"],
      ["<p>*|LIST:ADDRESS|*</p>", "*|LIST:ADDRESS|*", "{{ company_address }}"],
      ["<p>*|PLAN|*</p>", "*|PLAN|*", "{{ plan }}"],
      ["<p>*|IF:FNAME|*</p>", "*|IF:FNAME|*", null],
      ["<p>Hi %FIRST_NAME%,</p>", "%FIRST_NAME%", "{{ first_name }}"],
      ["<p>Hi %first_name%,</p>", "%first_name%", "{{ first_name }}"],
      ["<p>Hi %name%!</p>", "%name%", "{{ name }}"],
      ["<p>Hi %firstName%</p>", "%firstName%", "{{ first_name }}"],
      ['<a href="*|ARCHIVE|*">View online</a>', "*|ARCHIVE|*", null],
      ["<p>%view_in_browser%</p>", "%view_in_browser%", null],
      ["<p>Hi %%FirstName%%</p>", "%%FirstName%%", "{{ first_name }}"],
      ["<p>%recipient.plan%</p>", "%recipient.plan%", "{{ plan }}"],
      ["<p>[[first_name]]</p>", "[[first_name]]", "{{ first_name }}"],
      [
        "<p>[%first_name | default:there%]</p>",
        "[%first_name | default:there%]",
        "{{ first_name }}",
      ],
      ["<p>Hi {first_name}</p>", "{first_name}", "{{ first_name }}"],
      ["<p>Hi {$name}</p>", "{$name}", "{{ name }}"],
    ] as const)
      assert.deepEqual(found(source), [[tag, write]], source);
  });

  it("at the edge of a paragraph, a cell or a line, whatever the next one starts with", () => {
    const tag = [["%FNAME%", "{{ first_name }}"]];
    for (const source of [
      "<p>Hi %FNAME%</p><p>1 Test Street</p>",
      "<p>Dear friend</p><p>%FNAME%, welcome</p>",
      "<table><tr><td>Name</td><td>%FNAME%</td><td>Berlin</td></tr></table>",
      "Hi %FNAME%<br>Welcome",
      "Hi %FNAME%<br/>Welcome",
      "<h1>%FNAME%</h1>Welcome",
      "<ul><li>One</li><li>%FNAME%</li><li>Two</li></ul>",
      '<DIV class="a">Hi %FNAME%</DIV><DIV class="b">Welcome</DIV>',
    ])
      assert.deepEqual(found(source), tag, source);
    assert.deepEqual(found("<p>Plan</p><p>{plan}</p>"), [["{plan}", "{{ plan }}"]]);
    assert.deepEqual(found("<p>Hi</p><p>[[name]]</p><p>x</p>"), [["[[name]]", "{{ name }}"]]);
  });

  it("bold or a link inside a tag doesn't hide it, and inside a word makes none", () => {
    assert.deepEqual(found("<p>Hi %FNA<b>ME</b>%</p>"), [["%FNAME%", "{{ first_name }}"]]);
    assert.deepEqual(found("<p>Hi <b>{first</b>_name}</p>"), [
      ["{first_name}", "{{ first_name }}"],
    ]);
    assert.deepEqual(found("<p>50<b>%off and 20%</b>more</p>"), []);
    assert.deepEqual(found("<p>Save 50%</p><p>today, 20%</p><p>tomorrow</p>"), []);
  });

  it("code shown to a reader is left alone", () => {
    assert.deepEqual(found("<p>Write <code>*|FNAME|*</code></p><pre>{first_name}</pre>"), []);
    const markdown = (source: string) =>
      printedTags(parseDocument({ blocks: [{ type: "markdown", id: "m1", markdown: source }] }));
    assert.deepEqual(markdown("Write `*|FNAME|*` or\n\n```\n{first_name}\n```\n"), []);
    assert.equal(markdown("Hi *|FNAME|*").length, 1);
  });

  it("the subject and the preview text too, each tag once, with or without template logic", () => {
    for (const language of ["v1", "v2"] as const) {
      const doc = parseDocument({
        language,
        previewText: "For *|LNAME|*",
        blocks: [
          { type: "text", id: "t1", text: "*|FNAME|* and *|FNAME|*" },
          { type: "button", id: "b1", text: "Go", href: "*|UNSUB|*" },
        ],
      });
      assert.deepEqual(
        printedTags(doc, { subject: "Hi *|FNAME|*" }).map((t) => t.tag),
        ["*|FNAME|*", "*|LNAME|*", "*|UNSUB|*"],
      );
    }
  });

  it("nothing for our own tags, prices, encoded addresses, code samples, CSS and scripts", () => {
    for (const ok of [
      "<p>{{ first_name }} {% if vip %}a{% endif %} {{ total | money: 'USD' }}</p>",
      "<p>Save 50% today, 20% tomorrow. 100%.</p>",
      '<a href="https://example.com/?q=%E2%82%AC%20A&x=%CC%81BC%20">x</a>',
      "<p>https://example.com/a%20B%20C</p>",
      "<p>50% off and 20% more</p>",
      "<p>50%off and 20%more, 5%-10% less, 100%cotton%</p>",
      "<p>Up to 50 % off % today</p>",
      "<p>https://example.com/my%20name%20here and x%20name%</p>",
      "<p>https://example.com/caf%c3%a9%20bar?q=%name%&amp;b=%ab%cd%ef%</p>",
      "<p>GET /users/{id}</p>",
      '<style>a{color}.x{y}</style><p style="x:{y}">Hi</p>',
      "<p>A | B * C | D</p>",
      "<p>[1] [[]] [ ] [see note]</p>",
    ])
      assert.deepEqual(found(ok), [], ok);
    const code = parseDocument({
      blocks: [{ type: "code", id: "c1", code: "*|FNAME|* %FIRST_NAME% {plan}" }],
    });
    assert.deepEqual(printedTags(code), []);
  });

  it("no sample template or section has one", () => {
    for (const t of SAMPLE_TEMPLATES)
      assert.deepEqual(printedTags(parseDocument(t.design), { subject: t.subject }), [], t.name);
    for (const s of SECTION_LAYOUTS)
      assert.deepEqual(printedTags(parseDocument(s.build())), [], s.key);
  });

  it("says what to write, or that nothing here says it", () => {
    const [a, b] = printedTags(text("*|FNAME|* *|ARCHIVE:X|*"));
    assert.equal(
      printedTagNote(a!),
      "`*|FNAME|*` prints as written. For the value, write `{{ first_name }}`.",
    );
    assert.match(printedTagNote(b!), /another tool's tag/);
  });

  it("finds another tool's date codes, and writes them in ours", () => {
    const logic = (t: string) => ({ ...text(t), language: "v2" as const });
    const [a, b] = printedTags(
      logic(`{{ day | date: "MMMM D, YYYY" }} {{ day | date: 'l jS F' }}`),
    );
    assert.equal(
      printedTagNote(a!),
      '`date: "MMMM D, YYYY"` prints those letters, not the date. Write `date: "%B %-d, %Y"`.',
    );
    assert.equal(b!.write, 'date: "%B %-d, %Y"');
    assert.deepEqual(
      printedTags(logic('{{ day | date: "%B %-d" }} {{ day | date: "long" }} {{ day | date: f }}')),
      [],
    );
  });

  it("an inline send says its tags go out as written, except the unsubscribe link", () => {
    assert.match(
      inlineTagNote(["<p>Hi {{ first_name }}</p>"])!,
      /^tags_sent_as_written: `\{\{ first_name \}\}` is sent as written/,
    );
    assert.match(inlineTagNote([null, "", "{% if vip %}Hi{% endif %}"])!, /`\{% if vip %\}`/);
    for (const fine of ['<a href="{{unsubscribe_url}}">x</a>', "100% {ok} {{}} {% %}", "{ {a} }"])
      assert.equal(inlineTagNote([fine]), null, fine);
    const start = cpuNow();
    for (const s of ["{{", "{{ ", "{%", "{% a", "{{a}"]) inlineTagNote([s.repeat(200_000)]);
    assert.ok(cpuNow() - start < 1_000);
  });

  it("long hostile text costs no more than reading it", () => {
    const n = 40_000;
    for (const [name, source] of [
      ["stars", "*|".repeat(n)],
      ["percents", "%A".repeat(n)],
      ["double percents", "%%a".repeat(n)],
      ["squares", "[[a".repeat(n)],
      ["square percents", "[%a ".repeat(n)],
      ["braces", "{ a".repeat(n)],
      ["spaces", "{" + " ".repeat(n)],
      ["square spaces", "[[" + " ".repeat(n)],
      ["dates", '| date: "'.repeat(n)],
      ["date spaces", "|" + " ".repeat(n)],
    ] as const) {
      const doc = text(source);
      const start = cpuNow();
      printedTags(doc);
      const ms = cpuNow() - start;
      assert.ok(ms < 1_000, `${name}: ${Math.round(ms)} ms`);
    }
  });
});

it("tags that can mean only one thing become ours, the rest stay", () => {
  assert.equal(
    withOurTags("Hi *|FNAME|* %LAST_NAME%, [[email]]: *|PHONE|*, 50% off, 20%, *|IF:FNAME|*"),
    "Hi {{ first_name }} {{ last_name }}, {{ email }}: *|PHONE|*, 50% off, 20%, *|IF:FNAME|*",
  );
  assert.equal(
    withOurTags('<a href="*|UNSUB|*">Unsubscribe</a> <a href="https://a.co/%E2%80%93">x</a>'),
    '<a href="{{ unsubscribe_url }}">Unsubscribe</a> <a href="https://a.co/%E2%80%93">x</a>',
  );
});
