import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { cleanFilledMarkup, filledMarkupText, type FilledMarkup } from "./html-block-cache";
import { sanitizeEmailHtml } from "./sanitize";
import { htmlToPlainText } from "./text";

// An HTML block is cleaned once for all recipients of an email and their
// values put in (html-block-cache.ts). The one promise: each recipient gets
// exactly what cleaning their own block gives.

const same = (html: string) => html;
/** `template` with each `[[n]]` filled by `values[n]`, as a fill reports it. */
function fill(template: string, values: readonly string[]): FilledMarkup {
  const printed: [number, number][] = [];
  let html = "";
  let at = 0;
  for (const m of template.matchAll(/\[\[(\d+)\]\]/g)) {
    html += template.slice(at, m.index);
    const value = values[Number(m[1])] ?? "";
    printed.push([html.length, html.length + value.length]);
    html += value;
    at = m.index + m[0].length;
  }
  return { html: html + template.slice(at), printed };
}

function agrees(
  template: string,
  people: readonly (readonly string[])[],
  surface: string | null = "#ffffff",
) {
  for (const values of people) {
    const filled = fill(template, values);
    const on = () => surface;
    const where = JSON.stringify({ template, values });
    assert.equal(
      cleanFilledMarkup(filled, on, same),
      sanitizeEmailHtml(filled.html, { bodyTextOn: on }).html,
      `HTML: ${where}`,
    );
    assert.equal(
      filledMarkupText(filled, htmlToPlainText),
      htmlToPlainText(filled.html),
      `text: ${where}`,
    );
  }
}

/** How often `toText` ran for these recipients. */
function textRuns(template: string, people: readonly (readonly string[])[]): number {
  let runs = 0;
  for (const values of people) {
    const filled = fill(template, values);
    cleanFilledMarkup(filled, () => null, same);
    filledMarkupText(filled, (html) => {
      runs += 1;
      return htmlToPlainText(html);
    });
  }
  return runs;
}

const LINK = (id: string) => `https://www.example.com/unsubscribe?token=${id}.sig&amp;v=1`;

