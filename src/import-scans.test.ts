import { test } from "node:test";
import assert from "node:assert/strict";

import {
  firstBackgroundValue,
  firstOpenTag,
  isWordOrDash,
  matchAtRunStarts,
  replaceImgSrcAttrs,
  scanInlineTokens,
  scanListItems,
  scanOpenTags,
  scanOpenTagsOf,
  stripDelimitedAsciiCi,
  stripDoctypes,
  stripElements,
  stripTags,
} from "./linear-scans";
import { htmlToBlocks, parseTsx } from "./codec";
import { detectHtmlBackground, detectHtmlLayoutWidth } from "./html-import";
import { resolveHtmlImageSrcs } from "./library-image-url";

// The template-import regexes these scans replaced (F-33), kept here to prove
// the scans read exactly what they read.
const OLD_INLINE_RE = /<\/?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
const OLD_PAIR_RE = /([\w-]+)\s*:\s*(?:"([^"]*)"|'([^']*)'|(-?\d+(?:\.\d+)?)|(\w+))\s*,?/g;
const PAIR_RE = /([\w-]+)\s*:\s*(?:"([^"]*)"|'([^']*)'|(-?\d+(?:\.\d+)?)|(\w+))\s*,?/y;
const OLD_LI_RE = /<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi;
const OLD_TAG_RE = /<[^>]*>/g;
const OLD_DOCTYPE_RE = /<!doctype[^>]*>/gi;
const OLD_ELEMENT_RE = /<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi;
const OLD_STYLE_RE = /<style[\s\S]*?<\/style>/gi;
const OLD_LAYOUT_TAG_RE = /<(?:table|td|th|div|center)\b[^>]*>/gi;
const OLD_BODY_RE = /<body\b[^>]*>/i;
const OLD_TABLE_RE = /<table\b[^>]*>/gi;
const OLD_BG_RE = /(?:^|[;\s])background(?:-color)?\s*:\s*(#[0-9a-f]{3,8}\b|rgba?\([^)]*\))/i;
const OLD_IMG_SRC_RE = /(<img\b[^>]*?\ssrc\s*=\s*)(["'])([^"']*)\2/gi;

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
function gen(rand: () => number, tokens: string[], maxLen: number): string {
  const len = Math.floor(rand() * maxLen);
  let s = "";
  for (let i = 0; i < len; i++) s += tokens[Math.floor(rand() * tokens.length)]!;
  return s;
}
function cpuMs(fn: () => void): number {
  const start = process.cpuUsage();
  fn();
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000;
}

const CASES = 30_000;
const cp = (n: number) => String.fromCharCode(n);
// Characters that tripped earlier rewrites: Unicode whitespace, a Kelvin sign
// and a long s (neither folds onto ASCII under `i`), CR LF.
const EDGE = [cp(0xa0), cp(0xfeff), cp(0x2028), "\r\n", "\t", "\n", cp(0x212a), cp(0x17f)];

const INLINE_TOKENS = [
  "<",
  "<",
  ">",
  ">",
  "/",
  "</",
  "<b>",
  "</b>",
  "<B class=x>",
  '<a href="x">',
  "</a>",
  "<br/>",
  '<span style="color:red">',
  "</span>",
  "<1",
  "< b>",
  "</ b>",
  "</1",
  "<a-b_c9",
  "a",
  "_",
  "-",
  "9",
  "text",
  "&amp;",
  " ",
  '"',
  ...EDGE,
];

test("scanInlineTokens reads what the inline tag-or-text regex read", () => {
  const rand = rng(0x1a1);
  let tags = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, INLINE_TOKENS, 16);
    const old = [...s.matchAll(OLD_INLINE_RE)].map((m) => [m[0], m[1], m[2], m[3]]);
    assert.deepEqual(scanInlineTokens(s), old, JSON.stringify(s));
    if (old.some((t) => t[1] !== undefined)) tags++;
  }
  assert.ok(tags > CASES / 4, `corpus reaches tags (${tags})`);
});

const PAIR_TOKENS = [
  "a",
  "b-c",
  "_",
  "-",
  "-a",
  "1",
  "1.5",
  "-2",
  ":",
  ":",
  " ",
  ",",
  '"',
  "'",
  '"x"',
  "'y'",
  "true",
  'key: "v"',
  "k:1",
  "{",
  "}",
  ".",
  "$",
  ...EDGE,
];

test("matchAtRunStarts reads what parseObjectLiteral's pair regex read", () => {
  const rand = rng(0x9a12);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, PAIR_TOKENS, 14);
    const old = [...s.matchAll(OLD_PAIR_RE)].map((m) => [m.index, ...m]);
    const now = matchAtRunStarts(s, PAIR_RE, isWordOrDash).map((m) => [m.index, ...m]);
    assert.deepEqual(now, old, JSON.stringify(s));
    if (old.length) matched++;
  }
  assert.ok(matched > CASES / 4, `corpus reaches pairs (${matched})`);
});

