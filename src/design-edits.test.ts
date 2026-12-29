// Editing part of an email leaves the rest exactly as stored (2026-12-22: Unit
// was asked for a footer and rewrote the whole email; a one-line change moved
// another customer's images).
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { parseTsxDocument } from "./codec";
import { designRemovals } from "./design-diff";
import {
  applyDesignEdits,
  designChange,
  DesignEditError,
  editableSource,
  editSource,
  keptWordStylesNote,
  MAX_EDITED_CHARS,
  matchSequences,
  mergeIntoStored,
  withoutWordStyles,
} from "./design-edits";
import { SECTION_LAYOUTS } from "./layouts";
import { renderToHtml } from "./render";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { parseSimpleText } from "./simple-text";
import { cpuNow } from "./testing/cpu-now";

const tsx = (body: string) => parseTsxDocument(`<Email category="marketing">${body}</Email>`).doc;
const same = (a: unknown, b: unknown, what: string) =>
  assert.equal(JSON.stringify(a), JSON.stringify(b), what);
const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof DesignEditError) return e;
    throw e;
  }
  return assert.fail("expected a refusal");
};

// A pasted HTML email: Windows line ends, odd spacing, an Outlook comment, and
// block settings the TSX can't carry.
const HTML = [
  "<table   width='100%'>\r",
  "   <tr><td>\t<img src=\"https://cdn.x.com/logo.png\"  alt='Logo'>",
  "",
  "      <!--[if mso]><v:rect></v:rect><![endif]-->",
  "  <h1>We&rsquo;re live</h1><p>First   line.</p>",
  "  <a href='https://x.com/shop'>Shop now</a></td></tr>",
  "</table>",
].join("\n");
const code = (html = HTML): EmailDocument =>
  EmailDocumentSchema.parse({
    ...tsx("<Text>x</Text>"),
    blocks: [{ type: "html", id: "h1", html, padding: { top: 12, left: 7 }, customCss: "a:b" }],
  });

