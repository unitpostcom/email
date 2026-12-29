import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CONDITION_OPERATORS,
  TEMPLATE_CONDITION_OPERATORS,
  conditionOperatorLabel,
  conditionOperatorsFor,
  conditionRowsToExpression,
  expressionToConditionRows,
  fieldsComparedWithNil,
  compileTemplate,
  renderTemplate,
  type ConditionRowGroup,
  type ConditionValueKind,
} from "./index";
import { buildTemplateData } from "../template-send";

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

test("a Yes/No field: a No is known, and only a missing one isn't", () => {
  const kindOf = (field: string): ConditionValueKind | undefined =>
    field === "contact.vip" || field === "vip" ? "boolean" : undefined;
  const group = (field: string, operator: "is_set" | "is_not_set"): ConditionRowGroup => ({
    match: "all",
    conditions: [{ field, operator }],
  });
  for (const field of ["contact.vip", "vip"]) {
    const known = conditionRowsToExpression(group(field, "is_set"), kindOf);
    const notKnown = conditionRowsToExpression(group(field, "is_not_set"), kindOf);
    assert.equal(known, `${field} != nil`);
    assert.equal(notKnown, `${field} == nil`);
    for (const [vip, has] of [
      [true, true],
      [false, true],
      [undefined, false],
      [null, false],
    ] as const) {
      const data = buildTemplateData({
        doc: { variables: [] },
        contact: { vip } as Record<string, boolean>,
      });
      assert.equal(holds(known, data), has, `${known} for ${vip}`);
      assert.equal(holds(notKnown, data), !has, `${notKnown} for ${vip}`);
    }
    // A default value fills a contact that has none, a default of No included.
    const filled = buildTemplateData({
      doc: { variables: [] },
      contact: {},
      defaults: { vip: "false", "contact.vip": "false" },
    });
    assert.ok(holds(known, filled) && !holds(notKnown, filled), field);
    // Saved and reopened, it's still a row.
    assert.deepEqual(expressionToConditionRows(known, kindOf), group(field, "is_set"));
    assert.deepEqual(expressionToConditionRows(notKnown, kindOf), group(field, "is_not_set"));
  }
});

test("a Yes/No field next to others: each is written its own way, nested groups too", () => {
  const kindOf = (field: string): ConditionValueKind => (field === "vip" ? "boolean" : "text");
  const group: ConditionRowGroup = {
    match: "all",
    conditions: [
      { field: "plan", operator: "is_set" },
      {
        match: "any",
        conditions: [
          { field: "vip", operator: "is_not_set" },
          { field: "vip", operator: "eq", value: false },
          { field: "city", operator: "is_not_set" },
        ],
      },
    ],
  };
  const expr = conditionRowsToExpression(group, kindOf);
  assert.equal(expr, "plan != blank and (vip == nil or vip == false or city == blank)");
  assert.deepEqual(expressionToConditionRows(expr, kindOf), group);
});

test("only a Yes/No field is written with nil: every other kind keeps blank", () => {
  for (const kind of ["text", "number", "date", "list", "unknown", undefined] as const) {
    for (const [operator, written] of [
      ["is_set", "x != blank"],
      ["is_not_set", "x == blank"],
    ] as const) {
      const group: ConditionRowGroup = { match: "all", conditions: [{ field: "x", operator }] };
      assert.equal(
        conditionRowsToExpression(group, () => kind),
        written,
        String(kind),
      );
      assert.equal(conditionRowsToExpression(group), written);
      assert.deepEqual(
        expressionToConditionRows(written, () => kind),
        group,
      );
    }
    // Hand-written, and not what a row would write back: it stays text.
    assert.equal(
      expressionToConditionRows("x == nil", () => kind),
      null,
      String(kind),
    );
  }
});

test("a hand-written blank test on a Yes/No field stays text: it leaves out a No", () => {
  assert.equal(
    expressionToConditionRows("vip != blank", () => "boolean"),
    null,
  );
  assert.equal(
    expressionToConditionRows("vip == blank", () => "boolean"),
    null,
  );
  assert.ok(holds("vip == blank", { vip: false }), "blank itself still counts false as empty");
});

test("the fields a condition compares with nil, nested and negated", () => {
  assert.deepEqual(
    [
      ...fieldsComparedWithNil(
        "a.vip != nil and (b == nil or not c != nil) and d == blank and e == 1",
      ),
    ],
    ["a.vip", "b", "c"],
  );
  assert.equal(fieldsComparedWithNil("").size, 0);
  assert.equal(fieldsComparedWithNil("a ==").size, 0);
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
