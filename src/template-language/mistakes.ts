// What people and models write out of habit from JSX, JavaScript, Handlebars,
// Jinja and SQL, and what to write here. One list: the docs and the language
// guide print LOGIC_MISTAKES, a refusal's message adds syntaxHint / tagHint,
// and findLogicMistakes names the ones that parse but don't do what was meant
// (2026-12-22: `<Branch if="Otherwise">` was saved, and nobody saw that part).

import type { Expr, TemplateNode } from "./ast";

// ---- The list the docs and the guide print -----------------------------------

/** One habit, each text as it is printed (Markdown with inline code). */
export type LogicMistake = {
  key: string;
  // Written out of habit, and what to write.
  instead: string;
  write: string;
  // What a write does with it as written.
  result: string;
};

const REFUSED = "Refused";

export const LOGIC_MISTAKES: readonly LogicMistake[] = [
  {
    key: "otherwise",
    instead: '`<Branch if="Otherwise">`, `{% if else %}`',
    write: "A last `<Branch>` with no `if`. In text and HTML, `{% else %}`",
    result: "Nobody sees that part",
  },
  {
    key: "tags",
    instead: '`<If condition="…">`, `<Else>`, `<For each="…">`, `<Condition test="…">`',
    write:
      '`<Condition if="…">`, `<Loop each="…" as="item">`. With an else: `<Condition><Branch if="…">…</Branch><Branch>…</Branch></Condition>`',
    result: "Ignored: its blocks show as if it weren't there",
  },
  {
    key: "elsif",
    instead: "`{% elseif … %}`, `{% elif … %}`, `{% else if … %}`",
    write: "`{% elsif … %}`",
    result: REFUSED,
  },
  {
    key: "handlebars",
    instead: "`{{#if vip}}…{{/if}}`, `{{#each items}}…{{/each}}`, `{{else}}`",
    write: "`{% if vip %}…{% endif %}`, `{% for item in items %}…{% endfor %}`, `{% else %}`",
    result: "Refused. `{{else}}` is read as a variable",
  },
  {
    key: "jsx",
    instead: "`{plan}`, `{vip && …}`, `{items.map(…)}`",
    write:
      '`{{ plan }}`, `<Condition if="vip">…</Condition>`, `<Loop each="items" as="item">…</Loop>`',
    result: "Printed as written",
  },
  {
    key: "foreign-tags",
    instead: "Another tool's tags: `*|FNAME|*`, `%FIRST_NAME%`, `[[first_name]]`",
    write: "`{{ first_name }}`, and `{{unsubscribe_url}}` for its unsubscribe tag",
    result: "Printed as written",
  },
  {
    key: "date-codes",
    instead: '`{{ day | date: "MMMM D" }}`, `{{ day | date: "YYYY-MM-DD" }}`',
    write: '`{{ day | date: "%B %-d" }}`, `{{ day | date: "%Y-%m-%d" }}`',
    result: "The letters print, not the date",
  },
  {
    key: "quotes",
    instead: '`if="plan == "pro""`, `if={plan == "pro"}`',
    write: "`if=\"plan == 'pro'\"`",
    result: REFUSED,
  },
  {
    key: "unquoted",
    instead: "`plan == pro`, `{% when pro %}`",
    write: '`plan == "pro"`, `{% when "pro" %}`',
    result: "Compared with a variable called `pro`",
  },
  {
    key: "or-list",
    instead: '`plan == "pro" or "max"`',
    write: '`plan == "pro" or plan == "max"`',
    result: "Always true: everyone sees it",
  },
  {
    key: "in",
    instead: '`plan in ["pro", "max"]`',
    write: '`plan == "pro" or plan == "max"`',
    result: REFUSED,
  },
  {
    key: "words",
    instead: "`&&`, `||`, `!vip`, `AND`",
    write: "`and`, `or`, `not vip`",
    result: REFUSED,
  },
  {
    key: "is",
    instead: '`plan is "pro"`, `plan is not blank`, `exists plan`',
    write: '`plan == "pro"`, `plan != blank`',
    result: REFUSED,
  },
  {
    key: "literals",
    instead: "`vip == True`, `plan == None`",
    write: "`vip == true`, `plan == nil`",
    result: "Compared with a variable called `True`",
  },
  {
    key: "fallback",
    instead: '`{{ first_name or "there" }}`, `{{ first_name || "there" }}`',
    write: '`{{ first_name | default: "there" }}`',
    result: '`or` prints "true". `||` is refused',
  },
  {
    key: "default-text",
    instead: '`{{ first_name | default: there }}`, `{{ first_name | default("there") }}`',
    write: '`{{ first_name | default: "there" }}`',
    result: "Reads a variable called `there`. Brackets are refused",
  },
  {
    key: "ternary",
    instead: '`{{ vip ? "Hi" : "Hello" }}`',
    write: "`{% if vip %}Hi{% else %}Hello{% endif %}`",
    result: REFUSED,
  },
  {
    key: "math",
    instead: "`{{ total + 5 }}`",
    write: "`{{ total | plus: 5 }}`",
    result: REFUSED,
  },
  {
    key: "length",
    instead: "`items.length > 0`, `items.count > 0`",
    write: "`items.size > 0`, `items != blank`",
    result: "Never true",
  },
  {
    key: "loop-names",
    instead: "`{{ this.title }}`, `{{ loop.index }}`, `{{ @index }}`",
    write: "`{{ item.title }}`, `{{ forloop.index }}`",
    result: "No value, so the send is refused. `@index` is refused at save",
  },
  {
    key: "across-blocks",
    instead: "`{% if vip %}` in one block and `{% endif %}` in another",
    write: '`<Condition if="vip">` around the blocks',
    result: REFUSED,
  },
  {
    key: "loop-styled",
    instead: "`<Text>{% for item in items %}<strong>…</strong>{% endfor %}</Text>`",
    write: '`<Loop each="items" as="item">` around the `<Text>`',
    result: REFUSED,
  },
  {
    key: "column",
    instead: "A `<Condition>` or `<Loop>` around a `<Column>`",
    write: "Put it inside the `<Column>`, or around the whole `<Row>`",
    result: REFUSED,
  },
];

