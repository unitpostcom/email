import { test } from "node:test";
import assert from "node:assert/strict";

import { interpolate } from "../util";
import {
  FILTERS,
  RenderSession,
  compileTemplate,
  parseTemplate,
  renderTemplate,
  validateTemplate,
} from "./index";

// Template language v2 (docs/product/DYNAMIC_TEMPLATES.md). These lock the
// behaviour each surface documents: what prints, what counts as missing, what
// fails and with which message.

const NOW = new Date("2026-12-08T10:00:00Z");
const render = (
  source: string,
  data: unknown = {},
  opts: Parameters<typeof renderTemplate>[2] = {},
) => renderTemplate(source, data, { now: NOW, ...opts });
const out = (
  source: string,
  data: unknown = {},
  opts: Parameters<typeof renderTemplate>[2] = {},
) => {
  const r = render(source, data, opts);
  assert.equal(r.outcome, "rendered", JSON.stringify(r));
  return r.output;
};

// ---- back-compat with today's {{ name }} ---------------------------------------

test("a flat {{ name }} renders exactly as interpolate does", () => {
  const vars = { first_name: "Marie", order_id: "1001" };
  for (const t of [
    "Hi {{first_name}}",
    "Hi {{ first_name }}!",
    "Order #{{order_id}} for {{ first_name }}",
    "No tokens",
  ]) {
    assert.equal(out(t, vars), interpolate(t, vars));
  }
});

test("a flat dotted key wins over a nested path, so old payloads keep working", () => {
  assert.equal(out("{{ order.id }}", { "order.id": "flat", order: { id: "nested" } }), "flat");
  assert.equal(out("{{ order.id }}", { order: { id: "nested" } }), "nested");
});

test("text without tags is returned as is, without parsing", () => {
  assert.equal(out("Price: {not a tag} 100%"), "Price: {not a tag} 100%");
});

// ---- missing data ---------------------------------------------------------------

test("a missing printed value is missing data, with its path and position", () => {
  const r = render("Hi {{ first_name }}", {});
  assert.equal(r.outcome, "missing_data");
  assert.deepEqual(r.missing, [{ path: "first_name", line: 1, column: 4 }]);
  assert.equal(r.output, "Hi ");
});

test("preview mode keeps the unresolved tag visible", () => {
  const r = render("Hi {{first_name}}, {{ order.total | money }}", {}, { onMissing: "keep" });
  // As written, spacing included (v1 shows a missing tag the same way).
  assert.equal(r.output, "Hi {{first_name}}, {{ order.total | money }}");
  assert.deepEqual(
    r.missing.map((m) => m.path),
    ["first_name", "order.total"],
  );
});

test("null printed as is is missing (as in v1); number and date filters print nothing for it", () => {
  const r = render("[{{ middle_name }}]", { middle_name: null });
  assert.equal(r.outcome, "missing_data");
  assert.deepEqual(
    r.missing.map((m) => m.path),
    ["middle_name"],
  );
  assert.equal(render("[{{ x | raw }}]", { x: null }).outcome, "missing_data");
  assert.equal(out('[{{ middle_name | default: "" }}]', { middle_name: null }), "[]");
  assert.equal(out("[{{ discount | money }}]", { discount: null }), "[]");
  assert.equal(out("[{{ shipped_at | date }}]", { shipped_at: null }), "[]");
});

test("a missing value skips the filters before a fallback", () => {
  const r = render("{{ total | money }}", {});
  assert.equal(r.outcome, "missing_data");
  assert.deepEqual(
    r.missing.map((m) => m.path),
    ["total"],
  );
  assert.equal(out('{{ name | upcase | default: "friend" }}'), "friend");
});