const LI_TOKENS = [
  "<li",
  "<LI",
  "<Li",
  "<li>",
  "<li>",
  "</li>",
  "</li>",
  "</LI>",
  "</li",
  '<li class="a">',
  "<lix>",
  "</ li>",
  ">",
  "<",
  "/",
  "l",
  "i",
  "x",
  " ",
  ...EDGE,
];

test("scanListItems reads what the list-item regex read", () => {
  const rand = rng(0x111);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, LI_TOKENS, 14);
    const old = [...s.matchAll(OLD_LI_RE)].map((m) => m[1] ?? "");
    assert.deepEqual(scanListItems(s), old, JSON.stringify(s));
    if (old.length) matched++;
  }
  assert.ok(matched > CASES / 10, `corpus reaches items (${matched})`);
});

const TAG_TOKENS = ["<", "<", ">", ">", "<a>", "</b>", "x", " ", "<<", ">>", '"', ...EDGE];

test("stripTags reads what the tag-strip regex read", () => {
  const rand = rng(0x7a9);
  let changed = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, TAG_TOKENS, 16);
    const old = s.replace(OLD_TAG_RE, "");
    assert.equal(stripTags(s), old, JSON.stringify(s));
    if (old !== s) changed++;
  }
  assert.ok(changed > CASES / 4, `corpus reaches tags (${changed})`);
});

const DOC_TOKENS = [
  "<!doctype",
  "<!DOCTYPE",
  "<!DocType",
  "<!doctyp",
  "<!",
  "<",
  "!",
  "doctype",
  " html",
  ">",
  ">",
  "x",
  "<!do" + cp(0x212a),
  ...EDGE,
];

test("stripDoctypes reads what the doctype regex read", () => {
  const rand = rng(0xd0c);
  let changed = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, DOC_TOKENS, 12);
    const old = s.replace(OLD_DOCTYPE_RE, "");
    assert.equal(stripDoctypes(s), old, JSON.stringify(s));
    if (old !== s) changed++;
  }
  assert.ok(changed > CASES / 10, `corpus reaches doctypes (${changed})`);
});

const ELEMENT_TOKENS = [
  "<style>a</style>",
  "<head><title>t</title></head>",
  "<head",
  "<HEAD",
  "<style",
  "<Style",
  "<script",
  "<title",
  "<style>",
  "</head",
  "</style",
  "</STYLE",
  "</script",
  "</title",
  "</style>",
  "</style >",
  "<header",
  "<styles",
  "<" + cp(0x17f) + "tyle",
  "</",
  "<",
  ">",
  ">",
  "x",
  "_",
  "1",
  " ",
  ...EDGE,
];

test("stripElements reads what htmlToBlocks' element regex read", () => {
  const rand = rng(0xe1e);
  let changed = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, ELEMENT_TOKENS, 12);
    const old = s.replace(OLD_ELEMENT_RE, "");
    assert.equal(stripElements(s, ["head", "style", "script", "title"]), old, JSON.stringify(s));
    if (old !== s) changed++;
  }
  assert.ok(changed > CASES / 10, `corpus reaches elements (${changed})`);
});

const STYLE_TOKENS = [
  "<style",
  "<STYLE",
  "<Style>",
  "</style>",
  "</STYLE>",
  "</style",
  "</style >",
  "<styl",
  "<" + cp(0x17f) + "tyle",
  "<",
  ">",
  "x",
  " ",
  ...EDGE,
];

test("stripDelimitedAsciiCi reads what html-import's style regex read", () => {
  const rand = rng(0x5717);
  let changed = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, STYLE_TOKENS, 12);
    const old = s.replace(OLD_STYLE_RE, "");
    assert.equal(stripDelimitedAsciiCi(s, "<style", "</style>"), old, JSON.stringify(s));
    if (old !== s) changed++;
  }
  assert.ok(changed > CASES / 10, `corpus reaches style blocks (${changed})`);
});

