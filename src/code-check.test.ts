import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { blockEnd, checkCode, hidesBlocks, type CodeIssue } from "./code-check";
import { readCode, type CodeNode } from "./code-tree";
import { parseTsx } from "./codec";
import { checkDocumentLogic } from "./document-logic";
import { codeCorpus, randomCode, seeded, V2_BASE } from "./fixtures/code-corpus";
import type { EmailDocument } from "./schema";
import { cpuNow } from "./testing/cpu-now";

function issuesIn(code: string, base: EmailDocument = V2_BASE): CodeIssue[] {
  let doc: EmailDocument;
  try {
    doc = parseTsx(code, base);
  } catch (err) {
    return checkCode(code, { error: (err as Error).message });
  }
  return checkCode(code, { doc });
}

/** `line: message` of each issue. */
const said = (code: string, base?: EmailDocument) =>
  issuesIn(code, base).map((i) => `${i.line}: ${i.message}`);

describe("code that takes blocks with it (hidesBlocks)", () => {
  const EMAIL = "<Email>\n<Heading>Hi</Heading>\n<Text>One</Text>\n</Email>";
  const inside = (typed: string) => EMAIL.replace("<Text>One", `${typed}\n<Text>One`);

  it("lets every email we ship through, and every generated one that saves", () => {
    for (const { name, code } of codeCorpus()) assert.equal(hidesBlocks(code), null, name);
    const r = seeded(11);
    for (let i = 0; i < 600; i++) {
      const code = randomCode(r);
      if (checkDocumentLogic(parseTsx(code, V2_BASE)).ok)
        assert.equal(hidesBlocks(code), null, code);
    }
  });

  it("names the tag being typed", () => {
    assert.equal(hidesBlocks(`<p${EMAIL}`), "<p needs a > at its end.");
    assert.equal(hidesBlocks(inside("<p")), "<p needs a > at its end.");
    assert.equal(hidesBlocks(inside("<div>")), "<div> is never closed.");
    assert.equal(hidesBlocks(inside("<Text>")), "<Text> is never closed.");
    assert.equal(hidesBlocks(inside('<Text color="')), "This quote is never closed.");
    assert.equal(hidesBlocks(inside("<")), "Write &lt; for this <.");
    assert.equal(hidesBlocks(`<${EMAIL}`), "Write &lt; for this <.");
    assert.equal(hidesBlocks(inside("<br>")), "Close <br> with a slash: <br />.");
  });

  it("wants <Email> first", () => {
    const first = "Put <Email> first, around everything else.";
    for (const typed of ["hello", "<div>x</div>", "<!-- a -->", "{{"])
      assert.equal(hidesBlocks(`${typed}${EMAIL}`), first, typed);
    assert.deepEqual(said(`hello\n${EMAIL}`), [`2: ${first}`]);
  });

  it("lets HTML that is whole, or takes nothing with it, through", () => {
    for (const typed of ["<div>x</div>", "hello", "</p>", "{{", "<br />"])
      assert.equal(hidesBlocks(inside(typed)), null, typed);
    assert.equal(hidesBlocks("<Text>a</Text>\n<div>x"), null);
    assert.equal(hidesBlocks("<Code>\n<Email>\n</Code>"), null);
  });
});