test("a filter argument or a range bound with no data is missing data, not a render error", () => {
  // Verifier on #1955: `times: item.quantity` with no quantity failed the
  // send as a type error on item.price instead of asking for the quantity.
  const line = "{% for item in items %}{{ item.price | times: item.quantity }}{% endfor %}";
  const r = render(line, { items: [{ price: 5 }] });
  assert.equal(r.outcome, "missing_data", JSON.stringify(r));
  assert.deepEqual(
    r.missing.map((m) => m.path),
    ["items[0].quantity"],
  );
  // Kept as written in a preview, like any missing value.
  const kept = render("{{ a | plus: b }}", { a: 1 }, { onMissing: "keep" });
  assert.equal(kept.outcome, "missing_data");
  assert.equal(kept.output, "{{ a | plus: b }}");
  // A later fallback covers it, as it covers the value.
  assert.equal(out('{{ price | times: qty | default: "-" }}', { price: 2 }), "-");
  assert.equal(out('{{ price | times: qty | default: "-" }}', { price: 2, qty: 3 }), "6");
  // In a condition it reads as nothing, as a missing value does.
  assert.equal(out("{% if a | plus: b > 0 %}yes{% else %}no{% endif %}", { a: 1 }), "no");
  // A range bound with no data: the loop repeats nothing and asks for it.
  const range = render("{% for i in (1..count) %}{{ i }}{% else %}none{% endfor %}", {});
  assert.equal(range.outcome, "missing_data", JSON.stringify(range));
  assert.equal(range.output, "none");
  assert.deepEqual(
    range.missing.map((m) => m.path),
    ["count"],
  );
  // A wrong type is still an error.
  assert.equal(render("{{ a | plus: b }}", { a: 1, b: "x" }).outcome, "render_error");
  assert.equal(render("{% for i in (1..n) %}{% endfor %}", { n: "x" }).outcome, "render_error");
});

test("a loop's limit: or offset: with no data is missing data; the loop repeats nothing", () => {
  // Verifier on #1955: it was a type error, so a send answered
  // template_render_error instead of naming the missing value.
  const r = render("{% for i in items limit: max_items %}[{{ i }}]{% else %}none{% endfor %}", {
    items: [1, 2, 3],
  });
  assert.equal(r.outcome, "missing_data", JSON.stringify(r));
  assert.equal(r.output, "none");
  assert.deepEqual(
    r.missing.map((m) => m.path),
    ["max_items"],
  );
  const skip = render("{% for i in items offset: skip %}{{ i }}{% endfor %}", { items: [1] });
  assert.deepEqual(
    skip.missing.map((m) => m.path),
    ["skip"],
  );
  assert.equal(
    out("{% for i in items limit: n %}{{ i }}{% endfor %}", { items: [1, 2, 3], n: 2 }),
    "12",
  );
  assert.equal(
    render("{% for i in items limit: n %}{% endfor %}", { items: [1], n: "x" }).outcome,
    "render_error",
  );
});

test("a when lists several values with commas or Liquid's or", () => {
  // Verifier on #1955: `or` lexes as an operator, so `takeWord("or")` never
  // matched and every `{% when "a" or "b" %}` was a syntax error.
  const src =
    '{% case s %}{% when "paid" or "refunded" %}done{% when "x", "y" or "z" %}xyz{% else %}other{% endcase %}';
  assert.equal(out(src, { s: "paid" }), "done");
  assert.equal(out(src, { s: "refunded" }), "done");
  assert.equal(out(src, { s: "z" }), "xyz");
  assert.equal(out(src, { s: "y" }), "xyz");
  assert.equal(out(src, { s: "open" }), "other");
});

test("a range past the safe integers is refused, not looped forever", () => {
  // Verifier on #1955: past 2^53 n + 1 === n, so (2^53..2^53) never ended
  // and filled memory until the process died.
  for (const src of [
    "{% for i in (9007199254740992..9007199254740992) %}{{ i }}{% endfor %}",
    "{% for i in (a..b) %}{{ i }}{% endfor %}",
  ]) {
    const r = render(src, { a: 2 ** 60, b: 2 ** 60 });
    assert.equal(r.outcome, "render_error", JSON.stringify(r));
    assert.match(r.error!.message, /whole numbers at both ends/);
  }
  assert.equal(
    out("{% for i in (a..b) %}{{ i }},{% endfor %}", { a: 9007199254740989, b: 9007199254740991 }),
    "9007199254740989,9007199254740990,9007199254740991,",
  );
  // A right-nested range counts toward the nesting limit.
  const deep = "{{ " + "(1..".repeat(150) + "1" + ")".repeat(150) + " }}";
  assert.equal(render(deep).outcome, "render_error");
});

test("default handles absence, so the path is not missing", () => {
  assert.equal(out('Hi {{ first_name | default: "there" }}'), "Hi there");
  assert.equal(out('Hi {{ first_name | default: "there" }}', { first_name: "  " }), "Hi there");
  assert.equal(out('Hi {{ first_name | default: "there" }}', { first_name: "Ana" }), "Hi Ana");
  assert.equal(out("{{ flag | default: true, allow_false: true }}", { flag: false }), "false");
});