describe("an edit changes what it names and nothing else", () => {
  const doc = tsx(
    `<Heading>Big news</Heading><Section background-color="#fff"><Text>Hello <strong>there</strong> friend</Text><Image src="/img/a" alt="A" /></Section><Row><Column><Text>Left</Text></Column><Column><Text>Right</Text></Column></Row><Button href="https://x.com">Buy</Button>`,
  );

  test("one phrase in a section: every other block is the stored one, ids included", () => {
    const { doc: out } = applyDesignEdits(doc, [{ find: "friend", replace: "team" }]);
    const [h, s, r, b] = out.blocks;
    same(h, doc.blocks[0], "heading");
    same(r, doc.blocks[2], "row");
    same(b, doc.blocks[3], "button");
    const before = doc.blocks[1] as unknown as { id: string; children: { id: string }[] };
    const after = s as unknown as { id: string; children: { id: string; text?: string }[] };
    assert.equal(after.id, before.id);
    assert.equal(after.children[0]!.id, before.children[0]!.id);
    assert.match(after.children[0]!.text!, /there team/);
    same(after.children[1], before.children[1], "image");
  });

  test("a footer added at the end: the email above it is untouched", () => {
    const { doc: out } = applyDesignEdits(doc, [
      {
        find: "</Email>",
        replace: `<Section><Text>Acme, 1 Main Street</Text><Link href="{{unsubscribe_url}}">Unsubscribe</Link></Section></Email>`,
      },
    ]);
    assert.equal(out.blocks.length, doc.blocks.length + 1);
    same(out.blocks.slice(0, -1), doc.blocks, "everything above");
    assert.equal(out.blocks.at(-1)!.type, "section");
  });

  test("removing one block, moving a colour, changing a document setting", () => {
    const gone = applyDesignEdits(doc, [
      { find: editableSource(doc)!.match(/ *<Row [\s\S]*<\/Row>\n/)![0], replace: "" },
    ]).doc;
    same(gone.blocks, [doc.blocks[0], doc.blocks[1], doc.blocks[3]], "row gone, rest stays");

    const colour = applyDesignEdits(doc, [
      { find: 'background-color="#fff"', replace: 'background-color="#000000"' },
    ]).doc;
    assert.equal((colour.blocks[1] as { backgroundColor?: string }).backgroundColor, "#000000");
    same(
      (colour.blocks[1] as unknown as { children: unknown }).children,
      (doc.blocks[1] as unknown as { children: unknown }).children,
      "the section's content",
    );
    assert.equal(colour.category, "marketing");
  });

  test("pasted HTML keeps its own whitespace and settings", () => {
    const doc = code();
    const { doc: out } = applyDesignEdits(doc, [{ find: "Shop now", replace: "Shop the drop" }]);
    const block = out.blocks[0] as unknown as Record<string, unknown>;
    assert.equal(block.html, HTML.replace("Shop now", "Shop the drop"));
    assert.equal(block.id, "h1");
    assert.deepEqual(block.padding, { top: 12, left: 7 });
    assert.equal(block.customCss, "a:b");
  });

  test("a custom footer inside a Code email (the reported request)", () => {
    const footer = `<p>Acme, 1 Main Street</p><a href="{{unsubscribe_url}}">Unsubscribe</a>`;
    const { doc: out } = applyDesignEdits(code(), [
      { find: "</td></tr>", replace: `${footer}</td></tr>` },
    ]);
    const html = (out.blocks[0] as unknown as { html: string }).html;
    assert.equal(html, HTML.replace("</td></tr>", `${footer}</td></tr>`));
  });

  test("a Simple email: one line", () => {
    const doc = parseSimpleText("Hi Sam,\n\nThe call is on Monday.\n\n- One\n- Two\n\nMike", {
      category: "transactional",
    }).doc;
    const { doc: out } = applyDesignEdits(doc, [{ find: "Monday", replace: "Tuesday" }]);
    const changed = out.blocks.filter(
      (b, i) => JSON.stringify(b) !== JSON.stringify(doc.blocks[i]),
    );
    assert.equal(changed.length, 1);
    assert.match(JSON.stringify(changed[0]), /Tuesday/);
    assert.equal(out.compositionMode, "simple");
  });

  test("a run's size: in the source, and kept by an edit beside it", () => {
    const base = tsx(`<Text>Hello <span style="font-size: 37px">big</span> world</Text>`);
    assert.match(editableSource(base)!, /<span style="font-size: 37px">big/);
    const { doc: out } = applyDesignEdits(base, [{ find: "world", replace: "moon" }]);
    assert.match(JSON.stringify(out.blocks), /37[^}]*}.*moon/);
  });

  test("a run's font: in the source, and kept by an edit beside it", () => {
    const base = tsx(
      `<Text>Hello <span style="font-family: Georgia, serif">big</span> world</Text>`,
    );
    assert.match(editableSource(base)!, /<span style="font-family: Georgia, serif">big/);
    const { doc: out } = applyDesignEdits(base, [{ find: "world", replace: "moon" }]);
    assert.match(JSON.stringify(out.blocks), /Georgia[^}]*}.*moon/);
  });

  // TSX read before 2026-12-25 didn't show the font of single words. A copy of
  // it, from a repository or an agent, may come back long after.
  test("a copy read before TSX showed a word's font keeps that font", () => {
    const stored = tsx(
      `<Text>Hello <span style="font-family: Georgia, serif">big</span> world</Text><Text>Other line</Text>`,
    );
    const old = editableSource(withoutWordStyles(stored)!)!;
    assert.doesNotMatch(old, /<span/);
    const sent = (source: string) => {
      const next = parseTsxDocument(source, stored).doc;
      const merged = mergeIntoStored(stored, next);
      return { merged, note: keptWordStylesNote(next, merged) };
    };
    assert.deepEqual(sent(old).merged.blocks, stored.blocks);
    const beside = sent(old.replace("Other line", "Another line"));
    assert.deepEqual(beside.merged.blocks[0], stored.blocks[0]);
    assert.match(beside.note!, /keep a font of their own/);
    // The words themselves changed: they are what the author wrote.
    const html = renderToHtml(sent(old.replace("Hello big", "Hi small")).merged);
    assert.match(html, /Hi small world/);
    assert.doesNotMatch(html, /Hello/);
  });

  // Their size came a day later, so a copy may show the font and not the size.
  test("a copy read before TSX showed a word's size keeps that size", () => {
    const big = `<span style="font-family: Georgia, serif; font-size: 24px">big</span>`;
    const stored = tsx(`<Text>Hello ${big} world</Text><Text>Other line</Text>`);
    const send = (source: string) => {
      const next = parseTsxDocument(source, stored).doc;
      const merged = mergeIntoStored(stored, next);
      return { merged, note: keptWordStylesNote(next, merged) };
    };
    const kept = (source: string) => {
      const { merged, note } = send(source.replace("Other line", "Another line"));
      assert.deepEqual(merged.blocks[0], stored.blocks[0]);
      assert.match(JSON.stringify(merged.blocks[1]), /Another line/);
      return note;
    };
    const neither = editableSource(withoutWordStyles(stored)!)!;
    assert.doesNotMatch(neither, /<span/);
    assert.match(kept(neither)!, /keep a font and a size of their own.* To take them off/);
    const onlyFont = editableSource(withoutWordStyles(stored, ["fontSize"])!)!;
    assert.match(onlyFont, /font-family: Georgia/);
    assert.match(kept(onlyFont)!, /keep a size of their own.* To take it off/);
    assert.equal(kept(editableSource(stored)!), null);

    // A body that shows a size says all there is to say about sizes.
    const other = send(
      editableSource(stored)!
        .replace(big, "big")
        .replace("Other", `${big.replace("big", "Other")}`),
    );
    assert.doesNotMatch(JSON.stringify(other.merged.blocks[0]), /marks/);
    assert.equal(other.note, null);
    const off = applyDesignEdits(stored, [{ find: "; font-size: 24px", replace: "" }]).doc;
    assert.doesNotMatch(JSON.stringify(off.blocks), /fontSize":24/);
  });

  test("an edit takes a word's font off, and the headings' font too", () => {
    const stored = parseTsxDocument(
      `<Email heading-font-family="Georgia, serif"><Text>Hello <span style="font-family: Georgia, serif">big</span> world</Text></Email>`,
    ).doc;
    const word = `<span style="font-family: Georgia, serif">big</span>`;
    const plain = applyDesignEdits(stored, [{ find: word, replace: "big" }]).doc;
    assert.equal(withoutWordStyles(plain), null);
    assert.equal(plain.theme.headingFontFamily, "Georgia, serif");
    const headings = applyDesignEdits(stored, [
      { find: ` heading-font-family="Georgia, serif"`, replace: "" },
    ]).doc;
    assert.equal(headings.theme.headingFontFamily, undefined);
    assert.deepEqual(headings.blocks, stored.blocks);
  });

  test("every layout we ship: an edit in each touches one block", () => {
    let edits = 0;
    for (const layout of SECTION_LAYOUTS) {
      const doc = EmailDocumentSchema.parse({
        ...tsx("<Text>x</Text>"),
        blocks: layout.build().blocks,
      });
      const source = editableSource(doc)!;
      const words = [...source.matchAll(/>\s*([^<>{}]{6,60}?)\s*</g)].map((m) => m[1]!);
      for (const find of new Set(words)) {
        if (source.split(find).length !== 2) continue;
        const out = applyDesignEdits(doc, [{ find, replace: "Changed copy" }]).doc;
        const c = designChange(doc, out);
        assert.equal(c.total - c.kept, 1, `${layout.key}: "${find}"`);
        edits++;
      }
    }
    assert.ok(edits > 100, `${edits} edits`);
  });
});

