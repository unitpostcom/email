import { test } from "node:test";
import assert from "node:assert/strict";

import { EmailDocumentSchema } from "../schema";
import { checkDocumentLogic } from "../document-logic";
import { renderTemplateForSend } from "../template-send";
import { stripHtml } from "./filters";
import {
  LIMITS,
  RENDER_FAILED_LOG_TAG,
  TemplateError,
  failure,
  renderTemplate,
  validateTemplate,
} from "./index";

// The review's repros (2026-12-08): templates and data built to make one
// filter call, the parser or the renderer run for seconds or overflow the
// stack. Each must end fast in a plain outcome, never hang or throw.

// Well under what any of these took before the fix, well over a normal render.
const FAST_MS = 1_000;

// For a test of linear time: the process's CPU time asserts the speed
// (FAST_MS), so the render's own 100 ms budget mustn't fail it on a busy test
// machine.
const ROOMY = { limits: { maxRenderMs: 60_000 } };
// For a test of a step or size limit: the render's clock never moves, so only
// the limit under test can stop it, however busy the machine is (a test that
// fails under load blocks every push through preflight).
const FROZEN = { clock: () => 0 };

// CPU time, not the wall clock: a busy machine (test files run side by side)
// doesn't fail a render that did little work, and one that runs long still
// fails.
function timed<T>(run: () => T): { value: T; ms: number } {
  const started = process.cpuUsage();
  const value = run();
  const used = process.cpuUsage(started);
  return { value, ms: (used.user + used.system) / 1000 };
}

test("a chain of growing replaces stops at the output limit", () => {
  const src = "{{ s" + ' | replace: "a", "aaaaaaaaaa"'.repeat(8) + " }}";
  const { value: r, ms } = timed(() => renderTemplate(src, { s: "aaaaaaaaaa" }, FROZEN));
  assert.ok(ms < FAST_MS, `took ${ms} ms`);
  assert.equal(r.outcome, "render_error");
  assert.equal(r.error?.code, "limit_exceeded");
  assert.match(r.error!.message, /replace: the text would be over/);
});

test("replace checks the length before building the text", () => {
  // One call: 100 KB of "a", each replaced by 100 KB. The result would be
  // 10 GB; the check refuses it without allocating.
  const big = "a".repeat(100_000);
  const { value: r, ms } = timed(() =>
    renderTemplate(
      '{{ s | replace: "a", t }}',
      { s: big, t: big },
      {
        ...FROZEN,
        limits: { maxDataBytes: 1024 * 1024 },
      },
    ),
  );
  assert.ok(ms < FAST_MS, `took ${ms} ms`);
  assert.equal(r.error?.code, "limit_exceeded");
});

test("append, prepend, join and remove can't build text past the limit", () => {
  const big = "x".repeat(200_000);
  for (const src of [
    "{{ s | append: s | append: s | append: s | append: s | append: s }}",
    "{{ s | prepend: s | prepend: s | prepend: s | prepend: s | prepend: s }}",
    '{{ s | split: "" | join: s }}',
  ]) {
    const { value: r, ms } = timed(() =>
      renderTemplate(src, { s: big }, { ...FROZEN, limits: { maxDataBytes: 1024 * 1024 } }),
    );
    assert.ok(ms < FAST_MS, `${src} took ${ms} ms`);
    assert.equal(r.outcome, "render_error", src);
    assert.equal(r.error?.code, "limit_exceeded", src);
  }
});

test("text under the limit still goes through every growing filter", () => {
  const r = renderTemplate(
    '{{ s | replace: "a", "bb" | append: "!" | prepend: "<" | remove: "b" }}{{ l | join: "-" }}',
    { s: "aXa", l: ["p", "q"] },
  );
  assert.equal(r.outcome, "rendered");
  assert.equal(r.output, "<X!p-q");
});

test("strip_html is linear on unclosed tags and comments", () => {
  for (const s of ["<".repeat(100_000), "<!--".repeat(25_000), "<script".repeat(14_000)]) {
    const { value: r, ms } = timed(() => renderTemplate("{{ s | strip_html }}", { s }, ROOMY));
    assert.ok(ms < FAST_MS, `${s.slice(0, 7)}… took ${ms} ms`);
    assert.equal(r.outcome, "rendered");
    assert.equal(r.output, s);
  }
});

test("strip_html removes what the old regex removed", () => {
  const regex = (s: string) =>
    s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->|<[^>]*>/gi, "");
  const cases = [
    "<b>New</b> in",
    "a <!-- c --> b <!--> c --> d",
    "<!--->x",
    "<SCRIPT>alert(1)</script>ok<Style>p{}</STYLE>done",
    "<script>never closed <b>bold</b>",
    "<style>x</style",
    "x < y and y > z",
    "<<<>>>",
    "tail <",
    "<p\nclass='a'>line</p>",
  ];
  // Short random strings over the characters that matter.
  const alphabet = ["<", ">", "!", "-", "/", "script", "SCRIPT", "style", "a", " "];
  let seed = 7;
  const rand = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  for (let i = 0; i < 2_000; i++) {
    let s = "";
    for (let j = rand(14); j > 0; j--) s += alphabet[rand(alphabet.length)];
    cases.push(s);
  }
  for (const s of cases) assert.equal(stripHtml(s), regex(s), JSON.stringify(s));
});