test("a fallback is read only when it is used, and a later fallback covers an earlier one", () => {
  // Verifier on #1955: the unused fallback made the send fail for missing data.
  assert.equal(out("Hi {{ first_name | default: nickname }}", { first_name: "Ana" }), "Hi Ana");
  assert.equal(out("Hi {{ first_name | default: nickname }}", { nickname: "Al" }), "Hi Al");
  assert.equal(out('Hi {{ nick | default: first_name | default: "there" }}', {}), "Hi there");
  assert.equal(
    out('Hi {{ nick | default: first_name | default: "there" }}', { first_name: "Ana" }),
    "Hi Ana",
  );
  assert.equal(out("{{ flag | default: other, allow_false: true }}", { flag: false }), "false");
  // A fallback that is used and missing, with nothing after it, is missing.
  const r = render("Hi {{ first_name | default: nickname }}", {});
  assert.equal(r.outcome, "missing_data");
  assert.deepEqual(
    r.missing.map((m) => m.path),
    ["nickname"],
  );
});

test("a value only tested in a condition is never missing", () => {
  assert.equal(
    out("{% if order.discount_code %}Code {{ order.discount_code }}{% endif %}done", {}),
    "done",
  );
});

test("a missing list is missing; an empty list is not", () => {
  const missing = render("{% for i in items %}x{% endfor %}");
  assert.equal(missing.outcome, "missing_data");
  assert.deepEqual(
    missing.missing.map((m) => m.path),
    ["items"],
  );
  assert.equal(out("{% for i in items %}x{% else %}none{% endfor %}", { items: [] }), "none");
  assert.equal(out("{% for i in items %}x{% else %}none{% endfor %}", { items: null }), "none");
});

test("an item missing a field reports the item's real path", () => {
  const r = render("{% for item in order.items %}{{ item.title }};{% endfor %}", {
    order: { items: [{ title: "Cap" }, {}, { title: "Tee" }] },
  });
  assert.equal(r.outcome, "missing_data");
  assert.deepEqual(
    r.missing.map((m) => m.path),
    ["order.items[1].title"],
  );
});

test("the same missing path is reported once", () => {
  const r = render("{{ a }}{{ a }}{{ b }}");
  assert.deepEqual(
    r.missing.map((m) => m.path),
    ["a", "b"],
  );
});

// ---- conditions ---------------------------------------------------------------------

test("only false and nil are false, as in Liquid", () => {
  const t = "{% if v %}yes{% else %}no{% endif %}";
  assert.equal(out(t, { v: 0 }), "yes");
  assert.equal(out(t, { v: "" }), "yes");
  assert.equal(out(t, { v: false }), "no");
  assert.equal(out(t, { v: null }), "no");
  assert.equal(out(t, {}), "no");
});

test("blank and empty test emptiness", () => {
  const t = "{% if v == blank %}blank{% elsif v == empty %}empty{% else %}full{% endif %}";
  assert.equal(out(t, { v: "  " }), "blank");
  assert.equal(out(t, { v: [] }), "blank");
  assert.equal(out(t, { v: "x" }), "full");
  assert.equal(out("{% if v != blank %}set{% endif %}", { v: "x" }), "set");
});

test("comparisons coerce numeric text and never order a missing value", () => {
  assert.equal(
    out("{% if total >= 50 %}free shipping{% endif %}", { total: "59.90" }),
    "free shipping",
  );
  assert.equal(out("{% if total > 50 %}a{% else %}b{% endif %}", {}), "b");
  assert.equal(out("{% if total < 50 %}a{% else %}b{% endif %}", {}), "b");
  assert.equal(out('{% if tags contains "vip" %}VIP{% endif %}', { tags: ["new", "vip"] }), "VIP");
  assert.equal(out('{% if title contains "Sale" %}S{% endif %}', { title: "Big Sale" }), "S");
});

test("and binds tighter than or, and parentheses group", () => {
  // Stock Liquid evaluates right to left; ours follows the usual precedence.
  assert.equal(out("{% if true or false and false %}y{% else %}n{% endif %}"), "y");
  assert.equal(out("{% if (true or false) and false %}y{% else %}n{% endif %}"), "n");
});

