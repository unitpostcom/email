import { test } from "node:test";
import assert from "node:assert/strict";

import { parseTsx } from "./codec";
import { createTemplateLogic, type TemplateLogic } from "./fill";
import { renderToHtml } from "./render";
import { parseDocument, type EmailDocument } from "./schema";
import { LIMITS, TemplateError, renderTemplate } from "./template-language";
import { equals } from "./template-language/values";
import { renderTemplateForSend } from "./template-send";
import { renderToText } from "./text";

// Review round 3 (2026-12-09), the verifier's two bypasses.
//
// N1: a Design Loop block whose children are plain blocks did no counted work
// per pass (text without tags never reaches the session), and the 1 MB page
// check ran only once the whole page was built: a Loop of 20,000 <Text>x</Text>
// over 100 items built 375 MB of HTML in 4.8 s at 1.75 GB before it said
// limit_exceeded. Now each child a Loop pass renders is counted (a step, and a
// step per 64 characters) and the part it adds to is held to maxOutputBytes as
// it grows: Liquid's render_length_limit checks output during rendering, not
// after.
//
// N2: `contains`, `==` and `uniq` counted a list's top-level length, so lists
// of long lists compared for free. equals now counts the elements it reads.
//
// The render clock is frozen (only the work count and the output cap can stop
// these), and time is the process's CPU time, so a busy machine can't fail
// them.

const BOUND_MS = LIMITS.maxRenderMs * 1.5;
const FROZEN = { clock: () => 0 };

function cpuTimed<T>(run: () => T): { value: T; ms: number } {
  const started = process.cpuUsage();
  const value = run();
  const used = process.cpuUsage(started);
  return { value, ms: (used.user + used.system) / 1000 };
}

/**
 * The fastest of up to three runs: a machine under load inflates CPU time too
 * (shared cores, garbage collection), and only the work itself is the claim.
 * Stops at the first run inside the bound.
 */
function cpuBest<T>(run: () => T, boundMs: number): { value: T; ms: number } {
  let best = cpuTimed(run);
  for (let i = 1; i < 3 && best.ms >= boundMs; i++) {
    const next = cpuTimed(run);
    if (next.ms < best.ms) best = next;
  }
  return best;
}

function v2(tsx: string): EmailDocument {
  return { ...parseTsx(tsx, parseDocument({ blocks: [] })), language: "v2" };
}

const items = Array.from({ length: 100 }, (_, i) => i);
const staticLoop = v2(
  `<Email><Loop each="items" as="a" max={100}>${"<Text>x</Text>".repeat(20_000)}</Loop></Email>`,
);

// A logic session whose Fill.output records the largest total it reached, so
// a test can see how far the page got before the cap stopped it.
function meteredLogic(data: Record<string, unknown>, strict = true) {
  const logic = createTemplateLogic(data, { ...FROZEN, strict });
  const output = logic.fill.output!;
  const seen = { html: 0, text: 0, biggestAdd: 0 };
  const metered: TemplateLogic = {
    ...logic,
    fill: {
      ...logic.fill,
      output: {
        add: (part, chars) => {
          seen.biggestAdd = Math.max(seen.biggestAdd, chars);
          // Before the call: past the cap, add throws.
          seen[part] = Math.max(seen[part], output.total(part) + chars);
          output.add(part, chars);
        },
        total: output.total,
      },
    },
  };
  return { logic: metered, seen };
}

test("N1 repro: a Loop of 20,000 plain blocks over 100 items stops at the cap (was 4.8 s, 1.75 GB)", () => {
  const maxRssBefore = process.resourceUsage().maxRSS;
  const { value: r, ms } = cpuBest(
    () =>
      renderTemplateForSend({
        doc: staticLoop,
        subject: "s",
        provided: { items },
        html: {},
        text: {},
        checkOnly: true,
        logic: FROZEN,
      }),
    BOUND_MS,
  );
  assert.equal(r.outcome, "render_error");
  assert.equal(r.error?.code, "limit_exceeded");
  assert.match(r.error!.message, /Loop blocks render more than 1 MB of HTML/);
  assert.ok(ms < BOUND_MS, `took ${ms.toFixed(0)} ms of CPU`);
  // The peak resident size grew by far less than the 375 MB page it built.
  const grewMb = (process.resourceUsage().maxRSS - maxRssBefore) / 1024;
  assert.ok(grewMb < 200, `peak RSS grew ${grewMb.toFixed(0)} MB`);
});

