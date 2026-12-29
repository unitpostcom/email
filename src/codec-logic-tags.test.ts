// Codec reading of the logic tags (review of M1, 2026-12-08): <Condition>,
// <Loop> and <Branch> match only as written, so a lowercase `<loop>` in an
// older template stays raw HTML; and a `>` inside a quoted attribute value
// belongs to the value (tagEnd), as in JSX.
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkCode } from "./code-check";
import { parseTsxDocument, printTsx, TsxParseError } from "./codec";

test("a lowercase <loop> in a v1 TSX body stays raw HTML", () => {
  const { doc } = parseTsxDocument(
    '<Email><loop each="items" as="item"><p>hi</p></loop><condition if="x">y</condition></Email>',
  );
  assert.equal(doc.language ?? "v1", "v1");
  const types = doc.blocks.map((b) => b.type);
  assert.ok(!types.includes("loop"), JSON.stringify(types));
  assert.ok(!types.includes("condition"), JSON.stringify(types));
  const html = JSON.stringify(doc.blocks);
  assert.match(html, /<loop each=\\"items\\"/);
  assert.match(html, /<condition if=\\"x\\">/);
});

test("other known tags still match in any case", () => {
  const { doc } = parseTsxDocument("<Email><text>Hello</text></Email>");
  assert.equal(doc.blocks[0]?.type, "text");
});

test("a quoted > belongs to the attribute value", () => {
  const { doc } = parseTsxDocument(
    '<Email language="v2"><Condition if="order.total > 100"><Text>Big order</Text></Condition></Email>',
  );
  const block = doc.blocks[0] as { type: string; branches: { if?: string }[] };
  assert.equal(block.type, "condition");
  assert.equal(block.branches[0]?.if, "order.total > 100");
});

test("an unclosed quote falls back to the first >", () => {
  const { doc } = parseTsxDocument("<Email><Text>Ann's \"order</Text><Text>Next</Text></Email>");
  assert.equal(doc.blocks.length, 2);
  assert.equal((doc.blocks[1] as { text?: string }).text, "Next");
});

// "<" and "<=" are operators in our docs, so they're written as they are read
// (release tests 2026-12-28): `{% if price <= 20 %}` before a bold word lost
// its "<" and the bold, and the message was "Use == to compare, not =".
test("a < in a tag or a variable compares, in every block with words", () => {
  const said = (code: string) => {
    const { doc } = parseTsxDocument(code);
    // The Code tab has nothing to say about it, and prints it back the same.
    assert.deepEqual(checkCode(code, { doc }), [], code);
    const again = parseTsxDocument(printTsx(doc)).doc;
    const plain = (blocks: unknown) => JSON.stringify(blocks).replace(/"id":"[^"]*",?/g, "");
    assert.equal(plain(again.blocks), plain(doc.blocks), code);
    return doc.blocks[0] as { text: string; content?: { text: string; marks?: object }[] };
  };
  for (const words of [
    "{% if price < 20 %}cheap{% endif %}",
    "{% if price <= 20 %}cheap{% endif %}",
    "{% if price<20 %}cheap{% endif %}",
    "{% if price <limit %}cheap{% endif %}",
    "{% if price < 20 and stock > 3 %}cheap{% endif %}",
    '{% if price < 20 %}cheap{% elsif plan < "b" %}b{% endif %}',
  ]) {
    assert.equal(said(`<Text>${words}</Text>`).text, words);
    assert.equal(said(`<Heading level={2}>${words}</Heading>`).text, words);
    assert.equal(said(`<Button href="https://a.co">${words}</Button>`).text, words);
    const bold = said(`<Text>${words} <strong>now</strong></Text>`);
    assert.equal(bold.text, `${words} now`);
    assert.deepEqual(bold.content?.at(-1), { text: "now", marks: { bold: true } });
  }
  const list = parseTsxDocument("<List><li>{% if n < 5 %}few{% endif %} <em>left</em></li></List>");
  assert.equal(
    (list.doc.blocks[0] as unknown as { items: { text: string }[] }).items[0]?.text,
    "{% if n < 5 %}few{% endif %} left",
  );
});