describe("html-block-cache", () => {
  test("a block is worked on once, whoever it is for", () => {
    const body = `<p>Hi [[0]] in [[1]]</p><a href="[[2]]">Unsubscribe</a><a href="https://shop.example/?c=[[3]]">Shop</a>`;
    const people = Array.from({ length: 20 }, (_, i) => [
      `Ann ${i}`,
      `Town${i}`,
      LINK(`t${i}`),
      `id-${i}`,
    ]);
    agrees(body, people);
    assert.equal(textRuns(`<div>once</div>${body}`, people), 1);
  });

  test("a value that could change the result is cleaned on its own", () => {
    const nasty = [
      "<b>x</b>",
      "a & b",
      "&copy",
      "copy",
      "amp;",
      "lt",
      " padded ",
      "two  spaces",
      "a\nb",
      "\u0001",
      "•",
      "",
      'q" onclick="x',
      "O'Brien",
      "&#39;",
      "javascript:alert(1)",
      "https://x.example/a?b=1&c=2",
      "https://x.example/",
      "\u00a0",
      "b",
      "script",
      "/style",
      "https://x.example/utm_medium=powered_by",
      "red",
      "expression(1)",
      "é ü",
      "Zoë",
    ];
    const places = [
      "<p>a [[0]] b</p>",
      "<p>[[0]]</p>",
      "<p>&[[0]]</p>",
      "<p>&#[[0]];</p>",
      "<p>&am[[0]]</p>",
      "<[[0]]>x</[[0]]>",
      "a <[[0]]",
      '<a href="[[0]]">x</a>',
      '<a href="[[0]]">[[0]]</a>',
      '<a href="https://x.example/[[0]]">y</a>',
      '<a href="https://[[0]]/a">y</a>',
      '<a href="https://x.example/a">[[0]]</a>',
      '<a href="red">[[0]]</a>',
      '<a href="https://x.example/">https://x.example/[[0]]</a>',
      '<a href="[[0]]">https://x.example/</a>',
      "<a href=[[0]]>z</a>",
      '<a [[0]]="x">z</a>',
      '<p style="color:[[0]]">c</p>',
      '<p class="[[0]]">hidden</p>',
      '<img alt="[[0]]" src="https://x.example/[[0]].png">',
      '<img src="[[0]]">',
      "<style>.a{color:[[0]]}</style><p>s</p>",
      "<style>@[[0]] url(x);</style><p>s</p>",
      "<!-- [[0]] --><p>c</p>",
      "<!--[if mso]><p>[[0]]</p><![endif]--><p>m</p>",
      '<!--[if mso]><v:rect href="[[0]]"></v:rect><![endif]-->',
      "<title>[[0]]</title><p>t</p>",
      '<body style="color:[[0]]"><p>b</p></body>',
      '<body style="color:#fff"><p>[[0]]</p></body>',
      '<span style="display:none">[[0]]</span>after',
      "<ul><li>[[0]]</li></ul>",
      "• [[0]]<p>x</p>",
      "<table><tr><td>[[0]]</td><td>[[0]]</td></tr></table>",
      "<pre>[[0]]\n  x</pre>",
      "<script>[[0]]</script>d",
      '<a href="mailto:[[0]]">m</a>',
      '<a href="#">[[0]]</a>',
      "{{ [[0]] }}",
      '<p title="a > [[0]]">x</p>',
      '<p title="[[0]]>x</p>',
    ];
    // Twice each way round, so every value meets an entry another one made.
    for (const place of places) {
      agrees(
        place,
        [...nasty, "plain", ...nasty.toReversed()].map((v) => [v]),
      );
      agrees(
        `${place}[[1]]`,
        nasty.map((v, i) => [v, nasty[(i * 7) % nasty.length]!]),
      );
    }
  });

  test("a value equal to the words around it, or to another value", () => {
    const body = `<a href="[[0]]">[[1]]</a><p>[[2]]</p>`;
    agrees(body, [
      ["https://x.example/a", "Open", "Open"],
      ["https://x.example/a", "https://x.example/a", "x"],
      ["https://x.example/b", "https://x.example/a", "https://x.example/b"],
    ]);
  });

  test("words equal to the link's own address print once", () => {
    agrees(`<a href="mailto:ann">[[0]]</a>`, [["Ann"], ["mailto:ann"], ["Bo"]]);
  });

  test("a link's hidden words and a second href don't change what is printed", () => {
    const url = "https://x.example/a";
    const other = "https://x.example/b";
    agrees(`<a href="[[0]]">https:<span style="display:none">x</span>//x.example/a</a>`, [
      [other],
      [url],
    ]);
    agrees(`<a href="${url}" data-href="ann">[[0]]</a>`, [["bo"], ["ann"]]);
    agrees(`<a data-href="ann" href="${url}">[[0]]</a>`, [["bo"], ["ann"]]);
    agrees(`<a href="[[0]]" data-href="[[1]]">[[1]]</a>`, [
      [other, "bo"],
      [url, "ann"],
    ]);
  });

  test("a value that completes our own mark's address keeps the link out of the words", () => {
    agrees('<a href="https://x.example/?utm_medium=powered_[[0]]">See</a>', [["x"], ["by"], ["y"]]);
  });

  test("a whole address and a host written into one don't share an entry", () => {
    const address = [["https://shop.example/a"], ["https://shop.example/"]];
    const hosts = [["javascript:alert(1)"], ["shop.example"], ["a b"], ["//evil.example"]];
    for (const [open, close] of [
      ['<a href="', '">Go</a>'],
      ['<p>One</p>`` &lt;img src="', '" alt="x"&gt; ``'],
      ["<p>At ", "</p>"],
    ] as const) {
      const whole = `${open}[[0]]${close}`;
      const written = `${open}https://[[0]]/${close}`;
      agrees(whole, address);
      agrees(written, hosts);
      agrees(whole, [...address, ...hosts]);
    }
  });

  test("the color a block sits on is part of the answer", () => {
    const body = `<body style="color:#ffffff"><p>Hi [[0]]</p></body>`;
    for (const surface of ["#ffffff", "#000000", null, "#ffffff"])
      agrees(body, [["Ann"], ["Bo"]], surface);
  });

  test("random blocks and values", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pieces = [
      "<p>",
      "</p>",
      "<b>",
      "</b>",
      '<div style="color:red">',
      "</div>",
      '<a href="https://x.example/a">',
      '<a href="[[0]]">',
      "</a>",
      "[[0]]",
      "[[1]]",
      "[[2]]",
      " ",
      "&",
      "&amp;",
      "&nbsp;",
      "<br>",
      "<",
      ">",
      '"',
      "text",
      "\n",
      "<table><tr><td>",
      "</td></tr></table>",
      "<style>.x{}",
      "</style>",
      "<!--",
      "-->",
      "<!--[if mso]>",
      "<![endif]-->",
      "<li>",
      "•",
      '="',
      '<img src="https://x.example/[[1]].png" alt="i">',
      '<a href="https://x.example/?q=[[1]]">',
    ];
    const words = [
      "Ann",
      "Bo Li",
      "x",
      "a&amp;b",
      "",
      " ",
      "https://x.example/a",
      LINK("z"),
      "copy",
      "9",
      "Ünï",
      "a.b",
      "&lt;i&gt;",
      "1/2",
      "b:c",
    ];
    for (let i = 0; i < 1000; i++) {
      const template = Array.from({ length: 1 + next(12) }, () => pieces[next(pieces.length)]).join(
        "",
      );
      agrees(
        template,
        Array.from({ length: 3 }, () => [0, 1, 2].map(() => words[next(words.length)]!)),
      );
    }
  });
});
