import { test } from "node:test";
import assert from "node:assert/strict";

import {
  hasMarkdownLinkStart,
  isLetterOrDash,
  matchAtRunStarts,
  matchMarkdownLine,
  matchSimpleImageLine,
  matchSimpleListLine,
  stripTrailingImportant,
} from "./linear-scans";
import { renderToHtml } from "./render";
import { emptyDocument, type EmailDocument } from "./schema";
import { SIMPLE_EMAIL_MAX_CHARS } from "./simple";
import { parseSimpleText } from "./simple-text";

// The Simple-text and markdown-line regexes these scans replaced (F-33), kept
// here to prove the scans read exactly what they read.
const OLD_ATTR_RE = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
const ATTR_RE = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/y;
const OLD_IMPORTANT_RE = /\s*!important$/i;
const OLD_BULLET_RE = /^\s*[-*•]\s+(.*)$/;
const OLD_NUMBER_RE = /^\s*\d+[.)]\s+(.*)$/;
const OLD_IMAGE_LINE_RE = /^\s*(?:<a(\s[^<>]*)>\s*)?<img(\s[^<>]*?)\s*\/?>\s*(?:<\/a>)?\s*$/i;
const OLD_MD_LINK_RE = /\[[^\]\n]+\]\((?:https?:|mailto:|\/|\{\{)/;
const OLD_MD_HEADING_RE = /^(#{1,3})\s+(.*)$/;
const OLD_MD_BULLET_RE = /^[-*]\s+(.*)$/;
const OLD_MD_NUMBER_RE = /^\d+\.\s+(.*)$/;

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
const asArray = (m: RegExpExecArray | null) => (m ? [...m] : null);

const CASES = 30_000;
const cp = (n: number) => String.fromCharCode(n);
// Characters that tripped earlier rewrites: Unicode whitespace and line
// terminators, a Kelvin sign and a long s (neither folds onto ASCII under
// `i`), CR LF.
const EDGE = [
  cp(0xa0),
  cp(0xfeff),
  cp(0x2028),
  cp(0x2029),
  "\r\n",
  "\r",
  "\t",
  "\n",
  cp(0x212a),
  cp(0x17f),
];

const ATTR_TOKENS = [
  'a="x"',
  "b=c",
  " c = 'd'",
  "a",
  "href",
  "data-x",
  "-",
  "=",
  "=",
  " ",
  '"',
  "'",
  '"x"',
  "'y'",
  "x",
  ">",
  "1",
  ":",
  "/",
  ...EDGE,
];

test("matchAtRunStarts reads what Simple text's attribute regex read", () => {
  const rand = rng(0xa77);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, ATTR_TOKENS, 14);
    const old = [...s.matchAll(OLD_ATTR_RE)].map((m) => [m.index, ...m]);
    const now = matchAtRunStarts(s, ATTR_RE, isLetterOrDash).map((m) => [m.index, ...m]);
    assert.deepEqual(now, old, JSON.stringify(s));
    if (old.length) matched++;
  }
  assert.ok(matched > CASES / 4, `corpus reaches attributes (${matched})`);
});

const IMPORTANT_TOKENS = [
  "!important",
  "!IMPORTANT",
  "!Important",
  "!importan" + cp(0x212a),
  " ",
  " ",
  "red",
  "!",
  "important",
  "i",
  ...EDGE,
];

test("stripTrailingImportant reads what the !important strip read", () => {
  const rand = rng(0x1e);
  let changed = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, IMPORTANT_TOKENS, 8);
    const old = s.replace(OLD_IMPORTANT_RE, "");
    assert.equal(stripTrailingImportant(s), old, JSON.stringify(s));
    if (old !== s) changed++;
  }
  assert.ok(changed > CASES / 10, `corpus reaches !important (${changed})`);
});

const LIST_TOKENS = [
  "- ",
  "1. ",
  "2) ",
  "# ",
  "-",
  "*",
  "•",
  "+",
  "1",
  "12",
  ".",
  ")",
  " ",
  " ",
  "#",
  "##",
  "####",
  "x",
  "item",
  cp(0x661), // an Arabic-Indic digit: not \d
  ...EDGE,
];

test("the list-line scans read what the Simple and markdown line regexes read", () => {
  const rand = rng(0x115);
  let matched = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, LIST_TOKENS, 8);
    const pairs: Array<[string[] | null, RegExpExecArray | null]> = [
      [matchSimpleListLine(s, "bullet"), OLD_BULLET_RE.exec(s)],
      [matchSimpleListLine(s, "number"), OLD_NUMBER_RE.exec(s)],
      [matchMarkdownLine(s, "heading"), OLD_MD_HEADING_RE.exec(s)],
      [matchMarkdownLine(s, "bullet"), OLD_MD_BULLET_RE.exec(s)],
      [matchMarkdownLine(s, "number"), OLD_MD_NUMBER_RE.exec(s)],
    ];
    for (const [now, old] of pairs) assert.deepEqual(now, asArray(old), JSON.stringify(s));
    if (pairs.some(([, old]) => old)) matched++;
  }
  assert.ok(matched > CASES / 10, `corpus reaches list lines (${matched})`);
});

