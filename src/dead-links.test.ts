import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { deadLinks, isDeadHref } from "./dead-links";
import { leftoverNotes, lintEmailDesign } from "./design-lint";
import { collectDocumentWarnings } from "./diagnostics";
import { parseDocument } from "./schema";

const doc = (blocks: unknown[]) => parseDocument({ language: "v2", blocks });
const button = (id: string, text: string, href: string) => ({ type: "button", id, text, href });

describe("links that open nothing in an inbox (walk of 2026-12-29)", () => {
  test("no https://, a placeholder or nothing at all", () => {
    for (const href of [
      "",
      "#",
      "https://",
      "https://example.com/shop",
      "unitpost.com/?u={{first_name}}",
      "acme.com:8443/shop",
      "/shop",
      "60",
    ])
      assert.equal(isDeadHref(href), true, href);
    for (const href of [
      "https://acme.com",
      "HTTP://acme.com",
      "mailto:sam@acme.com",
      "tel:+15550100",
      "sms:+15550100",
      "myapp://open",
      "{{ cta_url }}",
      "{{unsubscribe_url}}",
      "{% if vip %}https://a.com{% endif %}",
      "#prices",
    ])
      assert.equal(isDeadHref(href), false, href);
  });

  test("buttons, links, linked pictures and words in a text are all read", () => {
    const found = deadLinks(
      doc([
        button("b", "Shop now", "acme.com/shop"),
        { type: "link", id: "l", text: "More", href: "#" },
        { type: "image", id: "i", src: "https://acme.com/a.png", alt: "Tea", href: "60" },
        { type: "image", id: "plain", src: "https://acme.com/a.png", alt: "Tea" },
        { type: "image", id: "none", src: "", alt: "Tea", href: "60" },
        {
          type: "text",
          id: "t",
          text: "Read this",
          content: [{ text: "Read " }, { text: "this", marks: { link: "acme.com" } }],
        },
      ]),
    );
    assert.deepEqual(
      found.map((l) => [l.id, l.label]),
      [
        ["b", "Shop now"],
        ["l", "More"],
        ["i", "Tea"],
        ["t", "this"],
      ],
    );
  });

  test("the issue list says it once, and the publish note names them", () => {
    const one = doc([button("b", "Shop now", "60")]);
    const said = (d: ReturnType<typeof doc>) =>
      collectDocumentWarnings(d)
        .filter((w) => w.kind === "dead-link")
        .map((w) => [w.title, w.detail, w.blockId]);
    assert.deepEqual(said(one), [
      [
        "Link goes nowhere",
        '"Shop now" opens "60". Give it a full address that starts with https://.',
        "b",
      ],
    ]);
    assert.deepEqual(said(doc([button("b", "Shop now", "#")])), [
      [
        "Link goes nowhere",
        '"Shop now" has no address yet. Add one that starts with https://.',
        "b",
      ],
    ]);
    assert.deepEqual(said(doc([button("a", "One", "#"), button("b", "Two", "acme.com")])), [
      [
        "2 links go nowhere",
        '"One", "Two". Give each its real address, starting with https://.',
        "a",
      ],
    ]);
    assert.equal(
      said(doc([button("a", "One", "https://example.com")]))[0]![1],
      '"One" still has the sample address. Add the real one.',
    );
    assert.deepEqual(said(doc([button("a", "One", "{{ cta_url }}")])), []);
    assert.deepEqual(leftoverNotes(one), [
      '1 link goes nowhere yet ("Shop now"). Add its address.',
    ]);
    assert.match(
      lintEmailDesign(one).find((h) => h.rule === "placeholder-link")!.message,
      /links to 60, which has no https:\/\/ and opens nothing in an inbox/,
    );
  });
});
