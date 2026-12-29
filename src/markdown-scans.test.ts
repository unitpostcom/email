import { test } from "node:test";
import assert from "node:assert/strict";

import { replaceListMarkers, replaceMarkdownLinks } from "./linear-scans";
import { renderToHtml } from "./render";
import { simplifyEmailDocument } from "./simple";
import { renderToText } from "./text";
import { emptyDocument, type EmailDocument } from "./schema";
import { parseDocument } from "./index";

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

// The link rule read the slow way, straight from its definition: the text up
// to the first "]", then an href that walks at paren depth 0 to the ")" that
// closes it (no whitespace), else the old first-")" href.
function slowMarkdownLinks(s: string, fn: (text: string, href: string) => string): string {
  const isWs = (c: string | undefined) => c !== undefined && /\s/.test(c);
  const balancedStop = (start: number): number | undefined => {
    let depth = 0;
    for (let i = start; i < s.length && !isWs(s[i]); i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")") {
        if (depth === 0) return i;
        depth--;
      }
    }
    return undefined;
  };
  const firstStop = (start: number): number | undefined => {
    for (let i = start; i < s.length && !isWs(s[i]); i++) if (s[i] === ")") return i;
    return undefined;
  };
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s[i] === "[") {
      const close = s.indexOf("]", i + 1);
      if (close > i + 1 && s[close + 1] === "(") {
        const start = close + 2;
        const stop = balancedStop(start) ?? firstStop(start);
        if (stop !== undefined && stop > start) {
          out += fn(s.slice(i + 1, close), s.slice(start, stop));
          i = stop + 1;
          continue;
        }
      }
    }
    out += s[i];
    i++;
  }
  return out;
}

test("replaceMarkdownLinks reads the balanced-paren link rule", () => {
  const rand = rng(0x11c);
  let matched = 0;
  let longer = 0;
  for (let i = 0; i < CASES; i++) {
    const s = gen(rand, LINK_TOKENS, 16);
    const seenSlow: string[] = [];
    const seenNew: string[] = [];
    const slow = slowMarkdownLinks(s, (text, href) => {
      seenSlow.push(text, href);
      return `<${text}|${href}>`;
    });
    const now = replaceMarkdownLinks(s, (text, href) => {
      seenNew.push(text, href);
      return `<${text}|${href}>`;
    });
    assert.equal(now, slow, JSON.stringify(s));
    assert.deepEqual(seenNew, seenSlow, JSON.stringify(s));
    // Where no href run holds a "(" the result is what the old regex read.
    const old = s.replace(OLD_LINK_RE, "<$1|$2>");
    if (!/\]\([^)\s]*\(/.test(s)) assert.equal(now, old, JSON.stringify(s));
    else if (now !== old) longer++;
    if (seenSlow.length) matched++;
  }
  assert.ok(matched > CASES / 10, `corpus reaches links (${matched})`);
  assert.ok(longer > 0, "corpus reaches balanced hrefs");
});