const OPEN_TAG_TOKENS = [
  "<table",
  "<td",
  "<th",
  "<div",
  "<center",
  "<TD",
  "<Table",
  "<body",
  "<BODY",
  "<thead",
  "<tdx",
  "<bodyx",
  "<t" + cp(0x212a),
  ">",
  ">",
  "<",
  " ",
  "x",
  "-",
  "_",
  "1",
  ...EDGE,
];

test("the open-tag scans read what html-import's tag regexes read", () => {
  const rand = rng(0x0b3);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, OPEN_TAG_TOKENS, 12);
    const span = (m: RegExpMatchArray) => [m.index!, m.index! + m[0].length];
    const old = [...s.matchAll(OLD_LAYOUT_TAG_RE)].map(span);
    assert.deepEqual(
      scanOpenTagsOf(s, ["table", "td", "th", "div", "center"]),
      old,
      JSON.stringify(s),
    );
    assert.deepEqual(scanOpenTags(s, "table"), [...s.matchAll(OLD_TABLE_RE)].map(span));
    const body = OLD_BODY_RE.exec(s);
    assert.deepEqual(firstOpenTag(s, "body"), body ? span(body) : null, JSON.stringify(s));
    if (old.length) matched++;
  }
  assert.ok(matched > CASES / 10, `corpus reaches tags (${matched})`);
});

const BG_TOKENS = [
  "background:#fff",
  ";background: rgb(1,2,3)",
  " background-color:#abc;",
  "background",
  "background",
  "background-color",
  "BACKGROUND",
  "-color",
  ":",
  ":",
  " ",
  ";",
  "#fff",
  "#FFF",
  "#abcdef12",
  "#ff",
  "#abcdef123",
  "rgb(",
  "rgba(",
  "1,2,3",
  ")",
  "(",
  "red",
  "x",
  ...EDGE,
];

test("firstBackgroundValue reads what html-import's background regex read", () => {
  const rand = rng(0xb9);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, BG_TOKENS, 12);
    const old = s.match(OLD_BG_RE)?.[1];
    assert.equal(firstBackgroundValue(s), old, JSON.stringify(s));
    if (old !== undefined) matched++;
  }
  assert.ok(matched > CASES / 10, `corpus reaches backgrounds (${matched})`);
});

const IMG_TOKENS = [
  "<img",
  "<img",
  "<IMG",
  "<imgx",
  " src",
  " src",
  " SRC",
  "src",
  "=",
  " ",
  '"',
  "'",
  '"a.png"',
  "'/img/b'",
  ">",
  "<",
  "x",
  '<img src="/img/abc">',
  "<a ",
  "$&",
  ...EDGE,
];

test("replaceImgSrcAttrs reads what the image-src regex read", () => {
  const rand = rng(0x1316);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, IMG_TOKENS, 14);
    const seenOld: string[][] = [];
    const seenNew: string[][] = [];
    const old = s.replace(OLD_IMG_SRC_RE, (m: string, head: string, quote: string, src: string) => {
      seenOld.push([m, head, quote, src]);
      return `[${head}|${quote}|${src}]`;
    });
    const now = replaceImgSrcAttrs(s, (m, head, quote, src) => {
      seenNew.push([m, head, quote, src]);
      return `[${head}|${quote}|${src}]`;
    });
    assert.equal(now, old, JSON.stringify(s));
    assert.deepEqual(seenNew, seenOld, JSON.stringify(s));
    if (seenOld.length) matched++;
  }
  assert.ok(matched > CASES / 10, `corpus reaches image srcs (${matched})`);
});

// The real input cap for a template's tsx/html (MAX_TEMPLATE_HTML, 1,000,000).
const CAP = 1_000_000;

// At the 1,000,000-character cap some of these inputs are hundreds of
// thousands of real matches, which cost 15-30 ms locally and the same with the
// old regex; a shared CI runner is several times slower and noisier (one run
// took 103 ms). The best of three runs against 250 ms still fails any
// quadratic regression, which takes minutes at this size.
const CAP_BUDGET_MS = 250;
function bestCpuMs(fn: () => unknown): number {
  let best = Infinity;
  for (let i = 0; i < 3; i++)
    best = Math.min(
      best,
      cpuMs(() => void fn()),
    );
  return best;
}

