import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseTsx, printTsx, tokenize } from "./codec";
import { seeded } from "./fixtures/code-corpus";
import { cpuNow } from "./testing/cpu-now";
import { renderToHtml } from "./render";
import { EmailDocumentSchema, type Block, type EmailDocument, type InlineRun } from "./schema";

// A design opened as code and read back is the same email. What the code
// didn't show was lost by any edit in Code mode, however small.

const design = (...blocks: object[]): EmailDocument =>
  EmailDocumentSchema.parse({
    version: 5,
    language: "v2",
    blocks: blocks.map((b, i) => ({ id: `b${i}`, ...b })),
  });
const words = (marks: InlineRun["marks"], text = "two") => ({
  text: `one ${text} three`,
  content: [{ text: "one " }, { text, marks }, { text: " three" }],
});
const bare = (doc: EmailDocument) =>
  JSON.parse(JSON.stringify(doc.blocks, (k, v: unknown) => (k === "id" ? undefined : v)));

function sameThroughCode(doc: EmailDocument): string {
  const code = printTsx(doc);
  const back = parseTsx(code, doc);
  assert.deepEqual(bare(back), bare(doc), code);
  assert.equal(renderToHtml(back), renderToHtml(doc));
  assert.equal(printTsx(back), code, "it prints the same again");
  return code;
}