// ---- What a refusal's message adds ---------------------------------------------

const FALLBACK = 'For a fallback, write {{ name | default: "there" }}.';
const FILTER_COLON = 'A filter takes a colon: | default: "there".';

type Where = "output" | "condition";

// First match wins. Read on the source with its quoted text blanked, and only
// after it failed to parse, so a pattern here can't change what is accepted.
const SYNTAX_HINTS: readonly { where?: Where; test: RegExp; say: string }[] = [
  {
    where: "output",
    test: /^\s*#\s*(?:each|for)/i,
    say: "Write {% for item in list %}…{% endfor %}.",
  },
  { where: "output", test: /^\s*[#^]/, say: "Write {% if … %}…{% endif %}." },
  { where: "output", test: /^\s*\/\s*(?:each|for)/i, say: "Write {% endfor %}." },
  { where: "output", test: /^\s*\//, say: "Write {% endif %}." },
  { where: "output", test: /^\s*>/, say: "Templates can't include other templates." },
  {
    where: "output",
    test: /^\s*\{/,
    say: "Write {{ value }}, or {{ value | raw }} for HTML you made yourself.",
  },
  { test: /[@$](?:index|first|last|key)\b/, say: "Inside a loop, write forloop.index." },
  { test: /[“”‘’]/, say: 'Use straight quotes, like "pro".' },
  { where: "output", test: /\|\||\?\?|\b(?:fallback|default)\s*=/, say: FALLBACK },
  { test: /\|\|/, say: "Write or, not ||." },
  { test: /&/, say: "Write and, not &&." },
  { test: /!(?!=)/, say: "Write not, like not vip." },
  { test: /\|\s*\w+\s*\(|\|\s*\w+\s+""/, say: FILTER_COLON },
  { test: /\?(?!\w)/, say: "Write {% if … %}…{% else %}…{% endif %}." },
  { test: /\b(?:AND|OR|NOT|And|Or|Not)\b/, say: "Write and, or and not in lower case." },
  {
    test: /\b(?:not\s+contains?|does\s?n[o']t\s+contain)\b/,
    say: 'Put not first, like not plan contains "pro".',
  },
  {
    test: /^\s*\w+\s+in\s+[\w.]+\s*$/,
    say: 'Write only the list, like order.items. In code: each="order.items" as="item".',
  },
  { test: /\bin\b/, say: 'For one of several, write plan == "pro" or plan == "max".' },
  { test: /\b(?:exists?|is_?set|defined)\b/i, say: "Write plan != blank." },
  { test: /\b(?:is\s+not|isn't|not\s+equals?|neq?)\b/, say: 'Write !=, like plan != "pro".' },
  { test: /\b(?:is|equals?|eq)\b/, say: 'Write ==, like plan == "pro".' },
  { test: /\b(?:gte?|lte?)\b/, say: "Write >, >=, < or <=." },
  {
    test: /\b(?:starts?_?with|ends?_?with|includes?|matches|like)\b/i,
    say: 'There is contains, for text that includes the value: plan contains "pro".',
  },
  {
    test: /[+*%]|\s[-/]\s/,
    say: "Use a filter: | plus: 1, minus, times or divided_by.",
  },
  // `if="plan == "pro""` and `if={plan == "pro"}` in tsx end at the first quote:
  // what is left has a quote without its pair, or stops at the operator.
  {
    where: "condition",
    test: /(?:^|[^"'])["'](?!["'])|(?:[=!<>]=|[<>]|contains)\s*$/,
    say: 'Inside if="…", use single quotes: if="plan == \'pro\'".',
  },
];

/** What to write instead of a value or condition that doesn't parse, or "". */
export function syntaxHint(source: string, where: Where): string {
  const code = source.replace(/"[^"]*"|'[^']*'/g, '""');
  const hint = SYNTAX_HINTS.find((h) => (!h.where || h.where === where) && h.test.test(code));
  return hint ? ` ${hint.say}` : "";
}

const FOR = "Write {% for item in list %}…{% endfor %}.";
const NO_SET =
  "Variables can't be set inside a template yet. Use a filter, or a Condition or Loop block.";
const NO_INCLUDE = "Templates can't include other templates. Use a Component for shared content.";

const TAG_HINTS: Record<string, string> = {
  elseif: "Write {% elsif … %}.",
  elif: "Write {% elsif … %}.",
  otherwise: "Write {% else %}.",
  default: "Write {% else %}.",
  foreach: FOR,
  each: FOR,
  loop: FOR,
  repeat: FOR,
  endforeach: "Write {% endfor %}.",
  endeach: "Write {% endfor %}.",
  endloop: "Write {% endfor %}.",
  switch: 'Write {% case value %}{% when "a" %}…{% endcase %}.',
  endswitch: "Write {% endcase %}.",
  set: NO_SET,
  let: NO_SET,
  var: NO_SET,
  with: NO_SET,
  extends: NO_INCLUDE,
  block: NO_INCLUDE,
  import: NO_INCLUDE,
  partial: NO_INCLUDE,
};

/** What to write instead of a tag the language doesn't have, or "". */
export function tagHint(name: string, openTag?: string): string {
  if (name === "end" && openTag) return ` Write {% end${openTag} %}.`;
  return Object.hasOwn(TAG_HINTS, name) ? ` ${TAG_HINTS[name]}` : "";
}

// ---- What parses, but doesn't do what was meant ----------------------------------

export type FoundMistake = {
  key: string;
  message: string;
  // The word read as a variable. When the data does have it, nothing is wrong.
  name?: string;
};

const ELSE_WORDS = new Set(["else", "otherwise", "default", "elseif", "elsif", "elif"]);
// Tags typed with {{ }}. Not `end` or `default`: data can have those.
const TAGS_IN_BRACES = new Set(["else", "elsif", "elseif", "endif", "endfor", "endunless"]);
const LITERAL_WORDS: Record<string, string> = {
  True: "true",
  TRUE: "true",
  False: "false",
  FALSE: "false",
  None: "nil",
  NULL: "nil",
  Null: "nil",
  Nil: "nil",
  undefined: "nil",
  Blank: "blank",
  Empty: "empty",
};

type Path = Extract<Expr, { kind: "path" }>;
type Scope = { items: ReadonlySet<string>; each: string | null };

const isPath = (e: Expr): e is Path => e.kind === "path";
const keysOf = (e: Path): string[] => e.segments.map((s) => ("key" in s ? s.key : "[]"));
/** The word of a one-word path (`free`), else null. */
const wordOf = (e: Expr): string | null =>
  isPath(e) && e.segments.length === 1 ? keysOf(e)[0]! : null;
const inputOf = (e: Expr): Expr => (e.kind === "filtered" ? e.input : e);
const quote = (v: string | number) => (typeof v === "string" ? `"${v.slice(0, 40)}"` : String(v));

/**
 * The mistakes a parsed template holds, each once. `known.names`: what the
 * data is known to have (declared variables, sample data, built-ins); a word
 * that is one of them, or that the template also prints, is a variable.
 * `known.lists`: the paths known to hold a list.
 */
export function findLogicMistakes(
  nodes: readonly TemplateNode[],
  known: { names?: ReadonlySet<string>; lists?: ReadonlySet<string> } = {},
): FoundMistake[] {
  const found = new Map<string, FoundMistake>();
  const add = (key: string, message: string, name?: string) => {
    if (!found.has(message)) found.set(message, { key, message, ...(name ? { name } : {}) });
  };
  const { printed, lists } = readsOf(nodes);
  const names = known.names ?? new Set<string>();
  const isList = (path: string) => lists.has(path) || known.lists?.has(path) === true;
  const isVariable = (word: string, scope: Scope) =>
    names.has(word) || printed.has(word) || scope.items.has(word) || word === "forloop";

  // A word where a text value was meant: `plan == free`, `default: there`.
  const word = (e: Expr, scope: Scope, written: (value: string) => string) => {
    const w = wordOf(e);
    if (w === null || isVariable(w, scope)) return;
    if (Object.hasOwn(LITERAL_WORDS, w)) {
      add(
        "literals",
        `\`${w}\` is read as a variable's name. Write \`${written(LITERAL_WORDS[w]!)}\`.`,
        w,
      );
      return;
    }
    add(
      "unquoted",
      `\`${written(w)}\` reads a variable called \`${w}\`. For the text, write \`${written(`"${w}"`)}\`.`,
      w,
    );
  };

  const value = (e: Expr, scope: Scope): void => {
    if (e.kind === "filtered") {
      for (const f of e.filters) {
        const arg = f.args[0];
        if (!arg) continue;
        const code = f.name === "money" && /^[A-Z]{3}$/.test(wordOf(arg) ?? "");
        if (f.name === "default" || code) word(arg, scope, (v) => `${f.name}: ${v}`);
      }
      return value(e.input, scope);
    }
    if (!isPath(e)) return;
    const keys = keysOf(e);
    const root = keys[0]!;
    const last = keys.at(-1)!;
    const base = keys.slice(0, -1).join(".");
    if ((last === "length" || last === "count") && isList(base)) {
      add("length", `\`${keys.join(".")}\` has no value. A list's length is \`${base}.size\`.`);
    }
    if (scope.each === null || keys.length < 2 || isVariable(root, scope)) return;
    if (root === "loop") {
      add(
        "loop-names",
        "`loop` isn't set. The loop's own values are `forloop.index`, `first`, `last` and `length`.",
        root,
      );
    } else if (root === "this" || root === "item") {
      const rest = keys.slice(1).join(".");
      add(
        "loop-names",
        `\`${root}.${rest}\` has no value: each one in this loop is called \`${scope.each}\`. Write \`${scope.each}.${rest}\`.`,
        root,
      );
    }
  };

  const condition = (e: Expr, scope: Scope, joined?: { op: "and" | "or"; to: Expr }): void => {
    if (e.kind === "not") return condition(e.expr, scope);
    if (e.kind === "binary" && (e.op === "and" || e.op === "or")) {
      condition(e.left, scope, { op: e.op, to: e.right });
      condition(e.right, scope, { op: e.op, to: e.left });
      return;
    }
    if (e.kind === "binary") {
      value(e.left, scope);
      value(e.right, scope);
      // `"pro" == plan` is a value written first, not a word without quotes.
      const left = isPath(inputOf(e.left)) ? keysOf(inputOf(e.left) as Path).join(".") : null;
      if (left !== null) word(e.right, scope, (v) => `${left} ${e.op} ${v}`);
      return;
    }
    if (e.kind === "literal" && (typeof e.value === "string" || typeof e.value === "number")) {
      const field = joined ? comparedField(joined.to) : null;
      const example = `${field ?? "field"} == ${quote(e.value)}`;
      add(
        "or-list",
        `\`${quote(e.value)}\` on its own is always true, so ${joined?.op === "and" ? "it changes nothing" : "everyone sees that part"}. Compare it: \`${example}\`.`,
      );
      return;
    }
    const w = wordOf(e);
    if (w !== null && !isVariable(w, scope)) {
      if (ELSE_WORDS.has(w.toLowerCase())) {
        add(
          "otherwise",
          `The condition \`${w}\` reads a variable called \`${w}\`, so nobody sees that part. For everyone else, write {% else %}; in tsx, a last <Branch> with no \`if\`.`,
          w,
        );
        return;
      }
      if (Object.hasOwn(LITERAL_WORDS, w)) return word(e, scope, (v) => v);
    }
    value(e, scope);
  };

  const walk = (list: readonly TemplateNode[] | undefined, scope: Scope): void => {
    for (const n of list ?? []) {
      switch (n.type) {
        case "output": {
          const e = n.expr;
          const w = wordOf(e);
          if (w !== null && TAGS_IN_BRACES.has(w) && !names.has(w)) {
            add(
              "handlebars",
              `\`{{${w}}}\` prints a variable called \`${w}\`. The tag is \`{% ${w} %}\`.`,
              w,
            );
          } else if (e.kind === "binary" && (e.op === "or" || e.op === "and")) {
            const text = (n.written ?? `{{ ${n.source} }}`).slice(0, 60);
            add(
              "fallback",
              `\`${text}\` prints "true" or "false", not a value. ${e.op === "or" ? FALLBACK : "To show something only when it holds, write {% if … %}…{% endif %}."}`,
            );
          } else value(e, scope);
          break;
        }
        case "if":
          for (const b of n.branches) {
            condition(b.cond, scope);
            walk(b.body, scope);
          }
          walk(n.otherwise, scope);
          break;
        case "case": {
          for (const w of n.whens) {
            for (const v of w.values) {
              const bare = wordOf(v);
              if (bare !== null && ELSE_WORDS.has(bare.toLowerCase()) && !isVariable(bare, scope)) {
                add(
                  "otherwise",
                  `\`{% when ${bare} %}\` reads a variable called \`${bare}\`. For everything else, write {% else %}.`,
                  bare,
                );
              } else word(v, scope, (x) => `{% when ${x} %}`);
            }
            walk(w.body, scope);
          }
          walk(n.otherwise, scope);
          break;
        }
        case "for":
          value(n.collection, scope);
          walk(n.body, { items: new Set([...scope.items, n.item]), each: n.item });
          walk(n.otherwise, scope);
          break;
      }
    }
  };
  walk(nodes, { items: new Set(), each: null });
  return [...found.values()];
}

/** The field a condition compares first: `plan` in `plan == "a" or "b"`. */
function comparedField(e: Expr): string | null {
  if (e.kind === "not") return comparedField(e.expr);
  if (e.kind !== "binary") return null;
  if (e.op === "and" || e.op === "or") return comparedField(e.left) ?? comparedField(e.right);
  const side = [inputOf(e.left), inputOf(e.right)].find(isPath);
  return side ? keysOf(side).join(".") : null;
}

/** The names a template prints or loops over, and the lists it loops over. */
function readsOf(nodes: readonly TemplateNode[]): { printed: Set<string>; lists: Set<string> } {
  const printed = new Set<string>();
  const lists = new Set<string>(["contact.tags"]);
  const visit = (list: readonly TemplateNode[] | undefined): void => {
    for (const n of list ?? []) {
      if (n.type === "output") {
        const e = inputOf(n.expr);
        const w = isPath(e) ? keysOf(e)[0]! : null;
        if (w !== null && !TAGS_IN_BRACES.has(w) && w !== "this" && w !== "loop" && w !== "item")
          printed.add(w);
      } else if (n.type === "if") {
        for (const b of n.branches) visit(b.body);
        visit(n.otherwise);
      } else if (n.type === "case") {
        for (const w of n.whens) visit(w.body);
        visit(n.otherwise);
      } else if (n.type === "for") {
        const e = inputOf(n.collection);
        if (isPath(e)) {
          printed.add(keysOf(e)[0]!);
          lists.add(keysOf(e).join("."));
        }
        visit(n.body);
        visit(n.otherwise);
      }
    }
  };
  visit(nodes);
  return { printed, lists };
}
