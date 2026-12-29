import { test } from "node:test";
import assert from "node:assert/strict";

import { SafeString, toNumber } from "./values";
import { FILTERS } from "./filters";
import { LIMITS, decodeTagEntities, renderTemplate } from "./index";
import { tokenize } from "./lexer";
import { cpuNow } from "../testing/cpu-now";

// Review round 2 (2026-12-09), finding 1: one filter call could run for
// seconds between two clock checks, because only the call itself was a step.
// Now the work is counted (Shopify's Liquid bounds a render by its render
// score the same way, not by the clock alone): the size of a filter's input,
// arguments and result, each item a list filter visits, each comparison, each
// loop's list, each part of a long path. The clock is read every 256 steps.
//
// Each repro below must end within about 1.5x the render budget. The times
// before are from the review and
// .audit/dynamic-templates-2026-12-08/fixes-round2.md (Node 24).
//
// The tests hold the work count alone to that: the render's clock is frozen,
// so it can't stop a render (that is tested on its own below, with a clock
// that jumps), and each repro must end in limit_exceeded. Time is the
// process's CPU time, not the wall clock, so a busy machine (test files run
// side by side) doesn't fail a render that did little work, and a render that
// runs for seconds still fails. CPU time still depends on the core: a laptop's
// slow cores need more of it for the same work, so a run over the limit gets
// two more tries and the fastest counts.

const BOUND_MS = LIMITS.maxRenderMs * 1.5;
const FROZEN = { clock: () => 0 };

// ICU's first load and the first compile are the process's cost, not a
// template's: pay them before anything is timed.
renderTemplate('{{ d | date: "%B %Z" }} {{ 5 | money }} {{ 5 | number }}', { d: "2026-12-08" });

function timed<T>(run: () => T, limitMs = BOUND_MS): { value: T; ms: number } {
  let best: { value: T; ms: number } | undefined;
  for (let tries = 0; tries < 3; tries++) {
    const started = process.cpuUsage();
    const value = run();
    const used = process.cpuUsage(started);
    const ms = (used.user + used.system) / 1000;
    if (!best || ms < best.ms) best = { value, ms };
    if (ms < limitMs) break;
  }
  return best!;
}

function assertBounded(src: string, data: Record<string, unknown>, label: string) {
  const { value: r, ms } = timed(() => renderTemplate(src, data, FROZEN));
  assert.ok(ms < BOUND_MS, `${label}: took ${ms.toFixed(0)} ms`);
  assert.equal(r.error?.code, "limit_exceeded", `${label}: ${r.outcome} ${r.error?.message}`);
  return r;
}

const emptyItems = Array.from({ length: 999 }, () => ({}));
const longPath = "a.".repeat(45_000) + "a"; // 90 KB

test("repro: 12 rejects on a 90 KB field path (was 7.4 s, rendered)", () => {
  const r = assertBounded(
    `{{ items${" | reject: k".repeat(12)} | size }}`,
    { items: emptyItems, k: longPath },
    "12 rejects",
  );
  assert.match(
    r.error!.message,
    /^items \| reject: The field name is 90001 characters; it can be 200 at most\.$/,
  );
});

test("repro: sort on a 90 KB field path in a (1..2000) loop (was 53 s)", () => {
  const r = assertBounded(
    "{% for i in (1..2000) %}{{ items | sort: k | size }}{% endfor %}",
    { items: emptyItems, k: longPath },
    "sort loop",
  );
  assert.match(r.error!.message, /sort: The field name is/);
});

test("repro: uniq over 16,000 lists (was 7.1 s in one call)", () => {
  const s = Array.from({ length: 16_000 }, (_, i) => String(i)).join(",");
  assertBounded('{{ s | split: "," | batch: 1 | uniq | size }}', { s }, "uniq of lists");
  // Text and numbers are looked up, not compared one by one: 16,000 renders.
  const { value: flat, ms } = timed(() =>
    renderTemplate('{{ s | split: "," | uniq | size }}', { s }, FROZEN),
  );
  assert.ok(ms < BOUND_MS, `flat uniq took ${ms} ms`);
  assert.equal(flat.output, "16000");
});

