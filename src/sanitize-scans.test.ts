import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DANGEROUS_CSS_DECL,
  DANGEROUS_STYLE,
  mapTagsAndText,
  replaceStyleBlocks,
  scanOpenTags,
  stripDelimited,
} from "./linear-scans";
import { sanitizeEmailHtml, hasForbiddenHtml } from "./sanitize";

// The sanitizer regexes these scans replaced (F-33), kept here to prove the
// scans read exactly what they read.
const OLD_STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const OLD_META_TAG_RE = /<meta\b[^>]*>/gi;
const OLD_META_LINE_RE = /<meta\b[^>]*>(?:\r?\n)?/gi;
const OLD_HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const OLD_CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const OLD_TAG_OR_TEXT_RE = /(<[^>]*>)|([^<]+)/g;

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

const CASES = 50_000;
const cp = (n: number) => String.fromCharCode(n);
const KELVIN = cp(0x212a);
const LONG_S = cp(0x17f);

// Tokens that build style blocks, meta tags and comments, their near misses,
// and the characters that tripped earlier rewrites: Unicode whitespace, a
// Kelvin sign and a long s (neither folds onto ASCII under `i`), CR LF.
const TOKENS = [
  "<style>",
  "<style>",
  "<STYLE type=x>",
  "</style>",
  "</style>",
  "</STYLE\n>",
  "<meta>",
  '<meta name="color-scheme">',
  "<style",
  "<STYLE",
  "<Style ",
  "<styles",
  "<style_",
  "<style-",
  `<st${KELVIN}yle`,
  `<${LONG_S}tyle`,
  "</style",
  "</STYLE",
  "</style ",
  "</styl",
  `</${LONG_S}tyle`,
  "<meta",
  "<META ",
  "<metal",
  "<meta-",
  `<meta${cp(0xa0)}`,
  "<!--",
  "-->",
  "--",
  "<!-",
  "/*",
  "*/",
  "*",
  "/",
  "<",
  ">",
  "<",
  ">",
  " ",
  "\t",
  "\n",
  "\r\n",
  "\r",
  cp(0xa0),
  cp(0x2028),
  cp(0xfeff),
  "a",
  "x{color:red}",
  'name="color-scheme"',
  " content=dark",
  "=",
  '"',
  "'",
  "$&",
  "$1",
];

test("replaceStyleBlocks reads what the style-block regex read", () => {
  const rand = rng(0x57f1e);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, TOKENS, 24);
    const seenOld: string[] = [];
    const seenNew: string[] = [];
    const old = s.replace(OLD_STYLE_BLOCK_RE, (_m, css: string) => {
      seenOld.push(css);
      return `[${seenOld.length}]`;
    });
    const now = replaceStyleBlocks(s, (css) => {
      seenNew.push(css);
      return `[${seenNew.length}]`;
    });
    if (seenOld.length) matched++;
    assert.equal(now, old, JSON.stringify(s));
    assert.deepEqual(seenNew, seenOld, JSON.stringify(s));
  }
  assert.ok(matched > CASES / 20, `corpus reaches style blocks (${matched})`);
});

test("scanOpenTags reads what the meta-tag regexes read", () => {
  const rand = rng(0x3e7a);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, TOKENS, 24);
    const old = s.match(OLD_META_TAG_RE) ?? [];
    const now = scanOpenTags(s, "meta").map(([a, b]) => s.slice(a, b));
    assert.deepEqual(now, old, JSON.stringify(s));
    const oldLine = [...s.matchAll(OLD_META_LINE_RE)].map((m) => [m.index, m.index + m[0].length]);
    assert.deepEqual(scanOpenTags(s, "meta", true), oldLine, JSON.stringify(s));
    if (old.length) matched++;
  }
  assert.ok(matched > CASES / 20, `corpus reaches meta tags (${matched})`);
});

test("stripDelimited reads what the comment regexes read", () => {
  const rand = rng(0xc0e);
  let changed = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, TOKENS, 24);
    const oldHtml = s.replace(OLD_HTML_COMMENT_RE, "");
    assert.equal(stripDelimited(s, "<!--", "-->"), oldHtml, JSON.stringify(s));
    const oldCss = s.replace(OLD_CSS_COMMENT_RE, "");
    assert.equal(stripDelimited(s, "/*", "*/"), oldCss, JSON.stringify(s));
    if (oldHtml !== s || oldCss !== s) changed++;
  }
  assert.ok(changed > CASES / 20, `corpus reaches comments (${changed})`);
});

test("mapTagsAndText reads what the tag-or-text regex read", () => {
  const rand = rng(0x7a6);
  let tags = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, TOKENS, 24);
    const old = s.replace(OLD_TAG_OR_TEXT_RE, (_m, tag?: string, text?: string) =>
      tag !== undefined ? `{T:${tag}}` : `{X:${text ?? ""}}`,
    );
    const now = mapTagsAndText(
      s,
      (tag) => `{T:${tag}}`,
      (text) => `{X:${text}}`,
    );
    assert.equal(now, old, JSON.stringify(s));
    if (old.includes("{T:")) tags++;
  }
  assert.ok(tags > CASES / 20, `corpus reaches tags (${tags})`);
});

