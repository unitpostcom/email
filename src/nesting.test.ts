import assert from "node:assert/strict";
import { test } from "node:test";

import sanitizeHtml from "sanitize-html";

import { flattenNesting, MAX_OPEN_TAGS, nestsTooDeep, sanitizeNested } from "./nesting";
import { sanitizeEmailHtml } from "./sanitize";
import { cpuNow } from "./testing/cpu-now";
import { htmlToPlainText } from "./text";

const TEXT_ONLY = { allowedTags: [], allowedAttributes: {} };
const ALL_TAGS = {
  allowedTags: false,
  allowedAttributes: false,
  allowVulnerableTags: true,
} as const;

/** The most tags the parser held open at once. */
function deepest(html: string): number {
  let open = 0;
  let most = 0;
  sanitizeHtml(html, {
    ...TEXT_ONLY,
    onOpenTag: () => (most = Math.max(most, ++open)),
    onCloseTag: () => open--,
  });
  return most;
}

// Deterministic generator (mulberry32), so a failure reproduces.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = "b i p div td tr th table li ul a span center br img font h2 o:p".split(" ");
const PIECES = [
  ...NAMES.flatMap((n) => [`<${n}>`, `<${n}>`, `</${n}>`, `<${n.toUpperCase()} class="x">`]),
  '<a href="https://example.com/?a=1&amp;b=2">',
  '<i title="a > b">',
  "<b title='</b>'>",
  "<br/>",
  "<div/>",
  "<!-- <b><b> -->",
  "<!-->",
  "<!doctype html>",
  "a < b",
  "</ x>",
  "word ",
  "&amp;",
  "\n",
];
function randomHtml(rand: () => number, most: number): string {
  let html = "";
  for (let i = Math.floor(rand() * most); i > 0; i--) {
    html += PIECES[Math.floor(rand() * PIECES.length)]!;
  }
  return html;
}

test("HTML within the limit gets exactly what sanitize-html returns", () => {
  const rand = rng(11);
  for (let i = 0; i < 5_000; i++) {
    const html = randomHtml(rand, 40);
    for (const options of [TEXT_ONLY, ALL_TAGS]) {
      assert.equal(sanitizeNested(html, options), sanitizeHtml(html, options), html);
    }
  }
  const full = `${"<div>".repeat(MAX_OPEN_TAGS)}<br>deep`;
  assert.equal(sanitizeNested(full, ALL_TAGS), sanitizeHtml(full, ALL_TAGS));
  assert.equal(nestsTooDeep(full), false);
  assert.equal(nestsTooDeep(`<div><div>${full}`), true);
});

test("unclosed paragraphs, list items and cells don't count as nesting", () => {
  const n = MAX_OPEN_TAGS * 3;
  assert.equal(nestsTooDeep("<p>a".repeat(n)), false);
  assert.equal(nestsTooDeep(`<ul>${"<li>a".repeat(n)}`), false);
  assert.equal(nestsTooDeep(`<table>${"<tr><td>a<td>b".repeat(n)}`), false);
});

test("past the limit only the deepest tags go: the words and the outer markup stay", () => {
  const n = MAX_OPEN_TAGS + 200;
  const html = `<p>first</p>${"<b>".repeat(n)}deep${"</b>".repeat(n)}<p>last <a href="https://example.com/a">link</a></p>`;
  const { html: clean } = sanitizeEmailHtml(html);
  assert.equal(
    clean,
    `<p>first</p>${"<b>".repeat(MAX_OPEN_TAGS)}deep${"</b>".repeat(MAX_OPEN_TAGS)}<p>last <a href="https://example.com/a">link</a></p>`,
  );
  assert.equal(htmlToPlainText(html), "first\ndeep\nlast link (https://example.com/a)");
});

test("past the limit a script and a stylesheet still leave no text behind", () => {
  const deep = "<b>".repeat(MAX_OPEN_TAGS + 50);
  const html = `${deep}<script>alert(1)</script><style>b{color:red}</style><title>t</title>hi`;
  assert.equal(htmlToPlainText(html), "hi");
  const { html: clean } = sanitizeEmailHtml(
    `${deep}<script>alert(1)</script>hi<img src=x onerror=alert(1)>`,
  );
  assert.doesNotMatch(clean, /script|alert|onerror/);
});

test("past the limit a tag may have any name", () => {
  for (const name of ["constructor", "tostring", "hasownproperty", "x-1", "o:p"]) {
    const html = `${`<${name}>`.repeat(MAX_OPEN_TAGS + 50)}hi</${name}></constructor>`;
    assert.equal(htmlToPlainText(html), "hi", name);
    assert.equal(sanitizeEmailHtml(html).html, "hi", name);
  }
});

test("flattenNesting keeps a parser within the limit, and every word", () => {
  const rand = rng(12);
  let flattened = 0;
  for (let i = 0; i < 20_000; i++) {
    const html = randomHtml(rand, 60);
    for (const max of [1, 3, 8]) {
      const flat = flattenNesting(html, max);
      if (deepest(html) > max + 1) flattened++;
      assert.ok(deepest(flat) <= max + 1, `${max}: ${html}\n→ ${flat}`);
      assert.equal(sanitizeHtml(flat, TEXT_ONLY), sanitizeHtml(html, TEXT_ONLY), html);
    }
  }
  assert.ok(flattened > 10_000, `the corpus nests past the limits (${flattened})`);
});

// Each ran in time that grew with the square of its length: 512 KB took 6 to
// 12 s. Four times the length may take eight times the time, where the square
// is sixteen.
const HOSTILE: Record<string, (chars: number) => string> = {
  "closing tags that match nothing": (n) => "<b>".repeat(n / 6) + "</i>".repeat(n / 8),
  "tags never closed": (n) => "<b>".repeat(n / 3),
  "deep and closed": (n) => "<b>".repeat(n / 7) + "</b>".repeat(n / 7),
  "paragraphs and cells in each other": (n) => "<p><td>".repeat(n / 14) + "</i>".repeat(n / 8),
  "a closing </p> under open tags": (n) => "<b>".repeat(n / 6) + "</p>".repeat(n / 8),
  "a block after each cell": (n) => "<td>x</td><div>".repeat(n / 15),
  "nested lists": (n) => "<ul><li>x".repeat(n / 9),
  "a quote never closed": (n) => '<a title="'.repeat(n / 10),
  "comments never closed": (n) => `${"<b>".repeat(2000)}${"<!--".repeat(n / 4)}`,
};
for (const [name, make] of Object.entries(HOSTILE)) {
  test(`time grows with the length: ${name}`, () => {
    for (const run of [
      (html: string) => htmlToPlainText(html),
      (html: string) => sanitizeEmailHtml(html, { keepColorScheme: true }),
    ]) {
      const best = (html: string) => {
        let least = Infinity;
        for (let i = 0; i < 3; i++) {
          const started = cpuNow();
          run(html);
          least = Math.min(least, cpuNow() - started);
        }
        return least;
      };
      run(make(64 * 1024)); // warm up
      const small = best(make(128 * 1024));
      const large = best(make(512 * 1024));
      assert.ok(large < Math.max(small, 10) * 8, `${small} ms, then ${large} ms`);
    }
  });
}
