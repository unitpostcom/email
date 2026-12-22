import assert from "node:assert/strict";
import { test } from "node:test";

import { parseTsx } from "../codec";
import { lintEmailDesign } from "../design-lint";
import {
  CONTACT_FIELDS,
  EmailDocumentSchema,
  RESERVED_VARIABLE_NAMES,
  SYSTEM_VARIABLE_NAMES,
} from "../schema";
import { BUILT_IN_VARIABLES, type BuiltInVariable } from "./registry";

// The schema's name lists are written out (their literal types are part of
// the published package) but mean slices of the registry. These pin each to
// its slice, in order, so a name added to one can't silently miss the other
// (VARIABLES-PARITY §6.3: seven copies, three answers for company_*).
// apps/web lib/built-in-variable-lists.test.ts pins the contracts copies.

const names = (pick: (v: BuiltInVariable) => boolean) =>
  BUILT_IN_VARIABLES.filter(pick).map((v) => v.name);

test("CONTACT_FIELDS is the registry's contact values", () => {
  assert.deepEqual(
    [...CONTACT_FIELDS],
    names((v) => v.kind === "contact"),
  );
  assert.deepEqual([...CONTACT_FIELDS], ["first_name", "last_name", "email"]);
});

test("SYSTEM_VARIABLE_NAMES is the registry's system values on email, not the SMS opt-out", () => {
  assert.deepEqual(
    [...SYSTEM_VARIABLE_NAMES],
    names((v) => v.kind === "system" && v.channels.includes("email")),
  );
  assert.deepEqual([...SYSTEM_VARIABLE_NAMES], ["unsubscribe_url"]);
  // Deliberately email-only: an email template may still declare a variable
  // named like the SMS link.
  assert.equal(names((v) => v.kind === "system").includes("sms_unsubscribe_url"), true);
});

test("RESERVED_VARIABLE_NAMES: contact values, then email system values; company details aren't reserved", () => {
  assert.deepEqual(
    [...RESERVED_VARIABLE_NAMES],
    [
      ...names((v) => v.kind === "contact"),
      ...names((v) => v.kind === "system" && v.channels.includes("email")),
    ],
  );
  // company_* fill only a marketing send, so a transactional caller may set them.
  for (const name of names((v) => v.kind === "company"))
    assert.equal(RESERVED_VARIABLE_NAMES.includes(name), false, name);
});

test("design lint: every email built-in fills itself and isn't a custom variable", () => {
  const custom = ["a", "b", "c", "d", "e", "f"];
  const heavy = (vars: string[]) =>
    lintEmailDesign(
      EmailDocumentSchema.parse({
        ...parseTsx(
          `<Section padding-x={32} padding-y={28}><Heading level={1}>Hi</Heading><Text>${vars
            .map((v) => `{{${v}}}`)
            .join(" ")}</Text></Section>`,
        ),
        category: "transactional",
        previewText: "A preview line",
      }),
    ).some((h) => h.rule === "variable-heavy");
  const emailBuiltIns = names((v) => v.channels.includes("email"));
  assert.deepEqual(emailBuiltIns, [
    "first_name",
    "last_name",
    "email",
    "company_name",
    "company_address",
    "unsubscribe_url",
  ]);
  // Six custom ones are fine; all six built-ins on top still don't count.
  assert.equal(heavy([...custom, ...emailBuiltIns]), false);
  // The SMS opt-out link is no email built-in: here it's a seventh custom name.
  assert.equal(heavy([...custom, "sms_unsubscribe_url"]), true);
});
