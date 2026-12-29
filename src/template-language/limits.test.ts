import { test } from "node:test";
import assert from "node:assert/strict";

import {
  LIMITS,
  compileTemplate,
  renderTemplate,
  templateCacheStats,
  validateTemplate,
} from "./index";
import { cpuNow } from "../testing/cpu-now";

// Every limit in DYNAMIC_TEMPLATES.md §6 stops a render with a plain message
// instead of stalling or bloating a send.

test("loops nest two levels at most, refused at save", () => {
  const v = validateTemplate(
    "{% for a in x %}{% for b in a %}{% for c in b %}{% endfor %}{% endfor %}{% endfor %}",
  );
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.equal(v.error.code, "limit_exceeded");
    assert.match(v.error.message, /2 levels deep/);
  }
});

test("one loop renders at most 100 items, with a warning", () => {
  const items = Array.from({ length: 150 }, (_, i) => i);
  const r = renderTemplate("{% for i in items %}x{% endfor %}", { items }, { clock: () => 0 });
  assert.equal(r.outcome, "rendered");
  assert.equal(r.output!.length, LIMITS.maxItemsPerLoop);
  assert.match(r.warnings[0], /150 items; showing the first 100/);
});

test("nested loops stop at 2,000 iterations and name the list", () => {
  const rows = Array.from({ length: 100 }, () => ({ cells: Array.from({ length: 100 }, () => 1) }));
  // The clock is frozen: only the iteration cap can stop it, however busy the
  // machine (it was a render_timeout under load).
  const r = renderTemplate(
    "{% for r in rows %}{% for c in r.cells %}{{ c }}{% endfor %}{% endfor %}",
    { rows },
    { clock: () => 0 },
  );
  assert.equal(r.outcome, "render_error");
  assert.equal(r.error?.code, "limit_exceeded");
  assert.match(r.error!.message, /more than 2000 times \(while repeating rows\[\d+\]\.cells\)/);
});

test("huge ranges are refused before they're built", () => {
  const r = renderTemplate("{% for i in (1..n) %}{% endfor %}", { n: 1e9 });
  assert.equal(r.error?.code, "limit_exceeded");
});

test("data over 256 KB is refused", () => {
  const r = renderTemplate("{{ a.b }}", { a: { b: "x".repeat(LIMITS.maxDataBytes) } });
  assert.equal(r.outcome, "render_error");
  assert.match(r.error!.message, /limit is 256 KB/);
});

test("text and numbers at the top level don't count toward it (a v1 template took any number)", () => {
  const big: Record<string, string> = {};
  for (let i = 0; i < 200; i++) big[`v${i}`] = "x".repeat(2000);
  assert.equal(renderTemplate("{{ v1 }}", big).outcome, "rendered");
});

test("data that refers to itself is refused", () => {
  const a: Record<string, unknown> = {};
  a.self = a;
  assert.equal(renderTemplate("x", a).error?.code, "type_error");
});

test("rendered output over the limit is refused", () => {
  const r = renderTemplate(
    "{% for i in items %}{{ big }}{% endfor %}",
    { items: Array(100).fill(1), big: "y".repeat(20_000) },
    {
      clock: () => 0,
      limits: { maxOutputBytes: 1_000_000 },
    },
  );
  assert.equal(r.outcome, "render_error");
  assert.match(r.error!.message, /over 977 KB|over 1 MB|over 1024 KB/);
});

test("a slow render times out as render_timeout", () => {
  let t = 0;
  const r = renderTemplate(
    "{% for a in l %}{% for b in l %}{{ b | upcase | downcase | strip }}{% endfor %}{% endfor %}",
    { l: Array(40).fill("x") },
    { clock: () => (t += 10) },
  );
  assert.equal(r.outcome, "render_timeout");
  assert.equal(r.error?.code, "render_timeout");
});

test("templates over 512 KB are refused", () => {
  const v = validateTemplate("x".repeat(LIMITS.maxTemplateBytes + 1));
  assert.equal(v.ok, false);
});

test("warnings are capped", () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ t: 1990 + i }));
  const r = renderTemplate(
    "{% for i in items %}{{ i.t | money }}{% endfor %}",
    { items },
    { clock: () => 0 },
  );
  assert.ok(r.warnings.length <= 50);
});

// Verifier on #1955: a list a template builds is held to the size of what it
// holds, not its item count, and no filter or print takes text longer than a
// rendered part may be. Each refusal comes before the huge value is built.
test("a list built by concat or batch can't outgrow the output limit", () => {
  const chain = Array.from({ length: 490 }, () => "concat: a").join(" | ");
  const t0 = cpuNow();
  for (const tail of ["", " | json", " | truncate: 1", " | batch: 100 | json"]) {
    const r = renderTemplate(`{{ a | ${chain}${tail} }}`, {
      a: ["<".repeat(99_000)],
    });
    assert.equal(r.outcome, "render_error", tail);
    assert.equal(r.error?.code, "limit_exceeded", tail);
  }
  assert.ok(cpuNow() - t0 < 2_000, "refused early, not after building 48 MB");
});

test("a long text sent as data is refused before a filter or print splits it whole", () => {
  const huge = "<".repeat(LIMITS.maxOutputBytes + 1);
  for (const src of ["{{ a }}", "{{ a | truncate: 1 }}", "{{ a | slice: 0 }}", "{{ a | first }}"]) {
    const r = renderTemplate(src, { a: huge });
    assert.equal(r.error?.code, "limit_exceeded", src);
  }
  // Text up to the limit still renders.
  assert.equal(
    renderTemplate("{{ a | truncate: 3 }}", { a: "x".repeat(500_000) }).outcome,
    "rendered",
  );
});

test("the parse cache keeps no source over the size limit, and its total length is bounded", () => {
  // Verifier on #1955: the cache kept every source as its key, refused ones
  // too, so 500 multi-megabyte bodies stayed in the heap.
  const big = "x".repeat(LIMITS.maxTemplateBytes + 1);
  for (let i = 0; i < 5; i++) {
    assert.throws(() => compileTemplate(`${i}${big}`), /over 512 KB/);
  }
  for (let i = 0; i < 40; i++) compileTemplate(`${i}${"y".repeat(400 * 1024)}`);
  const { entries, chars } = templateCacheStats();
  assert.ok(chars <= 8 * 1024 * 1024, `cache holds ${chars} characters`);
  assert.ok(entries <= 500);
  // What's kept still answers: the last one parsed is a hit.
  const last = `39${"y".repeat(400 * 1024)}`;
  assert.equal(compileTemplate(last), compileTemplate(last));
});