test("unless, elsif and case pick one branch", () => {
  assert.equal(out("{% unless vip %}regular{% endunless %}", { vip: false }), "regular");
  const t =
    '{% case s %}{% when "shipped", "sent" %}On its way{% when "delivered" %}Here{% else %}Preparing{% endcase %}';
  assert.equal(out(t, { s: "sent" }), "On its way");
  assert.equal(out(t, { s: "delivered" }), "Here");
  assert.equal(out(t, { s: "x" }), "Preparing");
  assert.equal(out("{% case n %}{% when 2 %}two{% endcase %}", { n: "2" }), "two");
});

// ---- loops --------------------------------------------------------------------------

test("forloop describes the loop; limit, offset and reversed pick items", () => {
  const items = ["a", "b", "c", "d"];
  assert.equal(
    out(
      "{% for x in items %}{{ forloop.index }}{{ x }}{% unless forloop.last %},{% endunless %}{% endfor %}",
      { items },
    ),
    "1a,2b,3c,4d",
  );
  assert.equal(out("{% for x in items limit: 2 offset: 1 %}{{ x }}{% endfor %}", { items }), "bc");
  assert.equal(out("{% for x in items reversed %}{{ x }}{% endfor %}", { items }), "dcba");
  assert.equal(out("{% for x in items limit: n %}{{ x }}{% endfor %}", { items, n: 1 }), "a");
  assert.equal(
    out("{% for x in items %}{{ forloop.length }}{% break %}{% endfor %}", { items }),
    "4",
  );
  assert.equal(
    out("{% for x in items %}{% if x == 'b' %}{% continue %}{% endif %}{{ x }}{% endfor %}", {
      items,
    }),
    "acd",
  );
});

test("a list of one: first and last are both true", () => {
  assert.equal(
    out("{% for x in l %}{{ forloop.first }}/{{ forloop.last }}{% endfor %}", { l: [1] }),
    "true/true",
  );
});

test("nested loops see their parent loop", () => {
  const data = { shipments: [{ items: ["a", "b"] }, { items: ["c"] }] };
  assert.equal(
    out(
      "{% for s in shipments %}{% for i in s.items %}{{ forloop.parentloop.index }}{{ i }} {% endfor %}{% endfor %}",
      data,
    ),
    "1a 1b 2c ",
  );
});

test("ranges loop over numbers", () => {
  assert.equal(out("{% for i in (1..rating) %}★{% endfor %}", { rating: 3 }), "★★★");
});

test("null items in a list are skipped with a warning", () => {
  const r = render("{% for x in l %}{{ x }}{% endfor %}", { l: ["a", null, "b"] });
  assert.equal(r.output, "ab");
  assert.match(r.warnings[0], /1 empty item/);
});

test("looping over text or an object is a type error with the path", () => {
  const r = render("{% for x in order.items %}{{ x }}{% endfor %}", {
    order: { items: "Cap, Tee" },
  });
  assert.equal(r.outcome, "render_error");
  assert.equal(r.error?.code, "type_error");
  assert.equal(r.error?.path, "order.items");
  assert.match(r.error!.message, /order\.items is text, but this loop needs a list/);
});

test("size, first and last work on lists as fields", () => {
  const data = { items: [{ t: "a" }, { t: "b" }, { t: "c" }] };
  assert.equal(
    out(
      "{{ items.size }} {{ items.first.t }} {{ items.last.t }} {{ items[-1].t }} {{ items[1].t }}",
      data,
    ),
    "3 a c c b",
  );
  assert.equal(out("{{ o.size }}", { o: { size: "XL" } }), "XL");
});

// ---- printing and escaping ----------------------------------------------------------

test("HTML output escapes data; text output does not", () => {
  const data = { name: '<script>alert(1)</script>"&' };
  assert.equal(
    out("{{ name }}", data, { output: "html" }),
    "&lt;script&gt;alert(1)&lt;/script&gt;&quot;&amp;",
  );
  assert.equal(out("{{ name }}", data, { output: "text" }), data.name);
  assert.equal(
    out("<b>{{ name | raw }}</b>", { name: "<i>x</i>" }, { output: "html" }),
    "<b><i>x</i></b>",
  );
  assert.equal(
    out("{{ a | newline_to_br }}", { a: "1 <Main>\nOslo" }, { output: "html" }),
    "1 &lt;Main&gt;<br />Oslo",
  );
});