test("a markdown link keeps balanced parentheses in its href", () => {
  const read = (s: string) => replaceMarkdownLinks(s, (text, href) => `<${text}|${href}>`);
  assert.equal(
    read("[Read](https://en.wikipedia.org/wiki/Mercury_(planet)) now"),
    "<Read|https://en.wikipedia.org/wiki/Mercury_(planet)> now",
  );
  assert.equal(read("([a](b)) and [c](d(e)f)g)"), "(<a|b>) and <c|d(e)f>g)");
  // Unbalanced: the old first-")" href, as before.
  assert.equal(read("[a](b(c)"), "<a|b(c>");
  assert.equal(read("[a](b c)"), "[a](b c)");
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
  for (const parens of [
    "[a](" + "(".repeat(N),
    "[a](x" + "()".repeat(N / 2),
    "[a]((".repeat(N / 5),
    "[a](" + "(".repeat(N / 2) + ")".repeat(N / 2 - 1),
  ]) {
    assert.ok(cpuMs(() => replaceMarkdownLinks(parens, () => "")) < 100);
  }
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

// Links in a markdown block that the emphasis regexes or the first ")" used to
// break (link cut-off audit, 2026-12-14).
function markdownDoc(markdown: string): EmailDocument {
  return {
    ...emptyDocument(),
    blocks: [{ id: "b1", type: "markdown", markdown }],
  } as unknown as EmailDocument;
}
const hrefsOf = (html: string) => [...html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);

test("a markdown block keeps * pairs, parentheses and underscores inside its links", () => {
  const html = renderToHtml(
    markdownDoc(
      "[Shop](https://acme.com/?_gl=1*abc*_ga*MTIz) and [Read](https://en.wikipedia.org/wiki/Mercury_(planet)) " +
        "or [x](https://x.com/*) [y](https://y.com/*) *sale*",
    ),
    {},
    {},
  );
  assert.deepEqual(hrefsOf(html), [
    "https://acme.com/?_gl=1*abc*_ga*MTIz",
    "https://en.wikipedia.org/wiki/Mercury_(planet)",
    "https://x.com/*",
    "https://y.com/*",
  ]);
  assert.match(html, /<em>sale<\/em>/);
  assert.doesNotMatch(html, /href="[^"]*<em>/);
});

test("emphasis around a link and inside its text still renders", () => {
  const html = renderToHtml(
    markdownDoc(
      "**See [our sale](https://acme.com/new_in) now** and [*new* in](https://acme.com/a_b_c)",
    ),
    {},
    {},
  );
  assert.deepEqual(hrefsOf(html), ["https://acme.com/new_in", "https://acme.com/a_b_c"]);
  assert.match(html, /<strong>See <a [^>]*>our sale<\/a> now<\/strong>/);
  assert.match(html, /<a [^>]*><em>new<\/em> in<\/a>/);
});

test("the text part keeps underscores and stars in link and bare URLs", () => {
  const text = renderToText(
    markdownDoc(
      "[Shop](https://acme.com/?utm_source=email&utm_medium=newsletter) — " +
        "new: https://acme.com/new_arrivals?_gl=1*abc*_ga, _really_ **now** and *https://acme.com/x*",
    ),
    {},
    { showPoweredBy: false },
  );
  assert.equal(
    text,
    "Shop (https://acme.com/?utm_source=email&utm_medium=newsletter) — " +
      "new: https://acme.com/new_arrivals?_gl=1*abc*_ga, really now and https://acme.com/x",
  );
});

test("underscores: italic and bold at the edge of words, kept inside them", () => {
  const doc = markdownDoc(
    "Hi {{ first_name }} {{ last_name }}, SAVE_20_NOW: _really_ __now__, (_what's new_). Sign: ____ and ____",
  );
  const data = { first_name: "Ana", last_name: "de_la_Cruz" };
  const html = renderToHtml(doc, data, {});
  assert.match(
    html,
    /Hi Ana de_la_Cruz, SAVE_20_NOW: <em>really<\/em> <strong>now<\/strong>, \(<em>what&#39;s new<\/em>\)\. Sign: ____ and ____/,
  );
  assert.equal(
    renderToText(doc, data, { showPoweredBy: false }),
    "Hi Ana de_la_Cruz, SAVE_20_NOW: really now, (what's new). Sign: ____ and ____",
  );
  // Design to Simple used to turn {{ first_name }} into {{ firstname }}.
  assert.match(
    JSON.stringify(simplifyEmailDocument(doc).blocks),
    /Hi \{\{ first_name \}\} \{\{ last_name \}\}, SAVE_20_NOW: really now, \(what's new\)/,
  );
});

test("underscores in a value, in code, in a tag and in an address are not emphasis", () => {
  const both = (markdown: string, data: Record<string, unknown> = {}) => {
    const doc = markdownDoc(markdown);
    return [
      renderToHtml(doc, data, {}).replace(/<code[^>]*>/g, "<code>"),
      renderToText(doc, data, { showPoweredBy: false }),
    ] as const;
  };
  const [code, codeText] = both("Run `__init__` or `_x_`, then _go_");
  assert.match(code, /<code>__init__<\/code> or <code>_x_<\/code>, then <em>go<\/em>/);
  assert.equal(codeText, "Run __init__ or _x_, then go");

  const [value, valueText] = both("Code {{ code }}, _for {{ code }}_", { code: "_VIP_" });
  assert.match(value, /Code _VIP_, <em>for _VIP_<\/em>/);
  assert.equal(valueText, "Code _VIP_, for _VIP_");

  const [link, linkText] = both(
    "_See [the _new_ list](https://x.test/_a_?u={{ code }})_ and `[a](https://x.test/_b_)`",
    {
      code: "_VIP_",
    },
  );
  assert.match(link, /href="https:\/\/x\.test\/_a_\?u=_VIP_"/);
  assert.match(linkText, /https:\/\/x\.test\/_a_\?u=_VIP_/);
  for (const out of [code, codeText, value, valueText, link, linkText])
    assert.doesNotMatch(out, /[\uE000\uE001\uFDD8-\uFDDB]/);

  // An icon font's character in a value is text.
  assert.match(both("_a_ {{ code }}", { code: "\uE002" })[0], /<em>a<\/em> \uE002/);
});

test("an emphasis cut in half by a condition stays as written", () => {
  const doc = parseDocument({
    version: 1,
    language: "v2",
    blocks: [{ type: "markdown", id: "m", markdown: "_Hi {% if vip %}star_{% endif %} and _you_" }],
  });
  for (const vip of [true, false]) {
    const html = renderToHtml(doc, { vip }, {});
    assert.equal(html.match(/<em>/g)?.length, html.match(/<\/em>/g)?.length);
    assert.match(html, /<em>you<\/em>/);
  }
});

test("a long run of underscores costs no more than reading it", () => {
  for (const s of ["_".repeat(50_000), "_a ".repeat(50_000), "a _".repeat(50_000)]) {
    const start = performance.now();
    renderToHtml(markdownDoc(s), {}, {});
    renderToText(markdownDoc(s), {}, { showPoweredBy: false });
    const ms = performance.now() - start;
    assert.ok(ms < 2_000, `${s.slice(0, 3)}: ${Math.round(ms)} ms`);
  }
});