test("each import scan runs its worst input at the template cap in linear time", () => {
  const cases: Array<[string, () => unknown]> = [
    ["inline", () => scanInlineTokens("</" + "a".repeat(CAP) + "\n")],
    ["inline open", () => scanInlineTokens("<a ".repeat(CAP / 3))],
    ["pairs", () => matchAtRunStarts("-a".repeat(CAP / 2) + "!", PAIR_RE, isWordOrDash)],
    ["pairs quote", () => matchAtRunStarts('a:"'.repeat(CAP / 3), PAIR_RE, isWordOrDash)],
    ["pairs space", () => matchAtRunStarts("a ".repeat(CAP / 2), PAIR_RE, isWordOrDash)],
    ["li", () => scanListItems("<li ".repeat(CAP / 4) + "!")],
    ["li open", () => scanListItems("<li>".repeat(CAP / 4))],
    ["tags", () => stripTags("<" + " <".repeat(CAP / 2) + '"')],
    ["doctype", () => stripDoctypes("<!doctype".repeat(CAP / 9))],
    ["elements", () => stripElements("<style ".repeat(CAP / 7), ["head", "style", "script"])],
    ["elements close", () => stripElements("<title>" + "</title ".repeat(CAP / 8), ["title"])],
    ["style ci", () => stripDelimitedAsciiCi("<style".repeat(CAP / 6), "<style", "</style>")],
    ["layout tags", () => scanOpenTagsOf("<td".repeat(CAP / 3), ["table", "td", "th"])],
    ["body", () => firstOpenTag("<body".repeat(CAP / 5), "body")],
    ["background", () => firstBackgroundValue(";background:rgb(".repeat(CAP / 16))],
    ["img", () => replaceImgSrcAttrs("<img".repeat(CAP / 4), (m) => m)],
    ["img src", () => replaceImgSrcAttrs("<img" + ' src="'.repeat(CAP / 6), (m) => m)],
    [
      "img src'",
      () => replaceImgSrcAttrs("<img" + " src=\"a' src='a\"".repeat(CAP / 16), (m) => m),
    ],
  ];
  for (const [name, run] of cases) {
    const ms = bestCpuMs(run);
    assert.ok(ms < CAP_BUDGET_MS, `${name}: ${ms.toFixed(0)} ms`);
  }
});

test("TSX and HTML import stay linear on long unclosed runs", () => {
  const N = 200_000;
  for (const html of [
    "<p>" + "</a".repeat(N / 3),
    "<p>" + "<a ".repeat(N / 3),
    "<ul>" + "<li ".repeat(N / 4) + "</ul>",
    "<p><img src=x>" + " <".repeat(N / 2) + "</p>",
    "<style".repeat(N / 6),
    "<!doctype".repeat(N / 9),
  ]) {
    // Some of these inputs are not valid blocks (htmlToBlocks then throws, as
    // before); the time to get there is what counts.
    const ms = cpuMs(() => {
      try {
        htmlToBlocks(html);
      } catch {
        // as before
      }
    });
    assert.ok(ms < 1000, `htmlToBlocks: ${ms.toFixed(0)} ms`);
    const width = cpuMs(() => detectHtmlLayoutWidth(html));
    assert.ok(width < 1000, `detectHtmlLayoutWidth: ${width.toFixed(0)} ms`);
    const bg = cpuMs(() => detectHtmlBackground(html));
    assert.ok(bg < 1000, `detectHtmlBackground: ${bg.toFixed(0)} ms`);
    const src = cpuMs(() => resolveHtmlImageSrcs(html, "https://cdn.example"));
    assert.ok(src < 1000, `resolveHtmlImageSrcs: ${src.toFixed(0)} ms`);
  }
  const tsx = `<Text>${"<b>x</b>".repeat(N / 8)}</Text>`;
  const t = cpuMs(() => parseTsx(tsx));
  assert.ok(t < 1000, `parseTsx: ${t.toFixed(0)} ms`);
  const obj = `<Section border={{ ${"-a".repeat(N / 2)} }} />`;
  const o = cpuMs(() => {
    try {
      parseTsx(obj); // not a valid border: it throws, as before
    } catch {
      // as before
    }
  });
  assert.ok(o < 1000, `parseTsx object literal: ${o.toFixed(0)} ms`);
});