// Long runs of every opener the sanitizer looks for, unclosed: each took
// seconds at this size before (200 KB of "<style" took 6.6 s).
const N = 200_000;
const PUMPS: Record<string, string> = {
  "unclosed <style": ">" + "<style".repeat(N / 6) + "x",
  "unclosed <style, closes that do not close": "<style>" + "</style x".repeat(N / 9),
  "unclosed <meta after a color-scheme meta":
    '<meta name="color-scheme" content="dark">' + "<meta ".repeat(N / 6) + '"',
  "unclosed <!--": '<meta name="color-scheme" content="dark">-' + " <!--".repeat(N / 5) + "x",
  "unclosed /* in a style block": "<style>" + "/* ".repeat(N / 3) + "</style>",
  "< after the last >": "<style>a{}</style><p>hi</p>" + "<".repeat(N),
  "unclosed <body": "<body ".repeat(N / 6),
  "a <body> with thousands of attributes": `<body ${"a ".repeat(N / 2)}style="color:red">x</body>`,
  "a <body> style of semicolons and brackets": `<body style="${"color:red;(".repeat(N / 11)}">x</body>`,
  "a <body> after thousands of styles":
    "<style>a{}</style> ".repeat(N / 19) + '<body style="color:red">x',
};

test("the sanitizer stays linear on long runs of unclosed openers", () => {
  for (const [name, input] of Object.entries(PUMPS)) {
    for (const keepColorScheme of [false, true]) {
      const ms = cpuMs(() =>
        sanitizeEmailHtml(input, { keepColorScheme, keepBody: keepColorScheme }),
      );
      assert.ok(ms < 1000, `${name} (keepColorScheme=${keepColorScheme}): ${ms.toFixed(0)} ms`);
    }
    const ms = cpuMs(() => hasForbiddenHtml(input));
    assert.ok(ms < 1000, `${name} (hasForbiddenHtml): ${ms.toFixed(0)} ms`);
  }
});

test("each scan runs a long unclosed run under 100 ms", () => {
  const style = ">" + "<style".repeat(N / 6) + "x";
  assert.ok(cpuMs(() => replaceStyleBlocks(style, () => "")) < 100);
  const meta = "<meta ".repeat(N / 6) + '"';
  assert.ok(cpuMs(() => scanOpenTags(meta, "meta", true)) < 100);
  const comment = "-" + " <!--".repeat(N / 5) + "x";
  assert.ok(cpuMs(() => stripDelimited(comment, "<!--", "-->")) < 100);
  const lts = "<".repeat(N);
  assert.ok(
    cpuMs(() =>
      mapTagsAndText(
        lts,
        (t) => t,
        (t) => t,
      ),
    ) < 100,
  );
});

// ----- dangerous CSS ---------------------------------------------------------------------

const OLD_DANGEROUS_STYLE =
  /(?:expression\s*\(|behaviou?r\s*:|javascript\s*:|vbscript\s*:|url\s*\(\s*['"]?\s*(?:javascript|vbscript|data:text\/html))/i;
const OLD_DANGEROUS_CSS_DECL =
  /(?:expression\s*\(|(?:-(?:ms|moz|webkit)-)?behaviou?r\s*:|-moz-binding\s*:|javascript\s*:|vbscript\s*:|url\s*\(\s*['"]?\s*(?:javascript|vbscript|data:text\/html))/i;

const CSS_TOKENS = [
  "url(",
  "url(",
  "url (",
  "URL(\n",
  "url( '",
  'url(" ',
  "url(' '",
  "url",
  "URL",
  "u",
  "(",
  "(",
  " ",
  " ",
  "\t",
  "\n",
  cp(0xa0),
  cp(0xfeff),
  "'",
  '"',
  "'",
  '"',
  "javascript",
  "JavaScript",
  "vbscript",
  "data:text/html",
  "data:text/htm",
  "data:",
  `java${LONG_S}cript`,
  `vb${LONG_S}cript`,
  "expression",
  "behavior",
  "behaviour",
  "-ms-",
  "-moz-binding",
  ":",
  ";",
  "x",
  "https://a.example/b.png",
  ")",
];

test("the dangerous-CSS regexes accept what the old ones accepted", () => {
  const rand = rng(0xda9);
  let hits = 0;
  let urlHits = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, CSS_TOKENS, 14);
    const old = OLD_DANGEROUS_STYLE.test(s);
    assert.equal(DANGEROUS_STYLE.test(s), old, JSON.stringify(s));
    assert.equal(DANGEROUS_CSS_DECL.test(s), OLD_DANGEROUS_CSS_DECL.test(s), JSON.stringify(s));
    if (old) hits++;
    if (/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data:text\/html)/i.test(s)) urlHits++;
  }
  assert.ok(hits > 1000, `corpus reaches dangerous CSS (${hits})`);
  assert.ok(urlHits > 1000, `corpus reaches the url() branch (${urlHits})`);
});

test("a long space run after url( costs the sanitizer one pass", () => {
  const spaces = " ".repeat(100_000);
  for (const re of [DANGEROUS_STYLE, DANGEROUS_CSS_DECL]) {
    assert.ok(cpuMs(() => re.test(`url(${spaces}x`)) < 100);
    assert.ok(cpuMs(() => re.test(`url('${spaces}x`)) < 100);
    assert.ok(cpuMs(() => re.test(`url${spaces}x`)) < 100);
  }
  const attr = `<p style="background:url(${spaces}x)">hi</p>`;
  const block = `<style>p{background:url(${spaces}x)}</style><p>hi</p>`;
  for (const html of [attr, block]) {
    const ms = cpuMs(() => sanitizeEmailHtml(html));
    assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
    assert.ok(cpuMs(() => hasForbiddenHtml(html)) < 1000);
  }
});