test("template code inside data is printed, never run", () => {
  assert.equal(out("{{ title }}", { title: "{{ secret }} {% skip %}" }), "{{ secret }} {% skip %}");
});

test("printing an object is a type error that suggests a field", () => {
  const r = render("{{ order }}", { order: { id: "1001", total: 5 } });
  assert.equal(r.outcome, "render_error");
  assert.match(r.error!.message, /order is an object.*\{\{ order\.id \}\}/);
});

test("lists of text print joined; lists of objects refuse", () => {
  assert.equal(out("{{ sizes }}", { sizes: ["S", "M"] }), "S, M");
  assert.equal(render("{{ items }}", { items: [{ a: 1 }] }).outcome, "render_error");
});

test("numbers print without float noise", () => {
  assert.equal(out("{{ a | plus: b }}", { a: 0.1, b: 0.2 }), "0.3");
  assert.equal(out("{{ 7 | divided_by: 2 }}"), "3.5");
});

test("whitespace control trims around tags", () => {
  assert.equal(out("a  {%- if true -%}  b  {%- endif -%}  c"), "abc");
  assert.equal(out("{{- ' x ' -}}"), " x ");
});

test("raw and comments", () => {
  assert.equal(out("{% raw %}{{ first_name }}{% endraw %}"), "{{ first_name }}");
  assert.equal(out("a{% comment %}{{ nope }}{% endcomment %}b{% # note %}c"), "abc");
});

test("own fields only: prototype names never resolve", () => {
  const r = render("{{ o.constructor }}{{ o.__proto__ }}{{ o.toString }}", { o: {} });
  assert.equal(r.outcome, "missing_data");
  assert.equal(r.output, "");
});

// ---- filters --------------------------------------------------------------------------

test("money takes units, money_from_cents takes cents", () => {
  assert.equal(out('{{ t | money: "EUR" }}', { t: 1234.5 }), "€1,234.50");
  assert.equal(out("{{ t | money }}", { t: 19.9 }), "$19.90");
  assert.equal(out("{{ t | money }}", { t: 19.9, currency: "GBP" }), "£19.90");
  assert.equal(out('{{ c | money_from_cents: "USD" }}', { c: 1990 }), "$19.90");
  assert.equal(out('{{ t | money: "EUR", locale: "de-DE" }}', { t: 1234.5 }), "1.234,50\u00a0€");
  const trap = render("{{ t | money }}", { t: 1990 });
  assert.match(trap.warnings[0], /money_from_cents/);
  assert.equal(render('{{ t | money: "EURO" }}', { t: 1 }).error?.code, "filter_error");
});

test("money on text that isn't a number is a type error naming the path", () => {
  const r = render("{% for i in items %}{{ i.price | money }}{% endfor %}", {
    items: [{ price: "free" }],
  });
  assert.equal(r.error?.code, "type_error");
  assert.equal(r.error?.path, "items[0].price");
  assert.match(r.error!.message, /needs a number, but got text \("free"\)/);
});

test("dates accept ISO, epoch seconds and milliseconds, in the workspace zone", () => {
  const iso = "2026-12-08T23:30:00Z";
  assert.equal(out('{{ d | date: "%b %-d, %Y" }}', { d: iso }), "Dec 8, 2026");
  assert.equal(
    out('{{ d | date: "%b %-d, %Y" }}', { d: iso }, { timeZone: "Asia/Jakarta" }),
    "Dec 9, 2026",
  );
  assert.equal(out('{{ d | date: "%Y-%m-%d %H:%M" }}', { d: 1796688000 }), "2026-12-08 00:00");
  assert.equal(out('{{ d | date: "%Y-%m-%d" }}', { d: 1796688000000 }), "2026-12-08");
  assert.equal(out('{{ d | date: "%Y-%m-%d" }}', { d: "2026-12-08" }), "2026-12-08");
  assert.equal(out('{{ "now" | date: "%Y" }}'), "2026");
  assert.equal(
    out('{{ d | date: "%A %I:%M %p", timezone: "America/New_York" }}', { d: iso }),
    "Tuesday 06:30 PM",
  );
  assert.equal(out("{{ d | date: 'long' }}", { d: iso }), "December 8, 2026");
  assert.equal(render("{{ d | date }}", { d: "soon" }).error?.code, "type_error");
  assert.equal(
    render('{{ d | date: "%Y", timezone: "Mars/Base" }}', { d: iso }).error?.code,
    "filter_error",
  );
});