test("a < in a tag never swallows the block after it", () => {
  const { doc } = parseTsxDocument(
    "<Text>{% if price < 20 %}cheap{% endif %}</Text><Text>next</Text><div>{% if a < 5 %}x{% endif %}</div>",
  );
  const [first, next, html] = doc.blocks as { type: string; text?: string; html?: string }[];
  assert.equal(first?.text, "{% if price < 20 %}cheap{% endif %}");
  assert.equal(next?.text, "next");
  // HTML stays as written.
  assert.equal(html?.html, "<div>{% if a < 5 %}x{% endif %}</div>");
});

test("a tag nobody closed still ends where the markup starts", () => {
  const { doc } = parseTsxDocument(
    "<Text>{{ first_name </Text><Text>b }}</Text><Text>{{ a <strong>b</strong> }}</Text>",
  );
  assert.deepEqual(
    doc.blocks.map((b) => (b as { text?: string }).text),
    ["{{ first_name", "b }}", "{{ a b }}"],
  );
});

// A list keeps only its <li> items. A condition around some of them was dropped
// without a word, so "members only" reached everyone (release tests 2026-12-28).
test("a condition or a loop around list items is refused, never dropped", () => {
  for (const items of [
    "<li>All</li>{% if vip %}<li>Members only</li>{% endif %}",
    "{% for x in items %}<li>{{ x }}</li>{% endfor %}",
    "\n  <li>All</li>\n  {%- if vip -%}\n  <li>Members only</li>\n  {%- endif -%}\n",
  ]) {
    assert.throws(
      () => parseTsxDocument(`<Email><Section><List>${items}</List></Section></Email>`),
      (err: unknown) =>
        err instanceof TsxParseError && /can't go around the items of a <List>/.test(err.message),
      items,
    );
  }
  // Inside an item it works, so nothing is said.
  const inside = parseTsxDocument("<List><li>All{% if vip %} and more{% endif %}</li></List>");
  assert.deepEqual(inside.warnings, []);
  // Version 1 has no logic: the tag is only words, left out and named.
  const v1 = parseTsxDocument("<List>{% if vip %}<li>One</li>{% endif %}</List>", undefined, {
    logic: false,
  });
  assert.match(v1.warnings.join(" "), /\{% if vip %\}/);
});

test("words in a list outside its items are named, and the items stay", () => {
  const items = (code: string) => {
    const { doc, warnings } = parseTsxDocument(code);
    const list = doc.blocks[0] as unknown as { items: { text: string }[] };
    return { texts: list.items.map((i) => i.text), said: warnings.join(" ") };
  };
  for (const [code, words] of [
    ["<List>One</List>", "One"],
    ["<List>\n- One\n- Two\n</List>", "- One - Two"],
    ["<List><ListItem>One</ListItem><ListItem>Two</ListItem></List>", "One Two"],
  ] as const) {
    const { texts, said } = items(code);
    assert.deepEqual(texts, [], code);
    assert.ok(said.includes(`"${words}"`), `${code}: ${said}`);
    assert.match(said, /<li>/, code);
  }
  const kept = items("<List>\n  <!-- two -->\n  <li>One</li>\n  <li>Two</li>\n</List>");
  assert.deepEqual(kept, { texts: ["One", "Two"], said: "" });
});

test("a <Condition> in a text or a list says that everyone gets the words", () => {
  for (const [code, way] of [
    ['<Text>All <Condition if="vip">and more</Condition></Text>', /\{% if … %\}/],
    ['<List><li>All</li><Condition if="vip"><li>More</li></Condition></List>', /<List> .*inside/],
    ['<Heading><Loop each="items">{{ item }}</Loop></Heading>', /\{% for … %\}/],
  ] as const) {
    const said = parseTsxDocument(`<Email>${code}</Email>`).warnings.join(" ");
    assert.match(said, /does nothing/, code);
    assert.match(said, way, code);
  }
});