test("N1: the page stops within one block of the cap, not after it is built", () => {
  const { logic, seen } = meteredLogic({ items });
  assert.throws(
    () => renderToHtml(staticLoop, {}, { logic }),
    (err: unknown) => err instanceof TemplateError && err.code === "limit_exceeded",
  );
  assert.ok(seen.html > LIMITS.maxOutputBytes, "it reached the cap");
  assert.ok(
    seen.html <= LIMITS.maxOutputBytes + seen.biggestAdd,
    `${seen.html} characters, one block is ${seen.biggestAdd}`,
  );
});

test("N1: nested Loops and Show-if branches inside a Loop are counted too", () => {
  const nested = v2(
    `<Email><Loop each="items" as="a" max={100}><Loop each="items" as="b" max={100}>${"<Text>static</Text>".repeat(200)}</Loop></Loop></Email>`,
  );
  const branch = v2(
    `<Email><Loop each="items" as="a" max={100}><Condition if="a >= 0">${"<Text>shown</Text>".repeat(2_000)}</Condition></Loop></Email>`,
  );
  const inSection = v2(
    `<Email><Loop each="items" as="a" max={100}><Section>${"<Text>in a section</Text>".repeat(2_000)}</Section></Loop></Email>`,
  );
  for (const [name, doc] of [
    ["nested", nested],
    ["branch", branch],
    ["section", inSection],
  ] as const) {
    const { logic, seen } = meteredLogic({ items });
    const { ms } = cpuTimed(() =>
      assert.throws(
        () => renderToHtml(doc, {}, { logic }),
        (err: unknown) => err instanceof TemplateError && err.code === "limit_exceeded",
        name,
      ),
    );
    assert.ok(ms < BOUND_MS, `${name}: ${ms.toFixed(0)} ms of CPU`);
    assert.ok(seen.html <= LIMITS.maxOutputBytes + seen.biggestAdd, name);
  }
  // The text part has its own cap, counted the same way.
  const { logic, seen } = meteredLogic({ items });
  assert.throws(
    () => renderToText(staticLoop, {}, { logic }),
    (err: unknown) => err instanceof TemplateError && err.code === "limit_exceeded",
  );
  assert.ok(seen.text <= LIMITS.maxOutputBytes + seen.biggestAdd);
});

test("N1: a thumbnail (lenient) shows a Loop past the cap once, as written, without throwing", () => {
  const { logic } = meteredLogic({ items }, false);
  const html = renderToHtml(staticLoop, {}, { logic });
  // One pass of 20,000 small blocks, not 100.
  assert.ok(html.length < 20 * 1024 * 1024, `${html.length} characters`);
  assert.ok((html.match(/>x</g) ?? []).length <= 2 * 20_000);
});

test("N1: counting changes nothing a Loop renders", () => {
  const doc = v2(
    '<Email><Text>Hi {{ customer.name }}</Text><Loop each="order.items" as="item" max={20}><Text>{{ item.title }} x{{ item.qty }}</Text><Condition if="item.gift"><Text>Gift wrapped</Text></Condition><Text>Plain line</Text></Loop><Loop each="order.items" as="a" max={3}><Loop each="a.tags" as="t"><Text>{{ t }}</Text></Loop></Loop></Email>',
  );
  const data = {
    customer: { name: "Ann" },
    order: {
      items: Array.from({ length: 30 }, (_, i) => ({
        title: `Item ${i}`,
        qty: i + 1,
        gift: i % 3 === 0,
        tags: ["a", "b"],
      })),
    },
  };
  const counted = createTemplateLogic(data, FROZEN);
  const plain = createTemplateLogic(data, FROZEN);
  const { output: _output, ...uncounted } = plain.fill;
  void _output;
  assert.equal(
    renderToHtml(doc, {}, { logic: counted }),
    renderToHtml(doc, {}, { logic: { ...plain, fill: uncounted } }),
  );
  assert.equal(
    renderToText(doc, {}, { logic: createTemplateLogic(data, FROZEN) }),
    renderToText(doc, {}, { logic: { ...plain, fill: uncounted } }),
  );
});

// ---- N2 -----------------------------------------------------------------------

const L = 15_500;
const D = Array.from({ length: L }, () => 0);
const nearD = Array.from({ length: L }, () => "0");
nearD[L - 1] = "1";

test("N2 repro: contains over lists of long lists counts what it compares (was 562 ms, rendered)", () => {
  const src = `{% if x${" | concat: x".repeat(490)} contains y %}hit{% endif %}`;
  const { value: r, ms } = cpuTimed(() => renderTemplate(src, { x: [[D]], y: [nearD] }, FROZEN));
  assert.equal(r.error?.code, "limit_exceeded", `${r.outcome} ${r.error?.message}`);
  assert.ok(ms < BOUND_MS, `took ${ms.toFixed(0)} ms of CPU`);
});