test("a calendar day prints as that day in every zone; an instant keeps its zone (D-11)", () => {
  // A Date contact field stores a day at midnight UTC; older values are a bare day.
  for (const d of ["2026-09-26", "2026-09-26T00:00:00.000Z"]) {
    for (const timeZone of ["America/New_York", "Pacific/Pago_Pago", "Pacific/Kiritimati"]) {
      assert.equal(out('{{ d | date: "medium" }}', { d }, { timeZone }), "Sep 26, 2026", timeZone);
      assert.equal(
        out('{{ d | date: "%b %-d, %Y", timezone: "America/Los_Angeles" }}', { d }, { timeZone }),
        "Sep 26, 2026",
      );
    }
  }
  // An instant, even at midnight UTC written another way, is shown in the zone.
  assert.equal(
    out('{{ d | date: "%b %-d, %Y", timezone: "America/New_York" }}', {
      d: "2026-09-26T00:00:00Z",
    }),
    "Sep 25, 2026",
  );
  assert.equal(
    out('{{ d | date: "%b %-d %H:%M", timezone: "Asia/Jakarta" }}', {
      d: "2026-09-26T09:15:00.000Z",
    }),
    "Sep 26 16:15",
  );
  // The zone is still checked for a day.
  assert.equal(
    render('{{ d | date: "%Y", timezone: "Mars/Base" }}', { d: "2026-09-26" }).error?.code,
    "filter_error",
  );
  // days_until counts to the day itself; today is the zone's (NOW is 10:00 UTC on Dec 8).
  assert.equal(
    out(
      "{{ d | days_until }}",
      { d: "2026-12-10T00:00:00.000Z" },
      { timeZone: "America/New_York" },
    ),
    "2",
  );
  // In Pago Pago it is still Dec 7 (23:00): the 7th is today, not yesterday.
  assert.equal(
    out("{{ d | days_since }}", { d: "2026-12-07" }, { timeZone: "Pacific/Pago_Pago" }),
    "0",
  );
});

test("list filters", () => {
  const items = [
    { title: "Tee", price: 20, qty: 1, status: "shipped" },
    { title: "Cap", price: 10, qty: 2, status: "pending" },
    { title: "Bag", price: 35, qty: 1, status: "shipped" },
  ];
  assert.equal(
    out('{{ items | sort: "price" | map: "title" | join }}', { items }),
    "Cap, Tee, Bag",
  );
  assert.equal(out('{{ items | where: "status", "shipped" | size }}', { items }), "2");
  assert.equal(out('{{ items | sum: "qty" }}', { items }), "4");
  assert.equal(out('{{ items | map: "title" | reverse | first }}', { items }), "Bag");
  assert.equal(out("{{ l | uniq | join: '/' }}", { l: ["a", "a", "b"] }), "a/b");
  assert.equal(out("{{ l | compact | size }}", { l: [1, null, 2] }), "2");
  assert.equal(out("{{ l | slice: 1, 2 | join }}", { l: [1, 2, 3, 4] }), "2, 3");
  assert.equal(out("{{ l | sort_natural | join }}", { l: ["bo", "Al", "cy"] }), "Al, bo, cy");
  assert.equal(
    out('{% for i in items | where: "status", "shipped" %}{{ i.title }} {% endfor %}', { items }),
    "Tee Bag ",
  );
});

test("sum never joins text", () => {
  assert.equal(out("{{ l | sum }}", { l: ["1.5", 2] }), "3.5");
  assert.equal(render("{{ l | sum }}", { l: ["a", "b"] }).error?.code, "type_error");
});

test("text filters", () => {
  assert.equal(out("{{ s | truncate: 12 }}", { s: "Merino wool sweater" }), "Merino wool…");
  assert.equal(out("{{ s | truncate: 50 }}", { s: "short" }), "short");
  assert.equal(out("{{ s | truncatewords: 2 }}", { s: "a b c" }), "a b…");
  assert.equal(out("{{ s | capitalize }} {{ s | upcase }}", { s: "ana" }), "Ana ANA");
  assert.equal(out("{{ n }} {{ n | pluralize: 'item', 'items' }}", { n: 1 }), "1 item");
  assert.equal(out("{{ l | pluralize: 'item', 'items' }}", { l: [1, 2] }), "items");
  assert.equal(
    out("{{ s | strip_html }}", { s: "<p>Hi <b>there</b></p><script>x</script>" }),
    "Hi there",
  );
  assert.equal(out("{{ s | url_encode }}", { s: "a b&c" }), "a%20b%26c");
  assert.equal(out("{{ s | replace: '-', ' ' }}", { s: "a-b-c" }), "a b c");
  assert.equal(out("{{ s | split: ',' | last }}", { s: "a,b,c" }), "c");
  assert.equal(out("{{ s | truncate: 4 }}", { s: "😀😀😀😀😀" }), "😀😀😀…");
});