test("a date format over 200 characters is refused", () => {
  const { value: r, ms } = timed(() =>
    renderTemplate(
      "{{ d | date: f }}",
      { d: "2026-12-08T10:00:00Z", f: "%B".repeat(20_000) },
      FROZEN,
    ),
  );
  assert.ok(ms < FAST_MS, `took ${ms} ms`);
  assert.equal(r.outcome, "render_error");
  assert.equal(r.error?.code, "filter_error");
  assert.match(r.error!.message, new RegExp(`${LIMITS.maxDateFormatChars} at most`));
});

test("a loop of 100 dates with a 1,000-token format fails fast", () => {
  const dates = Array.from(
    { length: 100 },
    (_, i) => `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
  );
  const { value: r, ms } = timed(() =>
    renderTemplate(
      "{% for d in dates %}{{ d | date: f }}{% endfor %}",
      { dates, f: "%A".repeat(1_000) },
      FROZEN,
    ),
  );
  assert.ok(ms < FAST_MS, `took ${ms} ms`);
  assert.equal(r.error?.code, "filter_error");
});

test("a loop of 100 dates with the longest allowed format stays in budget", () => {
  const dates = Array.from(
    { length: 100 },
    (_, i) => `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
  );
  const f = "%A %B %a %b %Z ".repeat(13).slice(0, LIMITS.maxDateFormatChars);
  const src = "{% for d in dates %}{{ d | date: f }}{% endfor %}";
  renderTemplate(src, { dates: dates.slice(0, 1), f }); // ICU's first load is the process's
  // The step budget holds with the clock frozen, and the CPU time stays under
  // the render budget: on a quiet machine the real clock passes it too.
  const { value: r, ms } = timed(() => renderTemplate(src, { dates, f }, FROZEN));
  assert.equal(r.outcome, "rendered", r.error?.message);
  assert.ok(ms < LIMITS.maxRenderMs, `took ${ms} ms of CPU`);
});

