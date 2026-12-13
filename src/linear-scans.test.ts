import { test } from "node:test";
import assert from "node:assert/strict";

import { scanTags, trimTrailingSeparator } from "./linear-scans";
import { trimDanglingSeparators } from "./render";
import { parseSimpleInline, textToSimpleDocument } from "./simple-text";

// The regexes these scans replaced (F-33), kept here to prove the scans read
// exactly what they read.
const OLD_TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*?)?)\s*(\/?)>/g;
const OLD_SEP = String.raw`(?:\s|&nbsp;)*[·|•](?:\s|&nbsp;)*`;
const OLD_LEADING_SEP = new RegExp(`^((?:<[^>]+>)*)${OLD_SEP}`);
const OLD_TRAILING_SEP = new RegExp(`${OLD_SEP}((?:</[^>]+>)*)$`);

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

const TAG_TOKENS = [
  "<",
  ">",
  "/",
  "a",
  "B",
  "z9",
  "1",
  " ",
  "\t",
  "\n",
  " ",
  " ",
  "﻿",
  "=",
  '"',
  "'",
  "x",
  "-",
  "<a",
  "</a",
  "<br/>",
  "<a ",
  " />",
  "<Span",
  "<1",
  "</ ",
  "<p>",
  "</p>",
  '<a href="u">',
  "< a>",
];

test("scanTags finds exactly what the old tag regex found", () => {
  const rand = rng(0x5eed1);
  const asRows = (ms: Iterable<RegExpMatchArray | (string[] & { index: number })>) =>
    [...ms].map((m) => [m.index, ...m]);
  for (let i = 0; i < 50_000; i++) {
    const s = gen(rand, TAG_TOKENS, 24);
    assert.deepEqual(asRows(scanTags(s)), asRows(s.matchAll(OLD_TAG_RE)), JSON.stringify(s));
  }
});

const SEP_TOKENS = [
  " ",
  "\t",
  "\n",
  " ",
  " ",
  "&nbsp;",
  "&nbsp",
  "nbsp;",
  "·",
  "|",
  "•",
  "</b>",
  "</",
  ">",
  "<",
  "/",
  "a",
  "</a·>",
  "</a<b>",
  "x",
  "<b>",
  ";",
  "&",
  "</>",
];

test("trimTrailingSeparator replaces exactly what the old regex replaced", () => {
  const rand = rng(0x5eed2);
  for (let i = 0; i < 50_000; i++) {
    const s = gen(rand, SEP_TOKENS, 20);
    assert.equal(trimTrailingSeparator(s), s.replace(OLD_TRAILING_SEP, "$1"), JSON.stringify(s));
    assert.equal(
      trimDanglingSeparators(s),
      s.trim().replace(OLD_LEADING_SEP, "$1").replace(OLD_TRAILING_SEP, "$1"),
      JSON.stringify(s),
    );
  }
});

test("the footer separator trim is linear on long runs", () => {
  const n = 40_000;
  for (const s of [
    "a" + " ".repeat(n) + " · x",
    "a" + " ".repeat(n) + "x",
    "a" + "&nbsp;".repeat(n / 6) + " · x",
    "·</".repeat(n / 3) + ">x",
    "·".repeat(n) + "x",
    "Unitpost ·" + " ".repeat(n) + "</p>",
  ]) {
    assert.ok(cpuMs(() => trimDanglingSeparators(s)) < 100, JSON.stringify(s.slice(0, 12)));
  }
});

test("Simple text with an unclosed tag and a long space run parses in linear time", () => {
  // The old tag regex took 13.5 s on 4,000 spaces here, cubic in the run.
  for (const s of [
    "<a" + " ".repeat(19_990) + "<>",
    "<a" + " ".repeat(19_990) + "/<",
    "</b" + "\t".repeat(19_990) + "x<",
    "<p " + "a ".repeat(9_990) + "<",
    "<" + "a".repeat(19_990),
  ]) {
    assert.ok(
      cpuMs(() => {
        scanTags(s);
        parseSimpleInline(s);
        textToSimpleDocument(s);
      }) < 300,
      JSON.stringify(s.slice(0, 12)),
    );
  }
});
