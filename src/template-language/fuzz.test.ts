import { test } from "node:test";
import assert from "node:assert/strict";

import { TemplateError, parseTemplate, renderTemplate } from "./index";

// Random templates and data: the engine must only ever return an outcome or
// throw a TemplateError from parse, never crash, hang or leak a JS error.

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const PIECES = [
  "{{",
  "}}",
  "{%",
  "%}",
  "{{-",
  "-}}",
  " if ",
  " endif ",
  " for ",
  " in ",
  " endfor ",
  " else ",
  " elsif ",
  " unless ",
  " endunless ",
  " case ",
  " when ",
  " endcase ",
  " raw ",
  " endraw ",
  " comment ",
  " endcomment ",
  " skip ",
  " break ",
  " continue ",
  "a",
  "b",
  "items",
  "item",
  ".",
  "[0]",
  "[-1]",
  '["x"]',
  "|",
  " upcase",
  " money",
  " default: ",
  " date: ",
  '"%Y"',
  " size",
  " join",
  " where: ",
  '"k"',
  ",",
  ":",
  " limit: 2",
  "1",
  "0",
  "-3.5",
  '"text"',
  "'q'",
  " == ",
  " != ",
  " > ",
  " and ",
  " or ",
  " contains ",
  "(",
  ")",
  "..",
  " nil ",
  " blank ",
  "forloop.index",
  " truncate: 5",
  " plus: 1",
  " divided_by: 0",
  "\n",
  "<b>",
  "&",
  "😀",
  " ",
];

function randomTemplate(r: () => number): string {
  const n = 1 + Math.floor(r() * 25);
  let s = "";
  for (let i = 0; i < n; i++) s += PIECES[Math.floor(r() * PIECES.length)];
  return s;
}

function randomValue(r: () => number, depth: number): unknown {
  const k = Math.floor(r() * (depth > 2 ? 6 : 9));
  switch (k) {
    case 0:
      return null;
    case 1:
      return Math.floor(r() * 2000) - 500;
    case 2:
      return r() * 100;
    case 3:
      return ["", "x", "<script>", "2026-12-08", "19.90", "{{ a }}"][Math.floor(r() * 6)];
    case 4:
      return r() > 0.5;
    case 5:
      return "text";
    case 6:
    case 7:
      return Array.from({ length: Math.floor(r() * 5) }, () => randomValue(r, depth + 1));
    default: {
      const o: Record<string, unknown> = {};
      for (const key of ["a", "b", "items", "item", "x", "k"])
        if (r() > 0.5) o[key] = randomValue(r, depth + 1);
      return o;
    }
  }
}

test("random templates and data never crash the engine", () => {
  const r = rng(20261208);
  const outcomes = new Map<string, number>();
  for (let i = 0; i < 3000; i++) {
    const source = randomTemplate(r);
    const data = randomValue(r, 0);
    const input =
      data !== null && typeof data === "object" && !Array.isArray(data) ? data : { a: data };
    let result;
    try {
      result = renderTemplate(source, input, { now: new Date("2026-12-08T10:00:00Z") });
    } catch (err) {
      assert.fail(
        `threw ${(err as Error).stack} for ${JSON.stringify(source)} with ${JSON.stringify(input)}`,
      );
    }
    outcomes.set(result.outcome, (outcomes.get(result.outcome) ?? 0) + 1);
    if (result.outcome === "render_error") {
      assert.ok(
        result.error?.message && !/undefined|\[object Object\]|NaN/.test(result.error.message),
        result.error?.message,
      );
    }
    if (result.output !== undefined) assert.equal(typeof result.output, "string");
  }
  // The generator reaches every path, not just syntax errors.
  assert.ok((outcomes.get("rendered") ?? 0) > 100, JSON.stringify([...outcomes]));
  assert.ok((outcomes.get("render_error") ?? 0) > 100);
});

test("the parser only ever throws TemplateError", () => {
  const r = rng(7);
  for (let i = 0; i < 3000; i++) {
    const source = randomTemplate(r);
    try {
      parseTemplate(source);
    } catch (err) {
      assert.ok(err instanceof TemplateError, `${String(err)} for ${JSON.stringify(source)}`);
    }
  }
});

test("data values never become template code", () => {
  const r = rng(99);
  for (let i = 0; i < 500; i++) {
    const evil = randomTemplate(r);
    const res = renderTemplate("[{{ v }}]", { v: evil }, { output: "text" });
    assert.equal(res.output, `[${evil}]`);
  }
});
