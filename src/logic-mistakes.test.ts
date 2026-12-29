import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseTsxDocument } from "./codec";
import { checkDocumentLogic } from "./document-logic";
import { V1_CORPUS } from "./fixtures/template-corpus";
import { SECTION_LAYOUTS } from "./layouts";
import { documentLogicMistakes } from "./logic-mistakes";
import { SAMPLE_TEMPLATES } from "./samples";
import { parseDocument, type EmailDocument } from "./schema";
import { parseSimpleText } from "./simple-text";
import { LOGIC_MISTAKES, PRICE_TEXT_RULE, templateLanguageGuide } from "./template-language";
import { renderTemplateForSend } from "./template-send";
import { upgradeToLogic } from "./upgrade";
import { cpuNow } from "./testing/cpu-now";

const design = (body: string, more: Partial<EmailDocument> = {}): EmailDocument => ({
  ...parseTsxDocument(`<Email>${body}</Email>`).doc,
  language: "v2",
  ...more,
});
const text = (s: string) => `<Text>${s}</Text>`;
const when = (c: string) => `<Condition if="${c}">${text("A")}</Condition>`;
const loop = (s: string) => `<Loop each="items" as="item">${text(s)}</Loop>`;

const DATA = {
  plan: "free",
  vip: false,
  total: 10,
  first_name: "Ben",
  items: [{ title: "Tea" }],
};
const printed = (doc: EmailDocument, provided: Record<string, unknown> = DATA): string => {
  const r = renderTemplateForSend({
    doc,
    subject: "s",
    provided,
    contact: {},
    defaults: {},
    html: { footerVars: {} },
    text: {},
  });
  assert.equal(r.outcome, "rendered", JSON.stringify(r.missing));
  return (r.text ?? "").trim();
};
/** What a save says: the refusal, or the notes on what it accepts. */
const said = (body: string): { refused: boolean; message: string } => {
  let doc: EmailDocument;
  try {
    doc = design(body);
  } catch (e) {
    return { refused: true, message: (e as Error).message };
  }
  const check = checkDocumentLogic(doc);
  return check.ok
    ? {
        refused: false,
        message: documentLogicMistakes(doc)
          .map((m) => m.message)
          .join("\n"),
      }
    : { refused: true, message: check.problems[0]!.error.message };
};

const CELL = `<Column>${text("A")}</Column>`;
const PRO = `<Branch if="plan == 'pro'">${text("PRO")}</Branch>`;

