// The language guide, generated from the registries. The public docs, the
// MCP tool descriptions, the agent skill and Unit's rules print this rather
// than their own copy, so a filter added to FILTERS shows up everywhere and a
// limit changed in LIMITS is never stated wrong somewhere.

import { FILTERS, type FilterGroup } from "./filters";
import { LIMITS } from "./limits";
import { CONDITION_OPERATORS } from "./conditions";
import { CONDITION_SYNTAX, TAGS } from "./tags";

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

// "markdown": the full reference, for docs pages and the skill.
// "compact": a few hundred words for tool descriptions and prompts.
export function templateLanguageGuide(format: GuideFormat = "markdown"): string {
  return format === "compact" ? compact() : markdown();
}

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
  out.push("## Rules", "", ...rules().map((r) => `- ${r}`), "");
  out.push(
    "## Built-in values",
    "",
    "- `first_name`, `last_name`, `email`: the recipient's contact. A send can't set them in its data.",
    "- `contact.<field>`: any contact field; `contact.tags` is the contact's tags as a list; `contact.commerce.*` its shopping totals from a connected store.",
    "- `unsubscribe_url`: the recipient's own unsubscribe link, in marketing email to one contact only. A transactional template that prints it can't send.",
    "- `forloop.index`, `index0`, `first`, `last`, `length`, `rindex`: inside a loop.",
    "",
  );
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
      return `| ${o.label}${cell(also)} | \`${cell(written)}\` | ${cell(o.summary)} |`;
    }),
    "",
  );
  out.push(
    "## Blocks",
    "",
    "In the editor and in `tsx`, logic can wrap whole blocks. Neither block adds anything of its own to the email (no padding, border or wrapper):",
    "",
    '- **Condition**: shows its blocks only when a condition holds. Branches add else-if and otherwise: `<Condition if="order.discount_code != blank">…</Condition>`, or `<Condition><Branch if="order.total > 100">…</Branch><Branch>…</Branch></Condition>` (a Branch with no if is otherwise).',
    `- **Loop**: shows its blocks once per item of a list: \`<Loop each="order.items" as="item" max={20}>…</Loop>\`; inside, \`{{ item.title }}\` and \`forloop.index\`. max is 1–${LIMITS.maxItemsPerLoop}, ${LIMITS.defaultRepeatItems} when unset. ${LOOP_ITEM_SPACING}`,
    "- In a Simple email's text, a tag alone on its line (`{% for %}`, `{% if %}`, `{% elsif %}`, `{% else %}`, `{% unless %}` and their ends) turns the lines between into these blocks.",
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

function compact(): string {
  const filters = new Map<FilterGroup, string[]>();
  for (const f of FILTERS.values()) filters.set(f.group, [...(filters.get(f.group) ?? []), f.name]);
  return [
    "Template language (Liquid-compatible; email subjects, preview text, bodies, text parts; SMS fills plain {{name}} only):",
    ...rules().map((r) => `- ${r}`),
    `- Tags: ${TAGS.map((t) => t.syntax).join("; ")}.`,
    `- Conditions: ${CONDITION_SYNTAX.operators.join(" ")}; compare with blank or empty to test emptiness. Only false and nil are false.`,
    '- Blocks: <Condition if="…">…</Condition> (or <Branch if="…"> children; a Branch with no if is otherwise) and <Loop each="list" as="item" max={20}>…</Loop> wrap whole blocks and add nothing of their own.',
    `- Filters: ${[...filters].map(([g, names]) => `${GROUP_TITLES[g].toLowerCase()}: ${names.join(", ")}`).join("; ")}.`,
    '- money takes units (19.90), money_from_cents takes cents (1990). date takes ISO text or epoch seconds, in UTC unless timezone: names one: {{ order.created_at | date: "%b %-d, %Y" }}.',
  ].join("\n");
}
