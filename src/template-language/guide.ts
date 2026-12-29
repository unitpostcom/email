// The language guide, generated from the registries. The public docs, the
// MCP tool descriptions, the agent skill and Unit's rules print this rather
// than their own copy, so a filter added to FILTERS shows up everywhere and a
// limit changed in LIMITS is never stated wrong somewhere.

import { FILTERS, type FilterGroup } from "./filters";
import { LIMITS } from "./limits";
import { LOGIC_MISTAKES } from "./mistakes";
import { CONDITION_OPERATORS } from "./conditions";
import { CONDITION_SYNTAX, TAGS } from "./tags";
import { BUILT_IN_VARIABLES, type BuiltInVariable } from "../variables/registry";

const GROUP_TITLES: Record<FilterGroup, string> = {
  values: "Values",
  numbers: "Numbers and money",
  text: "Text",
  lists: "Lists",
  dates: "Dates",
  html: "HTML (email bodies only)",
};

export type GuideFormat = "markdown" | "compact";

/**
 * How to space the items a Loop repeats. A Loop repeats each item's padding
 * and margins too, so a padded Section per line item (24 above, 24 below,
 * plus a Text's 16px margin) puts 64px between 24px lines and the list reads
 * as separate blocks (owner, 2026-12-11, twice: the abandoned-cart and the
 * shipping E2E emails). One sentence, printed by the full language guide, Unit's
 * prompt and tool, the MCP tool description, the design guide and checked
 * against the skill and the docs, so none of them can teach the padded
 * Section. `loose-loop` in design-lint.ts measures the same thing on writes.
 */
export const LOOP_ITEM_SPACING =
  "A Loop repeats each item's padding and margins too, so put the Loop at the top level and make a line item one <Row> with padding-y of about 10 and padding-x 8 less than the bands' (its <Column> adds 8 on each side), with margin-bottom={0} on the last block in it (about 20px between lines); never a padded <Section> per item.";

/**
 * How to cut a long list and link to the rest: what the editor's "Add a See
 * all link" switch writes (apps/web, editor/loop-see-all.ts), so Unit, MCP and
 * TSX write the same two blocks and the editor recognises theirs as its own.
 * Printed by the full language guide, the docs and Unit's prompt; checked
 * against the skill.
 */
export const LOOP_SEE_ALL =
  'To show part of a list and link to the rest, put a `<Condition>` on the list\'s size right after the `<Loop>`, with the same number as its `max`: `<Loop each="products" as="item" max={4}>…</Loop><Condition if="products.size > 4"><Link href="{{ collection_url }}">See all {{ products.size }} products</Link></Condition>`. The same Condition can say `and {{ products.size | minus: 4 }} more`. A filtered list is counted after its filter: `products | where: "in_stock" | size > 4`. A grid counts its items, not its rows: with `products | batch: 2` and `max={2}`, `products.size > 4`.';

// "markdown": the full reference, for docs pages and the skill.
// "compact": a few hundred words for tool descriptions and prompts.
export function templateLanguageGuide(format: GuideFormat = "markdown"): string {
  return format === "compact" ? compact() : markdown();
}

const names = (pick: (v: BuiltInVariable) => boolean, wrap = (n: string) => `\`${n}\``) =>
  BUILT_IN_VARIABLES.filter(pick)
    .map((v) => wrap(v.name))
    .join(", ");

/**
 * The names Unitpost fills by itself, one line each, from the registry
 * (variables/registry.ts). The full guide and the docs' template logic page
 * print these lines, so a built-in added there is listed everywhere.
 */
export function builtInValueLines(): string[] {
  const company = BUILT_IN_VARIABLES.filter((v) => v.kind === "company");
  return [
    `${names((v) => v.kind === "contact")}: the recipient's contact. A send can't set them in its data.`,
    `${company.map((v) => `\`${v.name}\` (${v.filledBy})`).join(", ")}: your company, filled in marketing email only; a transactional send passes them in its data.`,
    "`contact.<field>`: any contact field; `contact.tags` is the contact's tags as a list; `contact.commerce.*` its shopping totals from a connected store.",
    CUSTOM_FIELD_RULE,
    FIELD_TYPE_RULE,
    "`unsubscribe_url`: the recipient's own unsubscribe link, in marketing email to one contact only. A transactional template that prints it can't send.",
    `${names((v) => v.kind === "system" && v.channels.includes("sms") && !v.channels.includes("email"))}: in an SMS, the recipient's own opt-out link.`,
    "`forloop.index`, `index0`, `first`, `last`, `length`, `rindex`: inside a loop.",
  ];
}

