import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { parseTsx } from "./codec";
import { EMAIL_RECIPE_KEYS, recipeStarter } from "./design-guide";
import { leftoverNotes, lintEmailDesign, type DesignHintRule } from "./design-lint";
import { emailIconUrl, emailPlaceholderUrl } from "./email-assets";
import { SAMPLE_TEMPLATES } from "./samples";
import { STORE_SAMPLE_TEMPLATES } from "./samples-store";
import { SECTION_LAYOUTS } from "./layouts";
import { CodeBlockSchema, EmailDocumentSchema, type EmailDocument } from "./schema";

const doc = (
  tsx: string,
  extra: { category?: "marketing" | "transactional"; previewText?: string } = {},
) =>
  EmailDocumentSchema.parse({
    ...parseTsx(tsx),
    category: extra.category ?? "transactional",
    previewText: extra.previewText ?? "A preview line",
  });
const LAYOUT_RULES = new Set<DesignHintRule>([
  "spacing-doubled",
  "tight-spacing",
  "loose-spacing",
  "loose-loop",
  "edge-gutter",
]);
// Most tests are about copy, colour and structure; spacing has its own tests below.
const rules = (tsx: string, extra?: Parameters<typeof doc>[1]): DesignHintRule[] =>
  lintEmailDesign(doc(tsx, extra))
    .map((h) => h.rule)
    .filter((r) => !LAYOUT_RULES.has(r));

const GOOD = `<Section padding-x={32} padding-y={28}>
  <Heading level={1}>Welcome to Acme</Heading>
  <Text>Your account is ready.</Text>
  <Button href="https://acme.com/start" margin-bottom={0}>Get started</Button>
</Section>`;