test("repro: 40,000 digits and an x through toNumber (was 3.6 s a call)", () => {
  const s = "1".repeat(40_000) + "x";
  const one = timed(() => toNumber(s), 20);
  assert.equal(one.value, null);
  assert.ok(one.ms < 20, `toNumber took ${one.ms} ms`);
  // One call is the type error it always was, now in a millisecond.
  const plus = timed(() => renderTemplate("{{ s | plus: 1 }}", { s }, FROZEN));
  assert.ok(plus.ms < BOUND_MS, `plus took ${plus.ms} ms`);
  assert.equal(plus.value.error?.code, "type_error");
  // 2,000 comparisons of it: each reads the whole text, and that is counted.
  assertBounded(
    "{% for a in (1..20) %}{% for b in (1..100) %}{% if s > 1 %}{% endif %}{% endfor %}{% endfor %}",
    { s },
    "2,000 comparisons",
  );
});

test("repro: a 90 KB locale (was 100-450 ms a call, 40 MB of cache)", () => {
  const l =
    "en-x-" +
    Array.from({ length: 10_000 }, () => "abcdefgh")
      .join("-")
      .slice(0, 89_990);
  const r = assertBounded("{{ 1 | number: locale: l }}", { l }, "90 KB locale");
  assert.match(r.error!.message, /^number: The locale is \d+ characters; it can be 64 at most\.$/);
});

test("locale, currency and time zone are capped at 64 characters, naming the filter", () => {
  const long = "x".repeat(LIMITS.maxLocaleChars + 1);
  for (const [src, what] of [
    ["{{ n | money: locale: v }}", "money: The locale"],
    ["{{ n | money: v }}", "money: The currency"],
    ["{{ n | money_from_cents: v }}", "money_from_cents: The currency"],
    ['{{ d | date: "%B", locale: v }}', "date: The locale"],
    ['{{ d | date: "%B", timezone: v }}', "date: The time zone"],
    ["{{ d | days_until: timezone: v }}", "days_until: The time zone"],
    ["{{ d | days_since: timezone: v }}", "days_since: The time zone"],
  ] as const) {
    const r = renderTemplate(src, { n: 5, d: "2026-12-08", v: long });
    assert.equal(r.error?.code, "limit_exceeded", src);
    assert.ok(r.error!.message.includes(what), `${src}: ${r.error!.message}`);
  }
  // The data's own currency (an order's) is held to the same cap.
  assert.equal(renderTemplate("{{ 5 | money }}", { currency: long }).error?.code, "limit_exceeded");
  // Ordinary names are unaffected.
  const ok = renderTemplate(
    '{{ n | money: "EUR", locale: "de-DE" }} {{ d | date: "%B", timezone: "America/Argentina/ComodRivadavia" }}',
    { n: 5, d: "2026-12-08T12:00:00Z" },
  );
  assert.equal(ok.outcome, "rendered");
  assert.match(ok.output!, /^5,00\s€ December$/u);
});

test("a field path is split once per call and capped at 200 characters", () => {
  const at200 = "a" + ".a".repeat(99) + "b"; // 200 characters
  assert.equal(at200.length, LIMITS.maxFieldPathChars);
  assert.equal(
    renderTemplate("{{ items | map: k | size }}", { items: emptyItems, k: at200 }).outcome,
    "rendered",
  );
  const r = renderTemplate("{{ items | where: k, 1 | size }}", {
    items: emptyItems,
    k: at200 + "c",
  });
  assert.equal(r.error?.code, "limit_exceeded");
  assert.match(r.error!.message, /^items \| where: The field name is 201 characters/);
  // Every filter that reads a field path is capped.
  for (const f of ["map", "where", "reject", "has", "sum", "sort", "sort_natural", "compact"]) {
    const res = renderTemplate(`{{ items | ${f}: k }}`, { items: [{}], k: "x".repeat(201) });
    assert.equal(res.error?.code, "limit_exceeded", f);
    assert.match(res.error!.message, new RegExp(`\\| ${f}: The field name`), f);
  }
});