/** How a custom field is read, in every guide and the save-time refusal (F-033). */
export const CUSTOM_FIELD_RULE =
  "A custom field reads as `{{ contact.<key> }}` or `{{ <key> }}`, never `contact.custom_fields.<key>`.";

/** How a condition compares a contact field, in every guide (Mike 2026-12-22). */
export const FIELD_TYPE_RULE =
  "A condition on a contact field has to fit the field's type (`contact_fields_list` shows it): `contact.vip == true` for Yes/No, `contact.seats >= 10` for a Number, `contact.renews <= \"2026-12-31\"` for a Date, its exact words for Text. A save's `warnings` name one that doesn't fit.";

/** What a price has to look like to count as a number, in the guide and the docs. */
export const PRICE_TEXT_RULE =
  'Send a price as `129.5` or `"129.50"`. With a currency sign or a comma (`"$129.50"`, `"1,129.50"`) it isn\'t a number: `money` fails that email, and `>=` is false.';

function rules(): string[] {
  return [
    'Print a value with {{ path }}: {{ first_name }}, {{ order.items[0].title }}, {{ item["Product name"] }}.',
    "Values from data are escaped in email HTML and never run as template code.",
    "A printed value the data doesn't have fails the send with its path, unless it's inside a condition that tests it or has a fallback: {{ first_name | default: \"there\" }}.",
    "null prints nothing; an empty list renders nothing (or the loop's {% else %}).",
    `Loops: ${LIMITS.maxItemsPerLoop} items each at most, ${LIMITS.maxIterations} iterations per message, ${LIMITS.maxLoopNesting} levels deep.`,
    `Data with lists or objects: ${LIMITS.maxSendDataBytes / 1024} KB per message, ${LIMITS.maxSendDataDepth} levels deep. Rendering: ${LIMITS.maxRenderMs} ms per message.`,
    "Not supported: assign, capture, include, render, cycle, tablerow. Use filters, a Condition or Loop block, or a Component.",
  ];
}

// A table cell: `|` inside code still splits a GFM table cell unless escaped.
const cell = (s: string) => s.replace(/\|/g, "\\|");