describe("valid code", () => {
  it("is silent on every template, layout and component we ship", () => {
    for (const { name, code, base } of codeCorpus()) assert.deepEqual(said(code, base), [], name);
  });

  it("is silent on generated emails that parse and save", () => {
    const r = seeded(11);
    let checked = 0;
    for (let i = 0; i < 600; i++) {
      const code = randomCode(r);
      const doc = parseTsx(code, V2_BASE);
      if (!checkDocumentLogic(doc).ok) continue;
      checked++;
      assert.deepEqual(checkCode(code, { doc }), [], code);
    }
    assert.ok(checked > 400, `only ${checked} of the generated emails save`);
  });

  for (const code of [
    "",
    "\n  \n",
    "just words",
    '<Button href="https://x.test/?a=1&b={{x}}&utm_source=mail&amp;c=3">Go</Button>',
    '<Text>{{ x | default: "a > b" }}</Text>',
    "<Text>{{ a.b[0].c }}</Text>",
    '<Text>{% if a == "}}" %}yes{% endif %}</Text>',
    "<Text>5 < 6 and 7 > 3</Text>",
    "<Text>Save {20%} { today }</Text>",
    "<Text>&lt;b&gt; &amp; &copy;</Text>",
    "<Text>a<br>b<br/>c</Text>",
    '<p>{{ note | default: "<b>None</b>" }}</p>',
    "<!-- <Text> never closed --><Text>a</Text>",
    "<div><p>a<p>b</div>",
    "<table><tr><td>a<td>b<tr><td>c</table>",
    "{% if a %}<div>{% else %}<div class='b'>{% endif %}x</div>",
    '<a href="{{ u | append: "?x=1" }}">a</a>',
    "<style>\n  .a > .b { color: red; }\n</style>",
    "<script>if (a < b) { x('</div>') }</script>",
    "<Code>\n  <div> if (a > b) { x({ y: { } })\n</Code>",
    "<Code>{{ first_name }}</Code>",
    "<!DOCTYPE html><html><head><style>a{}</style></head><body><p>a</p></body></html>",
    "<!--[if mso]><table><tr><td><![endif]--><p>a</p><!--[if mso]></td></tr></table><![endif]-->",
    "<Condition if=\"plan == 'pro'\"><Text>a</Text></Condition>",
    "<Text>\r\n  Windows {{ a }}\r\n</Text>\r\n",
    "<Image src='a.png' alt='it is \"here\"' />",
  ])
    it(`is silent on ${JSON.stringify(code).slice(0, 80)}`, () => {
      parseTsx(code, V2_BASE);
      assert.deepEqual(said(code), []);
    });
});