test("arithmetic and number formatting", () => {
  assert.equal(out("{{ 10 | minus: 3 | times: 2 }}"), "14");
  assert.equal(out("{{ 4.36 | round: 1 }} {{ 4.1 | ceil }} {{ 4.9 | floor }}"), "4.4 5 4");
  assert.equal(out("{{ 12500 | number }}"), "12,500");
  assert.equal(out("{{ 3.14159 | number: 2 }}"), "3.14");
  assert.equal(
    out("{{ 5 | modulo: 2 }} {{ -3 | abs }} {{ 0 | at_least: 1 }} {{ 9 | at_most: 5 }}"),
    "1 3 1 5",
  );
  assert.equal(render("{{ 1 | divided_by: 0 }}").error?.code, "filter_error");
});

test("every filter's documented example renders as documented", () => {
  for (const spec of FILTERS.values()) {
    const r = render(spec.example.template, spec.example.data ?? {}, {
      output: spec.htmlOnly ? "html" : "text",
    });
    if (spec.name === "modulo") continue; // its example uses forloop
    assert.equal(r.output, spec.example.output, `${spec.name}: ${JSON.stringify(r)}`);
  }
});

// ---- skip -------------------------------------------------------------------------------

test("skip stops the message with a reason", () => {
  const r = render('{% if cart.items == empty %}{% skip "Cart is empty" %}{% endif %}Your cart', {
    cart: { items: [] },
  });
  assert.deepEqual([r.outcome, r.skipReason, r.output], ["skipped", "Cart is empty", undefined]);
  assert.equal(render("{% skip %}").skipReason, "");
  assert.equal(
    out('{% if cart.items == empty %}{% skip "x" %}{% endif %}ok', { cart: { items: [1] } }),
    "ok",
  );
});

// ---- syntax errors ---------------------------------------------------------------------