test("N2: == and uniq on long nested lists count their elements too", () => {
  for (const [name, src] of [
    [
      "==",
      "{% for i in (1..20) %}{% for j in (1..100) %}{% if x == y %}{% endif %}{% endfor %}{% endfor %}",
    ],
    ["uniq", `{{ x${" | concat: y".repeat(200)} | uniq | size }}`],
    ["where", '{% for i in (1..20) %}{{ rows | where: "d", d | size }}{% endfor %}'],
  ] as const) {
    const data = {
      x: [D],
      y: [nearD],
      rows: Array.from({ length: 50 }, () => ({ d: D })),
      d: nearD,
    };
    const { value: r, ms } = cpuTimed(() => renderTemplate(src, data, FROZEN));
    assert.equal(r.error?.code, "limit_exceeded", `${name}: ${r.outcome} ${r.error?.message}`);
    assert.ok(ms < BOUND_MS, `${name}: took ${ms.toFixed(0)} ms of CPU`);
  }
  // Short lists still compare as they did.
  assert.equal(
    renderTemplate("{% if a contains b %}y{% endif %}", { a: [[1, 2], [3]], b: [3] }).output,
    "y",
  );
  assert.equal(renderTemplate("{{ a | uniq | size }}", { a: [[1, "2"], [1, 2], [2]] }).output, "2");
});

test("N2: counting doesn't change what equals decides", () => {
  let seed = 7;
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % n;
  };
  const leaf = () => [0, 1, "1", "1.0", "a", null, true][rand(7)];
  const value = (depth: number): unknown =>
    depth > 0 && rand(3) === 0 ? Array.from({ length: rand(4) }, () => value(depth - 1)) : leaf();
  for (let i = 0; i < 5_000; i++) {
    const a = value(3);
    const b = rand(2) ? a : value(3);
    let counted = 0;
    assert.equal(
      equals(a, b, (n) => (counted += n)),
      equals(a, b),
      JSON.stringify([a, b]),
    );
    assert.ok(counted >= 0);
  }
});

// Round 3 verification, N3: a Loop counted each block by what it output, not
// by the work of rendering it, and a block's className (no length cap) was
// compiled again on every pass. A 995 KB className over 38 items took 2.9 s
// and the send check said "rendered". Each className is now compiled once per
// render (render.ts compiledClassesFor).
test("N3: a long className in a Loop is compiled once per render, not per item", () => {
  const cls = "zq-1 ".repeat(40_000); // 200 KB of unknown utilities
  const doc = v2(
    `<Email><Loop each="items" as="a" max={100}><Text className="${cls}">x</Text></Loop></Email>`,
  );
  const { value: r, ms } = cpuTimed(() =>
    renderTemplateForSend({
      doc,
      subject: "s",
      provided: { items },
      html: {},
      text: {},
      checkOnly: true,
      logic: FROZEN,
    }),
  );
  assert.equal(r.outcome, "rendered");
  assert.ok(ms < BOUND_MS, `took ${ms.toFixed(0)} ms of CPU`);
});

test("N3: a className's hoisted rules still reach the head once, as before the cache", () => {
  const doc = v2(
    `<Email><Loop each="items" as="a" max={100}><Text className="sm:px-2 sm:text-center">{{ a }}</Text></Loop><Text className="sm:px-2 sm:text-center">after</Text></Email>`,
  );
  const html = renderToHtml(doc, {}, { logic: createTemplateLogic({ items: [1, 2, 3] }, FROZEN) });
  const head = html.slice(0, html.indexOf("</head>"));
  const rules = head.match(/padding-left:8px/g) ?? [];
  assert.equal(rules.length, 1, head);
  for (const n of ["1", "2", "3", "after"]) assert.ok(html.includes(`>${n}<`) || html.includes(n));
});

// Round 4, N3b: in dark mode surfaceCtx parsed a block's customCss again on
// every Loop item (990 KB of backslashes, stripped from the output so the
// output cap never saw it, over 36 items: 1.6 s and "rendered"). A customCss
// is now read once per render (render.ts customCssEntry).
test("N3b: a long customCss in a dark-mode Loop is read once per render", () => {
  const base = v2(`<Email><Loop each="items" as="a" max={100}><Text>x</Text></Loop></Email>`);
  const loop = base.blocks[0] as unknown as { children: Array<{ customCss?: string }> };
  loop.children[0]!.customCss = "\\".repeat(500_000);
  const doc = { ...base, theme: { ...base.theme, darkMode: "auto" as const } };
  const { value: r, ms } = cpuTimed(() =>
    renderTemplateForSend({
      doc,
      subject: "s",
      provided: { items },
      html: {},
      text: {},
      checkOnly: true,
      logic: FROZEN,
    }),
  );
  assert.equal(r.outcome, "rendered");
  assert.ok(ms < BOUND_MS, `took ${ms.toFixed(0)} ms of CPU`);
});