describe("mistakes", () => {
  const cases: [name: string, code: string, expected: string[]][] = [
    [
      "a tag never closed",
      "<Text>a</Text>\n<Section>\n  <Text>b</Text>",
      ["2: <Section> is never closed."],
    ],
    ["a tag closed by another", "<Section>\n  <Text>b\n</Section>", ["2: <Text> is never closed."]],
    ["a closing tag alone", "<Text>a</Text>\n</Section>", ["2: </Section> has nothing to close."]],
    [
      "raw HTML left open",
      "<Text>a</Text>\n<div>\n  <span>b</div>",
      ["3: <span> is never closed."],
    ],
    [
      "bold left open in a text",
      "<Text>\n  a <strong>b\n</Text>",
      ["2: <strong> is never closed."],
    ],
    ["{{ never closed", "<Text>\n  Hi {{ first_name\n</Text>", ["2: {{ is never closed. Add }}."]],
    [
      "{{ closed with one brace",
      "<Text>{{ first_name }</Text>",
      ["1: {{ is never closed. Add }}."],
    ],
    [
      "{{ opened with one brace",
      "<Text>{ first_name }}</Text>",
      ["1: Write two braces: {{ first_name }}."],
    ],
    ["{% never closed", "<Text>\n{% if vip a</Text>", ["2: {% is never closed. Add %}."]],
    [
      "{{ never closed in a link",
      '<Text>a</Text>\n<Button href="https://x.test/?a={{ b&c=1">Go</Button>',
      ["2: {{ is never closed. Add }}."],
    ],
    [
      "a quote never closed",
      '<Text>a</Text>\n<Button href="https://x.test>Go</Button>\n<Text color="red">b</Text>',
      ["2: This quote is never closed."],
    ],
    [
      "a quote never closed, before another setting",
      '<Button href="https://x.test color="#fff">Go</Button>',
      ["1: This quote is never closed."],
    ],
    ["no > at the end", "<Text>a</Text\n<Divider />", ["1: </Text needs a > at its end."]],
    [
      "a loose < that swallows a closing tag",
      "<Text>a</Text>\n<Text>I <3 you</Text>",
      ["2: Write &lt; for this <."],
    ],
    [
      "HTML that takes the blocks after it",
      "{% if a %}<div>{% else %}<div class='b'>{% endif %}x</div>\n<Text>b</Text>",
      ["1: <div> is never closed."],
    ],
    ["a comment never closed", "<Text>a</Text>\n<!-- b", ["2: This comment never ends. Add -->."]],
    [
      "a component we don't have",
      "<Buton>a</Buton>",
      ["1: There's no <Buton> component. Did you mean <Button>?"],
    ],
    [
      "a component misspelt where it opens",
      '<Buton href="x">Go</Button>\n<Sektion>\n  <Text>a</Text>\n</Section>',
      [
        "1: There's no <Buton> component. Did you mean <Button>?",
        "2: There's no <Sektion> component. Did you mean <Section>?",
      ],
    ],
    [
      "a misspelt one and a closing tag too many",
      "<Buton>a</Button>\n</Button>",
      [
        "1: There's no <Buton> component. Did you mean <Button>?",
        "2: </Button> has nothing to close.",
      ],
    ],
    [
      "a component from somewhere else",
      "<If a>\n<Text>b</Text></If>",
      ['1: There\'s no <If> component. Use <Condition if="…">.'],
    ],
    [
      "a small letter",
      '<loop each="a"><Text>b</Text></loop>',
      ["1: Write <Loop> with a capital L."],
    ],
    [
      "HTML's own button, which our button replaces",
      '<button style="color:red">Go</button>\n<div><button>Go</button></div>',
      ["1: <button> becomes our <Button>. To keep it as HTML, put it in a <div>."],
    ],
    [
      "HTML's own link, which our link replaces",
      '<link href="https://e.com" />',
      ["1: <link> becomes our <Link>. To keep it as HTML, put it in a <div>."],
    ],
    [
      "a list with its items as a setting",
      '<Text>a</Text>\n<List items={["a", "b"]} />',
      ["2: Put each item in <li>…</li>, between <List> and </List>."],
    ],
    [
      "a text with its words as a setting",
      '<Text content="a" />',
      ["1: Put the text between <Text> and </Text>."],
    ],
    [
      "double quotes in double quotes",
      '<Button href="{{ url | append: "?a=1" }}">Go</Button>',
      ['1: href ends at this quote. Inside "…", use single quotes.'],
    ],
    [
      "double quotes in a link's double quotes",
      '<Text>Hi <a href="https://x.y?n={{ name | default: "you" }}">there</a></Text>',
      ['1: href ends at this quote. Inside "…", use single quotes.'],
    ],
  ];
  for (const [name, code, expected] of cases)
    it(`finds ${name}`, () => assert.deepEqual(said(code), expected));

  it("finds an {% if %} and a {% for %} with no end", () => {
    for (const [code, line] of [
      ["<Text>a</Text>\n<Text>\n  {% if vip %}b\n</Text>", 3],
      ["<Text>{% for i in items %}b</Text>", 1],
      ["<Text>a</Text>\n<p>{% if vip %}b</p>", 2],
    ] as const) {
      const issues = issuesIn(code);
      assert.equal(issues.length, 1, code);
      assert.equal(issues[0]!.line, line, code);
      assert.match(issues[0]!.message, /endif|endfor/);
    }
  });

  // Where a value can stand, with the quotes its own strings use there. In a
  // text, an HTML tag is formatting, and it cuts a {{ }} in two.
  const PLACES: [string, (value: string) => string, quote: string, formatted?: true][] = [
    ["a preview text", (v) => `<Email preview-text="${v}"><Text>a</Text></Email>`, "'"],
    ["a text", (v) => `<Text>${v}</Text>`, '"', true],
    ["a heading", (v) => `<Heading>${v}</Heading>`, '"', true],
    ["a list", (v) => `<List><li>a</li><li>${v}</li></List>`, '"', true],
    ["a word's link", (v) => `<Text>a <a href="https://x.test/${v}">b</a></Text>`, "'", true],
    ["a button", (v) => `<Button href="https://x.test">${v}</Button>`, '"'],
    ["a button's link", (v) => `<Button href="https://x.test/${v}">Go</Button>`, "'"],
    ["an image", (v) => `<Image src="https://x.test/${v}" alt="a" />`, "'"],
    ["an image's words", (v) => `<Image src="https://x.test/a.png" alt="${v}" />`, "'"],
    [
      "a background image",
      (v) =>
        `<Section background-image={{ size: "cover", src: "https://x.test/${v}" }}><Text>a</Text></Section>`,
      "'",
    ],
    ["Markdown", (v) => `<Markdown>${v}</Markdown>`, '"'],
    ["Code", (v) => `<Code>${v}</Code>`, '"'],
    ["HTML", (v) => `<div>${v}</div>`, '"'],
  ];
  const CUT = /^Formatting \(bold, a link, a color\) cuts /;
  for (const [place, put, q, formatted] of PLACES)
    it(`names a mistake in ${place}, whatever its quotes hold`, () => {
      const only = (value: string, message: RegExp, marked: string = value) => {
        const code = put(value);
        const [issue, ...more] = issuesIn(code);
        assert.deepEqual(more, [], code);
        assert.match(issue?.message ?? "(nothing)", message, code);
        assert.equal(code.slice(issue!.from, issue!.to), marked, code);
      };
      only("{{ note | bogus }}", /no filter called "bogus"/);
      only(`{{ note | bogus: ${q}{{ x }}${q} }}`, /no filter called "bogus"/);
      only(`{{ note | bogus: ${q}{% x %}${q} }}`, /no filter called "bogus"/);
      only(`{{ note | bogus: ${q}<b>No</b>${q} }}`, formatted ? CUT : /no filter called "bogus"/);
      only("{% bogus %}", /^Unknown tag \{% bogus %\}\./);
      only("{% if vip %}a", /\{% if %\} is never closed/, "{% if vip %}");
      only("{{ note", /^\{\{ is never closed\. Add \}\}\.$/, "{{");
      only("{{ note and {{ x }}", /^\{\{ is never closed\. Add \}\}\.$/, "{{");
      if (!formatted) assert.deepEqual(said(put(`{{ note | default: ${q}<b>No</b>${q} }}`)), []);
    });

  for (const [place, put] of [
    ["an If", (v: string) => `<Condition if="${v}"><Text>a</Text></Condition>`],
    ["a For", (v: string) => `<Loop each="${v}" as="item"><Text>a</Text></Loop>`],
  ] as const)
    it(`names a mistake in ${place}, whatever its quotes hold`, () => {
      for (const value of ["x | bogus", "x == '<b>' | bogus", "x == '{{ y }}' | bogus"]) {
        const [issue, ...more] = issuesIn(put(value));
        assert.deepEqual(more, [], value);
        assert.doesNotMatch(issue?.message ?? "never closed", /never closed|Formatting/, value);
      }
    });

  it("looks for an open {{ in a template saved before the template language too", () => {
    const v1: EmailDocument = { ...V2_BASE, language: undefined };
    assert.deepEqual(said("<Text>a</Text>\n<Text>{{ first_name</Text>", v1), [
      "2: {{ is never closed. Add }}.",
    ]);
    assert.deepEqual(said("<Text>{{#if vip}}a{{/if}} {{{ html }}}</Text>", v1), []);
  });

  it("repeats the parser when nothing it found explains the refusal", () => {
    const code = '<Section padding-x="wide"><Text font-size="big">a</Text></Section>';
    let refused = "";
    try {
      parseTsx(code, V2_BASE);
    } catch (err) {
      refused = (err as Error).message;
    }
    if (refused)
      assert.deepEqual(issuesIn(code)[0], { from: 0, to: 0, line: null, message: refused });
    assert.deepEqual(checkCode("<Text>a</Text>", { error: "Something new." }), [
      { from: 0, to: 0, line: null, message: "Something new." },
    ]);
  });
});

