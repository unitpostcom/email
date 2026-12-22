import assert from "node:assert/strict";
import { test } from "node:test";

import { SYSTEM_VARIABLE_NAMES, CONTACT_FIELDS } from "../schema";
import { BUILT_IN_VARIABLES, builtInVariable, variableKind } from "./registry";

test("built-in contact fields and system names agree with the schema", () => {
  for (const name of CONTACT_FIELDS) assert.equal(builtInVariable(name)?.kind, "contact", name);
  for (const name of SYSTEM_VARIABLE_NAMES)
    assert.equal(builtInVariable(name)?.kind, "system", name);
  assert.equal(new Set(BUILT_IN_VARIABLES.map((v) => v.name)).size, BUILT_IN_VARIABLES.length);
});

test("company details are marketing-only email values", () => {
  for (const name of ["company_name", "company_address"]) {
    const v = builtInVariable(name);
    assert.equal(v?.kind, "company");
    assert.equal(v?.marketingOnly, true);
    assert.deepEqual(v?.channels, ["email"]);
  }
});

test("chip kind: person for contact values, building for company, plain for the rest", () => {
  assert.equal(variableKind("first_name"), "contact");
  assert.equal(variableKind(" email "), "contact");
  assert.equal(variableKind("contact.plan"), "contact");
  assert.equal(variableKind("contact.company_name"), "contact", "reads the contact, not branding");
  assert.equal(variableKind("contact.tags[0]"), "contact");
  assert.equal(variableKind("company_name"), "company");
  assert.equal(variableKind("company_address"), "company");
  // A workspace field named like a company detail is the contact's.
  assert.equal(
    variableKind("company_name", (k) => k === "company_name"),
    "contact",
  );
  assert.equal(
    variableKind("company_name", () => false),
    "company",
  );
  assert.equal(variableKind("unsubscribe_url"), "plain");
  assert.equal(variableKind("sms_unsubscribe_url"), "plain");
  assert.equal(variableKind("order.total"), "plain");
  assert.equal(variableKind("forloop.index"), "plain");
  assert.equal(variableKind("plan"), "plain");
});

test("chip kind: a workspace custom field or contact-sourced variable is a contact value", () => {
  const fields = new Set(["plan", "lifetime_value"]);
  const isField = (k: string) => fields.has(k);
  assert.equal(variableKind("plan", isField), "contact");
  assert.equal(variableKind("lifetime_value", isField), "contact");
  assert.equal(variableKind("order_id", isField), "plain");
});

test("lookups are case-sensitive, as the render's are", () => {
  assert.equal(builtInVariable("First_Name"), undefined);
  assert.equal(variableKind("Company_Name"), "plain");
});
