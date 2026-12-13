import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CONDITION_OPERATORS,
  TEMPLATE_CONDITION_OPERATORS,
  conditionOperatorLabel,
  conditionOperatorsFor,
  conditionRowsToExpression,
  expressionToConditionRows,
  compileTemplate,
  renderTemplate,
  type ConditionRowGroup,
} from "./index";

// The condition rows the dashboard's builder edits, and the dictionary of
// operators the docs, MCP and Unit print, against the language itself.

function holds(condition: string, data: Record<string, unknown>): boolean {
  const r = renderTemplate(`{% if ${condition} %}yes{% else %}no{% endif %}`, data);
  assert.ok(r.output === "yes" || r.output === "no", `${condition}: ${JSON.stringify(r)}`);
  return r.output === "yes";
}

test("every operator in the dictionary is a template operator, described once", () => {
  assert.deepEqual(
    CONDITION_OPERATORS.map((o) => o.id),
    [...TEMPLATE_CONDITION_OPERATORS],
  );
  for (const o of CONDITION_OPERATORS) {
    assert.ok(o.label && o.summary && o.written.includes("{field}"), o.id);
    assert.equal(o.written.includes("{value}"), o.takesValue, o.id);
  }
});

test("operators by kind: a list has items or is empty, a date is before or after", () => {
  const list = conditionOperatorsFor("list");
  assert.ok(list.includes("is_set") && list.includes("is_not_set") && list.includes("contains"));
  assert.ok(!list.includes("gt"));
  assert.equal(conditionOperatorLabel("is_set", "list"), "has items");
  assert.equal(conditionOperatorLabel("is_not_set", "list"), "is empty");
  assert.match(conditionOperatorLabel("gt", "date"), /after/);
  assert.ok(
    conditionOperatorsFor(undefined).includes("eq"),
    "an unknown field gets the general set",
  );
});

test("rows → expression → rows round-trips every operator, and the expression holds as the rows say", () => {
  const data = {
    order: { total: 120, status: "paid", items: [{ title: "Mug" }], code: "SAVE10", note: "" },
  };
  const cases: [ConditionRowGroup["conditions"][number], boolean][] = [
    [{ field: "order.status", operator: "eq", value: "paid" }, true],
    [{ field: "order.status", operator: "neq", value: "paid" }, false],
    [{ field: "order.code", operator: "contains", value: "SAVE" }, true],
    [{ field: "order.code", operator: "not_contains", value: "SAVE" }, false],
    [{ field: "order.total", operator: "gt", value: 100 }, true],
    [{ field: "order.total", operator: "gte", value: 120 }, true],
    [{ field: "order.total", operator: "lt", value: 100 }, false],
    [{ field: "order.total", operator: "lte", value: 120 }, true],
    [{ field: "order.items", operator: "is_set" }, true],
    [{ field: "order.note", operator: "is_not_set" }, true],
    [{ field: "order.missing", operator: "is_not_set" }, true],
  ];
  for (const [row, expected] of cases) {
    const group: ConditionRowGroup = { match: "all", conditions: [row] };
    const expr = conditionRowsToExpression(group);
    assert.deepEqual(expressionToConditionRows(expr), group, expr);
    assert.equal(holds(expr, data), expected, expr);
  }
});

test("a value with $ patterns is written as typed and reads back the same", () => {
  for (const value of ["$&", "$$", "$`", "$'", "$5 off"]) {
    const group: ConditionRowGroup = {
      match: "all",
      conditions: [{ field: "order.code", operator: "eq", value }],
    };
    const expr = conditionRowsToExpression(group);
    assert.equal(expr, `order.code == "${value}"`);
    assert.deepEqual(expressionToConditionRows(expr), group, expr);
    assert.ok(holds(expr, { order: { code: value } }), expr);
  }
});