describe("one thing removed from a valid template", () => {
  const every = (nodes: readonly CodeNode[]): CodeNode[] =>
    nodes.flatMap((n) => [n, ...every(n.children)]);
  const lineOf = (code: string, at: number) => code.slice(0, at).split("\n").length;
  const samples = codeCorpus().filter(
    (c) => c.name.startsWith("sample") || c.name.startsWith("layout"),
  );

  // Of two <Section>s in each other the outer one is left open: the closing
  // tag that is still there belongs to the inner one.
  it("a closing tag: named at the tag left open", () => {
    let tried = 0;
    for (const { name, code, base } of samples) {
      const nodes = every(readCode(code)!.root.children).filter(
        (n) => n.kind !== "raw" && n.closeFrom !== null,
      );
      const around = (n: CodeNode) =>
        nodes.filter((o) => o.name === n.name && o.from <= n.from && o.to >= n.to);
      for (const n of nodes.filter((_, i) => i % 5 === 0)) {
        const broken = code.slice(0, n.closeFrom!) + code.slice(n.to);
        const issues = issuesIn(broken, base);
        tried++;
        assert.ok(
          issues.some(
            (i) =>
              i.message === `<${n.name}> is never closed.` &&
              around(n).some((o) => i.line === lineOf(code, o.from)),
          ),
          `${name}: </${n.name}> of line ${lineOf(code, n.from)} removed, said ${JSON.stringify(issues.slice(0, 3))}`,
        );
      }
    }
    assert.ok(tried > 300, String(tried));
  });

  it("the }} of a variable", () => {
    let tried = 0;
    for (const { name, code, base } of samples)
      for (const m of [...code.matchAll(/(?<!=)\{\{[^{}]*\}\}/g)].slice(0, 6)) {
        const end = m.index + m[0].length;
        for (const drop of [2, 1]) {
          const issues = issuesIn(code.slice(0, end - drop) + code.slice(end), base);
          tried++;
          assert.ok(
            issues.some((i) => i.line === lineOf(code, m.index) && i.message.includes("{{")),
            `${name}: ${m[0]} of line ${lineOf(code, m.index)}, said ${JSON.stringify(issues.slice(0, 3))}`,
          );
        }
      }
    assert.ok(tried > 200, String(tried));
  });

  it("the second quote of a setting", () => {
    let tried = 0;
    for (const { name, code, base } of samples)
      for (const m of [...code.matchAll(/ [\w-]+="[^"{]*"/g)].filter((_, i) => i % 9 === 0)) {
        const end = m.index + m[0].length;
        const issues = issuesIn(code.slice(0, end - 1) + code.slice(end), base);
        tried++;
        assert.equal(issues[0]?.line, lineOf(code, m.index), `${name}: ${m[0]}`);
        assert.match(issues[0]!.message, /quote/);
      }
    assert.ok(tried > 300, String(tried));
  });
});

it("reads a 200 KB template in a moment", () => {
  const line =
    "<Section>\n  <Text font-size={16}>Hello {{ first_name }}, <strong>hi</strong></Text>\n</Section>\n";
  const code = line.repeat(Math.ceil(200_000 / line.length));
  const doc = parseTsx(code, V2_BASE);
  const start = cpuNow();
  assert.deepEqual(checkCode(code, { doc }), []);
  const ms = cpuNow() - start;
  assert.ok(ms < 1500, `${Math.round(ms)} ms`);
});

describe("where a block of the email ends in its code", () => {
  it("is right after its own code, in everything we ship and in generated emails", () => {
    const r = seeded(5);
    const codes = [
      ...codeCorpus(),
      ...Array.from({ length: 150 }, () => ({ code: randomCode(r), base: V2_BASE })),
    ];
    for (const { code, base } of codes) {
      const doc = parseTsx(code, base);
      let from = 0;
      for (const block of doc.blocks) {
        const end = blockEnd(code, doc, block.id);
        assert.ok(end !== null && end > from, code);
        // What is read up to there is the blocks up to it.
        from = end;
      }
      assert.doesNotMatch(code.slice(from).replace(/<\/Email>/, ""), /\S/, code);
    }
  });

  it("is null for a block that isn't there, or in code that doesn't parse", () => {
    const doc = parseTsx("<Divider />", V2_BASE);
    assert.equal(blockEnd("<Divider />", doc, "nobody"), null);
    assert.equal(blockEnd("<Section>", doc, doc.blocks[0]!.id), null);
  });
});

// A list keeps only its <li> items (release tests 2026-12-28).
describe("what stands between the items of a <List>", () => {
  const marked = (code: string) =>
    issuesIn(code).map((i) => [code.slice(i.from, i.to), i.message] as const);

  it("marks a condition or a loop around items, once", () => {
    const [first, ...rest] = marked(
      "<List><li>All</li>{% if vip %}<li>More</li>{% endif %}</List><Text>Bye</Text>",
    );
    assert.equal(first?.[0], "{% if vip %}");
    assert.match(first![1], /can't go around the items of a <List>/);
    assert.deepEqual(rest, []);
  });

  it("marks words that aren't in an item", () => {
    assert.deepEqual(marked("<List>One</List>"), [["One", "Put this in <li>…</li>."]]);
    assert.deepEqual(marked("<List>\n  <li>One</li>\n  two\n</List>"), [
      ["two", "Put this in <li>…</li>."],
    ]);
    assert.deepEqual(marked("<List><br>One<li>Two</li></List>"), [
      ["One", "Put this in <li>…</li>."],
    ]);
  });

  it("says nothing about a list that is right", () => {
    assert.deepEqual(
      marked(
        '<List>\n  <!-- mine -->\n  <li>One <a href="https://x.com">a</a>{% if vip %} b{% endif %}</li>\n  <li></li>\n</List>',
      ),
      [],
    );
  });
});
