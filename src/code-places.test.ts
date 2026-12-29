import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatCode } from "./code-format";
import { insertCode, sameSpot, variableSpot } from "./code-places";
import { parseTsx, printFragmentTsx } from "./codec";
import { checkDocumentLogic } from "./document-logic";
import { codeCorpus, randomCode, seeded, V2_BASE } from "./fixtures/code-corpus";
import { SECTION_LAYOUTS } from "./layouts";
import type { EmailDocument } from "./schema";

const TEXT = "<Text>\n  New\n</Text>";
const TEXT_IN = "<Text>\n  [New]\n</Text>";

/** Inserts at the `|` (or over what two of them hold); `[…]` is what is selected after. */
function insert(marked: string, snippet = TEXT, band = false): string {
  const from = marked.indexOf("|");
  const last = marked.lastIndexOf("|");
  const code = marked.replaceAll("|", "");
  const to = last === from ? from : last - 1;
  const change = insertCode(code, { from, to }, snippet, { band });
  const out = code.slice(0, change.from) + change.text + code.slice(change.to);
  const [a, b] = change.select;
  return `${out.slice(0, a)}[${out.slice(a, b)}]${out.slice(b)}`;
}

describe("inserting a block", () => {
  const cases: [name: string, before: string, after: string, snippet?: string, band?: boolean][] = [
    ["into empty code", "|", "<Text>\n  [New]\n</Text>"],
    [
      "on an empty line",
      "<Divider />\n|\n<Divider />",
      "<Divider />\n<Text>\n  [New]\n</Text>\n<Divider />",
    ],
    ["in front of everything", "|<Divider />", "<Text>\n  [New]\n</Text>\n<Divider />"],
    [
      "never in front of <Email … />, which has the email after it",
      '|<Email preview="Hi" />\n<Divider />',
      '<Email preview="Hi" />\n<Text>\n  [New]\n</Text>\n<Divider />',
    ],
    [
      "never into the tag of <Email … />",
      '<Email prev|iew="Hi" />\n<Divider />',
      '<Email preview="Hi" />\n<Text>\n  [New]\n</Text>\n<Divider />',
    ],
    [
      "after an <Email … /> with nothing in it",
      '<Email |preview="Hi" />',
      '<Email preview="Hi" />\n<Text>\n  [New]\n</Text>',
    ],
    ["at the end", "<Divider />|", "<Divider />\n<Text>\n  [New]\n</Text>"],
    ["in place of the empty paragraph of a blank email", '<Text align="left">\n</Text>|', TEXT_IN],
    [
      "in place of the empty paragraph the caret is in",
      "<Section>\n  <Text>\n    |\n  </Text>\n</Section>",
      "<Section>\n  <Text>\n    [New]\n  </Text>\n</Section>",
    ],
    [
      "never in place of an empty paragraph beside the caret",
      "<Text></Text>\n<Divider />|",
      `<Text></Text>\n<Divider />\n${TEXT_IN}`,
    ],
    [
      "after the block whose words the caret is in",
      "<Section>\n  <Text>He|llo</Text>\n  <Divider />\n</Section>",
      "<Section>\n  <Text>Hello</Text>\n  <Text>\n    [New]\n  </Text>\n  <Divider />\n</Section>",
    ],
    [
      "after the block whose variable the caret is in",
      "<Text>{{ first|_name }}</Text>\n<Divider />",
      "<Text>{{ first_name }}</Text>\n<Text>\n  [New]\n</Text>\n<Divider />",
    ],
    [
      "after the block whose setting the caret is in",
      '<Button href="https://|x.test">Go</Button>',
      '<Button href="https://x.test">Go</Button>\n<Text>\n  [New]\n</Text>',
    ],
    [
      "at the start of the section whose opening tag the caret is in",
      "<Sec|tion>\n  <Divider />\n</Section>",
      "<Section>\n  <Text>\n    [New]\n  </Text>\n  <Divider />\n</Section>",
    ],
    [
      "after the section whose closing tag the caret is in",
      "<Section>\n  <Divider />\n</Sec|tion>",
      "<Section>\n  <Divider />\n</Section>\n<Text>\n  [New]\n</Text>",
    ],
    [
      "into an empty column",
      "<Row>\n  <Column>|</Column>\n</Row>",
      "<Row>\n  <Column>\n    <Text>\n      [New]\n    </Text>\n  </Column>\n</Row>",
    ],
    [
      "after the row when the caret is between two columns",
      "<Row>\n  <Column></Column>\n  |\n  <Column></Column>\n</Row>",
      "<Row>\n  <Column></Column>\n  \n  <Column></Column>\n</Row>\n<Text>\n  [New]\n</Text>",
    ],
    [
      "in place of the blocks selected",
      "|<Text>a</Text>\n<Divider />|\n<Spacer />",
      "<Text>\n  [New]\n</Text>\n<Spacer />",
    ],
    [
      "without losing words selected in a text",
      "<Text>a |b| c</Text>",
      "<Text>a b c</Text>\n<Text>\n  [New]\n</Text>",
    ],
    [
      "a layout, under the section it was asked for in",
      "<Section>\n  <Text>He|llo</Text>\n  <Divider />\n</Section>\n<Spacer />",
      "<Section>\n  <Text>Hello</Text>\n  <Divider />\n</Section>\n<Text>\n  [New]\n</Text>\n<Spacer />",
      TEXT,
      true,
    ],
    [
      "a row, which has no place in a section",
      "<Section>\n  |\n</Section>",
      "<Section>\n  \n</Section>\n<Row>\n  <Column>\n    []\n  </Column>\n  <Column>\n  </Column>\n</Row>",
      "<Row>\n  <Column>\n  </Column>\n  <Column>\n  </Column>\n</Row>",
    ],
    [
      "between two pieces of raw HTML",
      "<p>a</p>\n|\n<p>b</p>",
      "<p>a</p>\n<Text>\n  [New]\n</Text>\n<p>b</p>",
    ],
    [
      "after an {% if %} that spans raw HTML",
      "<p>{% if a %}</p>\n<p>|b</p>\n<p>{% endif %}</p>\n<p>c</p>",
      "<p>{% if a %}</p>\n<p>b</p>\n<p>{% endif %}</p>\n<Text>\n  [New]\n</Text>\n<p>c</p>",
    ],
    [
      "inside <Email>, wherever the caret was",
      "<Email>\n  <Divider />\n</Email>\n|",
      "<Email>\n  <Divider />\n  <Text>\n    [New]\n  </Text>\n</Email>\n",
    ],
  ];
  for (const [name, before, after, snippet, band] of cases)
    it(name, () => assert.equal(insert(before, snippet, band), after));

  it("anywhere in any email: it parses, holds one block more and still saves", () => {
    const r = seeded(21);
    const count = (doc: EmailDocument) => JSON.stringify(doc.blocks).match(/"type":/g)?.length ?? 0;
    const html = (doc: EmailDocument) =>
      JSON.stringify(doc.blocks).match(/"type":"html"/g)?.length ?? 0;
    const snippets = [
      ...SECTION_LAYOUTS.map((l) => ({ code: printFragmentTsx(l.build()), band: true })),
      ...[
        TEXT,
        "<Divider />",
        "<Section>\n</Section>",
        "<Row>\n  <Column>\n  </Column>\n</Row>",
        '<Condition if="vip">\n  <Text>a</Text>\n</Condition>',
        '<Loop each="items" as="item">\n  <Text>{{ item.name }}</Text>\n</Loop>',
      ].map((code) => ({ code, band: false })),
    ];
    const emails = [
      ...codeCorpus().map((c) => ({ ...c, base: { ...c.base, language: "v2" as const } })),
      ...Array.from({ length: 150 }, () => ({ code: randomCode(r), base: V2_BASE })),
      // `<Email … />` has the email after it, not in it.
      ...Array.from({ length: 50 }, () => randomCode(r))
        .filter((code) => !/<\/?Email/.test(code))
        .map((code) => ({ code: `<Email preview-text="Peek" />\n${code}`, base: V2_BASE })),
    ];
    for (const [i, { code: written, base }] of emails.entries()) {
      const code =
        i % 3 === 0
          ? written.replaceAll("\n", "\r\n")
          : i % 3 === 1
            ? formatCode(written, { base })
            : written;
      const before = parseTsx(code, base);
      const saved = checkDocumentLogic(before).ok;
      for (let k = 0; k < 6; k++) {
        const from = Math.floor(r() * (code.length + 1));
        const to = r() < 0.8 ? from : Math.min(code.length, from + Math.floor(r() * 300));
        const { code: snippet, band } = snippets[Math.floor(r() * snippets.length)]!;
        const change = insertCode(code, { from, to }, snippet, { band });
        const out = code.slice(0, change.from) + change.text + code.slice(change.to);
        const where = `at ${from} of ${code}\n\n→\n\n${out}`;
        const after = parseTsx(out, base);
        assert.equal(after.previewText, before.previewText, where);
        if (!code.slice(change.from, change.to).trim()) {
          const added = count(after) - count(before);
          // A run of raw HTML parted by the new block is two blocks.
          const parted = html(after) > html(before) ? 1 : 0;
          const own = count(parseTsx(snippet, base));
          assert.ok(added === own || added === own + parted, where);
        }
        // Three Loops deep is refused, and says so: Design refuses it as well.
        const { ok, problems } = checkDocumentLogic(after);
        if (saved && !ok) assert.match(problems[0]!.error.message, /levels deep/, where);
        assert.ok(change.select[0] <= change.select[1] && change.select[1] <= out.length, where);
      }
    }
  });
});

