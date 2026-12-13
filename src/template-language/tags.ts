// The tags of Template language v2, described once for the docs, the editor's
// `{%` menu, the MCP tool descriptions and Unit's rules. The parser implements
// exactly these; anything else is refused with a suggestion.

export type TagSpec = {
  name: string;
  summary: string;
  syntax: string;
  example: string;
  // Works in subjects, SMS and plain text as well as email bodies.
  everywhere: boolean;
};

export const TAGS: readonly TagSpec[] = [
  {
    name: "if",
    summary:
      "Show content only when a condition holds. elsif and else add more branches; the first that holds wins.",
    syntax: "{% if condition %}…{% elsif condition %}…{% else %}…{% endif %}",
    example:
      "{% if order.discount_code %}Code {{ order.discount_code }} saved you {{ order.discount | money }}.{% endif %}",
    everywhere: true,
  },
  {
    name: "unless",
    summary: "The opposite of if: show content when the condition does not hold.",
    syntax: "{% unless condition %}…{% endunless %}",
    example: "{% unless customer.has_account %}Create an account to track orders.{% endunless %}",
    everywhere: true,
  },
  {
    name: "case",
    summary: 'Pick content by value. A when can list several values, with commas or "or".',
    syntax: '{% case value %}{% when "a", "b" %}…{% else %}…{% endcase %}',
    example:
      '{% case order.status %}{% when "shipped" %}On its way.{% when "delivered" %}Delivered.{% else %}Being prepared.{% endcase %}',
    everywhere: true,
  },
  {
    name: "for",
    summary: `Repeat content for each item of a list. limit:, offset: and reversed pick the items; {% else %} shows when the list is empty. forloop.index, first, last and length describe the loop.`,
    syntax: "{% for item in list limit: 4 %}…{% else %}…{% endfor %}",
    example:
      "{% for item in order.items limit: 4 %}{{ item.quantity }} × {{ item.title }}{% unless forloop.last %}, {% endunless %}{% endfor %}",
    everywhere: true,
  },
  {
    name: "break",
    summary: "Stop the loop.",
    syntax: "{% break %}",
    example:
      "{% for item in items %}{% if item.sold_out %}{% break %}{% endif %}{{ item.title }}{% endfor %}",
    everywhere: true,
  },
  {
    name: "continue",
    summary: "Skip to the next item.",
    syntax: "{% continue %}",
    example:
      "{% for item in items %}{% if item.hidden %}{% continue %}{% endif %}{{ item.title }}{% endfor %}",
    everywhere: true,
  },
  {
    name: "skip",
    summary: "Don't send this message. Nothing is sent or charged, and the reason is recorded.",
    syntax: '{% skip "reason" %}',
    example: '{% if cart.items == empty %}{% skip "Cart is empty" %}{% endif %}',
    everywhere: true,
  },
  {
    name: "raw",
    summary: "Print the content exactly as written, without reading {{ }} or {% %} in it.",
    syntax: "{% raw %}…{% endraw %}",
    example: "{% raw %}Type {{ first_name }} to personalize.{% endraw %}",
    everywhere: true,
  },
  {
    name: "comment",
    summary: "A note for editors. Never printed.",
    syntax: "{% comment %}…{% endcomment %} or {% # note %}",
    example: "{% # Shown only to customers with a pending order %}",
    everywhere: true,
  },
];

// Comparison operators and values usable in conditions.
export const CONDITION_SYNTAX = {
  operators: ["==", "!=", ">", "<", ">=", "<=", "contains", "and", "or", "not"],
  values: ['"text"', "42", "true", "false", "nil", "blank", "empty"],
  notes: [
    "Only false and nil are false: 0 and empty text count as true. Test emptiness with == blank or == empty.",
    "not negates what follows it: not order.paid, not (a or b). and binds tighter than or; use parentheses to group. A missing value in a condition reads as nil.",
    '== compares two text values as text: "129.5" is not "129.50". To compare amounts sent as text, add | plus: 0 to both: refund.amount | plus: 0 == order.total_price | plus: 0. A typed number already compares as a number, and > < >= <= compare numeric text as numbers.',
  ],
} as const;
