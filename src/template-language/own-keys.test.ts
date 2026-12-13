import { test } from "node:test";
import assert from "node:assert/strict";

import { conditionRowsToExpression, expressionToConditionRows } from "./conditions";
import { TemplateError } from "./errors";
import { compileExpression, compileTemplate, inferDataSchema, renderTemplate } from "./index";

// Names from template text are looked up as own keys only (verifier on #1955):
// `{% __proto__ %}` read Object.prototype from the tag table, set `lastIndex`
// on it for the whole process, then threw a TypeError (a 500 on save).

const prototypeKeys = () => Object.keys(Object.prototype);

for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"]) {
  test(`{% ${name} %} is an unknown tag and touches no prototype`, () => {
    assert.throws(
      () => compileTemplate(`{% ${name} %}`),
      (err) => err instanceof TemplateError && err.message === `Unknown tag {% ${name} %}.`,
    );
    assert.deepEqual(prototypeKeys(), []);
  });
}

test("a filter named after an Object method is unknown, with no native code in the hint", () => {
  for (const name of ["constructor", "toString", "__proto__"]) {
    assert.throws(
      () => compileTemplate(`{{ x | ${name} }}`),
      (err) =>
        err instanceof TemplateError &&
        err.message.startsWith(`There's no filter called "${name}".`) &&
        !err.message.includes("native code"),
    );
  }
});

test("a date format named after an Object method prints as a format, not a preset", () => {
  const r = renderTemplate('{{ d | date: "constructor" }}', { d: "2026-12-09T10:00:00Z" });
  assert.equal(r.outcome, "rendered");
  assert.equal(r.output, "constructor");
});

test("a named argument `__proto__:` is an unknown option, not the object's prototype", () => {
  assert.throws(
    () => compileTemplate("{{ n | round: __proto__: 1 }}"),
    (err) =>
      err instanceof TemplateError && err.message.includes('round has no "__proto__:" option'),
  );
});

test("data keyed __proto__ counts toward the data limit", () => {
  const items = JSON.stringify(Array.from({ length: 40_000 }, (_, i) => `item${i}`));
  const data = JSON.parse(`{"__proto__": ${items}}`) as Record<string, unknown>;
  const r = renderTemplate("{{ __proto__ | size }}", data);
  assert.equal(r.outcome, "render_error");
  assert.equal(r.error?.code, "limit_exceeded");
});

test("a path named __proto__ is a property of the data schema and the example", () => {
  const s = inferDataSchema(compileTemplate("{{ __proto__.x }} {{ a.b }}"));
  const properties = s.jsonSchema.properties as Record<string, unknown>;
  assert.ok(Object.hasOwn(properties, "__proto__"));
  assert.ok(Object.hasOwn(s.example as object, "__proto__"));
  assert.deepEqual(Object.keys(properties), ["__proto__", "a"]);
});

test("condition rows only take paths they print back as the same path", () => {
  // The last item ([-1]) has no row form: the condition stays text.
  assert.equal(expressionToConditionRows('order.items[-1].title == "x"'), null);
  for (const source of [
    'order["and"] == 1',
    'order["not"] != blank',
    'order.items[0].title == "x"',
  ]) {
    const rows = expressionToConditionRows(source);
    assert.ok(rows, source);
    const back = conditionRowsToExpression(rows);
    assert.equal(back, source);
    assert.doesNotThrow(() => compileExpression(back));
  }
});