test("a field path reads own fields only", () => {
  const items = [{ title: "Cap", constructor: "own" }, { title: "Tee" }];
  assert.equal(
    renderTemplate('{{ items | map: "constructor" | json }}', { items }).output,
    '["own",null]',
  );
  assert.equal(
    renderTemplate('{{ items | map: "__proto__" | json }}', { items }).output,
    "[null,null]",
  );
  assert.equal(
    renderTemplate('{{ items | map: "title.length" | json }}', { items }).output,
    "[null,null]",
  );
  assert.equal(
    renderTemplate('{{ items | map: "a.b" | json }}', { items: [{ a: { b: 1 } }, { a: 2 }] })
      .output,
    "[1,null]",
  );
});

test("a list filter reads the clock inside a long call", () => {
  // A handful of nodes and expressions, far under 256: only the work the
  // filter counts per item can read the clock (each read moves it 100 ms).
  const items = Array.from({ length: 5_000 }, (_, i) => ({ a: i }));
  for (const src of [
    '{{ items | map: "a" | size }}',
    '{{ items | where: "a", 3 | size }}',
    '{{ items | sort: "a" | size }}',
    '{{ items | sum: "a" }}',
  ]) {
    let t = 0;
    const r = renderTemplate(src, { items }, { clock: () => (t += LIMITS.maxRenderMs) });
    assert.equal(r.outcome, "render_timeout", src);
  }
  let t = 0;
  const small = renderTemplate(
    '{{ items | map: "a" | size }}',
    { items: items.slice(0, 10) },
    { clock: () => (t += LIMITS.maxRenderMs) },
  );
  assert.equal(small.outcome, "rendered");
});

test("loops, comparisons and long paths count their work", () => {
  const big = Array.from({ length: 100_000 }, () => 0);
  // A loop reads its whole list before limit: cuts it (was 204 ms).
  assertBounded(
    "{% for i in (1..20) %}{% for x in big limit: 0 %}{% endfor %}{% endfor %}",
    { big },
    "limit: 0",
  );
  // `contains` reads the list (was 486 ms).
  assertBounded(
    '{% for a in (1..20) %}{% for b in (1..100) %}{% if big contains "zz" %}{% endif %}{% endfor %}{% endfor %}',
    { big },
    "contains",
  );
  // A path of 20,000 parts (was 562 ms, quadratic): linear, and counted.
  const path = "a" + ".a".repeat(20_000);
  const once = timed(() => renderTemplate(`{{ ${path} }}`, { a: 1 }, FROZEN));
  assert.ok(once.ms < BOUND_MS, `one long path took ${once.ms} ms`);
  assert.equal(once.value.outcome, "missing_data");
  assertBounded(`{% for i in (1..20) %}{{ ${path} }}{% endfor %}`, { a: 1 }, "long path in a loop");
  // A flat key with dots still wins over the nested path.
  assert.equal(
    renderTemplate("{{ order.id }}", { "order.id": "1001", order: { id: "x" } }).output,
    "1001",
  );
});

test("ordinary templates stay far inside the step budget", () => {
  const items = Array.from({ length: 100 }, (_, i) => ({
    title: `Item ${i}`,
    price: 10 + i,
    tags: ["a", "b"],
  }));
  const r = renderTemplate(
    [
      "{% for item in items %}{{ item.title | upcase }} {{ item.price | money }}",
      '{% if item.tags contains "a" %}A{% endif %}{% endfor %}',
      '{{ items | map: "title" | join: ", " }} {{ items | sum: "price" }}',
      '{{ items | sort: "price" | first | json }} {{ items | where: "price", 12 | size }}',
    ].join(""),
    { items },
    { limits: { maxSteps: 20_000 } },
  );
  assert.equal(r.outcome, "rendered", r.error?.message);
});