describe("an edit that doesn't match says what to do, and nothing is written", () => {
  const doc = tsx("<Text>Save 20% today</Text><Text>Save 20% tomorrow</Text>");
  test("not there, there twice, empty, no change", () => {
    assert.equal(
      reason(() => applyDesignEdits(doc, [{ find: "Save 30%", replace: "x" }])).reason,
      "not_found",
    );
    const twice = reason(() => applyDesignEdits(doc, [{ find: "Save 20%", replace: "x" }]));
    assert.equal(twice.reason, "ambiguous");
    assert.match(twice.message, /2 times/);
    assert.equal(
      reason(() => applyDesignEdits(doc, [{ find: " ", replace: "x" }])).reason,
      "empty",
    );
    assert.equal(
      reason(() => applyDesignEdits(doc, [{ find: "today", replace: "today" }])).reason,
      "no_change",
    );
    // The second of two: named by its place, and the first isn't kept.
    assert.equal(
      reason(() =>
        applyDesignEdits(doc, [
          { find: "today", replace: "now" },
          { find: "nope", replace: "x" },
        ]),
      ).index,
      1,
    );
  });
  test("`all` changes every one; a `$&` in the new text is text", () => {
    const { doc: out } = applyDesignEdits(doc, [{ find: "20%", replace: "$& off", all: true }]);
    assert.equal(JSON.stringify(out.blocks).split("Save $& off").length - 1, 2);
  });
  test("copied with a straight quote or a line break instead of a space", () => {
    const curly = tsx("<Text>We’re open on Sunday</Text>");
    const { doc: out } = applyDesignEdits(curly, [{ find: "We're  open\non", replace: "Open" }]);
    assert.match(JSON.stringify(out.blocks), /Open Sunday/);
  });
  test("spacing and quotes differ: every way they can, and what is around stays", () => {
    const change = (body: string, find: string) => editSource(body, [{ find, replace: "X" }]);
    assert.equal(change("a&nbsp;&nbsp; b c", "a b"), "X c");
    assert.equal(change("a b c", "a&nbsp;b"), "X c");
    assert.equal(change("say “hi”  now", 'say "hi" now'), "X");
    assert.equal(change("  a\n  b  ", " a b "), "  X  ");
    assert.equal(change("a&nbspb a &amp;nbsp; b", "a &amp;nbsp;  b"), "a&nbspb X");
    assert.equal(reason(() => change("ab", "a b")).reason, "not_found");
    assert.equal(reason(() => change("a party", " art ")).reason, "not_found");
    assert.equal(reason(() => change("smart", " art")).reason, "not_found");
    assert.equal(change("party <b>art</b>", " art "), "party <b>X</b>");
    assert.equal(change("a&nbsp;party of art", " art\n"), "a&nbsp;party of X");
    assert.equal(reason(() => change("a  b, a\nb", "a b")).reason, "ambiguous");
    const lines = (body: string, find: string, replace: string) =>
      editSource(body, [{ find, replace, all: true }]);
    assert.equal(lines("a\n“b”\nc", '\n"b"\n', "\nX\n"), "a\nX\nc", "no blank line is left");
    assert.equal(lines("a  “b”", ' "b" ', " X "), "a X ");
    assert.equal(lines("“b”&nbsp;“b” c", ' "b" ', " X "), " X  X c", "a space is used once");
    assert.equal(editSource("a  b, a\nb.", [{ find: "a b", replace: "c", all: true }]), "c, c.");
  });
  test("a body can't grow past the limit; one already past it can shrink", () => {
    const double = Array.from({ length: 40 }, () => ({ find: "a", replace: "aa", all: true }));
    const e = reason(() => editSource("a".repeat(64), double));
    assert.equal(e.reason, "too_long");
    assert.equal(e.field, `edits[${e.index}].replace`);
    assert.match(e.message, /1,048,576 characters long. The most is 1,000,000/);
    const long = "ab".repeat(MAX_EDITED_CHARS);
    assert.equal(editSource(long, [{ find: "b", replace: "", all: true }]).length, long.length / 2);
  });
  test("a Simple email's own limit is said as the edit's problem", () => {
    const simple = parseSimpleText("Hello there", { category: "marketing" }).doc;
    const grow = (n: number) => () =>
      applyDesignEdits(simple, [{ find: "there", replace: "word ".repeat(n) }]);
    const e = reason(grow(5_000));
    assert.equal(e.reason, "too_long");
    assert.equal(e.field, "edits[0].replace");
    assert.match(e.message, /The most is 20,000/);
    assert.doesNotThrow(grow(3_000));
  });
  // The first one held a server for 47 seconds at twelve (review of #2244).
  test("no `find` can hold the server", () => {
    const nb = "&nbsp;";
    const cases: [string, string][] = [
      [nb.repeat(5_000) + "x", `${`${nb} `.repeat(2_000)}ZZZ`],
      [nb.repeat(150_000), "; ZZZ"],
      [" a".repeat(400_000), `${"a  ".repeat(1_000)}b`],
      [
        "one two three\n".repeat(60_000),
        "word ".repeat(60_000).replace(/word/g, (_, i) => `w${i}`),
      ],
    ];
    for (const [body, find] of cases) {
      const t = process.cpuUsage();
      assert.equal(reason(() => editSource(body, [{ find, replace: "x" }])).reason, "not_found");
      const { user } = process.cpuUsage(t);
      assert.ok(user < 1_500_000, `${find.slice(0, 20)}… took ${Math.round(user / 1000)} ms`);
    }
  });
});