function markdown(): string {
  const out: string[] = [
    "# Template logic",
    "",
    "Liquid-compatible. Works in an email template's subject, preview text, body and plain-text part. SMS templates fill plain {{name}} variables only: a tag or filter is refused.",
    "",
  ];
  // Here only: the compact guide has no room for it.
  const size = `Finished HTML: ${LIMITS.maxOutputBytes / 1024 / 1024} MB per message, the footer Unitpost adds included.`;
  out.push("## Rules", "", ...[...rules(), size].map((r) => `- ${r}`), "");
  out.push("## Built-in values", "", ...builtInValueLines().map((l) => `- ${l}`), "");
  out.push("## Tags", "", "| Tag | What it does | Example |", "|---|---|---|");
  for (const t of TAGS)
    out.push(`| \`${cell(t.syntax)}\` | ${cell(t.summary)} | \`${cell(t.example)}\` |`);
  out.push(
    "",
    "## Conditions",
    "",
    `Operators: ${CONDITION_SYNTAX.operators.map((o) => `\`${o}\``).join(", ")}. Values: ${CONDITION_SYNTAX.values.map((v) => `\`${v}\``).join(", ")}.`,
    "",
  );
  out.push(...CONDITION_SYNTAX.notes.map((n) => `- ${n}`), "");
  out.push(
    "### Condition dictionary",
    "",
    "The operators of the editor's condition builder (the same as automation conditions and segment filters), and how each is written. Rows join with and (match all) or or (match any).",
    "",
    "| Operator | Written as | What it means |",
    "|---|---|---|",
    ...CONDITION_OPERATORS.map((o) => {
      const also = o.labelFor
        ? ` (${Object.entries(o.labelFor)
            .map(([k, v]) => `${k}: "${v}"`)
            .join(", ")})`
        : "";
      const written = o.written
        .replace("{field}", "field")
        .replace("{value}", o.takesValue ? '"value"' : "");
      const forYesNo = o.writtenFor?.boolean?.replace("{field}", "field");
      const yesNo = forYesNo ? ` (Yes/No field: \`${cell(forYesNo)}\`)` : "";
      return `| ${o.label}${cell(also)} | \`${cell(written)}\`${yesNo} | ${cell(o.summary)} |`;
    }),
    "",
  );
  out.push(
    "## Blocks",
    "",
    "In the editor and in `tsx`, logic can wrap whole blocks. Neither block adds anything of its own to the email (no padding, border or wrapper):",
    "",
    '- **Condition**: shows its blocks only when a condition holds. Branches add else-if and otherwise: `<Condition if="order.discount_code != blank">…</Condition>`, or `<Condition><Branch if="order.total > 100">…</Branch><Branch>…</Branch></Condition>` (a Branch with no if is otherwise).',
    `- **Loop**: shows its blocks once per item of a list: \`<Loop each="order.items" as="item" max={20}>…</Loop>\`; inside, \`{{ item.title }}\` and \`forloop.index\`. max is 1–${LIMITS.maxItemsPerLoop}, ${LIMITS.defaultRepeatItems} when unset and the rest is left out (a warning says so), so set it for a receipt or any list that must be whole. ${LOOP_ITEM_SPACING}`,
    `- **See all**: ${LOOP_SEE_ALL}`,
    "- In a Simple email's text, a tag alone on its line (`{% for %}`, `{% if %}`, `{% elsif %}`, `{% else %}`, `{% unless %}` and their ends) turns the lines between into these blocks.",
    "- Inside one text line, `{% if %}`, `{% unless %}` and `{% case %}` may go around bold, colored or linked words: `{% if offer %} <strong>{{ offer }}</strong>{% endif %}`. A `{% for %}` may not: use a Loop.",
    "",
  );
  out.push(
    "## Common mistakes",
    "",
    "Habits from JSX, Handlebars, Jinja and JavaScript, and what to write here. A write refuses what doesn't parse and says what to write; what it accepts but can't do what you meant is in `warnings`.",
    "",
    "| Instead of | Write | What happens to it |",
    "|---|---|---|",
    ...LOGIC_MISTAKES.map((m) => `| ${cell(m.instead)} | ${cell(m.write)} | ${cell(m.result)} |`),
    "",
    PRICE_TEXT_RULE,
    "",
  );
  out.push("## Filters", "");
  const groups = new Map<FilterGroup, string[]>();
  for (const f of FILTERS.values()) {
    const args = f.args
      .map((a) => (a.named ? `${a.name}: …` : a.optional ? `[${a.name}]` : a.name))
      .join(", ");
    const row = `| \`${f.name}${args ? `: ${args}` : ""}\` | ${cell(f.summary)} | \`${cell(f.example.template)}\` → \`${cell(f.example.output)}\` |`;
    groups.set(f.group, [...(groups.get(f.group) ?? []), row]);
  }
  for (const [group, rows] of groups) {
    out.push(
      `### ${GROUP_TITLES[group]}`,
      "",
      "| Filter | What it does | Example |",
      "|---|---|---|",
      ...rows,
      "",
    );
  }
  return out.join("\n");
}

/** One kind's built-ins, an SMS-only one marked "(SMS)" (the compact guide stays under 2,500 characters). */
const channelNames = (kind: BuiltInVariable["kind"]) =>
  BUILT_IN_VARIABLES.filter((v) => v.kind === kind)
    .map((v) => (v.channels.includes("email") ? v.name : `${v.name} (SMS)`))
    .join(", ");

function compact(): string {
  const filters = new Map<FilterGroup, string[]>();
  for (const f of FILTERS.values()) filters.set(f.group, [...(filters.get(f.group) ?? []), f.name]);
  return [
    "Template language (Liquid-compatible; email subjects, preview text and bodies; SMS fills plain {{name}} only):",
    ...rules().map((r) => `- ${r}`),
    // An SMS-only built-in (sms_unsubscribe_url) is marked: this guide is read
    // for email templates too (review M3).
    `- Built-ins: ${channelNames("contact")}; ${channelNames("company")} (marketing); ${channelNames("system")}. Custom fields: {{ contact.key }} or {{ key }}, not contact.custom_fields.key.`,
    `- Tags: ${TAGS.map((t) => t.syntax).join("; ")}.`,
    `- Conditions: ${CONDITION_SYNTAX.operators.join(" ")}; blank tests for empty, nil on a Yes/No field. Only false and nil are falsy. Match a field's type: true, 10, "2026-12-31", exact text.`,
    '- Blocks: <Condition if="…">…</Condition> (or <Branch if="…"> children, the last with no if) and <Loop each="list" as="item" max={20}>…</Loop>.',
    `- Filters: ${[...filters].map(([g, names]) => `${GROUP_TITLES[g].toLowerCase()}: ${names.join(", ")}`).join("; ")}.`,
    '- money takes units (19.90), money_from_cents cents (1990). date takes ISO or epoch seconds, UTC unless timezone: is set: {{ order.created_at | date: "%b %-d, %Y" }}.',
  ].join("\n");
}
