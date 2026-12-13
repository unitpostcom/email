import { test } from "node:test";
import assert from "node:assert/strict";

import { appendPoweredByText } from "./brand-mark";
import { printSimpleText, textToSimpleDocument } from "./simple-text";
import { parseTsx } from "./codec";
import { parseBackgroundDecl } from "./linear-scans";
import { renderToHtml } from "./render";
import { parseDocument, type EmailDocument } from "./schema";

// Three regexes on the render path backtracked badly on a run of whitespace
// in text a customer controls (found 2026-12-09, live since 2026-10-25):
//   • the customCss background-declaration regex: cubic. "background: red",
//     8,000 spaces and one more character took 100 s;
//   • withCustom's trailing /;?\s*$/: quadratic (40,000 spaces, 1.1 s);
//   • appendPoweredByText's /\s+$/ on a send's text part: quadratic.
// Each is now linear, and reads what the regex read.

const OLD_BG_DECL_RE = /^\s*(background(?:-color|-image)?)\s*:\s*(.*?)\s*(!important)?\s*$/i;

function oldParse(decl: string): [string, string, boolean] | null {
  const m = OLD_BG_DECL_RE.exec(decl);
  return m ? [m[1]!, m[2]!, Boolean(m[3])] : null;
}

// A small deterministic PRNG (mulberry32), so a failure reproduces.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  "background",
  "BackGround",
  "background-color",
  "background-image",
  "Background-Image",
  "bacKground", // Kelvin sign: not "k" to the old regex's `i`
  "color",
  ":",
  ": ",
  " ",
  "  ",
  "\t",
  "\n",
  "\r",
  " ",
  " ",
  "red",
  "url(x)",
  "!important",
  "!IMPORTANT",
  "! important",
  "!importantx",
  "!",
  "important",
  "none",
  "#fff",
  "-",
  "x",
];

function corpus(count: number, seed: number): string[] {
  const next = rng(seed);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const parts = 1 + Math.floor(next() * 7);
    let s = "";
    for (let p = 0; p < parts; p++) s += PIECES[Math.floor(next() * PIECES.length)];
    out.push(s);
  }
  return out;
}

test("parseBackgroundDecl reads exactly what the old regex read", () => {
  const fixed = [
    "background: red",
    "background:red!important",
    "  BACKGROUND-COLOR :  #fff  !Important  ",
    "background: red\n!important",
    "background:\n red",
    "background: re\nd",
    "background: red !important !important",
    "background: !important",
    "background:",
    "background",
    "background-colour: red",
    "bacKground: red",
    "foo:background: red",
    "background-image: url(http://x/y.png)",
    "background: red ",
    "background: a b",
  ];
  for (const decl of [...fixed, ...corpus(50_000, 20261209)]) {
    assert.deepEqual(parseBackgroundDecl(decl), oldParse(decl), JSON.stringify(decl));
  }
});

function cpuMs(run: () => void): number {
  const started = process.cpuUsage();
  run();
  const used = process.cpuUsage(started);
  return (used.user + used.system) / 1000;
}

test("parseBackgroundDecl is linear on whitespace", () => {
  for (const decl of [
    `background: red${" ".repeat(200_000)}x`,
    `background:${" ".repeat(200_000)}`,
    `background: ${"a ".repeat(100_000)}!importan`,
  ]) {
    assert.ok(cpuMs(() => parseBackgroundDecl(decl)) < 100, JSON.stringify(decl.slice(0, 20)));
  }
});

function doc(tsx: string): EmailDocument {
  const d = parseTsx(tsx, parseDocument({ blocks: [] }));
  // Dark mode on: only then does surfaceCtx read a customCss background.
  return { ...d, theme: { ...d.theme, darkMode: "auto" } };
}

test("a block's customCss with a long whitespace run renders fast, as before", () => {
  const spaces = " ".repeat(200_000);
  const d = doc(`<Email><Text customCss="background: red${spaces}x">Hi</Text></Email>`);
  const block = d.blocks[0] as { customCss?: string };
  assert.ok((block.customCss?.length ?? 0) > 200_000, "the customCss reached the block");
  let html = "";
  assert.ok(cpuMs(() => (html = renderToHtml(d, {}))) < 500);
  assert.match(html, /Hi/);

  // withCustom: a trailing ";" is dropped, inner text kept, as the regex did.
  const small = renderToHtml(doc(`<Email><Text customCss="color: red ;">Hi</Text></Email>`), {});
  assert.match(small, /color: red ["]/);
});

test("appendPoweredByText trims the end like /\\s+$/, in linear time", () => {
  for (const text of ["Hello", "Hello \n\t ", "a  ", " ", "", "x  y  "]) {
    const marked = appendPoweredByText(text);
    assert.ok(marked.startsWith(`${text.replace(/\s+$/, "")}\n\n`), JSON.stringify(text));
  }
  const long = `hello${" ".repeat(400_000)}x`;
  assert.ok(cpuMs(() => appendPoweredByText(long)) < 100);
});

test("a Simple template's text prints in linear time with a long inner space run", () => {
  // printSimpleRuns kept a line's trailing spaces with /[ \t]+$/, quadratic in
  // a run of spaces inside the line (40,000 took 957 ms). Simple text is capped
  // at 20,000 characters, so the run here is just under it.
  const text = `hello${" ".repeat(19_990)}x`;
  const doc = textToSimpleDocument(text);
  let printed: string | null = null;
  assert.ok(cpuMs(() => (printed = printSimpleText(doc))) < 100);
  assert.ok(printed !== null && (printed as string).includes("x"));
});