describe("lintEmailDesign", () => {
  test("a clean email has no hints; a Simple or empty one is never linted", () => {
    assert.deepEqual(rules(GOOD), []);
    assert.deepEqual(
      lintEmailDesign(EmailDocumentSchema.parse({ compositionMode: "simple", blocks: [] })),
      [],
    );
    assert.deepEqual(lintEmailDesign(EmailDocumentSchema.parse({ blocks: [] })), []);
  });

  test("a button label that fails contrast gets a fix naming the readable colour", () => {
    const hints = lintEmailDesign(
      doc(GOOD.replace("<Button ", `<Button background-color="#84cc16" text-color="#ffffff" `)),
    );
    const h = hints.find((x) => x.rule === "button-contrast");
    assert.ok(h, JSON.stringify(hints));
    assert.equal(h.severity, "fix");
    assert.match(h.message, /text-color="#18181b"/);
  });

  test("low-contrast text: below 3:1 is a fix, 3–4.5:1 a check, and the fix suggests a shade of the same colour", () => {
    const fix = lintEmailDesign(
      doc(
        `<Section><Heading level={1}>Hi</Heading><Text color="#d4d4d8">Faint copy</Text></Section>`,
      ),
    ).find((h) => h.rule === "text-contrast");
    assert.equal(fix?.severity, "fix");
    const check = lintEmailDesign(
      doc(
        `<Section><Heading level={1}>Hi</Heading><Text color="#16a34a" font-size={13}>PAID</Text></Section>`,
      ),
    ).find((h) => h.rule === "text-contrast");
    assert.equal(check?.severity, "check");
    assert.match(check!.message, /use #[0-9a-f]{6}/);
  });

  test("contrast is measured against the band the text sits on", () => {
    assert.deepEqual(
      rules(
        `<Section background-color="#18181b"><Heading level={1} color="#ffffff">On dark</Heading><Text color="#d4d4d8">Readable here</Text></Section>`,
      ),
      [],
    );
    assert.ok(
      rules(
        `<Section background-color="#18181b"><Heading level={1}>Ink on ink</Heading></Section>`,
      ).includes("text-contrast"),
    );
  });

  test("images need real alt text — except our decorative icons beside a label", () => {
    assert.ok(
      rules(`${GOOD}<Image src="https://acme.com/a.png" alt="" width={200} />`).includes(
        "image-alt",
      ),
    );
    assert.ok(
      rules(`${GOOD}<Image src="https://acme.com/a.png" alt="Hero" width={200} />`).includes(
        "image-alt",
      ),
    );
    assert.deepEqual(
      rules(
        `${GOOD}<Image src="https://acme.com/a.png" alt="The new dashboard with three charts" width={200} />`,
      ),
      [],
    );
    assert.deepEqual(
      rules(`${GOOD}<Image src="${emailIconUrl("rocket", "soft")}" alt="" width={40} />`),
      [],
    );
  });

  test("an icon on a background it doesn't show on is a fix naming the other look", () => {
    const onDark = (v: "ink" | "white" | "soft") =>
      `<Section background-color="#18181b"><Heading level={1} color="#ffffff">Hi</Heading><Image src="${emailIconUrl("rocket", v)}" alt="" width={24} /></Section>`;
    const h = lintEmailDesign(doc(onDark("ink"))).find((x) => x.rule === "icon-contrast");
    assert.equal(h?.severity, "fix");
    assert.match(h!.message, /rocket-white\.png/);
    assert.ok(!rules(onDark("white")).includes("icon-contrast"));
    assert.ok(!rules(onDark("soft")).includes("icon-contrast"));
    assert.ok(
      rules(`${GOOD}<Image src="${emailIconUrl("zap", "white")}" alt="" width={24} />`).includes(
        "icon-contrast",
      ),
    );
    assert.ok(
      !rules(`${GOOD}<Image src="${emailIconUrl("zap", "ink")}" alt="" width={24} />`).includes(
        "icon-contrast",
      ),
    );
  });

  test("an icon on a band painted by CSS or a bg- class isn't second-guessed (verifier on #1090)", () => {
    const white = `<Image src="${emailIconUrl("rocket", "white")}" alt="" width={24} />`;
    const heading = `<Heading level={1} color="#ffffff">Hi</Heading>`;
    assert.ok(
      !rules(
        `<Section custom-css="background-color: #18181b" padding-x={32}>${heading}${white}</Section>`,
      ).includes("icon-contrast"),
    );
    assert.ok(
      !rules(
        `<Section className="bg-zinc-900" padding-x={32}>${heading}${white}</Section>`,
      ).includes("icon-contrast"),
    );
    assert.ok(
      !rules(
        `<Row><Column custom-css="background: #18181b linear-gradient(#18181b, #27272a)">${white}</Column></Row><Section>${heading}</Section>`,
      ).includes("icon-contrast"),
    );
    assert.ok(
      !rules(
        `${GOOD}<Image src="${emailIconUrl("rocket", "white")}" alt="" width={24} custom-css="background-color: #18181b" />`,
      ).includes("icon-contrast"),
    );
    // A colour set on a band inside a CSS-painted one is known again.
    assert.ok(
      rules(
        `<Section custom-css="background-color: #18181b">${heading}<Section background-color="#ffffff">${white}</Section></Section>`,
      ).includes("icon-contrast"),
    );
  });

  test("placeholder links, copy and images are flagged", () => {
    assert.ok(
      rules(GOOD.replace("https://acme.com/start", "https://example.com")).includes(
        "placeholder-link",
      ),
    );
    assert.ok(rules(GOOD.replace("https://acme.com/start", "#")).includes("placeholder-link"));
    assert.deepEqual(rules(GOOD.replace("https://acme.com/start", "{{cta_url}}")), []);
    assert.ok(
      rules(GOOD.replace("Your account is ready.", "Lorem ipsum dolor sit amet.")).includes(
        "placeholder-copy",
      ),
    );
    assert.ok(
      rules(GOOD.replace("Your account is ready.", "Welcome to [Your company]!")).includes(
        "placeholder-copy",
      ),
    );
    const ph = lintEmailDesign(
      doc(`${GOOD}<Image src="${emailPlaceholderUrl("wide")}" alt="The new inbox" width={536} />`),
    ).find((h) => h.rule === "placeholder-image");
    assert.equal(ph?.severity, "check");
  });

  test("structure: no heading, two H1s, a marketing email with no action, too many buttons, no preview text", () => {
    assert.ok(rules(`<Section><Text>Just text</Text></Section>`).includes("no-heading"));
    assert.ok(
      rules(
        `<Section><Heading level={1}>A</Heading><Heading level={1}>B</Heading></Section>`,
      ).includes("multiple-h1"),
    );
    assert.ok(
      rules(`<Section><Heading level={1}>Sale</Heading><Text>No way to act.</Text></Section>`, {
        category: "marketing",
      }).includes("no-action"),
    );
    const four = Array.from(
      { length: 4 },
      (_, i) => `<Button href="https://acme.com/${i}">Go ${i}</Button>`,
    ).join("");
    assert.ok(
      rules(`<Section><Heading level={1}>Hi</Heading>${four}</Section>`).includes(
        "too-many-buttons",
      ),
    );
    assert.ok(rules(GOOD, { previewText: "" }).includes("no-preview-text"));
  });

  test("a button added in another shape than the email's buttons is a fix (owner report 2026-10-26)", () => {
    const pill = `<Button href="https://acme.com/start" border-radius={999} inner-padding-x={28}>Get started</Button>`;
    const square = `<Button href="https://cal.com/acme">Book an onboarding call</Button>`;
    const hints = lintEmailDesign(
      doc(
        `<Section><Heading level={1}>Hi</Heading>${pill}<Text>Or talk to us.</Text>${pill.replace("Get started", "Start now")}${square}</Section>`,
      ),
    );
    const h = hints.find((x) => x.rule === "button-style");
    assert.equal(h?.severity, "fix", JSON.stringify(hints));
    assert.match(
      h!.message,
      /"Book an onboarding call" has border-radius=\{\d+\} but "Get started" has border-radius=\{999\}/,
    );
    assert.match(h!.message, /inner-padding-x=\{28\}/);
    // Same shape, same fill: nothing to say.
    assert.ok(
      !rules(
        `<Section><Heading level={1}>Hi</Heading>${pill}${pill.replace("Get started", "Start now")}</Section>`,
      ).includes("button-style"),
    );
  });

  test("a button in another colour is only a check", () => {
    const hints = lintEmailDesign(
      doc(
        `<Section><Heading level={1}>Hi</Heading><Button href="https://a.co" background-color="#4f46e5">One</Button><Button href="https://b.co" background-color="#16a34a">Two</Button></Section>`,
      ),
    );
    assert.deepEqual(
      hints.filter((h) => h.rule === "button-style").map((h) => h.severity),
      ["check"],
    );
  });

  test("Markdown in copy and footer copy with no unsubscribe link are fixes; an own link is fine", () => {
    assert.ok(
      rules(GOOD.replace("Your account is ready.", "Your account is **ready**.")).includes(
        "markdown-syntax",
      ),
    );
    assert.ok(
      rules(`${GOOD}<Text>You are receiving this email because you signed up. Unsubscribe</Text>`, {
        category: "marketing",
      }).includes("footer-in-body"),
    );
    // Their own footer replaces ours: nothing to fix but the postal address.
    assert.deepEqual(
      rules(`${GOOD}<Link href="{{unsubscribe_url}}">Unsubscribe</Link>`, {
        category: "marketing",
      }),
      ["no-postal-address"],
    );
    assert.deepEqual(
      rules(`${GOOD}<Text>Not for you? No hard feelings — you can unsubscribe below.</Text>`, {
        category: "marketing",
      }),
      [],
    );
  });

  test("small text and long centred copy", () => {
    assert.ok(rules(`${GOOD}<Text font-size={10}>Tiny</Text>`).includes("small-text"));
    assert.ok(
      rules(
        `${GOOD}<Text align="center">${"A long centred paragraph that keeps going. ".repeat(10)}</Text>`,
      ).includes("centered-long-copy"),
    );
  });

  test("a gradient band without a solid fallback colour is a fix", () => {
    assert.ok(
      rules(
        `<Section custom-css="background: linear-gradient(135deg, #4f46e5, #312e81)"><Heading level={1} color="#ffffff">Hi</Heading></Section>`,
      ).includes("gradient-fallback"),
    );
    assert.deepEqual(
      rules(
        `<Section background-color="#4f46e5" custom-css="background: #4f46e5 linear-gradient(135deg, #4f46e5, #312e81)"><Heading level={1} color="#ffffff">Hi</Heading></Section>`,
      ),
      [],
    );
  });

  test("a gradient shorthand without its own solid colour is a fix (it clears background-color)", () => {
    assert.ok(
      rules(
        `<Section background-color="#4f46e5" custom-css="background: linear-gradient(135deg, #4f46e5, #312e81)"><Heading level={1} color="#ffffff">Hi</Heading></Section>`,
      ).includes("gradient-fallback"),
    );
    assert.deepEqual(
      rules(
        `<Section background-color="#4f46e5" custom-css="background: rgb(79, 70, 229) linear-gradient(135deg, #4f46e5 0%, #312e81 100%)"><Heading level={1} color="#ffffff">Hi</Heading></Section>`,
      ),
      [],
    );
  });

  test("hints are capped and ordered fixes first", () => {
    const messy = `<Section><Text font-size={10} color="#eeeeee">x</Text>${Array.from({ length: 12 }, () => `<Image src="https://acme.com/a.png" alt="" width={10} />`).join("")}</Section>`;
    const hints = lintEmailDesign(doc(messy, { previewText: "" }), { max: 5 });
    assert.equal(hints.length, 5);
    assert.ok(
      hints.every(
        (h, i) => i === 0 || !(hints[i - 1]!.severity === "check" && h.severity === "fix"),
      ),
    );
  });

  // Our own starting points are the model's raw material: none may need a fix.
  test("no built-in sample or layout band needs a fix", () => {
    for (const s of SAMPLE_TEMPLATES) {
      // A sample sender's site is a made-up .example one: a copy of it needs the real address.
      const fixes = lintEmailDesign(s.design, { max: Infinity }).filter(
        (h) =>
          h.severity === "fix" &&
          !(h.rule === "placeholder-link" && /https:\/\/[a-z]+\.example\b(?!\.)/.test(h.message)),
      );
      assert.deepEqual(fixes, [], `sample ${s.key}: ${fixes.map((f) => f.message).join(" / ")}`);
    }
    for (const l of SECTION_LAYOUTS) {
      const d = EmailDocumentSchema.parse({
        previewText: "x",
        blocks: [{ type: "heading", id: "h", text: "Title", level: 1 }, ...l.build().blocks],
      });
      // Bands carry sample copy and links on purpose: they're inserted, then rewritten.
      const fixes = lintEmailDesign(d).filter(
        (h) =>
          h.severity === "fix" && h.rule !== "placeholder-link" && h.rule !== "placeholder-copy",
      );
      assert.deepEqual(fixes, [], `layout ${l.key}: ${fixes.map((f) => f.message).join(" / ")}`);
    }
  });
});

describe("lintEmailDesign — variables", () => {
  test("more than six custom variables is a check; self-filling ones don't count", () => {
    const many = Array.from({ length: 7 }, (_, i) => `{{field_${i}}}`).join(" ");
    const hints = lintEmailDesign(doc(`${GOOD}<Text>${many}</Text>`));
    assert.equal(hints.find((h) => h.rule === "variable-heavy")?.severity, "check");
    // A loop's items are data by design.
    const items = Array.from({ length: 7 }, (_, i) => `{{ row.f${i} }}`).join(" ");
    for (const loop of [
      `<Loop each="rows" as="row"><Text>${items} {{ forloop.index }}</Text></Loop>`,
      `<Text>{% for row in rows %}${items}{% endfor %}</Text>`,
    ])
      assert.ok(!rules(GOOD + loop).includes("variable-heavy"), loop);
    const builtIns =
      "{{first_name}} {{last_name}} {{email}} {{company_name}} {{company_address}} {{a}} {{b}} {{c}}";
    assert.ok(
      !lintEmailDesign(doc(`${GOOD}<Text>${builtIns}</Text>`)).some(
        (h) => h.rule === "variable-heavy",
      ),
    );
  });
});

describe("lintEmailDesign — starter filler", () => {
  test("a sample line from our bands left in an email is a fix; real copy isn't", () => {
    const hints = lintEmailDesign(
      doc(
        `${GOOD}<Text>Do the first thing</Text><Text>One line on what gets faster or easier.</Text>`,
      ),
    );
    assert.equal(hints.filter((h) => h.rule === "placeholder-copy").length, 2);
    assert.match(hints[0]!.message, /Starter sample copy left in/);
    assert.deepEqual(
      rules(`${GOOD}<Text>Refills arrive every month, so you never run out.</Text>`),
      [],
    );
    // Real copy that shares words with a sample title is fine.
    assert.deepEqual(
      rules(
        `${GOOD}<Heading level={2}>The biggest update this year: refills every month</Heading>`,
      ),
      [],
    );
  });
});

describe("lintEmailDesign — spacing and email-safe CSS", () => {
  const edge = (tsx: string) =>
    EmailDocumentSchema.parse({ ...parseTsx(tsx), previewText: "x", theme: { bodyPadding: 0 } });
  const layout = (tsx: string) =>
    lintEmailDesign(edge(tsx)).filter((h) => LAYOUT_RULES.has(h.rule) || h.rule === "unsafe-css");
  const band = (inner: string, py = 28) =>
    `<Section padding-x={32} padding-y={${py}}>${inner}</Section>`;

  test("well-spaced bands pass: 28 + 28 between sections, last block without margin", () => {
    assert.deepEqual(
      layout(
        band(`<Heading level={1} margin-bottom={0}>Hi</Heading>`) +
          band(`<Text margin-bottom={0}>Body</Text>`),
      ),
      [],
    );
  });

  test("sections that touch are flagged; a fix under 12px", () => {
    const hints = layout(
      band(`<Heading level={1} margin-bottom={0}>Hi</Heading>`, 4) +
        band(`<Text margin-bottom={0}>Body</Text>`, 4),
    );
    assert.equal(hints.find((h) => h.rule === "tight-spacing")?.severity, "fix");
  });

  test("a spacer stacked on padded sections is flagged as too much space", () => {
    const hints = layout(
      band(`<Text margin-bottom={0}>A</Text>`) +
        `<Spacer height={60} />` +
        band(`<Text margin-bottom={0}>B</Text>`),
    );
    assert.ok(
      hints.some((h) => h.rule === "loose-spacing"),
      JSON.stringify(hints),
    );
  });

  test("a last block's margin on top of the section's padding is flagged once", () => {
    const hints = layout(band(`<Text>A</Text>`) + band(`<Text>B</Text>`));
    assert.equal(hints.filter((h) => h.rule === "spacing-doubled").length, 1);
    assert.match(hints.find((h) => h.rule === "spacing-doubled")!.message, /^2 sections end/);
  });

  test("a loose block in an edge-to-edge card touches the card's edges", () => {
    assert.equal(
      layout(`<Text margin-bottom={0}>Hello</Text>`).find((h) => h.rule === "edge-gutter")
        ?.severity,
      "fix",
    );
    // A full-width image is fine edge to edge.
    assert.deepEqual(
      layout(`<Image src="https://acme.com/a.png" alt="A product" width={600} />`),
      [],
    );
  });

  test("flex, grid, positioning and friends are flagged; table-safe CSS is not", () => {
    for (const css of [
      "display: flex",
      "display:grid",
      "position: absolute",
      "float: left",
      "gap: 12px",
      "transform: rotate(2deg)",
      "width: calc(100% - 8px)",
      "color: var(--x)",
      "margin-top: -8px",
    ]) {
      assert.ok(
        layout(band(`<Text margin-bottom={0} custom-css="${css}">A</Text>`)).some(
          (h) => h.rule === "unsafe-css" && h.severity === "fix",
        ),
        css,
      );
    }
    assert.ok(
      layout(band(`<Text margin-bottom={0} className="flex gap-4">A</Text>`)).some(
        (h) => h.rule === "unsafe-css",
      ),
    );
    for (const css of [
      "display: inline-block; padding: 4px 10px; border-radius: 999px",
      "vertical-align: middle; width: 40px",
      "background: #4f46e5 linear-gradient(135deg, #4f46e5, #312e81)",
    ]) {
      assert.ok(
        !layout(band(`<Text margin-bottom={0} custom-css="${css}">A</Text>`)).some(
          (h) => h.rule === "unsafe-css",
        ),
        css,
      );
    }
  });

  // 2026-12-05: a fixed px width holds every table around it open, so a phone
  // shows the email at that width.
  test("a fixed px width wider than a phone's column is flagged, except on a column", () => {
    const wide = (h: { rule: string; message: string }) =>
      h.rule === "unsafe-css" && /wide on a phone/.test(h.message);
    for (const css of ["width: 400px", "min-width:300px", "display:inline-block; width: 520px"]) {
      const hints = layout(band(`<Text margin-bottom={0} custom-css="${css}">A</Text>`));
      assert.ok(hints.some(wide), css);
      assert.ok(
        hints.filter(wide).every((h) => h.severity === "check"),
        css,
      );
    }
    assert.ok(layout(`<Section custom-css="width: 560px"><Text>A</Text></Section>`).some(wide));
    // Every declaration counts, and the hint names the widest.
    for (const [css, named] of [
      ["min-width: 0px; width: 536px", "width: 536px"],
      ["width: 200px; min-width: 400px", "min-width: 400px"],
      ["width: 300px; min-width: 500px; width: 250px", "min-width: 500px"],
    ]) {
      const hint = layout(band(`<Text margin-bottom={0} custom-css="${css}">A</Text>`)).find(wide);
      assert.ok(hint?.message.includes(`"${named}"`), css);
    }
    for (const css of [
      "width: 240px",
      "max-width: 400px",
      "width: 100%",
      "line-width: 400px",
      "width: 100px; min-width: 200px",
    ]) {
      assert.ok(
        !layout(band(`<Text margin-bottom={0} custom-css="${css}">A</Text>`)).some(wide),
        css,
      );
    }
    assert.ok(
      !layout(
        `<Row stack-on-mobile={false}><Column custom-css="width: 300px"><Text margin-bottom={0}>A</Text></Column><Column><Text margin-bottom={0}>B</Text></Column></Row>`,
      ).some(wide),
    );
  });
});

// Labels in one column, values in the other: on a phone "Additional seats × 3"
// wrapped and our own receipt put "Tax" beside the $84.00 total (2026-12-23).
describe("lintEmailDesign — a table drawn as two columns", () => {
  const lint = (tsx: string) =>
    lintEmailDesign(EmailDocumentSchema.parse({ ...parseTsx(tsx), previewText: "x" }));
  const col = (texts: string[], more = "") =>
    `<Column${more}>${texts.map((t) => `<Text margin-bottom={8}>${t}</Text>`).join("")}</Column>`;
  const paired = (tsx: string) => lint(tsx).filter((h) => h.rule === "paired-columns");
  const labels = ["Seats", "Tax", "Total"];
  const values = ["$27", "$8", "$84"];

  test("side by side with a value per label is worth a look, also inside a Condition", () => {
    const table = `<Row stack-on-mobile={false}>${col(labels)}${col(values)}</Row>`;
    assert.equal(paired(table).length, 1);
    assert.match(paired(table)[0]!.message, /give each pair its own Row/);
    assert.equal(paired(`<Condition if="a">${table}</Condition>`).length, 1);
  });

  test("columns that stack, or don't pair up, are fine", () => {
    assert.deepEqual(paired(`<Row>${col(labels)}${col(values)}</Row>`), []);
    assert.deepEqual(
      paired(`<Row stack-on-mobile={false}>${col(labels)}${col(values.slice(1))}</Row>`),
      [],
    );
  });

  test("one Row per line passes, and its lines aren't sections sitting too close", () => {
    const rows = labels.map(
      (l, i) => `<Row stack-on-mobile={false}>${col([l])}${col([values[i]!])}</Row>`,
    );
    const rules = lint(rows.join("")).map((h) => h.rule);
    assert.ok(!rules.includes("paired-columns") && !rules.includes("tight-spacing"), `${rules}`);
  });
});

// A Loop repeats its items' outer space: the 12-11 E2E abandoned-cart reminder
// wrapped each line in a 24px band plus a 16px Text margin, 64px between lines.
describe("lintEmailDesign — space between a Loop's items", () => {
  const lint = (tsx: string) =>
    lintEmailDesign(
      EmailDocumentSchema.parse({
        ...parseTsx(
          `<Heading level={1}>Your cart</Heading>${tsx}<Button href="https://x.example">Go</Button>`,
        ),
        language: "v2",
        previewText: "x",
      }),
    ).filter((h) => h.rule === "loose-loop");
  const LINE = `<Text margin-bottom={0}><strong>{{ item.title }}</strong> · Qty {{ item.quantity }}</Text>`;

  test("a padded Section per line item is a fix that names the numbers and the way out", () => {
    const [hint, ...rest] = lint(
      `<Loop each="event.line_items" as="item"><Section padding-x={24} padding-y={24}><Text margin-bottom={16}>{{ item.title }}</Text></Section></Loop>`,
    );
    assert.equal(rest.length, 0);
    assert.equal(hint?.severity, "fix");
    assert.match(hint!.message, /sits 64px from the next/);
    assert.match(hint!.message, /padding-y 24 on each item's <Section>, plus 16px of margins/);
    assert.match(hint!.message, /one <Row> with padding-y of about 8–12 and margin-bottom=\{0\}/);
  });

  test("a bare Text per item with its default margin is fine (16px)", () => {
    assert.deepEqual(lint(`<Loop each="items" as="item"><Text>{{ item.title }}</Text></Loop>`), []);
  });

  test("one Row per item, padding-y 10 and no margin under the text, is fine (20px)", () => {
    assert.deepEqual(
      lint(
        `<Loop each="items" as="item"><Row padding-x={32} padding-y={10}><Column width={75}>${LINE}</Column><Column width={25}><Text align="right" margin-bottom={0}>{{ item.price }}</Text></Column></Row></Loop>`,
      ),
      [],
    );
  });

  test("a thin band per item (6 + 6 + a 16px margin, 28px) is fine", () => {
    assert.deepEqual(
      lint(
        `<Loop each="items" as="item"><Section padding-x={24} padding-y={6}><Text margin-bottom={16}>{{ item.title }}</Text></Section></Loop>`,
      ),
      [],
    );
  });

  test("a Condition inside the Loop counts its widest branch", () => {
    const hints = lint(
      `<Loop each="items" as="item"><Condition><Branch if="item.image_url != blank"><Row padding-y={10}><Column width={100}>${LINE}</Column></Row></Branch><Branch><Section padding-y={24}><Text>{{ item.title }}</Text></Section></Branch></Condition></Loop>`,
    );
    assert.equal(hints.length, 1);
    assert.match(hints[0]!.message, /sits 64px/);
  });

  test("cards (a button or a full-width picture) may breathe: 64px passes, more is only a check", () => {
    const card = (py: number) =>
      `<Loop each="products" as="item"><Section padding-y={${py}}><Image src="{{ item.image_url }}" alt="{{ item.title }}" /><Text>{{ item.title }}</Text><Button href="{{ item.url }}" margin-bottom={0}>Shop</Button></Section></Loop>`;
    assert.deepEqual(lint(card(32)), []);
    const [hint] = lint(card(40));
    assert.equal(hint?.severity, "check");
    assert.match(hint!.message, /Each card this Loop repeats sits 80px/);
  });

  test("padding inside a tinted or bordered card is the card's, not space between items", () => {
    assert.deepEqual(
      lint(
        `<Loop each="items" as="item"><Section padding-y={6}><Section background-color="#f4f4f5" padding-y={22}><Text>{{ item.title }}</Text></Section></Section></Loop>`,
      ),
      [],
    );
  });

  test("a small thumbnail doesn't make a line item a card", () => {
    const [hint] = lint(
      `<Loop each="items" as="item"><Section padding-y={24}><Image src="{{ item.image_url }}" alt="" width={64} /><Text>{{ item.title }}</Text></Section></Loop>`,
    );
    assert.equal(hint?.severity, "fix");
  });

  test("a Loop nested in a Section is checked too", () => {
    assert.equal(
      lint(
        `<Section padding-y={24}><Loop each="items" as="item"><Text margin-bottom={48}>{{ item.title }}</Text></Loop></Section>`,
      ).length,
      1,
    );
  });

  test("the store designs' loops pass", () => {
    for (const t of STORE_SAMPLE_TEMPLATES) {
      const hints = lintEmailDesign(t.design).filter((h) => h.rule === "loose-loop");
      assert.deepEqual(hints, [], `${t.key}: ${hints.map((h) => h.message).join(" / ")}`);
    }
  });
});

// A Brand Kit logo knows the background it needs (its canvas, measured from
// the image): white ink vanishes on white, dark ink on a dark band.
describe("logo-contrast", () => {
  const WHITE = "/img/logo_white01";
  const INK = "/img/logo_ink0001";
  const logoCanvases = { logo_white01: "dark", logo_ink0001: "light" } as const;
  const on = (bg: string | null, src: string) =>
    `<Section${bg ? ` background-color="${bg}"` : ""} padding-x={32} padding-y={28}><Heading level={1}${bg ? ' color="#ffffff"' : ""}>Welcome to Acme</Heading><Image src="${src}" alt="Acme" width={120} /></Section>`;
  const logoHints = (tsx: string, canvases: typeof logoCanvases | null = logoCanvases) =>
    lintEmailDesign(doc(tsx), { logoCanvases: canvases ?? undefined }).filter(
      (h) => h.rule === "logo-contrast",
    );

  test("a white logo on white, or a dark one on a dark band, is a fix", () => {
    const white = logoHints(on(null, WHITE));
    assert.equal(white.length, 1);
    assert.equal(white[0]!.severity, "fix");
    assert.match(white[0]!.message, /logo is white/);
    assert.match(logoHints(on("#18181b", INK))[0]!.message, /logo is dark/);
    // On the asset host too.
    assert.equal(logoHints(on(null, `https://assets.unitpost.com${WHITE}.png`)).length, 1);
  });

  test("on a background it shows on, unknown, or not a kit graphic: nothing", () => {
    assert.deepEqual(logoHints(on("#18181b", WHITE)), []);
    assert.deepEqual(logoHints(on(null, INK)), []);
    assert.deepEqual(logoHints(on(null, WHITE), null), []);
    assert.deepEqual(logoHints(on(null, "/img/someother1")), []);
  });

  test("every recipe's starter puts a white logo on a chip that the lint accepts", () => {
    let flaggedWithout = 0;
    for (const key of EMAIL_RECIPE_KEYS) {
      const brand = { name: "Acme", logo: WHITE, accent: "#635bff" };
      const chip = recipeStarter(key, { ...brand, logoCanvas: "dark" })!;
      assert.deepEqual(
        lintEmailDesign(chip.document, { logoCanvases }).filter((h) => h.rule === "logo-contrast"),
        [],
        key,
      );
      const bare = recipeStarter(key, brand)!;
      if (lintEmailDesign(bare.document, { logoCanvases }).some((h) => h.rule === "logo-contrast"))
        flaggedWithout += 1;
    }
    assert.ok(
      flaggedWithout > 0,
      "without the canvas, a white logo on the light header is flagged",
    );
  });
});

describe("leftoverNotes: what a layout left in, for whoever publishes it", () => {
  test("links, pictures and sample text, one sentence each", () => {
    const left = doc(
      `<Section><Heading level={3}>Feature headline</Heading><Image src="${emailPlaceholderUrl("wide")}" alt="Describe the image" /><Text>Our own words.</Text><Button href="https://example.com">Shop now</Button><Link href="#">More</Link></Section>`,
    );
    assert.deepEqual(leftoverNotes(left), [
      '2 links go nowhere yet ("Shop now", "More"). Add their addresses.',
      "1 picture is still a gray placeholder. Replace it or delete it.",
      'Sample text is still in it: "Feature headline".',
    ]);
  });

  test("a picture never chosen takes its link with it, and both hints say so", () => {
    const linked = doc(
      '<Section><Image src="" alt="Sale" href="https://acme.test/sale" /><Text>Hi</Text></Section>',
    );
    assert.deepEqual(leftoverNotes(linked), [
      "1 Image block has no picture, so the email leaves it out, and its link too. Add one or delete the block.",
    ]);
    const hint = lintEmailDesign(linked).find((h) => h.rule === "placeholder-image");
    assert.match(
      hint!.message,
      /leaves it out, and its link to https:\/\/acme\.test\/sale with it/,
    );
  });

  test("a Code block nobody filled in is an empty box in the email", () => {
    const withCode = (...codes: string[]): EmailDocument => ({
      ...doc("<Text>Hi</Text>"),
      blocks: codes.map((code, i) => CodeBlockSchema.parse({ type: "code", id: `c${i}`, code })),
    });
    assert.deepEqual(leftoverNotes(withCode("npm install", " \n")), [
      "1 Code block is empty and shows as an empty box. Fill it in or delete the block.",
    ]);
    assert.deepEqual(leftoverNotes(withCode("", "")), [
      "2 Code blocks are empty and show as empty boxes. Fill them in or delete the blocks.",
    ]);
  });

  test("a picture never chosen; and somebody's own example.com.au is no sample", () => {
    const empty = '<Image src="" alt="" />';
    const site = '<Button href="https://example.com.au/shop">Shop</Button>';
    assert.deepEqual(leftoverNotes(doc(`<Section>${empty}${site}</Section>`)), [
      "1 Image block has no picture, so the email leaves it out. Add one or delete the block.",
    ]);
    for (const own of [
      "https://shop.example.com/a",
      "https://my.example.shop",
      "https://example.io",
    ])
      assert.deepEqual(
        leftoverNotes(doc(`<Section><Button href="${own}">Shop</Button></Section>`)),
        [],
      );
    for (const href of [
      "https://example.com/shop",
      "https://www.example.com?a=1",
      "https://harbor.example",
      "https://www.harbor.example/weekly/18",
    ])
      assert.match(
        leftoverNotes(doc(`<Section><Button href="${href}">Shop</Button></Section>`))[0]!,
        /goes nowhere yet/,
      );
  });

  test("a receipt's own Product name header is no sample; beside a gray picture it is", () => {
    const header = "<Text>Product name</Text><Text>Price</Text>";
    assert.deepEqual(leftoverNotes(doc(`<Section>${header}</Section>`)), []);
    const card = `<Section><Image src="${emailPlaceholderUrl("wide")}" alt="Tea" /><Text>Product name</Text></Section>`;
    assert.ok(
      leftoverNotes(doc(card)).includes('Sample text is still in it: "Product name".'),
      JSON.stringify(leftoverNotes(doc(card))),
    );
  });

  test("a finished email, and one with variables for links, has none", () => {
    assert.deepEqual(leftoverNotes(doc(GOOD)), []);
    assert.deepEqual(
      leftoverNotes(doc('<Section><Button href="{{ cta_url }}">Open</Button></Section>')),
      [],
    );
  });
});