describe("a whole body sent back", () => {
  test("read and returned unchanged: the stored email, exactly", () => {
    const doc = code();
    const back = parseTsxDocument(editableSource(doc)!, doc).doc;
    assert.notEqual(
      JSON.stringify(back.blocks),
      JSON.stringify(doc.blocks),
      "TSX alone isn't exact",
    );
    same(mergeIntoStored(doc, back).blocks, doc.blocks, "merged");
  });
  test("other content in a block's place takes nothing from it; an edited block keeps its own", () => {
    // Text between them: HTML blocks side by side read back as one.
    const doc = tsx(
      "<p>Old hidden preheader line</p><Text>One</Text><p>Sale ends on Friday</p><Text>Two</Text>",
    );
    const css = ["display:none", undefined, "padding:9px", undefined];
    const stored = EmailDocumentSchema.parse({
      ...doc,
      blocks: doc.blocks.map((b, i) => ({ ...b, customCss: css[i] })),
    });
    const next = tsx(
      "<h1>Welcome aboard</h1><Text>One</Text><p>Sale ends on Monday</p><Text>Two</Text>",
    );
    const out = mergeIntoStored(stored, next).blocks as { type: string; customCss?: string }[];
    assert.deepEqual(
      out.map((b) => [b.type, b.customCss]),
      [
        ["html", undefined],
        ["text", undefined],
        ["html", "padding:9px"],
        ["text", undefined],
      ],
    );
    assert.match(JSON.stringify(out), /Welcome aboard.*Monday/);
  });
  test("an edit and a rewrite are told apart", () => {
    const doc = tsx(
      Array.from({ length: 8 }, (_, i) => `<Text>Paragraph ${i} about our spring sale</Text>`).join(
        "",
      ),
    );
    const edit = applyDesignEdits(doc, [{ find: "Paragraph 3", replace: "Part 3" }]).doc;
    assert.equal(designChange(doc, edit).kept, 7);
    assert.ok(designChange(doc, edit).keptShare > 0.9);
    const rewrite = tsx(
      "<Heading>Something else entirely</Heading><Text>All new words here</Text>",
    );
    assert.equal(designChange(doc, rewrite).kept, 0);
    assert.ok(designChange(doc, rewrite).keptShare < 0.5);
  });
  test("a Simple email turned into a designed one is the new body", () => {
    const simple = parseSimpleText("Hi", { category: "transactional" }).doc;
    const designed = tsx("<Text>Hi</Text>");
    assert.equal(mergeIntoStored(simple, designed), designed);
  });
});

test("what a rewrite of a Code email removed is reported", () => {
  const removed = designRemovals(code(), tsx("<Heading>We're live</Heading>"));
  assert.deepEqual(removed, ["1 image (logo.png)", "1 of 1 link"]);
  assert.deepEqual(designRemovals(code(), code()), []);
  // The same picture and link as components aren't a loss.
  assert.deepEqual(
    designRemovals(
      code(),
      tsx(
        `<Image src="https://cdn.x.com/logo.png" alt="Logo" /><Button href="https://x.com/shop">Shop now</Button>`,
      ),
    ),
    [],
  );
});

test("matching long sequences is fast and in order", () => {
  const a = Array.from({ length: 60_000 }, (_, i) => `w${i % 900}`);
  const b = [...a.slice(0, 30_000), "new", ...a.slice(30_000)];
  const t0 = cpuNow();
  assert.equal(matchSequences(a, b).length, a.length);
  assert.ok(cpuNow() - t0 < 1_000);
  assert.deepEqual(matchSequences(["a", "b", "c"], ["c", "a", "c"]), [
    [0, 1],
    [2, 2],
  ]);
});