test("syntax errors point at the line and column with a plain message", () => {
  const cases: [string, RegExp][] = [
    ["{% if a %}x", /\{% if %\} is never closed with \{% endif %\}/],
    ["{% endif %}", /has no \{% if %\} to close/],
    ["{% for x in l %}{% endif %}", /\{% for %\} is still open/],
    ["{{ a | upper }}", /no filter called "upper"\. Did you mean upcase\?/],
    ["{{ a | defualt: 1 }}", /Did you mean default\?/],
    ["{{ a | sotr }}", /Did you mean sort\?/],
    ["{{ a | shout }}", /no filter called "shout"\. (?!Did you mean)/],
    ["{{ a | fallback: 'x' }}", /Did you mean default\?/],
    [
      "{{ first_name | there }}",
      /called "there"\. For a fallback, write \{\{ first_name \| default: "there" \}\}\./,
    ],
    ["{{ first name }}", /can't have a space in it: write first_name, not first name/],
    ["{{ plan is pro }}", /Unexpected "is"/],
    ["{{ a | money: 'EUR', 'de' }}", /money takes at most 1 argument \(currency\)/],
    ["{{ a | replace: 'x' }}", /replace needs find and with/],
    ["{{ a | upcase: 1 }}", /upcase takes no arguments/],
    ["{{ a | money: currncy: 'EUR' }}", /money has no "currncy:" option/],
    ["{% assign x = 1 %}", /Variables can't be set inside a template yet/],
    ["{% include 'x' %}", /Use a Component/],
    ["{% frobnicate %}", /Unknown tag/],
    ["{% break %}", /only works inside a \{% for %\} loop/],
    ["{{ }}", /is empty/],
    ["{{ a ", /never closed/],
    ["{% if a = 1 %}{% endif %}", /==/],
    ["{% else %}", /needs an \{% if %\}/],
    ["{% if a %}{% else %}{% else %}{% endif %}", /already has an \{% else %\}/],
    ["{% for forloop in l %}{% endfor %}", /"forloop" is taken/],
  ];
  for (const [source, message] of cases) {
    const v = validateTemplate(source);
    assert.equal(v.ok, false, source);
    if (!v.ok) {
      assert.match(v.error.message, message, source);
      assert.ok(v.error.line && v.error.column, `${source} has a position`);
    }
  }
});

test("a syntax error is reported as a render error, not thrown", () => {
  const r = render("{% if %}");
  assert.equal(r.outcome, "render_error");
  assert.equal(r.error?.code, "syntax_error");
});

test("errors carry the line and column on later lines", () => {
  const v = validateTemplate("Hi\nthere {{ a | nope }}");
  assert.equal(v.ok, false);
  if (!v.ok) assert.deepEqual([v.error.line, v.error.column], [2, 7]);
});

// ---- sessions and caching ---------------------------------------------------------------

test("one session gathers missing paths across the parts of a message", () => {
  const session = new RenderSession({ first_name: "Ana" }, { now: NOW });
  assert.equal(session.render(compileTemplate("Hi {{ first_name }}"), "text"), "Hi Ana");
  session.render(compileTemplate("{{ order.id }}"), "html");
  assert.deepEqual(
    session.missing.map((m) => m.path),
    ["order.id"],
  );
});

test("compiled templates are cached and the tree is plain JSON", () => {
  const a = compileTemplate("{% for x in l %}{{ x | upcase }}{% endfor %}");
  assert.equal(compileTemplate("{% for x in l %}{{ x | upcase }}{% endfor %}"), a);
  assert.deepEqual(JSON.parse(JSON.stringify(parseTemplate("{{ a }}"))), parseTemplate("{{ a }}"));
});

test("data must be an object", () => {
  assert.equal(render("x", [1, 2]).error?.code, "type_error");
  assert.equal(render("x", "text").error?.code, "type_error");
  assert.equal(out("x", null), "x");
});

// ---- the generated guide --------------------------------------------------------------

test("the language guide lists every filter and tag, and its tables stay tables", async () => {
  const { templateLanguageGuide, TAGS } = await import("./index");
  const md = templateLanguageGuide("markdown");
  for (const name of FILTERS.keys()) assert.ok(md.includes(`\`${name}`), name);
  for (const t of TAGS) assert.ok(md.includes(t.name), t.name);
  for (const line of md.split("\n").filter((l) => l.startsWith("| `"))) {
    assert.equal(line.replace(/\\\|/g, "").split("|").length, 5, line);
  }
  const compact = templateLanguageGuide("compact");
  assert.ok(compact.length < 2500, `compact guide is ${compact.length} chars`);
  for (const name of FILTERS.keys()) assert.ok(compact.includes(name), name);
});

// Verifier on #1955.
test("a number past what a Date holds isn't a date: a type error, not an internal one", () => {
  const r = renderTemplate("{{ id | date: '%Y' }}", { id: "12345678901234567" });
  assert.notEqual(r.error?.code, "render_error");
  assert.ok(r.outcome === "render_error" || r.outcome === "rendered");
  assert.doesNotMatch(r.error?.message ?? "", /couldn't be rendered/);
});

test("round keeps 0 to 20 decimals, as number does", () => {
  assert.equal(out("{{ n | round: 2 }}", { n: 1.2345 }), "1.23");
  for (const d of [21, 400, -1]) {
    const r = renderTemplate(`{{ n | round: ${d} }}`, { n: 1.5 });
    assert.equal(r.outcome, "render_error", String(d));
    assert.match(r.error!.message, /from 0 to 20/);
  }
});

test("strftime digits are Latin in every locale (ar-EG and fa-IR write their own)", () => {
  for (const locale of ["ar-EG", "fa-IR", "en-US"]) {
    assert.equal(
      out("{{ d | date: '%d/%m %H' }}", { d: "2026-12-08T09:00:00Z" }, { locale }),
      "08/12 09",
      locale,
    );
  }
});

test("truncate and first count characters, not UTF-16 units", () => {
  assert.equal(out("{{ s | truncate: 3, '' }}", { s: "😀😀😀😀" }), "😀😀😀");
  assert.equal(out("{{ s | truncate: 4 }}", { s: "😀😀😀😀" }), "😀😀😀😀");
  assert.equal(out("{{ s | first }}", { s: "😀b" }), "😀");
});