test("all / any with one nested group prints brackets and reads back as the same rows", () => {
  const group: ConditionRowGroup = {
    match: "all",
    conditions: [
      { field: "order.total", operator: "gt", value: 50 },
      {
        match: "any",
        conditions: [
          { field: "customer.tier", operator: "eq", value: "gold" },
          { field: "customer.tags", operator: "contains", value: "vip" },
        ],
      },
    ],
  };
  const expr = conditionRowsToExpression(group);
  assert.equal(
    expr,
    'order.total > 50 and (customer.tier == "gold" or customer.tags contains "vip")',
  );
  assert.deepEqual(expressionToConditionRows(expr), group);
  assert.ok(holds(expr, { order: { total: 60 }, customer: { tier: "x", tags: ["vip"] } }));
  assert.ok(!holds(expr, { order: { total: 60 }, customer: { tier: "x", tags: [] } }));
});

test("a value with a double quote prints in single quotes; one with both is refused", () => {
  const group: ConditionRowGroup = {
    match: "all",
    conditions: [{ field: "product.name", operator: "eq", value: 'The "Big" mug' }],
  };
  const expr = conditionRowsToExpression(group);
  assert.equal(expr, "product.name == 'The \"Big\" mug'");
  assert.deepEqual(expressionToConditionRows(expr), group);
  assert.throws(() =>
    conditionRowsToExpression({
      match: "all",
      conditions: [{ field: "a", operator: "eq", value: `it's "x"` }],
    }),
  );
});

test("an incomplete row is refused with a plain message; an empty group is no condition", () => {
  assert.throws(
    () =>
      conditionRowsToExpression({
        match: "all",
        conditions: [{ field: "order.total", operator: "gt" }],
      }),
    /needs a value/,
  );
  assert.throws(
    () =>
      conditionRowsToExpression({
        match: "all",
        conditions: [{ field: "1bad", operator: "is_set" }],
      }),
    /isn't a field name/,
  );
  assert.equal(conditionRowsToExpression({ match: "any", conditions: [] }), "");
});

test("what rows can't say stays text: filters, bare truth tests, two paths compared", () => {
  for (const source of [
    "order.items | where: 'in_stock', true",
    "customer.vip",
    "order.total > order.threshold",
    "not customer.vip",
    "order.total > 50 and",
    "",
  ]) {
    assert.equal(expressionToConditionRows(source), null, source);
  }
});

test("readable equivalents become rows: | size, == blank, != empty, not … contains", () => {
  assert.deepEqual(expressionToConditionRows("order.items | size > 2"), {
    match: "all",
    conditions: [{ field: "order.items.size", operator: "gt", value: 2 }],
  });
  assert.deepEqual(expressionToConditionRows("order.code == blank"), {
    match: "all",
    conditions: [{ field: "order.code", operator: "is_not_set" }],
  });
  // Only `blank` is "is set": `empty` and `nil` test something else, so they
  // stay text rather than turn into `blank` on a round trip (verifier on #1955).
  assert.equal(expressionToConditionRows("order.code != empty"), null);
  assert.equal(expressionToConditionRows("order.code == nil"), null);
  // A path rows can't name stays text, not "null.size".
  assert.equal(expressionToConditionRows("orders[idx] | size > 0"), null);
  assert.deepEqual(expressionToConditionRows('not customer.tags contains "vip"'), {
    match: "all",
    conditions: [{ field: "customer.tags", operator: "not_contains", value: "vip" }],
  });
  // a and b and c is one group, not nested ones.
  assert.equal(expressionToConditionRows("a == 1 and b == 2 and c == 3")!.conditions.length, 3);
});

test("not: negates, binds tighter than and / or, looser than a comparison", () => {
  assert.ok(holds("not customer.vip", { customer: { vip: false } }));
  assert.ok(!holds("not customer.vip", { customer: { vip: true } }));
  assert.ok(holds("not order.total > 100", { order: { total: 50 } }));
  // not a or b = (not a) or b
  assert.ok(holds("not a or b", { a: true, b: true }));
  assert.ok(!holds("not a or b", { a: true, b: false }));
  assert.ok(holds("not (a or b)", { a: false, b: false }));
  assert.ok(holds("not not a", { a: true }));
  assert.doesNotThrow(() => compileTemplate("{% if not x %}y{% endif %}"));
});