test("a bad locale is a filter error, not a crash", () => {
  for (const src of [
    '{{ n | money: locale: "!!" }}',
    '{{ n | number: locale: "!!" }}',
    '{{ d | date: "%B", locale: "!!" }}',
  ]) {
    const r = renderTemplate(src, { n: 5, d: "2026-12-08" });
    assert.equal(r.outcome, "render_error", src);
    assert.equal(r.error?.code, "filter_error", src);
    assert.match(r.error!.message, /isn't a locale/, src);
  }
  const r = renderTemplate("{{ n | number: 500 }}", { n: 5 });
  assert.equal(r.error?.code, "filter_error");
});

test("a filter call on large text checks the clock", () => {
  // Fewer than 256 nodes and expressions: only the work the filters count
  // (200,000 characters is 3,125 steps a call) reads the clock.
  let t = 0;
  const r = renderTemplate(
    "{{ a | upcase | downcase | upcase }}",
    { a: "x".repeat(200_000) },
    {
      clock: () => (t += LIMITS.maxRenderMs),
    },
  );
  assert.equal(r.outcome, "render_timeout");
});

test("a small filter call waits for the 256-step check", () => {
  // A pause (GC, a busy host) in an ordinary short template is not a timeout.
  let t = 0;
  const r = renderTemplate(
    "{{ a | upcase | downcase | upcase }}",
    { a: "x" },
    {
      clock: () => (t += LIMITS.maxRenderMs),
    },
  );
  assert.equal(r.outcome, "rendered");
});

test("trailing spaces trim in linear time", () => {
  const s = " ".repeat(200_000) + "x";
  const { value: r, ms } = timed(() =>
    renderTemplate("{{ s | rstrip | size }}{{ s | truncate: 150000 | size }}", { s }, ROOMY),
  );
  assert.ok(ms < FAST_MS, `took ${ms} ms`);
  assert.equal(r.outcome, "rendered");
  const lexed = timed(() => validateTemplate(`${" ".repeat(200_000)}x{%- if a -%}{%- endif -%}`));
  assert.ok(lexed.ms < FAST_MS, `lexing took ${lexed.ms} ms`);
});

test("tags nest 100 levels deep at most", () => {
  const deep = (n: number) => "{% if a %}".repeat(n) + "x" + "{% endif %}".repeat(n);
  assert.equal(validateTemplate(deep(LIMITS.maxNesting)).ok, true);
  for (const n of [LIMITS.maxNesting + 1, 3_500, 5_000]) {
    const { value: v, ms } = timed(() => validateTemplate(deep(n)));
    assert.ok(ms < FAST_MS, `${n} took ${ms} ms`);
    assert.equal(v.ok, false);
    if (!v.ok) assert.equal(v.error.code, "limit_exceeded");
  }
  const r = renderTemplate(deep(3_500), { a: 1 });
  assert.equal(r.outcome, "render_error");
  assert.equal(r.error?.code, "limit_exceeded");
});

test("parentheses, not and and/or chains nest 100 levels deep at most", () => {
  const sources = [
    "{{ " + "(".repeat(5_000) + "a" + ")".repeat(5_000) + " }}",
    "{% if " + "not ".repeat(20_000) + "a %}x{% endif %}",
    "{% if a" + " or a".repeat(5_000) + " %}x{% endif %}",
    "{{ a" + "[a".repeat(3_000) + "]".repeat(3_000) + " }}",
    "{% for x in (a" + " or a".repeat(5_000) + ") %}x{% endfor %}",
  ];
  for (const src of sources) {
    const { value: r, ms } = timed(() => renderTemplate(src, { a: 1 }));
    assert.ok(ms < FAST_MS, `${src.slice(0, 20)}… took ${ms} ms`);
    assert.equal(r.outcome, "render_error", src.slice(0, 20));
    assert.equal(r.error?.code, "limit_exceeded", src.slice(0, 20));
  }
  assert.equal(
    renderTemplate("{{ " + "(".repeat(50) + "a" + ")".repeat(50) + " }}", { a: 1 }).output,
    "1",
  );
});

test("a document with tags nested 3,500 deep is a problem, not a crash", () => {
  const text = "{% if a %}".repeat(3_500) + "x" + "{% endif %}".repeat(3_500);
  const doc = EmailDocumentSchema.parse({
    language: "v2",
    blocks: [{ type: "text", id: "t", text }],
  });
  const check = checkDocumentLogic(doc);
  assert.equal(check.ok, false);
  assert.equal(check.problems[0]?.error.code, "limit_exceeded");
  const send = renderTemplateForSend({ doc, subject: "s", provided: { a: 1 }, html: {}, text: {} });
  assert.equal(send.outcome, "render_error");
});

test("failure() turns anything thrown into a render_error", () => {
  const stack = failure(new RangeError("Maximum call stack size exceeded"));
  assert.equal(stack.outcome, "render_error");
  assert.equal(stack.error?.code, "limit_exceeded");
  const length = failure(new RangeError("Invalid string length"));
  assert.equal(length.error?.code, "limit_exceeded");
  // A template's own limit errors keep their code and message.
  const own = failure(new TemplateError("limit_exceeded", "Loops can go 2 levels deep."));
  assert.equal(own.error?.message, "Loops can go 2 levels deep.");
});

test("failure() answers a bug with a generic message and logs the real one", (t) => {
  // Round 2, finding 4: the runtime's own words went to API clients.
  const logged: string[] = [];
  t.mock.method(console, "error", (line: unknown) => logged.push(String(line)));
  const bug = new TypeError("Cannot read properties of undefined (reading 'secretField')");
  const r = failure(bug);
  assert.equal(r.outcome, "render_error");
  assert.deepEqual(r.error, {
    code: "render_error",
    message: "The template couldn't be rendered.",
  });
  assert.doesNotMatch(JSON.stringify(r), /secretField/);
  assert.equal(logged.length, 1);
  assert.ok(logged[0]!.startsWith(`${RENDER_FAILED_LOG_TAG} TypeError: `), logged[0]);
  assert.match(logged[0]!, /secretField/);
  assert.match(logged[0]!, /budget\.test\.ts/, "the stack is logged");
  // An Intl RangeError that isn't a limit is a bug too, not limit_exceeded.
  assert.equal(
    failure(new RangeError("Incorrect locale information provided")).error?.code,
    "render_error",
  );
  // A thrown non-Error is logged as text.
  assert.equal(failure("boom").error?.message, "The template couldn't be rendered.");
  assert.match(logged[2]!, /boom/);
});

test("checkDocumentLogic returns a problem when the blocks nest past the call stack", () => {
  // Not a document the schema accepts (Conditions don't nest that deep in
  // the editor); a stored or hand-built one still mustn't crash the check.
  let block: Record<string, unknown> = { type: "text", id: "leaf", text: "{{ a }}" };
  for (let i = 0; i < 20_000; i++) {
    block = { type: "condition", id: `c${i}`, branches: [{ if: "a", children: [block] }] };
  }
  const doc = { language: "v2", blocks: [block] } as unknown as Parameters<
    typeof checkDocumentLogic
  >[0];
  const check = checkDocumentLogic(doc);
  assert.equal(check.ok, false);
  assert.equal(check.problems[0]?.error.code, "limit_exceeded");
});
