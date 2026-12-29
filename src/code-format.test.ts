import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatCode, readsTheSame } from "./code-format";
import { parseTsx } from "./codec";
import { codeCorpus, randomCode, seeded, V2_BASE, type CodeSample } from "./fixtures/code-corpus";
import { renderToHtml } from "./render";
import type { EmailDocument } from "./schema";
import { cpuNow } from "./testing/cpu-now";

/** The document without the ids a parse makes up, compared on its own terms. */
function shape(code: string, base: EmailDocument): unknown {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).flatMap(([k, v]) => (k === "id" ? [] : [[k, strip(v)]])),
    );
  };
  return strip(parseTsx(code, base));
}

/** The email as sent. Ids name CSS classes, so both are numbered the same way. */
function html(code: string, base: EmailDocument): string {
  let next = 0;
  const number = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(number);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, k === "id" ? `b${next++}` : number(v)]),
    );
  };
  return renderToHtml(number(parseTsx(code, base)) as EmailDocument);
}

function holds({ name, code, base }: CodeSample, width: number): string {
  const formatted = formatCode(code, { width, base });
  assert.deepEqual(shape(formatted, base), shape(code, base), `${name}: another document`);
  assert.equal(formatCode(formatted, { width, base }), formatted, `${name}: not settled`);
  return formatted;
}

const f = (code: string, width = 60) => formatCode(code, { width, base: V2_BASE });

describe("format changes nothing in the email", () => {
  it("every template, layout and component we ship, at every width", () => {
    for (const sample of codeCorpus())
      for (const width of [40, 64, 100]) {
        const formatted = holds(sample, width);
        if (width === 64)
          assert.equal(html(formatted, sample.base), html(sample.code, sample.base), sample.name);
      }
  });

  it("generated emails full of what trips a parser", () => {
    const r = seeded(3);
    let changed = 0;
    for (let i = 0; i < 700; i++) {
      const code = randomCode(r);
      const sample = { name: `#${i}\n${code}`, code, base: V2_BASE };
      const formatted = holds(sample, 36 + Math.floor(r() * 70));
      if (formatted !== code) changed++;
      if (i % 4 === 0) assert.equal(html(formatted, V2_BASE), html(code, V2_BASE), sample.name);
    }
    assert.ok(changed > 600, `only ${changed} were laid out anew`);
  });

  it("Windows line ends", () => {
    for (const s of codeCorpus().filter((_, i) => i % 7 === 0))
      holds({ ...s, code: s.code.replaceAll("\n", "\r\n") }, 60);
  });

  it("notices a change when there is one", () => {
    assert.ok(readsTheSame("<Text>a  b</Text>", "<Text>\n  a b\n</Text>"));
    assert.ok(!readsTheSame("<Text>a b</Text>", "<Text>ab</Text>"));
    assert.ok(!readsTheSame("<Button>a b</Button>", "<Button>a  b</Button>"));
    assert.ok(!readsTheSame("<Text>a</Text>", "<Text>a"));
  });
});

describe("the layout", () => {
  it("indents by what is in what, and breaks long tags and texts", () => {
    assert.equal(
      f(
        '<Section background-color="#fafafa" padding-x={28} padding-y={28} border-radius={12}><Text color="#18181b">Thanks for joining {{ product_name }}. Your account is ready, so let\'s start.</Text><Divider/></Section>',
      ),
      `<Section background-color="#fafafa" padding-x={28}
    padding-y={28} border-radius={12}>
  <Text color="#18181b">
    Thanks for joining {{ product_name }}. Your account is
    ready, so let's start.
  </Text>
  <Divider />
</Section>`,
    );
  });

  it("never breaks a variable, a tag or a link in two", () => {
    const out = f(
      '<Text>{{ first_name | default: "my dear friend" }} {% if plan == "pro" and vip %}x{% endif %} <a href="https://x.test/?a=1&b={{ plan }}">y</a></Text>',
      40,
    );
    for (const whole of [
      '{{ first_name | default: "my dear friend" }}',
      '{% if plan == "pro" and vip %}x{% endif %}',
      '<a href="https://x.test/?a=1&b={{ plan }}">y</a>',
    ])
      assert.ok(
        out.split("\n").some((line) => line.includes(whole)),
        out,
      );
  });

  it("keeps the lines of Markdown and Code, and one empty line between blocks", () => {
    assert.equal(
      f("<Markdown>\n# Hi\n\n- a\n  - b\n</Markdown>\n\n\n\n<Code>a\n  b</Code>"),
      "<Markdown>\n  # Hi\n\n  - a\n    - b\n</Markdown>\n\n<Code>\n  a\n    b\n</Code>",
    );
  });

  it("leaves a button's words, raw HTML's words and comments alone", () => {
    assert.equal(f("<Button>Buy   now</Button>"), "<Button>\n  Buy   now\n</Button>");
    const comment = "<!--[if mso]>  <table>\n <![endif]-->";
    assert.ok(f(`<Text>a</Text>${comment}<Divider/>`).includes(comment));
    assert.ok(f("<div><p>a   b\n c</p></div>").includes("<p>a   b\n c</p>"));
  });
});

describe("format does nothing", () => {
  for (const code of [
    "",
    "<Section><Text>a</Section>",
    "<Text>a",
    "<Column><Text>a</Text></Column>",
  ])
    it(`to ${JSON.stringify(code)}`, () => assert.equal(f(code), code));
});

it("lays out a 200 KB template quickly", () => {
  const line =
    "<Section>\n  <Text font-size={16}>Hello {{ first_name }}, <strong>hi</strong></Text>\n</Section>\n";
  const code = line.repeat(Math.ceil(200_000 / line.length));
  const start = cpuNow();
  assert.notEqual(f(code), code);
  const ms = cpuNow() - start;
  assert.ok(ms < 3000, `${Math.round(ms)} ms`);
});