// Image lines are built from their parts (each part from a few variants,
// near misses included) half of the time, and from loose tokens otherwise.
const pick = (rand: () => number, xs: string[]) => xs[Math.floor(rand() * xs.length)]!;
const WS_PARTS = ["", "", " ", "  ", "\t", cp(0xa0), cp(0xfeff), cp(0x2028), "\r\n"];
function imageLine(rand: () => number): string {
  const ws = () => pick(rand, WS_PARTS);
  const attrs = () =>
    pick(rand, ["", ' src="x"', " src=x alt=y", " /", " a/", " ", "/", " x<", " >"]);
  const link =
    rand() < 0.4
      ? pick(rand, ["<a", "<A", "<a ", "<a href=y", "<a\t", "<ab "]) +
        attrs() +
        pick(rand, [">", ">", "<", ""]) +
        ws()
      : "";
  return (
    ws() +
    link +
    pick(rand, ["<img", "<img", "<IMG", "<Img", "<imgx", "<im" + cp(0x212a)]) +
    pick(rand, [" ", "\t", cp(0xa0), "", "x"]) +
    attrs() +
    ws() +
    pick(rand, ["", "", "/", "//"]) +
    pick(rand, [">", ">", "<", ""]) +
    ws() +
    pick(rand, ["", "</a>", "</A>", "</a", "x"]) +
    ws()
  );
}

const IMAGE_TOKENS = [
  "<img",
  "<img",
  "<IMG",
  "<imgx",
  "<a",
  "<A",
  '<a href="y">',
  " ",
  " ",
  "/",
  ">",
  ">",
  "<",
  "</a>",
  "</A>",
  'src="x"',
  "x",
  "/>",
  " />",
  ...EDGE,
];

test("matchSimpleImageLine reads what the image-line regex read", () => {
  const rand = rng(0x1316e);
  let matched = 0;
  for (let i = 0; i < CASES * 2; i++) {
    const s = i % 2 ? imageLine(rand) : gen(rand, IMAGE_TOKENS, 9);
    const old = asArray(OLD_IMAGE_LINE_RE.exec(s));
    assert.deepEqual(matchSimpleImageLine(s), old, JSON.stringify(s));
    if (old) matched++;
  }
  assert.ok(matched > CASES / 20, `corpus reaches image lines (${matched})`);
});

const LINK_TOKENS = [
  "[a](http:",
  "[b](/",
  "[c]({{",
  "[",
  "[",
  "]",
  "(",
  ")",
  "](",
  "http:",
  "https:",
  "mailto:",
  "/",
  "{{",
  "{",
  "ftp:",
  "x",
  " ",
  "[a](",
  ...EDGE,
];

test("hasMarkdownLinkStart reads what the markdown-link warning regex read", () => {
  const rand = rng(0x111c);
  let hits = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, LINK_TOKENS, 12);
    const old = OLD_MD_LINK_RE.test(s);
    assert.equal(hasMarkdownLinkStart(s), old, JSON.stringify(s));
    if (old) hits++;
  }
  assert.ok(hits > CASES / 10 && hits < CASES * 0.9, `corpus splits (${hits})`);
});

const CAP = SIMPLE_EMAIL_MAX_CHARS;

test("each line scan runs its worst input at the Simple cap under 100 ms", () => {
  const big = 100_000; // markdown blocks have no cap of their own
  const cases: Array<[string, () => unknown]> = [
    ["attr", () => matchAtRunStarts("=" + "-".repeat(CAP) + '"', ATTR_RE, isLetterOrDash)],
    ["attr quote", () => matchAtRunStarts('a="'.repeat(CAP / 3), ATTR_RE, isLetterOrDash)],
    ["important", () => stripTrailingImportant("!important" + " ".repeat(CAP) + ";")],
    ["bullet", () => matchSimpleListLine("-" + " ".repeat(CAP) + "x\u2028y", "bullet")],
    ["number", () => matchSimpleListLine("1." + " ".repeat(CAP) + "x\u2028y", "number")],
    ["image", () => matchSimpleImageLine("<img" + " ".repeat(CAP) + "\n")],
    ["image slash", () => matchSimpleImageLine("<img " + " ".repeat(CAP) + "/ x>")],
    ["image link", () => matchSimpleImageLine("<a " + " ".repeat(CAP) + "><img x>y")],
    ["link", () => hasMarkdownLinkStart("[".repeat(CAP) + '"')],
    ["md heading", () => matchMarkdownLine("#" + " ".repeat(big) + "x\u2028y", "heading")],
    ["md bullet", () => matchMarkdownLine("-" + " ".repeat(big) + "x\u2028y", "bullet")],
    ["md number", () => matchMarkdownLine("1." + " ".repeat(big) + "x\u2028y", "number")],
  ];
  for (const [name, run] of cases) {
    const ms = cpuMs(run);
    assert.ok(ms < 100, `${name}: ${ms.toFixed(0)} ms`);
  }
});

test("Simple text and markdown blocks stay linear on long whitespace runs", () => {
  for (const text of [
    "<span =" + "-".repeat(CAP - 20) + ">x</span>",
    '<span style="color:#fff!important' + " ".repeat(CAP - 60) + ';">x</span>',
    "-" + " ".repeat(CAP - 10) + "x\u2028y",
    "<img" + " ".repeat(CAP - 10) + "x",
    "[".repeat(CAP),
  ]) {
    const ms = cpuMs(() => parseSimpleText(text));
    assert.ok(ms < 300, `parseSimpleText: ${ms.toFixed(0)} ms`);
  }
  const markdown = "#" + " ".repeat(100_000) + "x\u2028y";
  const doc = {
    ...emptyDocument(),
    blocks: [{ id: "b1", type: "markdown", markdown }],
  } as unknown as EmailDocument;
  const ms = cpuMs(() => renderToHtml(doc, {}, {}));
  assert.ok(ms < 1000, `renderToHtml: ${ms.toFixed(0)} ms`);
});