// Every row of the list: what is written out of habit, what the save has to
// say about it, and what to write, with what that prints for DATA.
const CASES: Record<string, { wrong: [string, RegExp][]; right: [string, string][] }> = {
  otherwise: {
    wrong: [
      [
        `<Condition>${PRO}<Branch if="Otherwise">${text("B")}</Branch></Condition>`,
        /nobody sees.*last <Branch> with no `if`/,
      ],
      [text("{% if else %}B{% endif %}"), /nobody sees.*{% else %}/],
      [text("{% case plan %}{% when 'pro' %}A{% when else %}B{% endcase %}"), /write {% else %}/],
    ],
    right: [
      [`<Condition>${PRO}<Branch>${text("B")}</Branch></Condition>`, "B"],
      [text("{% if plan == 'pro' %}A{% else %}B{% endif %}"), "B"],
    ],
  },
  tags: {
    wrong: [[`<Condition test="vip">${text("A")}</Condition>`, /everyone sees.*<Condition if=/]],
    right: [
      [when("plan == 'free'"), "A"],
      [loop("{{ item.title }}"), "Tea"],
    ],
  },
  elsif: {
    wrong: ["elseif", "elif", "else if"].map((t) => [
      text(`{% if vip %}A{% ${t} plan == 'free' %}B{% endif %}`),
      /{% elsif … %}/,
    ]),
    right: [[text("{% if vip %}A{% elsif plan == 'free' %}B{% endif %}"), "B"]],
  },
  handlebars: {
    wrong: [
      [text("{{#if vip}}A{{/if}}"), /Write {% if … %}…{% endif %}/],
      [text("{{#each items}}A{{/each}}"), /Write {% for item in list %}…{% endfor %}/],
      [text("{% if vip %}A{{else}}B{% endif %}"), /The tag is `{% else %}`/],
    ],
    right: [
      [text("{% if vip %}A{% else %}B{% endif %}"), "B"],
      [text("{% for item in items %}{{ item.title }}{% endfor %}"), "Tea"],
    ],
  },
  jsx: {
    wrong: [
      [text("On {plan}"), /`{plan}` prints as written.*`{{ plan }}`/],
      [text("On ${plan}"), /`\${plan}` prints as written/],
      [`{vip && ${text("A")}}`, /JSX doesn't run here. Write <Condition/],
      [`{plan === "pro" ? ${text("A")} : ${text("B")}}`, /JSX doesn't run here. Write <Condition/],
      [`{items.map((item) => (${text("A")}))}`, /Write <Loop each="items"/],
    ],
    right: [[text("On {{ plan }}"), "On free"]],
  },
  "foreign-tags": {
    wrong: [
      [text("Hi *|FNAME|*"), /`\*\|FNAME\|\*` prints as written.*`{{ first_name }}`/],
      [text("Hi %FIRST_NAME%"), /`%FIRST_NAME%` prints as written.*`{{ first_name }}`/],
      [text("Hi [[first_name]]"), /`\[\[first_name\]\]` prints as written/],
    ],
    right: [[text("{{ first_name }}"), "Ben"]],
  },
  "date-codes": {
    wrong: [
      [
        text('{{ "2026-12-23" | date: "MMMM D" }}'),
        /`date: "MMMM D"` prints those letters.*`date: "%B %-d"`/,
      ],
      [
        text("{{ '2026-12-23' | date: 'YYYY-MM-DD' }}"),
        /`date: "YYYY-MM-DD"` prints.*`date: "%Y-%m-%d"`/,
      ],
    ],
    right: [
      [text('{{ "2026-12-23" | date: "%B %-d" }}'), "December 23"],
      [text('{{ "2026-12-23" | date: "%Y-%m-%d" }}'), "2026-12-23"],
    ],
  },
  quotes: {
    wrong: [
      [`<Condition if="plan == "pro"">${text("A")}</Condition>`, /use single quotes/],
      [`<Condition if={plan == "pro"}>${text("A")}</Condition>`, /use single quotes/],
    ],
    right: [
      [when("plan == 'free'"), "A"],
      [`<Condition if='plan == "free"'>${text("A")}</Condition>`, "A"],
    ],
  },
  unquoted: {
    wrong: [
      [when("plan == free"), /write `plan == "free"`/],
      [when("plan contains fr"), /write `plan contains "fr"`/],
      [text("{% case plan %}{% when free %}A{% endcase %}"), /write `{% when "free" %}`/],
    ],
    right: [[text('{% case plan %}{% when "free" %}A{% endcase %}'), "A"]],
  },
  "or-list": {
    wrong: [
      [when("plan == 'pro' or 'max'"), /everyone sees that part.*`plan == "max"`/],
      [when("plan == 'a' or 'b' or 'c'"), /`plan == "c"`/],
      [when("plan == 'pro' and 5"), /changes nothing/],
    ],
    right: [[when("plan == 'pro' or plan == 'free'"), "A"]],
  },
  in: {
    wrong: [[when("plan in ['pro', 'max']"), /plan == "pro" or plan == "max"/]],
    right: [[when("plan == 'pro' or plan == 'free'"), "A"]],
  },
  words: {
    wrong: [
      [when("vip && plan"), /Write and, not &&/],
      [when("vip || plan"), /Write or, not \|\|/],
      [when("!vip"), /Write not, like not vip/],
      [when("vip AND plan"), /in lower case/],
    ],
    right: [
      [when("vip or plan"), "A"],
      [when("not vip and plan"), "A"],
    ],
  },
  is: {
    wrong: [
      [when("plan is 'pro'"), /Write ==/],
      [when("plan is not blank"), /Write !=/],
      [when("exists plan"), /plan != blank/],
      [when("plan equals 'pro'"), /Write ==/],
    ],
    right: [[when("plan != blank"), "A"]],
  },
  literals: {
    wrong: [
      [when("vip == True"), /Write `vip == true`/],
      [when("plan == None"), /Write `plan == nil`/],
    ],
    right: [
      [when("vip == false"), "A"],
      [when("plan != nil"), "A"],
    ],
  },
  fallback: {
    wrong: [
      [text("Hi {{ first_name or 'there' }}"), /prints "true" or "false".*default: "there"/],
      [text("Hi {{ first_name || 'there' }}"), /default: "there"/],
    ],
    right: [[text("Hi {{ nickname | default: 'there' }}"), "Hi there"]],
  },
  "default-text": {
    wrong: [
      [text("Hi {{ first_name | default: there }}"), /write `default: "there"`/],
      [text("Hi {{ first_name | default('there') }}"), /takes a colon/],
      [text("{{ total | money: USD }}"), /write `money: "USD"`/],
    ],
    right: [[text('Hi {{ first_name | default: "there" }}'), "Hi Ben"]],
  },
  ternary: {
    wrong: [[text("{{ vip ? 'Hi' : 'Hello' }}"), /{% if … %}…{% else %}…{% endif %}/]],
    right: [[text("{% if vip %}Hi{% else %}Hello{% endif %}"), "Hello"]],
  },
  math: {
    wrong: [[text("{{ total + 5 }}"), /\| plus: 1/]],
    right: [[text("{{ total | plus: 5 }}"), "15"]],
  },
  length: {
    wrong: [
      [when("items.length > 0") + loop("{{ item.title }}"), /`items\.size`/],
      [when("contact.tags.count > 0"), /`contact\.tags\.size`/],
    ],
    right: [
      [when("items.size > 0"), "A"],
      [when("items != blank"), "A"],
    ],
  },
  "loop-names": {
    wrong: [
      [loop("{{ this.title }}"), /Write `item\.title`/],
      [loop("{{ loop.index }}"), /`forloop\.index`/],
      [loop("{{ @index }}"), /write forloop\.index/],
      [`<Loop each="items" as="tea">${text("{{ item.title }}")}</Loop>`, /called `tea`/],
    ],
    right: [[loop("{{ forloop.index }}. {{ item.title }}"), "1. Tea"]],
  },
  "across-blocks": {
    wrong: [
      [text("{% if vip %}") + text("A") + text("{% endif %}"), /put the blocks in a Condition/],
    ],
    right: [[when("plan == 'free'"), "A"]],
  },
  "loop-styled": {
    wrong: [
      [
        text("{% for item in items %}<strong>{{ item.title }}</strong>{% endfor %}"),
        /or use a Loop block/,
      ],
    ],
    right: [[loop("<strong>{{ item.title }}</strong>"), "Tea"]],
  },
  column: {
    wrong: [
      [`<Row><Condition if="vip">${CELL}</Condition>${CELL}</Row>`, /inside a <Column>/],
      [`<Row><Loop each="items" as="item">${CELL}</Loop></Row>`, /inside a <Column>/],
    ],
    right: [
      [`<Row><Column>${when("plan == 'free'")}</Column></Row>`, "A"],
      [`<Condition if="plan == 'free'"><Row>${CELL}</Row></Condition>`, "A"],
    ],
  },
};

describe("logic written out of habit from another language", () => {
  it("every row of the list has its cases, and no case is without a row", () => {
    assert.deepEqual(Object.keys(CASES).sort(), LOGIC_MISTAKES.map((m) => m.key).sort());
  });

  for (const row of LOGIC_MISTAKES) {
    it(`${row.key}: the save says what to write, and that works`, () => {
      const cases = CASES[row.key]!;
      const refused = cases.wrong.map(([source, fix]) => {
        const answer = said(source);
        assert.match(answer.message, fix, source);
        return answer.refused;
      });
      // The list says "Refused" only when all of it is.
      if (row.result === "Refused") assert.ok(!refused.includes(false), row.key);
      else assert.ok(refused.includes(false), row.key);
      for (const [source, expected] of cases.right) {
        assert.deepEqual(said(source), { refused: false, message: "" }, source);
        assert.equal(printed(design(source)), expected, source);
      }
    });
  }

  it("a tag that isn't ours is ignored, and its blocks show anyway", () => {
    // The write names the tag in `warnings` when it parses the tsx (codec.ts).
    const both = `<Condition if="plan == 'free'">${text("A")}<Else>${text("B")}</Else></Condition>`;
    assert.equal(printed(design(both)).replace(/\s+/g, " "), "A B");
    assert.equal(printed(design(`<If condition="vip">${text("A")}</If>`)), "A");
    // A Condition with an `if` of its own takes no Branch: the parser says so.
    assert.throws(
      () => design(`<Condition if="vip">${text("A")}<Branch>${text("B")}</Branch></Condition>`),
      /<Condition><Branch if="…">…<\/Branch><Branch>…<\/Branch><\/Condition>/,
    );
  });

  it("a word the data has is a variable", () => {
    const asks = (body: string, more: Partial<EmailDocument> = {}) =>
      documentLogicMistakes(design(body, more)).length;
    assert.equal(asks(when("total >= limit")), 1);
    assert.equal(asks(when("total >= limit"), { sampleData: { limit: 5 } }), 0);
    assert.equal(asks(when("total >= limit") + text("{{ limit }}")), 0);
    assert.equal(asks(when("city == first_name")), 0);
    assert.equal(asks(when("'pro' == plan")), 0);
    assert.equal(asks(when("box.length > 10")), 0);
    assert.equal(asks(when("cart.lines.length > 0")), 0);
    assert.equal(asks(when("cart.lines.length > 0"), { sampleData: { cart: { lines: [] } } }), 1);
    assert.equal(asks(text("{{ start }} to {{ end }}")), 0);
  });

  it("a price is a number without its currency sign and commas (PRICE_TEXT_RULE)", () => {
    const send = (total: unknown) =>
      renderTemplateForSend({
        doc: design(text("{{ total | money: 'USD' }} {% if total >= 100 %}big{% endif %}")),
        subject: "s",
        provided: { total },
        contact: {},
        defaults: {},
        html: { footerVars: {} },
        text: {},
      });
    for (const total of [129.5, "129.50"]) assert.equal(send(total).text?.trim(), "$129.50 big");
    for (const total of ["$129.50", "1,129.50"]) {
      assert.equal(send(total).outcome, "render_error", total);
      const doc = design(text("{% if total >= 100 %}big{% else %}small{% endif %}"));
      assert.equal(printed(doc, { total }), "small", total);
    }
    assert.ok(templateLanguageGuide("markdown").includes(PRICE_TEXT_RULE));
  });

  it('"yes" is never equal to a Yes/No value', () => {
    for (const word of ["yes", "Yes"])
      assert.equal(
        printed(design(text(`{% if vip == "${word}" %}A{% else %}B{% endif %}`)), { vip: true }),
        "B",
      );
  });

  it("reads the subject and plain-text emails too, and says a thing once", () => {
    const simple = {
      ...parseSimpleText("Hi {{ first_name or 'you' }}").doc,
      language: "v2" as const,
    };
    assert.match(documentLogicMistakes(simple)[0]!.message, /prints "true"/);
    const twice = design(when("else") + when("else"));
    assert.equal(documentLogicMistakes(twice, { subject: "{% if else %}A{% endif %}" }).length, 1);
    assert.equal(
      documentLogicMistakes(design(text("a")), { subject: "{{ plan or 'x' }}" }).length,
      1,
    );
  });

  it("nothing for code samples, CSS, paths and what is right", () => {
    for (const ok of [
      "<Code>{`{plan} && {items.map(x => x)}`}</Code>",
      text("GET /users/{id}, 100% {{ plan }} {% if vip %}a{% endif %}"),
      text("{{ total | money: 'USD' }} {{ plan | default: first_name }}"),
      when("(vip or total > 5) and contact.tags contains 'a'"),
      `<Condition if="true">${text("A")}</Condition>`,
      `<Condition><Branch if="vip">${text("A")}</Branch><Branch>${text("B")}</Branch></Condition>`,
    ])
      assert.deepEqual(said(ok), { refused: false, message: "" }, ok);
    const html = parseDocument({
      language: "v2",
      blocks: [{ type: "html", id: "h1", html: '<style>a{color}</style><p style="x:{y}">Hi</p>' }],
    });
    assert.deepEqual(documentLogicMistakes(html), []);
  });

  it("long hostile text costs no more than reading it", () => {
    const n = 30_000;
    for (const [name, text] of [
      ["spaces", "{a == " + " ".repeat(n)],
      ["open style", "<style".repeat(n / 6)],
      ["open tags", "<".repeat(n)],
      ["braces", "{ a".repeat(n / 3)],
      ["map", "{a.map(" + "a ,".repeat(n / 3)],
    ] as const) {
      const doc = parseDocument({
        language: "v2",
        blocks: [{ type: "text", id: "t1", text }],
      });
      const start = cpuNow();
      documentLogicMistakes(doc);
      const ms = cpuNow() - start;
      assert.ok(ms < 1_000, `${name}: ${Math.round(ms)} ms`);
    }
  });

  it("nothing for any template we ship", () => {
    const docs: [string, EmailDocument, string | undefined][] = [
      ...SECTION_LAYOUTS.map((l): [string, EmailDocument, undefined] => [
        l.key,
        parseDocument({ ...l.build(), language: "v2" }),
        undefined,
      ]),
      ...SAMPLE_TEMPLATES.map((s): [string, EmailDocument, undefined] => [
        s.key,
        parseDocument({ ...(s.design as object), language: "v2" }),
        undefined,
      ]),
      ...V1_CORPUS.map((c): [string, EmailDocument, string] => {
        const doc = parseDocument(c.doc);
        const up = upgradeToLogic({
          doc,
          subject: c.subject,
          previous: { doc, subject: c.subject },
        });
        return [c.name, up.doc, up.subject ?? ""];
      }),
    ];
    assert.ok(docs.length > 100, String(docs.length));
    for (const [name, doc, subject] of docs) {
      const notes = documentLogicMistakes(doc, { subject });
      // The one written to hold another tool's tags.
      if (name.startsWith("Mailchimp merge tags"))
        assert.deepEqual([...new Set(notes.map((m) => m.key))], ["foreign-tags"], name);
      else assert.deepEqual(notes, [], name);
    }
  });

  it("the guide prints the list", () => {
    const guide = templateLanguageGuide("markdown").replaceAll("\\|", "|");
    for (const m of LOGIC_MISTAKES)
      assert.ok(guide.includes(`| ${m.instead} | ${m.write} | ${m.result} |`), m.key);
  });
});
