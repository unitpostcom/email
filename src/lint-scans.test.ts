import { test } from "node:test";
import assert from "node:assert/strict";

import {
  hasLintMarkdown,
  isLetterOrDash,
  mapOutsideVariables,
  removeAtRunStarts,
  trimEndChars,
} from "./linear-scans";
import { upperLabel } from "./bands";
import { lintEmailDesign } from "./design-lint";
import { emptyDocument, type EmailDocument } from "./schema";

// The lint, label and trim regexes these scans replaced (F-33), kept here to
// prove the scans read exactly what they read.
const OLD_SENTENCE_END_RE = /[.!?…]+$/;
const OLD_SLASHES_RE = /\/+$/;
const OLD_MARKDOWN_RE = /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:[^)\s]+\)|^#{1,4}\s|^\s*[-*]\s+\S/m;
const OLD_GRADIENT_RE = /[a-z-]*gradient\((?:[^()]|\([^()]*\))*\)/gi;
const GRADIENT_RE = /[a-z-]*gradient\((?:[^()]|\([^()]*\))*\)/iy;
const OLD_LABEL_RE = /(\{\{[^}]*\}\})|([^{]+|\{)/g;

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

const TRIM_TOKENS = [".", "!", "?", "…", "/", "/", "a", "x.", "!a", " ", "..", ...EDGE];

test("trimEndChars reads what the sentence-end and slash trims read", () => {
  const rand = rng(0x7e1);
  let changed = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, TRIM_TOKENS, 12);
    const old = s.replace(OLD_SENTENCE_END_RE, "");
    assert.equal(trimEndChars(s, ".!?…"), old, JSON.stringify(s));
    assert.equal(trimEndChars(s, "/"), s.replace(OLD_SLASHES_RE, ""), JSON.stringify(s));
    if (old !== s) changed++;
  }
  assert.ok(changed > CASES / 10, `corpus reaches trims (${changed})`);
});

const MD_TOKENS = [
  "**",
  "**",
  "*",
  "a",
  "[",
  "[",
  "]",
  "(",
  ")",
  "](",
  "https:",
  "http:",
  "http",
  "s",
  ":",
  "x",
  " ",
  "#",
  "##",
  "####",
  "#####",
  "-",
  "- x",
  "* ",
  "[a](https://b)",
  "**b**",
  ...EDGE,
];

test("hasLintMarkdown reads what the lint's markdown regex read", () => {
  const rand = rng(0x3d);
  let hits = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, MD_TOKENS, 12);
    const old = OLD_MARKDOWN_RE.test(s);
    assert.equal(hasLintMarkdown(s), old, JSON.stringify(s));
    if (old) hits++;
  }
  assert.ok(hits > CASES / 10 && hits < CASES * 0.9, `corpus splits (${hits})`);
  // Each branch on its own, so a broken branch cannot hide behind another.
  for (const s of ["**a**", "[a](https://b)", "[a](http://b)", "# a", "####\tx", " - x", "\n* y"]) {
    assert.equal(hasLintMarkdown(s), true, s);
  }
  for (const s of [
    "**",
    "[](https://b)",
    "[a](https:)",
    "[a](ftp://b)",
    "#####",
    "-x",
    "- ",
    "a - b",
  ]) {
    assert.equal(hasLintMarkdown(s), false, s);
  }
});

const GRADIENT_TOKENS = [
  "gradient(",
  "linear-gradient(",
  "GRADIENT(",
  "Radial-Gradient(",
  "grad",
  "gra",
  "ient(",
  "-",
  "a",
  "(",
  ")",
  ")",
  "red",
  ",",
  " ",
  "#fff",
  "rgb(1,2,3)",
  "1",
  "g" + cp(0x212a),
  ...EDGE,
];

test("removeAtRunStarts reads what the lint's gradient strip read", () => {
  const rand = rng(0x96ad);
  let changed = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, GRADIENT_TOKENS, 12);
    const old = s.replace(OLD_GRADIENT_RE, "");
    assert.equal(removeAtRunStarts(s, GRADIENT_RE, isLetterOrDash), old, JSON.stringify(s));
    if (old !== s) changed++;
  }
  assert.ok(changed > CASES / 10, `corpus reaches gradients (${changed})`);
});

const LABEL_TOKENS = ["{", "{", "}", "{{", "}}", "a", "ß", "x y", "{{v}}", "é", ...EDGE];

test("mapOutsideVariables reads what upperLabel's regex read", () => {
  const rand = rng(0x1abe1);
  let vars = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, LABEL_TOKENS, 14);
    const seen: string[] = [];
    const old = s.replace(OLD_LABEL_RE, (_m, v: string | undefined, t: string) => {
      if (v) seen.push(v);
      return v ?? `<${t}>`;
    });
    assert.equal(
      mapOutsideVariables(s, (t) => `<${t}>`),
      old,
      JSON.stringify(s),
    );
    assert.equal(
      upperLabel(s),
      s.replace(OLD_LABEL_RE, (_m, v: string | undefined, t: string) => v ?? t.toUpperCase()),
    );
    if (seen.length) vars++;
  }
  assert.ok(vars > CASES / 10, `corpus reaches variables (${vars})`);
});

// Lint input has no cap of its own (only the request body), so the timing
// uses 100,000 characters.
const N = 100_000;

test("each lint scan runs its worst input under 100 ms", () => {
  const cases: Array<[string, () => unknown]> = [
    ["sentence end", () => trimEndChars("!".repeat(N) + '"', ".!?…")],
    ["slashes", () => trimEndChars("/".repeat(N) + "\0", "/")],
    ["markdown lines", () => hasLintMarkdown("]" + "\n".repeat(N) + "{")],
    ["markdown brackets", () => hasLintMarkdown("[".repeat(N))],
    ["markdown hrefs", () => hasLintMarkdown("[a](https:".repeat(N / 10))],
    ["markdown bullets", () => hasLintMarkdown("-" + "\n".repeat(N))],
    [
      "gradient",
      () => removeAtRunStarts("gra" + "grad".repeat(N / 4) + ">", GRADIENT_RE, isLetterOrDash),
    ],
    [
      "gradient open",
      () => removeAtRunStarts("gradient(".repeat(N / 9), GRADIENT_RE, isLetterOrDash),
    ],
    [
      "gradient body",
      () => removeAtRunStarts("gradient(" + "a(b)".repeat(N / 4), GRADIENT_RE, isLetterOrDash),
    ],
    ["label", () => mapOutsideVariables("{".repeat(N) + '"', (t) => t)],
    ["label vars", () => mapOutsideVariables("{{a".repeat(N / 3), (t) => t)],
  ];
  for (const [name, run] of cases) {
    const ms = cpuMs(run);
    assert.ok(ms < 100, `${name}: ${ms.toFixed(0)} ms`);
  }
});

test("lintEmailDesign stays linear on long copy and custom CSS", () => {
  for (const text of ["]" + "\n".repeat(N) + "{", "!".repeat(N) + '"', "[".repeat(N)]) {
    const doc = {
      ...emptyDocument(),
      blocks: [
        { id: "h", type: "heading", level: 1, text: "Hi" },
        { id: "b", type: "text", text },
        {
          id: "s",
          type: "section",
          customCss: "background: " + "grad".repeat(N / 4) + "gradient(x",
          children: [],
        },
      ],
    } as unknown as EmailDocument;
    const ms = cpuMs(() => lintEmailDesign(doc));
    assert.ok(ms < 1000, `lintEmailDesign: ${ms.toFixed(0)} ms`);
  }
});
