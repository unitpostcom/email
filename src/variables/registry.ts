// The names Unitpost fills by itself, in one place, and the rule for which
// icon a `{{ }}` chip carries. The chip, the picker, validation, the template
// guide, Unit and MCP read this list instead of keeping their own copies
// (seven copies gave three answers for company_*, VARIABLES-PARITY §6.3).
//
// Icons (owner 2026-12-21): a contact value gets the person icon, a company
// detail the building icon, everything else is the plain pill.

export type BuiltInVariableKind = "contact" | "company" | "system";

export type BuiltInVariable = {
  readonly name: string;
  readonly kind: BuiltInVariableKind;
  /** The name a person sees on the chip and in the picker. */
  readonly label: string;
  /** Who fills it, in a few words, for tooltips and guides. */
  readonly filledBy: string;
  readonly channels: readonly ("email" | "sms")[];
  /** Filled only when a marketing email is sent; a transactional send leaves it to the caller. */
  readonly marketingOnly: boolean;
};

export const BUILT_IN_VARIABLES: readonly BuiltInVariable[] = [
  {
    name: "first_name",
    kind: "contact",
    label: "First name",
    filledBy: "each contact",
    channels: ["email", "sms"],
    marketingOnly: false,
  },
  {
    name: "last_name",
    kind: "contact",
    label: "Last name",
    filledBy: "each contact",
    channels: ["email", "sms"],
    marketingOnly: false,
  },
  {
    name: "email",
    kind: "contact",
    label: "Email",
    filledBy: "each contact",
    channels: ["email", "sms"],
    marketingOnly: false,
  },
  {
    name: "company_name",
    kind: "company",
    label: "Company name",
    filledBy: "Settings › Unsubscribe and footer, else the workspace name",
    channels: ["email"],
    marketingOnly: true,
  },
  {
    name: "company_address",
    kind: "company",
    label: "Company address",
    filledBy: "Settings › Unsubscribe and footer",
    channels: ["email"],
    marketingOnly: true,
  },
  {
    name: "unsubscribe_url",
    kind: "system",
    label: "Unsubscribe link",
    filledBy: "Unitpost, per recipient, when it sends",
    channels: ["email"],
    marketingOnly: false,
  },
  {
    name: "sms_unsubscribe_url",
    kind: "system",
    label: "Opt-out link",
    filledBy: "Unitpost, per message, when it sends",
    channels: ["sms"],
    marketingOnly: false,
  },
];

const BY_NAME = new Map(BUILT_IN_VARIABLES.map((v) => [v.name, v]));

/** The built-in a name refers to. Case-sensitive, as the render's lookups are. */
export function builtInVariable(name: string): BuiltInVariable | undefined {
  return BY_NAME.get(name);
}

export type VariableKind = "contact" | "company" | "plain";

/**
 * Which icon a chip for `path` carries: `first_name`, `contact.plan` and any
 * `contact.*` path are contact values, `company_name` / `company_address`
 * company details, and the rest (template data, event data, loop items,
 * system links) the plain pill. `isContactField` answers for a bare key: a
 * workspace custom field, or a variable the template declares as read from
 * the contact.
 */
export function variableKind(
  path: string,
  isContactField?: (key: string) => boolean,
): VariableKind {
  const p = path.trim();
  if (p === "contact" || p.startsWith("contact.") || p.startsWith("contact[")) return "contact";
  const head = p.split(/[.[]/, 1)[0] ?? p;
  const builtIn = BY_NAME.get(head);
  if (builtIn?.kind === "system") return "plain";
  // A workspace field (or a contact-sourced declaration) named like a
  // company detail is the contact's, not the branding's.
  if (builtIn?.kind === "company" && !isContactField?.(head)) return "company";
  if (builtIn || isContactField?.(head)) return "contact";
  return "plain";
}
