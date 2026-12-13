import { test } from "node:test";
import assert from "node:assert/strict";

import { replaceListMarkers, replaceMarkdownLinks } from "./linear-scans";
import { renderToHtml } from "./render";
import { renderToText } from "./text";
import { emptyDocument, type EmailDocument } from "./schema";

// The markdown regexes these scans replaced (F-33), kept here to prove the
// scans read exactly what they read.
const OLD_LINK_RE = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const OLD_BULLET_RE = /^\s*[-*+]\s+/gm;
const OLD_NUMBERED_RE = /^\s*(\d+)\.\s+/gm;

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

const LINK_TOKENS = [
  "[",
  "[",
  "]",
  "]",
  "(",
  "(",
  ")",
  ")",
  "](",
  "](",
  "[a](b)",
  "[a b](https://x.co/p?q=1)",
  "a",
  "text",
  "https://x.co",
  " ",
  "\n",
  "\t",
  cp(0xa0),
  cp(0x2028),
  "\\",
  "!",
  "$1",
  "$&",
  "[]",
  "()",
];

test("replaceMarkdownLinks reads what the link regex read", () => {
  const rand = rng(0x11c);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, LINK_TOKENS, 16);
    const seenOld: string[] = [];
    const seenNew: string[] = [];
    const old = s.replace(OLD_LINK_RE, (_m, text: string, href: string) => {
      seenOld.push(text, href);
      return `<${text}|${href}>`;
    });
    const now = replaceMarkdownLinks(s, (text, href) => {
      seenNew.push(text, href);
      return `<${text}|${href}>`;
    });
    assert.equal(now, old, JSON.stringify(s));
    assert.deepEqual(seenNew, seenOld, JSON.stringify(s));
    // The string form the plain-text part used.
    assert.equal(
      replaceMarkdownLinks(s, (text, href) => `${text} (${href})`),
      s.replace(OLD_LINK_RE, "$1 ($2)"),
      JSON.stringify(s),
    );
    if (seenOld.length) matched++;
  }
  assert.ok(matched > CASES / 10, `corpus reaches links (${matched})`);
});

const LIST_TOKENS = [
  "-",
  "*",
  "+",
  "-",
  "1",
  "12",
  "0",
  ".",
  ".",
  " ",
  " ",
  "\t",
  "\n",
  "\n",
  "\r\n",
  "\r",
  cp(0x2028),
  cp(0x2029),
  cp(0xa0),
  cp(0xfeff),
  "item",
  "a",
  "- item\n",
  "1. one\n",
  "  * x",
  cp(0x661), // an Arabic-Indic digit: not \d
  "•",
];

test("replaceListMarkers reads what the bullet and number regexes read", () => {
  const rand = rng(0xb011e7);
  let bullets = 0;
  let numbers = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, LIST_TOKENS, 16);
    const oldBullet = s.replace(OLD_BULLET_RE, "• ");
    assert.equal(
      replaceListMarkers(s, "bullet", () => "• "),
      oldBullet,
      JSON.stringify(s),
    );
    const oldNumbered = s.replace(OLD_NUMBERED_RE, "$1. ");
    assert.equal(
      replaceListMarkers(s, "numbered", (n) => `${n}. `),
      oldNumbered,
      JSON.stringify(s),
    );
    // Captures and positions, not only the replaced string.
    const marks: string[] = [];
    const tagged = replaceListMarkers(s, "numbered", (n) => {
      marks.push(n);
      return `{${n}}`;
    });
    assert.equal(tagged, s.replace(OLD_NUMBERED_RE, "{$1}"), JSON.stringify(s));
    if (oldBullet !== s) bullets++;
    if (marks.length) numbers++;
  }
  assert.ok(bullets > CASES / 10, `corpus reaches bullets (${bullets})`);
  assert.ok(numbers > CASES / 20, `corpus reaches numbers (${numbers})`);
});

const N = 100_000;

test("each markdown scan runs a long run under 100 ms", () => {
  const brackets = "]" + "[".repeat(N);
  assert.ok(cpuMs(() => replaceMarkdownLinks(brackets, () => "")) < 100);
  const noTail = "[a](".repeat(N / 4);
  assert.ok(cpuMs(() => replaceMarkdownLinks(noTail, () => "")) < 100);
  const openThenClose = "[".repeat(N) + "]";
  assert.ok(cpuMs(() => replaceMarkdownLinks(openThenClose, () => "")) < 100);
  const blank = "\n".repeat(N) + "x";
  assert.ok(cpuMs(() => replaceListMarkers(blank, "bullet", () => "")) < 100);
  assert.ok(cpuMs(() => replaceListMarkers(blank, "numbered", () => "")) < 100);
  const crlf = "\r\n".repeat(N / 2) + "!";
  assert.ok(cpuMs(() => replaceListMarkers(crlf, "bullet", () => "")) < 100);
  const digits = "1".repeat(N);
  assert.ok(cpuMs(() => replaceListMarkers(digits, "numbered", () => "")) < 100);
});

test("a markdown block with long runs renders in bounded time", () => {
  for (const markdown of ["]" + "[".repeat(N), "\n".repeat(N) + "x", "[a](".repeat(N / 4)]) {
    const doc = {
      ...emptyDocument(),
      blocks: [{ id: "b1", type: "markdown", markdown }],
    } as unknown as EmailDocument;
    const text = cpuMs(() => renderToText(doc, {}));
    assert.ok(text < 1000, `renderToText: ${text.toFixed(0)} ms`);
    const html = cpuMs(() => renderToHtml(doc, {}, {}));
    assert.ok(html < 1000, `renderToHtml: ${html.toFixed(0)} ms`);
  }
});
