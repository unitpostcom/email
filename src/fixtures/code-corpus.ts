// Code for the Code mode tests: everything we ship, as the editor prints it,
// and random emails full of what trips a parser.

import { COMPONENT_CATALOG } from "../catalog";
import { printFragmentTsx, printTsx } from "../codec";
import { SECTION_LAYOUTS } from "../layouts";
import { SAMPLE_TEMPLATES } from "../samples";
import { parseDocument, type EmailDocument } from "../schema";
import { V1_CORPUS } from "./template-corpus";

export type CodeSample = { name: string; code: string; base: EmailDocument };

export const V2_BASE: EmailDocument = parseDocument({ language: "v2", blocks: [] });

/** Every template, layout and component example in the package. */
export function codeCorpus(): CodeSample[] {
  const documents = [
    ...SAMPLE_TEMPLATES.map((s) => ({ name: `sample ${s.key}`, base: s.design })),
    ...V1_CORPUS.map((c) => ({ name: `v1 ${c.name}`, base: parseDocument(c.doc) })),
  ];
  return [
    ...documents.flatMap(({ name, base }) => [
      { name, code: printTsx(base), base },
      { name: `${name}, with <Email>`, code: printTsx(base, { document: true }), base },
    ]),
    ...SECTION_LAYOUTS.map((l) => ({
      name: `layout ${l.key}`,
      code: printFragmentTsx(l.build()),
      base: V2_BASE,
    })),
    // Its example stands alone in the library; in an email it needs its <Row>.
    ...COMPONENT_CATALOG.filter((c) => c.tag !== "Column").map((c) => ({
      name: `component ${c.tag}`,
      code: c.snippet,
      base: V2_BASE,
    })),
  ];
}

export type Random = () => number;

/** The same numbers every run, so a failure can be run again. */
export function seeded(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(r: Random, from: readonly T[]): T => from[Math.floor(r() * from.length)]!;

const WORDS = [
  "Hello",
  "a much longer word-with-dashes",
  "{{ first_name }}",
  '{{ first_name | default: "a > b" }}',
  "{{ first_name | default: 'my  friend' }}",
  "{{ order.items[0].name }}",
  '{% if plan == "}}" %}curly{% endif %}',
  "{% if total > 5 %}more{% else %}less{% endif %}",
  "{% if total &lt; 5 %}few{% endif %}",
  "{% for i in items %}{{ i.name }}, {% endfor %}",
  "<strong>bold</strong>",
  "<em>two words</em>",
  '<a href="https://x.test/?a=1&b={{ plan }}&utm_source=a b">a link</a>',
  "<br />",
  "<br>",
  "&nbsp;",
  "&lt;b&gt; &amp; &copy;",
  "5 &lt; 6 > 4",
  "$20 — 😀 👨‍👩‍👧",
  "مرحبا بالعالم",
  "日本語のとても長い文章です",
  'it\'s "quoted"',
  "{ one brace }",
  "https://x.test/a/very/long/address/that/never/ends?with=a&query=string#and-a-hash",
  "\ttab\t",
  "two  spaces",
] as const;

const GAPS = ["", " ", "\n", "\n\n", "\n    ", "\r\n", "\n\n\n\n", "\t"] as const;

const SETTINGS = [
  "",
  ' color="#112233"',
  " font-size={14}",
  "\n    align='center'",
  ' custom-css="a: b; c: d"',
  " margin-bottom={ 8 }",
] as const;

const many = (r: Random, max: number, one: () => string, between = ""): string =>
  Array.from({ length: 1 + Math.floor(r() * max) }, one).join(between);

const words = (r: Random, max = 12) =>
  many(r, max, () => pick(r, WORDS), pick(r, [" ", "\n", "  "]));

const HTML = [
  () => "<p>plain</p>",
  (r: Random) => `<p style="color: red">${words(r, 4)}</p>`,
  (r: Random) =>
    `<table width="100%"><tr>${pick(r, GAPS)}<td>${words(r, 3)}</td>${pick(r, GAPS)}<td>b</td></tr></table>`,
  () => "<ul><li>one<li>two</ul>",
  () => "<!-- a comment > with <b> in it -->",
  () => "<style>\n  .a > .b { color: red; }\n</style>",
  () => '<!--[if mso]><v:rect href="{{ url }}"><![endif]-->',
  () => '<a href="{{ url | append: "?x=1" }}">x</a>',
  () => "{% if vip %}<div class='a'>x</div>{% else %}<b>y</b>{% endif %}",
  () => "words of its own",
] as const;

/** A valid email as somebody might have typed it. */
export function randomCode(r: Random): string {
  const tag = (name: string, inside: string, settings: string = pick(r, SETTINGS)) =>
    `<${name}${settings}>${pick(r, GAPS)}${inside}${pick(r, GAPS)}</${name}>`;
  const leaf = (): string =>
    pick(r, [
      () => tag("Text", words(r)),
      () => tag("Text", "", ""),
      () => tag("Heading", words(r, 4), pick(r, ["", " level={2}"])),
      () => tag("Button", pick(r, ["Buy   now", "{{ cta }}", "Go"]), ' href="{{ url }}?a=1&b=2"'),
      () =>
        tag(
          "List",
          many(r, 3, () => `<li>${words(r, 4)}</li>`, pick(r, GAPS)),
          "",
        ),
      () => tag("Markdown", "# Title\n\n- one\n  - two\n\n**{{ first_name }}** and _more_", ""),
      () => tag("Code", "if (a &lt; b) {\n\n    c = `{d}`;\n}", ""),
      () => `<Image src="https://x.test/{{ sku }}.png?w=1&h=2" alt="{{ name | default: 'x' }}" />`,
      () => "<Divider />",
      () => "<Spacer height={8}/>",
      () => pick(r, HTML)(r),
    ])();
  // A Row stands at the top, a Section not in a Column; two Loops deep at most.
  const blocks = (where: "top" | "section" | "column", depth: number, loops = 0): string =>
    many(
      r,
      depth === 0 ? 6 : 3,
      () => {
        const row = () =>
          tag(
            "Row",
            many(r, 3, () => tag("Column", blocks("column", depth + 1, loops), ""), "\n"),
            "",
          );
        const section = () =>
          tag("Section", blocks("section", depth + 1, loops), pick(r, ["", " padding-x={0}"]));
        if (depth > 3 || r() < 0.6) return leaf();
        return pick(r, [
          where === "top" ? row : leaf,
          where === "column" ? leaf : section,
          () => tag("Condition", blocks(where, depth + 1, loops), ` if='plan == "pro"'`),
          () =>
            loops > 0
              ? leaf()
              : tag("Loop", blocks(where, depth + 1, loops + 1), ' each="order.items" as="item"'),
        ])();
      },
      pick(r, GAPS),
    );
  const body = blocks("top", 0);
  return r() < 0.3 ? `<Email body-color="#ffffff"\n  category="marketing">${body}</Email>` : body;
}
