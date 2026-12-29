import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseTsxDocument, printTsx } from "./codec";
import { SECTION_LAYOUTS } from "./layouts";
import { parseDocument } from "./schema";

const notes = (tsx: string) => parseTsxDocument(tsx).warnings;

// 2026-12-22: `<Else>` isn't ours, so its unsubscribe link was gone from the
// email and nothing said so.
describe("what a tsx body loses is said", () => {
  it("an element we don't have, with what to write instead", () => {
    const [lost, link] = notes(
      '<Condition if="a"><Text>A</Text><Else><Link href="x">B</Link></Else></Condition>',
    );
    assert.match(lost!, /^<Else> isn't an element here.*<Branch if="…">/);
    assert.match(link!, /^<Link> inside <Else> was kept as raw HTML/);
    assert.match(notes('<For each="x"><Text>a</Text></For>')[0]!, /Write <Loop each=/);
    assert.match(
      notes('<div><Link href="x">A</Link></div>')[0]!,
      /^<Link> inside <div>.*<Section>/,
    );
    assert.match(notes("<Html><p>a</p></Html>")[0]!, /Write the HTML itself, without <Html>/);
    assert.equal(notes("Here it is: <Email><Text>Hi</Text></Email>").length, 1);
    assert.match(notes('<Text>Hi <Link href="x">A</Link></Text>')[0]!, /read as plain words/);
  });

  it("spacing written the CSS way, with how it's written here", () => {
    assert.deepEqual(notes("<Text padding-top={8}>a</Text>"), [
      "<Text> has no `padding-top` attribute; it was ignored. Write `padding={{ top: 8 }}` (a side left out is 0).",
    ]);
    assert.match(notes('<Text padding="8px 4px">b</Text>')[0]!, /isn't valid.*padding=\{\{ top: 8/);
    assert.match(notes("<Divider margin-top={12} />")[0]!, /Write `margin=\{\{ top: 12 \}\}`/);
    assert.deepEqual(notes("<Text padding={{ top: 8 }}>a</Text>"), []);
  });

  it("an attribute a block doesn't have, or a value it can't use", () => {
    assert.deepEqual(notes('<Text css="color:red" wobble="1">Hi</Text>'), [
      "<Text> has no `css` attribute; it was ignored. Use `custom-css`.",
      "<Text> has no `wobble` attribute; it was ignored.",
    ]);
    assert.deepEqual(notes('<Text padding="abc">Hi</Text>'), [
      "<Text> `padding` value isn't valid; it was ignored. Write `padding={{ top: 8, bottom: 8 }}` (a side left out is 0).",
    ]);
  });

  it("a column's percent width is its number; one out of range says it was ignored", () => {
    const row = (width: string) =>
      `<Row><Column width=${width}><Text>a</Text></Column><Column width={75}><Text>b</Text></Column></Row>`;
    const width = (tsx: string) => {
      const [block] = parseTsxDocument(`<Email>${tsx}</Email>`).doc.blocks;
      return block?.type === "row" ? block.columns[0]!.width : null;
    };
    assert.equal(width(row('"25%"')), 25);
    assert.deepEqual(notes(row('"25%"')), []);
    assert.equal(width(row("{400}")), 50);
    assert.deepEqual(notes(row("{400}")), ["<Column> `width` value isn't valid; it was ignored."]);
  });

  it("a comment is read to its own end, however many never close", () => {
    const first = (tsx: string) => notes(tsx).find((n) => /sent as typed/.test(n));
    assert.match(first("<Text>{/* a */ b} {/* c */}</Text>")!, /^`\{\/\* c \*\/\}`/);
    assert.match(first('<Text>{/* a */}{"b"}</Text>')!, /^`\{\/\* a/);
    assert.match(first('<Text>{"b"}{/* a */}</Text>')!, /^`\{"b"\}`/);
    for (const ok of ["<Text>{/* a</Text>", "<Text>{/* a */ b}</Text>", "<Text>{/* a */}}</Text>"])
      assert.equal(first(ok), undefined, ok);
    for (const body of ["{/*".repeat(150_000), `${"{/*".repeat(150_000)}*/ x`]) {
      const t = process.cpuUsage();
      assert.equal(first(`<Text>${body}</Text>`), undefined);
      const { user } = process.cpuUsage(t);
      assert.ok(user < 1_500_000, `took ${Math.round(user / 1000)} ms`);
    }
  });

  it("a React string or comment, which is sent with its braces", () => {
    assert.deepEqual(notes('<Text>{"Hi there"}</Text>'), [
      '`{"Hi there"}` is sent as typed, braces included; write the words or HTML without `{…}`.',
    ]);
    for (const tsx of [
      "<Text>a{' '}b</Text>",
      "<div>{`<table><tr><td>A long one</td></tr></table>`}</div>",
      "<Email>{/* header */}<Text>Hi</Text></Email>",
    ])
      assert.equal(notes(tsx).filter((n) => /sent as typed/.test(n)).length, 1, tsx);
    for (const ok of [
      '<Button href={"https://x.test"} class={`mt-4`}>Go</Button>',
      '<Text>{{ "a" | upcase }} {{first_name}} {% if a == "b" %}c{% endif %}</Text>',
      '<Code>{`{"a"}`}</Code>',
      "<style>.a{color:red}</style><p>{x}</p>",
    ])
      assert.deepEqual(notes(ok), [], ok);
  });

  it("once each, and never a wall of them", () => {
    assert.equal(notes('<Text a="1">A</Text><Text a="1">B</Text>').length, 1);
    const many = Array.from({ length: 40 }, (_, i) => `<Text x${i}="1">A</Text>`).join("");
    assert.equal(notes(many).length, 13);
    assert.equal(notes(many).at(-1), "And 28 more like these.");
  });

  it("nothing for what is right: HTML, code samples, our own layouts", () => {
    for (const ok of [
      '<div><p>Hi</p></div><Text class="mt-4" key="a">Hi <a href="x">A</a></Text>',
      "<Code>{`<Else>`}<Foo>x</Foo></Code><Markdown>**a** <b>c</b></Markdown>",
      '<Button href="x" borderRadius={8} border-width={1}>Go</Button>',
      "<Row><Column width={50} border-width={1}><Text>a</Text></Column></Row>",
    ])
      assert.deepEqual(notes(ok), [], ok);
    for (const l of SECTION_LAYOUTS)
      assert.deepEqual(notes(printTsx(parseDocument(l.build()))), [], l.key);
  });
});
