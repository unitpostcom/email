import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkDocumentLogic } from "../document-logic";
import { parseDocument } from "../schema";
import { fieldTypeProblems, type FieldType } from "./field-types";
import { renderTemplate } from "./index";

const TYPES: Record<string, FieldType> = {
  "contact.vip": "BOOLEAN",
  vip: "BOOLEAN",
  "contact.seats": "NUMBER",
  "contact.renews": "DATE",
  "contact.plan": "TEXT",
};
const doc = (html: string) =>
  parseDocument({
    language: "v2",
    category: "marketing",
    blocks: [{ type: "html", id: "h1", html }],
  });
const problems = (html: string) =>
  fieldTypeProblems(checkDocumentLogic(doc(html)).comparisons ?? [], (p) => TYPES[p]);
const messages = (cond: string) => problems(`{% if ${cond} %}x{% endif %}`).map((p) => p.message);

describe("conditions that don't fit their contact field's type", () => {
  // Each with whether the condition can hold for any value the field stores,
  // so the message never says "never" about one that can.
  const never: [string, unknown[]][] = [
    ['contact.vip == "yes"', [true, false, undefined]],
    ["contact.vip == 1", [true, false, undefined]],
    ["contact.vip > 0", [true, false, undefined]],
    ['contact.vip contains "true"', [true, false, undefined]],
    ['contact.seats == "gold"', [0, 5, -1.5, undefined]],
    ["contact.seats == true", [0, 1, undefined]],
    ['contact.seats > "many"', [0, 5, undefined]],
    ["contact.seats contains 5", [5, 55, undefined]],
    ['contact.renews == "next week"', ["2026-07-09T00:00:00.000Z", undefined]],
    ["contact.renews == true", ["2026-07-09T00:00:00.000Z", undefined]],
  ];
  for (const [cond, values] of never) {
    it(`${cond} is flagged, and really never holds`, () => {
      const [message, ...rest] = messages(cond);
      assert.equal(rest.length, 0);
      assert.match(message ?? "", /is never true/);
      const key = cond.split(/[ .]/)[1]!;
      for (const v of values) {
        const out = renderTemplate(`{% if ${cond} %}HELD{% else %}no{% endif %}`, {
          contact: { [key]: v },
        });
        assert.equal(out.outcome, "rendered");
        assert.doesNotMatch(JSON.stringify(out), /HELD/, `${cond} with ${String(v)}`);
      }
    });
  }

  it("says what to write instead", () => {
    assert.deepEqual(messages('contact.vip == "Yes"'), [
      '`contact.vip == "Yes"`: contact.vip is a Yes/No field. It holds true or false, so this is never true. Write `contact.vip == true`.',
    ]);
    assert.match(messages('contact.vip != "no"')[0]!, /always true.*`contact\.vip != false`/);
    assert.match(messages('contact.vip == "gold"')[0]!, /Compare it with true or false/);
    assert.match(messages('contact.renews > "July 9"')[0]!, /YYYY-MM-DD/);
  });

  it("a Text field: only what depends on how the text is written", () => {
    assert.match(messages("contact.plan > 100")[0]!, /Make it a Number field/);
    assert.match(messages('contact.plan < "2026-01-01"')[0]!, /Make it a Date field/);
    assert.match(messages("contact.plan == true")[0]!, /exact text "true"/);
    for (const ok of [
      'contact.plan == "pro"',
      "contact.plan == 5",
      'contact.plan contains "pro"',
      "contact.plan",
      "contact.plan != blank",
    ])
      assert.deepEqual(messages(ok), [], ok);
  });

  it("leaves alone what fits", () => {
    for (const ok of [
      "contact.vip",
      "not contact.vip",
      "contact.vip == true",
      'contact.vip == "true"',
      "contact.vip != false",
      "contact.vip != nil",
      "contact.vip == blank",
      "contact.seats >= 10",
      'contact.seats == "10"',
      "contact.seats == nil",
      'contact.renews == "2026-07-09"',
      'contact.renews >= "2026-07-09T10:00:00Z"',
      'contact.renews contains "2026-07"',
      'contact.unknown == "yes"',
      "contact.vip == other.path",
    ])
      assert.deepEqual(messages(ok), [], ok);
  });

  it("reads case, unless, a value written first, and nested conditions; each once", () => {
    const found = problems(
      '{% case contact.vip %}{% when "yes" %}a{% when true %}b{% endcase %}' +
        '{% unless contact.seats > "many" %}c{% endunless %}' +
        '{% if true %}{% if "yes" == contact.vip or contact.seats == 3 %}d{% endif %}{% endif %}' +
        '{% if contact.vip == "yes" %}e{% endif %}',
    );
    assert.deepEqual(
      found.map((p) => p.written),
      ['contact.vip == "yes"', 'contact.seats > "many"'],
    );
  });

  it("a Loop's item named like a field is the item's", () => {
    assert.deepEqual(
      problems('{% for vip in people %}{% if vip == "yes" %}x{% endif %}{% endfor %}'),
      [],
    );
  });

  it("names the block, a Condition block's own branch included", () => {
    const d = parseDocument({
      language: "v2",
      category: "marketing",
      blocks: [
        {
          type: "condition",
          id: "c1",
          branches: [
            {
              if: 'contact.vip == "yes"',
              children: [
                { type: "text", id: "t1", text: '{% if contact.seats == "gold" %}x{% endif %}' },
              ],
            },
          ],
        },
        { type: "text", id: "t2", text: '{% if contact.renews == "soon" %}x{% endif %}' },
      ],
    });
    assert.deepEqual(
      fieldTypeProblems(checkDocumentLogic(d).comparisons ?? [], (p) => TYPES[p]).map((p) => [
        p.blockId,
        p.path,
      ]),
      [
        ["c1", "contact.vip"],
        ["t1", "contact.seats"],
        ["t2", "contact.renews"],
      ],
    );
  });
});

describe("a Date contact field compares as a day", () => {
  const stored = "2026-07-09T00:00:00.000Z";
  const holds = (cond: string, renews: unknown) =>
    /HELD/.test(
      JSON.stringify(
        renderTemplate(`{% if contact.renews ${cond} %}HELD{% endif %}`, { contact: { renews } }),
      ),
    );
  const cases: [string, boolean][] = [
    ['== "2026-07-09"', true],
    ['!= "2026-07-09"', false],
    ['<= "2026-07-09"', true],
    ['>= "2026-07-09"', true],
    ['< "2026-07-09"', false],
    ['> "2026-07-09"', false],
    ['> "2026-07-08"', true],
    ['< "2026-07-10"', true],
    ['== "2026-07-10"', false],
  ];
  for (const [cond, expected] of cases)
    it(`renews ${cond}: the stored day and a plain sample day agree`, () => {
      assert.equal(holds(cond, stored), expected);
      assert.equal(holds(cond, "2026-07-09"), expected);
    });
  it("an instant keeps its time", () => {
    assert.equal(holds('== "2026-07-09"', "2026-07-09T10:00:00.000Z"), false);
    assert.equal(holds('> "2026-07-09"', "2026-07-09T10:00:00.000Z"), true);
  });
});