describe("where a variable goes", () => {
  const cases: [marked: string, expected: string][] = [
    ["|", "tag"],
    ["<Text>Hi |</Text>", "tag"],
    ["<Text>Hi |", "tag"],
    ["<Text>5 < |</Text>", "tag"],
    ["<Markdown>\n# |\n</Markdown>", "tag"],
    ["<p>|</p>", "tag"],
    ['<Button href="https://x.test/?a=1&b=|&c=2">Go</Button>', "tag"],
    ['<Button href="https://x.test/?a={{ b }}&b=|">Go</Button>', "tag"],
    ['<Button href="https://x.test/?a=|', "tag"],
    ['<Image src="|" alt="b" />', "tag"],
    ['<Image src="a" alt="|" />', "tag"],
    ['<Section background-image={{ src: "|" }}></Section>', "tag"],
    ['<Email preview-text="|"></Email>', "tag"],
    ['<Text>a <a href="|">b</a></Text>', "tag"],
    ['<p style="color: |">x</p>', "tag"],
    ["<a href=|>x</a>", "tag"],
    ["<Text>{% if a %}|{% endif %}</Text>", "tag"],
    ["<Text>{% if | %}a{% endif %}</Text>", "name"],
    ['<Condition if="|"><Text>a</Text></Condition>', "name"],
    ['<Loop each="|" as="i"><Text>a</Text></Loop>', "name"],
    ["<Te|xt>Hi</Text>", "no"],
    ["<Text>Hi</Te|xt>", "no"],
    ['<Image src="a" | />', "no"],
    ['<Button color="|">Go</Button>', "no"],
    ["<Text font-size={|}>a</Text>", "no"],
    ['<Section background-image={{ size: "|" }}></Section>', "no"],
    ['<Loop each="a" as="|"><Text>a</Text></Loop>', "no"],
    ["<Text>{{ | }}</Text>", "no"],
    ["<Row>|<Column></Column></Row>", "no"],
    ["<Text>a <a hr|ef='x'>b</a></Text>", "no"],
  ];
  for (const [marked, expected] of cases)
    it(`${expected}: ${marked.replaceAll("\n", "⏎")}`, () => {
      const at = marked.indexOf("|");
      const spot = variableSpot(marked.slice(0, at) + marked.slice(at + 1), at);
      assert.equal(spot?.write ?? "no", expected);
    });

  it("knows the lists repeated around it, the outermost first", () => {
    const loops = (marked: string) =>
      variableSpot(marked.replace("|", ""), marked.indexOf("|"))!.loops.map(
        (l) => `${l.as} of ${l.each}`,
      );
    assert.deepEqual(
      loops('<Loop each="orders" as="o"><Text>{% for i in o.items %}|{% endfor %}</Text></Loop>'),
      ["o of orders", "i of o.items"],
    );
    assert.deepEqual(
      loops('<Loop each="orders" as="o"><Text>{% for i in o.items %}x{% endfor %}|</Text></Loop>'),
      ["o of orders"],
    );
    assert.deepEqual(loops('<Loop each="orders"><Button href="|">a</Button></Loop>'), [
      "item of orders",
    ]);
    assert.deepEqual(loops("<Text>|</Text>"), []);
  });

  it("knows the quotes around it, and where only a list goes", () => {
    const at = (marked: string) => {
      const { quote, list } = variableSpot(marked.replace("|", ""), marked.indexOf("|"))!;
      return { quote, list };
    };
    assert.deepEqual(at("<Text>|</Text>"), { quote: null, list: false });
    assert.deepEqual(at('<Button href="|">a</Button>'), { quote: '"', list: false });
    assert.deepEqual(at("<a href='|'>a</a>"), { quote: "'", list: false });
    assert.deepEqual(at('<Loop each="|"></Loop>'), { quote: '"', list: true });
    assert.deepEqual(at('<Condition if="|"></Condition>'), { quote: '"', list: false });
  });
});

it("the caret stays at its character when the spaces around it change", () => {
  const before = "<Text>Hello  there</Text>";
  const after = "<Text>\n  Hello there\n</Text>";
  for (const word of ["Hello", "there", "</Text>"]) {
    const spot = sameSpot(before, after, before.indexOf(word) + 1);
    assert.equal(after.slice(spot - 1, spot), word[0]);
  }
  assert.equal(sameSpot(before, after, 0), 0);
  assert.equal(sameSpot(before, after, before.length), after.length);
});