describe("words with a size of their own", () => {
  test("in a Text, a Heading, a list and a link, alone or with a color and a font", () => {
    const all = { bold: true, color: "#cc0000", fontFamily: "Georgia, serif", fontSize: 24 };
    const code = sameThroughCode(
      design(
        { type: "text", ...words({ fontSize: 11 }) },
        { type: "heading", ...words(all) },
        { type: "list", items: [words({ fontSize: 20 }), { text: "plain" }] },
        { type: "text", ...words({ link: "https://example.com", underline: false, fontSize: 13 }) },
      ),
    );
    assert.match(code, /<span style="font-size: 11px">two<\/span>/);
    assert.match(code, /color: #cc0000; font-family: Georgia, serif; font-size: 24px/);
  });

  test("reads px, and leaves out what a size can't be", () => {
    const size = (css: string) => {
      const [block] = parseTsx(`<Text>a <span style="font-size:${css}">b</span></Text>`).blocks;
      const { content } = block as { content?: InlineRun[] };
      return content?.find((r) => r.marks?.fontSize)?.marks?.fontSize;
    };
    assert.deepEqual(["18px", " 18PX ", "18.4px", "18"].map(size), [18, 18, 18, 18]);
    for (const css of ["1.5em", "120%", "large", "0", "-4px", "{{ size }}px", ""])
      assert.equal(size(css), undefined, css);
  });
});

test("a link in a text keeps an address with quotes in it", () => {
  for (const link of [
    `https://example.com/?name={{ first_name | default: "you" }}&ref=1`,
    `{{ order.url | default: "https://example.com" }}`,
    `https://example.com/?q="a > b"`,
  ])
    sameThroughCode(design({ type: "text", ...words({ link, color: "#111111" }) }));
  // The rest prints as it always did: an API caller may hold a copy.
  const plain = design({ type: "text", ...words({ link: "https://example.com/?a=1&b='2'" }) });
  assert.match(printTsx(plain), /<a href="https:\/\/example\.com\/\?a=1&amp;b='2'">/);
});

describe("Code and Markdown hold text", () => {
  const texts = [
    "if (a < b) {\n  go();\n}",
    "a <b",
    "x << 2",
    "5 < 6 and 7 > 6",
    "a <- b -> c",
    "<p>one</p>\n<p>two</p>\n\n<p>three</p>",
    "<!-- a note -->\n<br>",
    'say("<")',
    "{% if a < b %}yes{% endif %}",
    "<",
    "</",
    "<!-- </Code> </Markdown> -->",
    "<Code>a</Code>\n<Markdown>b</Markdown>",
    "Write </Code>, <\\/Code>, <\\\\/Markdown> or </ Code >.",
    "a <\\/b> and <\\!-- c",
  ];
  for (const text of texts)
    test(JSON.stringify(text), () => {
      sameThroughCode(
        design(
          { type: "code", code: text },
          { type: "text", text: "Between" },
          { type: "markdown", markdown: text },
          { type: "section", children: [{ id: "c", type: "code", code: text }] },
          { type: "text", text: "After" },
        ),
      );
    });

  test("one that only opens or ends a comment keeps the blocks after it", () => {
    for (const text of [
      "<!-- your logo",
      "<!--",
      "Start it with `<!--`.\nEnd it with `-->`.",
      "-->",
    ])
      sameThroughCode(
        design(
          { type: "code", code: text },
          { type: "text", text: "Between" },
          { type: "markdown", markdown: text },
          { type: "code", code: "-->" },
          { type: "html", html: "<!--[if mso]><i>a</i><![endif]-->" },
          { type: "code", code: text },
          { type: "text", text: "After" },
        ),
      );
  });

  test("so does one in a section, or right before a stray -->", () => {
    for (const type of ["code", "markdown"] as const) {
      const open =
        type === "code" ? { type, code: "<!-- start" } : { type, markdown: "<!-- start" };
      const section = { type: "section", children: [{ id: "c", ...open }] } as const;
      const end = { type: "html", html: "-->" } as const;
      sameThroughCode(design(section, end));
      sameThroughCode(design(section, end, { type: "text", text: "After" }, open));
      sameThroughCode(design(open, end, { type: "text", text: "After" }));
      sameThroughCode(design(open, end, open, end, open));
      sameThroughCode(design(section, end, section));
    }
  });

  test("only where one of them starts: in a text or in raw HTML the name is a word", () => {
    const types = (code: string) => parseTsx(code).blocks.map((b) => b.type);
    assert.deepEqual(types("<Text>The <Code> tag</Text><Code>x</Code>"), ["text", "code"]);
    assert.deepEqual(types("<div>The <Code> tag</div><Code>x</Code>"), ["html", "code"]);
    assert.deepEqual(types("<div><div>a</div><Code></div><Code>x</Code>"), ["html", "code"]);
  });

  test("one that never closes is still refused, and quickly", () => {
    assert.throws(() => parseTsx("<Code>a < b"), /Unclosed <Code>/);
    for (const unit of ["<Code>", "<Code><", "<Code></", "<Code><!--", "<Code><!--</Code-->"]) {
      const started = performance.now();
      assert.throws(() => parseTsx(unit.repeat(100_000 / unit.length)));
      assert.ok(performance.now() - started < 2_000, unit);
    }
  });

  test("a closing tag in the text gets a backslash, everything else is as you wrote it", () => {
    const code = printTsx(
      design({ type: "code", code: "<Code>\n  </Code> <\\/Code> </b> </code>" }),
    );
    assert.match(code, /\n {2}<Code>\n {4}<\\\/Code> <\\\\\/Code> <\/b> <\/code>\n<\/Code>$/);
    // <code> is HTML's own and never gets one.
    const [block] = parseTsx("<code>a <\\/Code> b</code>").blocks;
    assert.equal(block?.type === "code" && block.code, "a <\\/Code> b");
  });

  // Every email of a few blocks whose words are only these: 24,806 of them.
  test("whatever tags and comments they show, every block is kept", () => {
    const pieces = "<!-- --> <Code> </Code> <Markdown> </Markdown> x".split(" ");
    const texts = (most: number) => {
      const all: string[] = [];
      let last = [""];
      for (let i = 0; i < most; i++) {
        last = last.flatMap((t) => pieces.map((p) => (t ? `${t}\n${p}` : p)));
        all.push(...last);
      }
      return all;
    };
    const base = design();
    let emails = 0;
    const read = (most: number, units: Block[], blocks: Block[]) => {
      if (blocks.length > 0) {
        emails++;
        const code = printTsx({ ...base, blocks });
        const told = (b: Block) =>
          b.type === "code" ? b.code : b.type === "markdown" ? b.markdown : "html" in b && b.html;
        assert.deepEqual(
          parseTsx(code, base).blocks.map((b) => [b.type, told(b)]),
          // Raw HTML's own comment is ended (see below).
          blocks.map((b) => [
            b.type,
            b.type === "html" && b.html === "<!--" ? "<!-- -->" : told(b),
          ]),
          code,
        );
      }
      if (blocks.length === most) return;
      for (const unit of units)
        // Two runs of raw HTML in a row are one block.
        if (unit.type !== "html" || blocks.at(-1)?.type !== "html")
          read(most, units, [...blocks, unit]);
    };
    for (const [most, length] of [
      [1, 4],
      [2, 2],
      [3, 1],
    ] as const) {
      const units = design(
        ...texts(length).flatMap((t) => [
          { type: "code", code: t },
          { type: "markdown", markdown: t },
        ]),
        ...["-->", "<!--", "<!-- x -->", "x"].map((html) => ({ type: "html", html })),
      ).blocks;
      read(most, units, []);
    }
    assert.equal(emails, 24_806);
  });

  // Everything that can look like the end of a block or of a comment.
  const PIECES = [
    ..."<!-- --> <Code> <Markdown> </Text> <b> </b> {{ }} {% %} < > \" ' note".split(" "),
    ..."</Code> </Markdown> <\\/Code> <\\\\/Markdown>".split(" "),
    "\n",
  ];
  const HTML = ["-->", "<br />", "<!-- note -->", "<!--[if mso]><i>a</i><![endif]-->"];
  test("whatever they hold, in a section or a column too", () => {
    const r = seeded(7);
    const pick = <T>(from: readonly T[]) => from[Math.floor(r() * from.length)]!;
    const words = () => {
      const all = Array.from({ length: 1 + Math.floor(r() * 6) }, () => pick(PIECES));
      // Spaces around a line break don't show in an email and aren't kept.
      const text = all.join(pick(["", " "])).replace(/ *\n */g, "\n");
      return text.trim() || "note";
    };
    let id = 0;
    const blocks = (): object[] =>
      Array.from({ length: 1 + Math.floor(r() * 4) }, () => {
        const block = pick([
          () => ({ type: "code", code: words() }),
          () => ({ type: "markdown", markdown: words() }),
          () => ({ type: "text", text: words() }),
          () => ({ type: "html", html: pick(HTML) }),
        ])();
        return { id: `b${id++}`, ...block };
        // Two runs of raw HTML in a row are one block.
      }).filter((b, i, all) => !("html" in b && i > 0 && "html" in all[i - 1]!));
    for (let i = 0; i < 2_000; i++) {
      const inside = pick([
        () => blocks(),
        () => [{ id: "s", type: "section", children: blocks() }, ...blocks()],
        () => [
          {
            id: "r",
            type: "row",
            columns: [
              { id: "c1", type: "column", children: blocks() },
              { id: "c2", type: "column", children: blocks() },
            ],
          },
          ...blocks(),
        ],
      ])();
      sameThroughCode(design(...(inside as Parameters<typeof design>)));
    }
  });

  test("at the longest the API takes, thousands of them are read quickly", () => {
    for (const [unit, end] of [
      ["<Code>", ""],
      ["<Markdown>", ""],
      ["<Code>a</Code>", ""],
      ["<Code><!--", ""],
      ["<Code><!--</Code>", "-->"],
      ["<Markdown><!--</Markdown>", "-->"],
      ["<Code><!--</Code></b>", "-->"],
      ["<Code><!--</Code></b>-->", ""],
      ["<Code><!--</Code>-->", ""],
      ["<!--</Code></b>-->", "</Code>"],
      ["<Code><!--</Code><Markdown><!--</Markdown>", "-->"],
    ] as const) {
      const code = `<Code>${unit.repeat(990_000 / unit.length)}${end}`;
      const started = cpuNow();
      tokenize(code);
      assert.ok(cpuNow() - started < 2_000, unit);
    }
    const far = " ".repeat(490_000);
    for (const [before, unit] of [
      ["", "<!--</Code>--><Code>"],
      ["", "<!--\n</Code>\n--><Code>"],
      ["words", "<!--</Code>--><Code>"],
    ] as const) {
      const code = `${before}${far}<Code>${unit.repeat(490_000 / unit.length)}</Code>`;
      const started = cpuNow();
      tokenize(code);
      assert.ok(cpuNow() - started < 2_000, `far in: ${before}${unit}`);
    }
  });
});

describe("a comment in raw HTML that never ends", () => {
  const between = (html: string) =>
    design(
      { type: "text", text: "Before" },
      { type: "html", html },
      { type: "code", code: "-->" },
      { type: "text", text: "After" },
    );
  const throughCode = (html: string) => {
    const doc = between(html);
    const code = printTsx(doc);
    const back = parseTsx(code, doc);
    assert.deepEqual(
      back.blocks.map((b) => b.type),
      ["text", "html", "code", "text"],
      code,
    );
    const again = printTsx(back);
    assert.equal(printTsx(parseTsx(again, back)), again, "it prints the same again");
    const block = back.blocks[1]!;
    return { html: block.type === "html" && block.html, sent: renderToHtml(back) };
  };

  test("is shown ended where a browser ends it, and the same email is sent", () => {
    for (const [html, ended] of [
      ["<!-- a note", "<!-- a note -->"],
      ["<!--", "<!-- -->"],
      ["<!-- one --><!-- two\n<p>three</p>", "<!-- one -->\n<!-- two\n<p>three</p> -->"],
      ["<!--[if mso]><i>a</i>", "<!--[if mso]><i>a</i> -->"],
      ["<!-->", "<!---->"],
      ["<!--->", "<!---->"],
      ["<!-- a --!><p>b</p>", "<!-- a -->\n<p>b</p>"],
      ["<!-- a --!><!-- b --!><!-- c", "<!-- a -->\n<!-- b -->\n<!-- c -->"],
    ] as const) {
      const back = throughCode(html);
      assert.equal(back.html, ended);
      const flat = (sent: string) => sent.replace(/\s+/g, "");
      assert.equal(flat(back.sent), flat(renderToHtml(between(html))), html);
    }
  });

  test("in a <style> it ends with the <style>, where CSS takes no notice of it", () => {
    const css = "<style><!-- .a { color: red }</style>";
    const back = throughCode(`${css}<p class="a">b</p>`);
    assert.equal(back.html, `${css.replace("</", "--></")}\n<p class="a">b</p>`);
    assert.match(back.sent, /<p class="a"[^>]*>b<\/p>/);
  });

  test("one that ends is left alone", () => {
    for (const html of [
      "<!-- a note -->",
      "<!--[if !mso]><!-->\n<i>a</i>\n<!--<![endif]-->",
      '<i title="<!--">a</i>',
      "<style><!-- .a { color: red } --></style>",
    ])
      assert.equal(throughCode(html).html, html);
  });

  test("thousands of them are printed quickly", () => {
    for (const unit of ["<!--", "<!-- a --!>", "<style><!--", '<i title="<!--">', "<style"]) {
      const doc = between(unit.repeat(400_000 / unit.length));
      const started = cpuNow();
      printTsx(doc);
      assert.ok(cpuNow() - started < 2_000, unit);
    }
  });
});

// `<section>` is HTML's own name too. Read as our <Section>, it came out empty.
describe("raw HTML with a name of ours in it", () => {
  const around = (html: string) => design({ type: "text", text: "Before" }, { type: "html", html });

  test("a <section> keeps its words, wherever it stands", () => {
    for (const html of [
      "<section><p>Hello</p></section>",
      '<section style="padding:10px">Hello</section>',
      "<SECTION>Hello</SECTION>",
      "<header>a</header>\n<section>b</section>\n<footer>c</footer>",
      "<section><section>a</section>b</section>",
    ]) {
      sameThroughCode(around(html));
      sameThroughCode(design({ type: "section", children: [{ type: "html", id: "h", html }] }));
      const column = { type: "column", id: "c", children: [{ type: "html", id: "h", html }] };
      sameThroughCode(design({ type: "row", columns: [column] }));
    }
  });

  test("an empty one is our <Section>, and one that nothing closes is refused, as before", () => {
    for (const code of ["<section />", "<section></section>", "<section>\n</section>"])
      assert.deepEqual(
        parseTsx(code).blocks.map((b) => b.type === "section" && b.children),
        [[]],
        code,
      );
    for (const code of [
      "<section>a<Text>b</Text>",
      "<section>a</Section>",
      "<Section><Text>a</Text></section>",
      "<column>a</column>",
    ])
      assert.throws(() => parseTsx(code), undefined, code);
  });

  test("our own tags in lower case are still ours", () => {
    const { blocks } = parseTsx('<text>a</text><button href="https://e.com">b</button><divider />');
    assert.deepEqual(
      blocks.map((b) => b.type),
      ["text", "button", "divider"],
    );
  });

  test("a name every object has is only a name", () => {
    sameThroughCode(around("<constructor>a</constructor>"));
  });

  test("an open comment next to a component of ours is refused, as before", () => {
    const doc = design({ type: "html", html: "<Text>\n<!--" }, { type: "text", text: "After" });
    assert.throws(() => parseTsx(printTsx(doc), doc));
  });

  test("thousands of them are read quickly", () => {
    for (const unit of ["<section>", "<section>a</section>", "<section><section>a</section>"]) {
      const code = unit.repeat(400_000 / unit.length);
      const started = cpuNow();
      try {
        parseTsx(code);
      } catch {
        // Nothing closes the first one: refused.
      }
      assert.ok(cpuNow() - started < 2_000, unit);
    }
  });
});

describe("a <link> that loads a file is HTML (2026-12-27)", () => {
  const FONT = "https://fonts.googleapis.com/css2?family=Inter&display=swap";
  const kinds = (code: string) => parseTsx(code).blocks.map((b) => b.type);

  test("as Google Fonts gives it, with nothing that closes it", () => {
    const code = `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="${FONT}" rel="stylesheet">
<Text>Hello</Text>`;
    const doc = parseTsx(code);
    assert.deepEqual(kinds(code), ["html", "text"]);
    const html = renderToHtml(doc);
    assert.doesNotMatch(html, /Link text/);
    assert.match(html, /Hello/);
    assert.deepEqual(kinds(printTsx(doc)), ["html", "text"]);
  });

  test("closed, in capitals or in single quotes, and what follows stays", () => {
    for (const link of [
      `<link rel="stylesheet" href="${FONT}" />`,
      `<link rel="stylesheet" href="${FONT}"></link>`,
      `<link rel='Shortcut ICON' href='/f.ico'>`,
      `<link href=/a.css rel=stylesheet>`,
      `<link rel=stylesheet href=/a.css />`,
      `<link href="/a.css" rel=stylesheet/>`,
      `<link REL="stylesheet" href="/a.css">`,
      `<LINK rel="stylesheet" href="/a.css">`,
      `<LINK REL=StyleSheet HREF="/a.css" />`,
    ])
      assert.deepEqual(kinds(`${link}<Text>Hello</Text>`), ["html", "text"], link);
  });

  test("in a section, a column and a condition", () => {
    const link = `<link rel="stylesheet" href="${FONT}">`;
    for (const code of [
      `<Section>${link}<Text>Hello</Text></Section>`,
      `<Row><Column>${link}<Text>Hello</Text></Column></Row>`,
      `<Condition if="vip">${link}<Text>Hello</Text></Condition>`,
    ]) {
      const html = JSON.stringify(parseTsx(code).blocks);
      assert.match(html, /"type":"html"/, code);
      assert.match(html, /"text":"Hello"/, code);
      assert.doesNotMatch(html, /"type":"link"/, code);
    }
  });

  test("one to click stays our <Link>, whatever its rel says", () => {
    for (const code of [
      '<link href="https://e.com">Read</link>',
      '<link href="https://e.com" rel="noopener noreferrer">Read</link>',
      '<Link href="https://e.com" rel="stylesheet">Read</Link>',
      '<link href="https://e.com" />',
      '<LINK href="https://e.com" rel=noopener>Read</LINK>',
      '<link href="https://e.com" rel>Read</link>',
      '<link href="https://e.com" rel=noopener class="icon">Read</link>',
    ])
      assert.deepEqual(kinds(code), ["link"], code);
  });
});