// ---- same output as before --------------------------------------------------

test("toNumber: the linear pattern accepts exactly what the old one did", () => {
  const OLD = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
  const oldToNumber = (v: string): number | null => {
    const s = v.trim();
    if (s === "" || !OLD.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };
  const table: [string, number | null][] = [
    ["0", 0],
    ["3", 3],
    ["19.90", 19.9],
    ["-2", -2],
    ["+2", 2],
    ["-2.5", -2.5],
    [".5", 0.5],
    ["5.", 5],
    ["-.5", -0.5],
    [" 3 ", 3],
    ["\t19.90\n", 19.9],
    ["1e3", 1000],
    ["1E3", 1000],
    ["2.5e-3", 0.0025],
    ["-2.5E+3", -2500],
    ["1e400", null],
    ["", null],
    ["   ", null],
    [".", null],
    ["-", null],
    ["e3", null],
    ["1e", null],
    ["1.2.3", null],
    ["1,000", null],
    ["0x10", null],
    ["Infinity", null],
    ["NaN", null],
    ["1 2", null],
    ["12abc", null],
    ["$5", null],
  ];
  for (const [text, want] of table) {
    assert.equal(oldToNumber(text), want, `old ${JSON.stringify(text)}`);
    assert.equal(toNumber(text), want, `new ${JSON.stringify(text)}`);
  }
  // And on random strings over the characters that matter.
  const alphabet = ["0", "1", "9", ".", "-", "+", "e", "E", " ", "x"];
  let seed = 11;
  const rand = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  for (let i = 0; i < 20_000; i++) {
    let s = "";
    for (let j = rand(9); j > 0; j--) s += alphabet[rand(alphabet.length)];
    assert.equal(toNumber(s), oldToNumber(s), JSON.stringify(s));
  }
  assert.equal(toNumber(new SafeString(" 7 ")), 7);
});

test("uniq: the sets keep what the old pairwise scan kept", () => {
  const apply = FILTERS.get("uniq")!.apply;
  const ctx = {
    locale: "en-US",
    currency: "USD",
    timeZone: "UTC",
    now: new Date(0),
    output: "text" as const,
    fail: (m: string): never => {
      throw new Error(m);
    },
    warn: () => {},
    fit: () => {},
    work: () => {},
  };
  // The old filter, word for word.
  const equalsOld = (a: unknown, b: unknown): boolean => {
    if (a instanceof SafeString) a = a.value;
    if (b instanceof SafeString) b = b.value;
    if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
    if (typeof a === "number" || typeof b === "number") {
      const x = toNumber(a);
      const y = toNumber(b);
      if (x !== null && y !== null) return x === y;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((v, i) => equalsOld(v, b[i]));
    }
    return a === b;
  };
  const oldUniq = (list: unknown[]) => {
    const out: unknown[] = [];
    for (const item of list) if (!out.some((o) => equalsOld(o, item))) out.push(item);
    return out;
  };
  const shared = { id: 1 };
  const values: unknown[] = [
    1,
    2,
    0,
    -0,
    "1",
    "1.0",
    " 1 ",
    "2",
    "-0",
    "0",
    "a",
    "A",
    "",
    " ",
    null,
    undefined,
    true,
    false,
    "true",
    Infinity,
    -Infinity,
    NaN,
    Number.POSITIVE_INFINITY,
    [1],
    ["1"],
    [1, 2],
    [],
    [[1]],
    [["1"]],
    {},
    shared,
    shared,
    new SafeString("1"),
    new SafeString("a"),
  ];
  let seed = 5;
  const rand = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  for (let i = 0; i < 5_000; i++) {
    const list = Array.from({ length: rand(12) }, () => values[rand(values.length)]);
    assert.deepEqual(apply(list, [], {}, ctx), oldUniq(list), String(list));
  }
  // Equality across types isn't transitive: "1.0" stays after 1 dropped "1".
  assert.deepEqual(apply(["1", 1, "1.0"], [], {}, ctx), ["1", "1.0"]);
});

test("sort: keys read once give the order the old comparator gave", () => {
  const old = (items: unknown[], field: string | undefined, natural: boolean) => {
    const prop = (item: unknown, key: string) => {
      let cur: unknown = item;
      for (const part of key.split(".")) {
        if (typeof cur !== "object" || cur === null || Array.isArray(cur)) return undefined;
        cur = Object.prototype.hasOwnProperty.call(cur, part)
          ? (cur as Record<string, unknown>)[part]
          : undefined;
      }
      return cur;
    };
    const text = (v: unknown) =>
      v === null || v === undefined ? "" : Array.isArray(v) ? v.join(", ") : String(v);
    const key = (item: unknown) => (field === undefined ? item : prop(item, field));
    return [...items].sort((a, b) => {
      const x = key(a);
      const y = key(b);
      const xe = x === null || x === undefined;
      const ye = y === null || y === undefined;
      if (xe || ye) return xe === ye ? 0 : xe ? 1 : -1;
      const nx = toNumber(x);
      const ny = toNumber(y);
      if (nx !== null && ny !== null) return nx - ny;
      const sx = natural ? text(x).toLowerCase() : text(x);
      const sy = natural ? text(y).toLowerCase() : text(y);
      return sx < sy ? -1 : sx > sy ? 1 : 0;
    });
  };
  const keys: unknown[] = [3, "3", "10", 10, "b", "B", "a", null, undefined, "2.5", -1, "", "Z", 0];
  let seed = 3;
  const rand = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  for (let i = 0; i < 2_000; i++) {
    const n = rand(15);
    const items = Array.from({ length: n }, (_, j) => ({
      id: j,
      k: { v: keys[rand(keys.length)] },
    }));
    const plain = items.map((it) => it.k.v);
    for (const natural of [false, true]) {
      const name = natural ? "sort_natural" : "sort";
      const byField = renderTemplate(`{{ items | ${name}: "k.v" | map: "id" | json }}`, { items });
      assert.equal(
        byField.output,
        JSON.stringify(old(items, "k.v", natural).map((it) => (it as { id: number }).id)),
      );
      const bare = renderTemplate(`{{ list | ${name} | json }}`, { list: plain });
      assert.equal(bare.output, JSON.stringify(old(plain, undefined, natural)));
    }
  }
});

// ---- finding 2: decodeTagEntities ------------------------------------------

test("decodeTagEntities: the old regex's output on every template that lexes, without raw or quotes", () => {
  const ENTITIES: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#34;": '"',
    "&#39;": "'",
    "&#x27;": "'",
    "&apos;": "'",
  };
  const old = (markup: string) =>
    !markup.includes("&") || !(markup.includes("{{") || markup.includes("{%"))
      ? markup
      : markup.replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, (tag) =>
          tag.replace(/&(?:amp|lt|gt|quot|#34|#39|#x27|apos);/g, (e) => ENTITIES[e] ?? e),
        );
  const cases = [
    "<p>{% if total &gt; 5 %}big{% endif %} &amp; {{ name | default: &#39;x&#39; }}</p>",
    "{{ a &lt; b }} &lt; {% x &quot;y&quot; %}",
    "{{ unclosed &amp; ",
    "{% unclosed &amp; {{ closed &amp; }}",
    "{{{ a &amp; }}}",
    "{%}&amp;%}",
    "{{}}&amp;{{&amp;}}",
    "&amp;{{",
    "{{ a }}{% b %}{{ c &apos; }}",
  ];
  const alphabet = ["{", "}", "%", "{{", "}}", "{%", "%}", "&amp;", "&lt;", "&#39;", "&", "a", " "];
  let seed = 9;
  const rand = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  for (let i = 0; i < 5_000; i++) {
    let s = "";
    for (let j = rand(16); j > 0; j--) s += alphabet[rand(alphabet.length)];
    cases.push(s);
  }
  // Where the template lexes. One that doesn't (an opener never closed)
  // fails to compile whatever was decoded; the scan stops at that opener.
  const lexes = (s: string) => {
    try {
      tokenize(s);
      return true;
    } catch {
      return false;
    }
  };
  let compared = 0;
  for (const s of cases) {
    if (!lexes(s)) continue;
    compared++;
    assert.equal(decodeTagEntities(s), old(s), JSON.stringify(s));
  }
  assert.ok(compared > 1_000, `only ${compared} cases lexed`);
});

test("decodeTagEntities: decodes the tags the lexer reads, never a raw or comment body", () => {
  // Verifier on #1955: the old scan decoded inside {% raw %} (where the v1
  // upgrade keeps printed text as written) and stopped a tag at a quoted
  // "%}".
  assert.equal(
    decodeTagEntities("{% raw %}{{ x &lt;b&gt; }}{% endraw %}{{ a &amp; b }}"),
    "{% raw %}{{ x &lt;b&gt; }}{% endraw %}{{ a & b }}",
  );
  assert.equal(
    decodeTagEntities("{%- raw -%}{{ q &amp; }}{%- endraw -%}{{ z &amp; }}"),
    "{%- raw -%}{{ q &amp; }}{%- endraw -%}{{ z & }}",
  );
  assert.equal(
    decodeTagEntities("{% comment %}{{ a &gt; b }}{% endcomment %}{% if a &gt; 1 %}x{% endif %}"),
    "{% comment %}{{ a &gt; b }}{% endcomment %}{% if a > 1 %}x{% endif %}",
  );
  assert.equal(
    decodeTagEntities('{% if s == "%}" and total &gt; 5 %}y{% endif %}'),
    '{% if s == "%}" and total > 5 %}y{% endif %}',
  );
  // An unclosed raw body is left as written.
  assert.equal(decodeTagEntities("{% raw %}{{ a &amp; }}"), "{% raw %}{{ a &amp; }}");
  // Each character is scanned once, whatever the input.
  for (const s of [
    "&" + "{{".repeat(40_000),
    "&" + "{%".repeat(40_000),
    '&{{ "' + '{{ "'.repeat(20_000),
    "&" + "{% raw %}".repeat(20_000),
  ]) {
    const t = cpuNow();
    decodeTagEntities(s);
    assert.ok(cpuNow() - t < 250, "decodeTagEntities took too long");
  }
});

test('decodeTagEntities is linear: 80 KB of "&" and "{{" in under 50 ms (was 843 ms)', () => {
  const inputs = [
    "&" + "{{".repeat(40_000),
    "&" + "{%".repeat(40_000),
    "&" + "{{ a &amp; }".repeat(7_000),
  ];
  for (const s of inputs) {
    decodeTagEntities(s.slice(0, 100)); // warm
    const { ms } = timed(() => decodeTagEntities(s), 50);
    assert.ok(ms < 50, `${s.slice(0, 6)}… took ${ms.toFixed(1)} ms`);
  }
});

// ---- finding 5: replace_first --------------------------------------------------

test("replace and replace_first put the replacement in literally", () => {
  const cases: [string, string][] = [
    ['{{ "Price: USD 5" | replace_first: "USD ", "$$" }}', "Price: $$5"],
    ['{{ "a-b-a" | replace_first: "a", "$&$&" }}', "$&$&-b-a"],
    ['{{ "x-y" | replace_first: "-", "$`$\'" }}', "x$`$'y"],
    ['{{ "a-b-a" | replace: "a", "$&" }}', "$&-b-$&"],
    ['{{ "Price: USD 5" | replace: "USD ", "$$" }}', "Price: $$5"],
    ['{{ "a-b" | remove_first: "-" }}', "ab"],
  ];
  for (const [src, want] of cases) assert.equal(renderTemplate(src, {}).output, want, src);
});
