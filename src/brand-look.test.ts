// A design in a brand's look (brand-look.ts): readable whatever the brand's
// color is, and untouched with no brand.
import assert from "node:assert/strict";
import { test } from "node:test";

import { brandCopy, brandLayout, brandTheme, newButtonLook, withBrandLook } from "./brand-look";
import { brandPalette, NEUTRAL_PALETTE } from "./bands";
import { contrastRatio, opaqueHex } from "./color";
import { SECTION_LAYOUTS } from "./layouts";
import { renderToHtml } from "./render";
import { DARK_PALETTE, DEFAULT_LOGO_URL } from "./sample-kit";
import { SAMPLE_TEMPLATES } from "./samples";
import { STORE_SAMPLE_TEMPLATES } from "./samples-store";
import { emptyDocument, EmailDocumentSchema, type EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";

const INTER = "'Inter', Arial, Helvetica, sans-serif";
const LORA = "'Lora', Georgia, 'Times New Roman', serif";

// Pale, bright, mid-tone, dark and gray brands, and one that is black.
const ACCENTS = [
  "#fff3c4",
  "#fde68a",
  "#facc15",
  "#a3e635",
  "#22d3ee",
  "#ef4444",
  "#64748b",
  "#6d28d9",
  "#0b1f3a",
  "#18181b",
];
const DESIGNS = [...SAMPLE_TEMPLATES, ...STORE_SAMPLE_TEMPLATES];
// A state keeps its color in any brand: "Paid" is green, "Declined" red.
const STATES = new Set(
  [NEUTRAL_PALETTE, DARK_PALETTE].flatMap((p) => [p.success, p.warning, p.critical]),
);

type Json = Record<string, unknown>;
type Seen = { what: string; ratio: number };

/** Every text and button label with its contrast on what is behind it. */
function readability(theme: EmailDocument["theme"], blocks: unknown): Seen[] {
  const out: Seen[] = [];
  const add = (what: string, color: string, on: string) =>
    out.push({ what: `${what} ${color} on ${on}`, ratio: contrastRatio(color, on) ?? 0 });
  const walk = (value: unknown, paper: string): void => {
    if (Array.isArray(value)) return value.forEach((v) => walk(v, paper));
    if (!value || typeof value !== "object") return;
    const n = value as Json;
    if (n.type === "button") {
      add(`button "${n.text}"`, String(n.textColor), String(n.backgroundColor));
      return;
    }
    const css = /background(?:-color)?\s*:\s*(#[0-9a-f]{6})/i.exec(String(n.customCss ?? ""))?.[1];
    const on = css ?? opaqueHex(n.backgroundColor as string | undefined) ?? paper;
    if (typeof n.text === "string" || Array.isArray(n.items))
      add(
        `${n.type} "${n.text ?? ""}"`,
        String(n.color ?? (n.type === "link" ? theme.linkColor : theme.textColor)),
        on,
      );
    for (const run of (n.content as { text: string; marks?: Json }[] | undefined) ?? [])
      if (run.marks?.color || run.marks?.link)
        add(`run "${run.text}"`, String(run.marks.color ?? theme.linkColor), on);
    for (const key of ["children", "columns", "branches"]) walk(n[key], on);
  };
  walk(blocks, theme.bodyColor);
  return out;
}

/** Every block of `type`, at any depth. */
function all(value: unknown, type: string): Json[] {
  if (Array.isArray(value)) return value.flatMap((v) => all(v, type));
  if (!value || typeof value !== "object") return [];
  const node = value as Json;
  return [...(node.type === type ? [node] : []), ...all(Object.values(node), type)];
}

const colors = (doc: unknown) =>
  new Set(
    [
      ...JSON.stringify(doc)
        .replace(/https?:[^"]*/g, "")
        .matchAll(/#[0-9a-f]{6}\b/gi),
    ].map((m) => m[0].toLowerCase()),
  );
const isGray = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [
    number,
    number,
    number,
  ];
  return Math.max(r, g, b) - Math.min(r, g, b) < 24;
};

test("every gallery design stays readable in any brand color", () => {
  for (const accent of ACCENTS)
    for (const { key, design } of DESIGNS) {
      const before = readability(design.theme, design.blocks);
      const doc = withBrandLook(design, { accent });
      const after = readability(doc.theme, doc.blocks);
      assert.equal(after.length, before.length, key);
      after.forEach((seen, i) =>
        assert.ok(
          seen.ratio >= Math.min(4.45, before[i]!.ratio - 0.05),
          `${key} in ${accent}: ${seen.what} is ${seen.ratio.toFixed(2)}, was ${before[i]!.what} ${before[i]!.ratio.toFixed(2)}`,
        ),
      );
    }
});

test("none of a design's own color is left beside the brand's", () => {
  for (const { key, design } of DESIGNS) {
    const own = [...colors(design)].filter((c) => !isGray(c) && !STATES.has(c));
    const now = colors(withBrandLook(design, { accent: "#0e7490" }));
    assert.deepEqual(
      own.filter((c) => now.has(c)),
      [],
      key,
    );
  }
});

test("white paper stays white, whatever the brand", () => {
  const whites = (d: EmailDocument) =>
    [d.theme.bodyColor, d.theme.backgroundColor].map((c) => c.toLowerCase() === "#ffffff");
  const sections = (d: EmailDocument) =>
    JSON.stringify(d.blocks).match(/background-color: #ffffff/gi)?.length ?? 0;
  for (const accent of ACCENTS)
    for (const { key, design } of DESIGNS) {
      const doc = withBrandLook(design, { accent });
      assert.deepEqual(whites(doc), whites(design), `${key} in ${accent}`);
      assert.equal(sections(doc), sections(design), `${key} in ${accent}`);
    }
});

test("a yellow brand's bands are ink with a yellow button, never brown", () => {
  const { band, bandButton, bandButtonText } = brandPalette({ accent: "#facc15" });
  assert.deepEqual([band, bandButton, bandButtonText], ["#18181b", "#facc15", "#18181b"]);
  for (const accent of ["#0f766e", "#ef4444", "#22d3ee", "#a3e635", "#f97316"])
    assert.notEqual(brandPalette({ accent }).band, "#18181b", accent);
});

test("only colors and fonts change: the words, links, pictures and structure stay", () => {
  const bare = (value: unknown): unknown =>
    JSON.parse(
      JSON.stringify(value, (key, v) =>
        /color|background|fontFamily|headingFontFamily|customCss/i.test(key) ? undefined : v,
      ),
    );
  for (const { key, design } of DESIGNS) {
    const doc = withBrandLook(design, { accent: "#facc15", headingFont: LORA, bodyFont: INTER });
    assert.deepEqual(bare(doc), bare(design), key);
    assert.ok(EmailDocumentSchema.safeParse(doc).success, key);
  }
});

test("a design's own serif gives way to the brand's fonts", () => {
  const serifs = DESIGNS.filter((s) => JSON.stringify(s.design.blocks).includes("Georgia"));
  assert.ok(serifs.length > 1);
  for (const { key, design } of serifs) {
    const doc = withBrandLook(design, { headingFont: LORA, bodyFont: INTER });
    assert.equal(doc.theme.fontFamily, INTER, key);
    assert.equal(doc.theme.headingFontFamily, LORA, key);
    const own = [...JSON.stringify(doc.blocks).matchAll(/"fontFamily":"([^"]+)"/g)].map(
      (m) => m[1],
    );
    assert.deepEqual(
      own.filter((f) => f !== LORA),
      [],
      key,
    );
  }
  // A nameplate without a font of its own is display text too.
  const newsletter = DESIGNS.find((s) => s.key === "newsletter")!;
  assert.match(
    JSON.stringify(withBrandLook(newsletter.design, { headingFont: LORA }).blocks),
    /"fontFamily":"'Lora'[^"]*"/,
  );
  // One font for both is one theme font.
  const one = withBrandLook(DESIGNS[0]!.design, { headingFont: INTER, bodyFont: INTER });
  assert.equal(one.theme.headingFontFamily, undefined);
});

const SAMPLE_NAMES =
  /\b(Northwind|Alder & Finch|Lumen|Keel|Orbit|Inkwell|Parkside|Fieldnotes|Wavelength|Brightside|Fernwood|Ember|Wander|Marlow|Open Tabs|Daily Build)\b/i;
const texts = (blocks: unknown) =>
  [...JSON.stringify(blocks).matchAll(/"(?:text|alt)":"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!);
/** The blocks with what is behind each of them. */
function images(theme: EmailDocument["theme"], blocks: unknown) {
  const out: { node: Json; paper: string }[] = [];
  const walk = (value: unknown, paper: string): void => {
    if (Array.isArray(value)) return value.forEach((v) => walk(v, paper));
    if (!value || typeof value !== "object") return;
    const n = value as Json;
    if (n.type === "image") out.push({ node: n, paper });
    const css = /background(?:-color)?\s*:\s*(#[0-9a-f]{6})/i.exec(String(n.customCss ?? ""))?.[1];
    const on = css ?? opaqueHex(n.backgroundColor as string | undefined) ?? paper;
    for (const key of ["children", "columns"]) walk(n[key], on);
  };
  walk(blocks, theme.bodyColor);
  return out;
}

test("a copy is signed by the brand, not by the sample company", () => {
  for (const sample of DESIGNS) {
    const copy = brandCopy(sample, { name: "Cleo & Co.", accent: "#0f766e" });
    const left = texts(copy.design.blocks).filter((t) => SAMPLE_NAMES.test(t));
    // Other companies: a speaker's employer, a newsletter's own subject.
    assert.ok(
      left.every((t) => /^(Deliverability|Founder), /.test(t)),
      `${sample.key}: ${left.join(" | ")}`,
    );
    assert.ok(!SAMPLE_NAMES.test(copy.subject), sample.key);
    // Nothing else is rewritten: "Open" isn't "Open Tabs".
    const [was, is] = [texts(sample.design.blocks), texts(copy.design.blocks)];
    const changed = was.filter((t, i) => t !== is[i] && !SAMPLE_NAMES.test(t));
    assert.deepEqual(changed, [], sample.key);
    assert.ok(EmailDocumentSchema.safeParse(copy.design).success, sample.key);
    // Variables stay: the sender's data fills them.
    const vars = (d: EmailDocument) => JSON.stringify(d.blocks).match(/\{\{[^}]+\}\}/g) ?? [];
    assert.deepEqual(vars(copy.design), vars(sample.design), sample.key);
  }
});

test("the logo takes the wordmark's place, on something it shows on", () => {
  for (const logoCanvas of ["light", "dark", "any", null] as const) {
    let placed = 0;
    for (const sample of DESIGNS) {
      const copy = brandCopy(sample, { name: "Cleo", logo: "/img/1", logoCanvas, logoAspect: 4 });
      const logo = images(copy.design.theme, copy.design.blocks).filter(
        (i) => i.node.src === "/img/1",
      );
      assert.ok(logo.length <= 1, sample.key);
      if (!logo[0]) continue;
      placed++;
      const { node, paper } = logo[0];
      assert.equal(node.alt, "Cleo");
      // A wide logo is sized by its height, not squeezed into a square's width.
      assert.ok(Number(node.width) >= 90 && Number(node.width) <= 180, sample.key);
      const on = opaqueHex(node.backgroundColor as string | undefined) ?? paper;
      const ink = logoCanvas === "dark" ? "#ffffff" : logoCanvas === "light" ? "#18181b" : null;
      if (ink) assert.ok(contrastRatio(ink, on)! >= 4.5, `${sample.key} ${logoCanvas} on ${on}`);
    }
    // All but the newsletter that is called "{{company_name}} Weekly".
    assert.equal(placed, DESIGNS.length - 1);
  }
});

test("a brand's name that looks like template code prints as written", () => {
  const sample = DESIGNS.find((s) => s.key === "email-verification")!;
  const copy = brandCopy(sample, { name: "{{ first_name }} Shop", accent: "#0f766e" });
  assert.ok(!JSON.stringify(copy.design.blocks).includes("{{ first_name }} Shop"));
  // A brand whose name holds the sample's own word isn't renamed twice.
  const ember = DESIGNS.find((s) => s.key === "rewards-poster")!;
  const labs = texts(brandCopy(ember, { name: "Ember Labs" }).design.blocks);
  assert.ok(labs.includes("Ember Labs") && !labs.some((t) => t.includes("Labs Labs")));
  const regex = brandCopy(sample, { name: "$& (A+B)", accent: "#0f766e" });
  assert.ok(texts(regex.design.blocks).includes("$& (A+B)"));
});

test("a name with template tags is text in a layout and in the logo's alt", () => {
  const { theme } = emptyDocument();
  for (const name of ["{{ shop_name }} Shop", "{% if %}", "Tom & {{ x"])
    for (const logo of [null, "/img/1"]) {
      let shown = 0;
      for (const layout of SECTION_LAYOUTS) {
        const { blocks } = brandLayout(layout, { name, logo, logoAspect: 4 });
        const doc = EmailDocumentSchema.parse({ theme, blocks, language: "v2" });
        const sent = renderTemplateForSend({ doc, subject: "", preview: true, html: {}, text: {} });
        assert.equal(sent.outcome, "rendered", `${layout.key} ${name}`);
        assert.ok(!sent.missing.includes("shop_name"), layout.key);
        if (sent.html!.includes(name.replace("&", "&amp;"))) {
          shown++;
          assert.ok(sent.text!.includes(name), layout.key);
        }
      }
      assert.ok(shown >= 5, `${name} ${logo}`);
    }
});

test("a dark brand's button and label show on a near-black panel", () => {
  for (const accent of ["#000000", "#0b1f3a", "#14213d", "#3b0764", "#0f766e", "#ffe600"])
    for (const key of ["hero-panel-photo", "hero-event"]) {
      const layout = SECTION_LAYOUTS.find((l) => l.key === key)!;
      const [button] = all(brandLayout(layout, { name: "Cleo", accent }).blocks, "button");
      const at = `${key} ${accent}`;
      assert.ok(contrastRatio(String(button!.backgroundColor), "#18181b")! >= 1.3, at);
      const label = contrastRatio(String(button!.textColor), String(button!.backgroundColor));
      assert.ok(label! >= 4.5, at);
    }
});

test("a brand with no logo has its name where a layout's sample logo is", () => {
  for (const key of ["header-logo", "header-logo-nav", "content-announcement", "footer-rich"]) {
    const layout = SECTION_LAYOUTS.find((l) => l.key === key)!;
    const { blocks } = brandLayout(layout, { name: "Cleo" });
    assert.equal(all(blocks, "image").length, 0, key);
    assert.equal(all(blocks, "text").filter((b) => b.text === "Cleo").length, 1, key);
    // No name to show: the sample stays.
    assert.ok(JSON.stringify(brandLayout(layout, { accent: "#0f766e" })).includes("Acme"), key);
  }
  for (const layout of SECTION_LAYOUTS)
    for (const logo of [null, "/img/1"])
      assert.ok(
        !/Acme/.test(JSON.stringify(brandLayout(layout, { name: "Cleo", logo }))),
        layout.key,
      );
});

test("a tall logo stays low, and a wide one gets the room it needs", () => {
  const logos = (key: string, logoAspect: number | null) => {
    const layout = SECTION_LAYOUTS.find((l) => l.key === key)!;
    const { blocks } = brandLayout(layout, { name: "Cleo", logo: "/img/1", logoAspect });
    return { blocks, width: Number(all(blocks, "image").find((b) => b.src === "/img/1")!.width) };
  };
  for (const [key, mark] of [
    ["header-logo", 48],
    ["header-brand", 28],
    ["header-centered", 36],
  ] as const) {
    for (const aspect of [1 / 20, 1 / 6, 1 / 3])
      assert.ok(logos(key, aspect).width / aspect <= mark * 2 + 1 / aspect, `${key} ${aspect}`);
    // Square, a little tall, and not measured: as before.
    for (const aspect of [1, 0.7, null]) assert.equal(logos(key, aspect).width, mark, key);
  }
  // The announcement's logo column is 15% wide: a wide logo leaves it.
  const columns = (aspect: number) =>
    (logos("content-announcement", aspect).blocks[0] as unknown as Json).columns as Json[];
  assert.deepEqual(
    columns(1).map((c) => c.width),
    [15, 85],
  );
  assert.deepEqual(
    columns(4).map((c) => c.width),
    [100],
  );
  assert.ok(logos("content-announcement", 4).width >= 120);
});

test("the holiday greeting is signed with the brand's name", () => {
  const sample = SAMPLE_TEMPLATES.find((s) => s.key === "holiday-greeting")!;
  const { design } = brandCopy(sample, { name: "Cleo" });
  assert.ok(texts(design.blocks).includes("The Cleo team"));
  assert.ok(!/Alder|Finch/.test(JSON.stringify(design)));
});

test("with no brand nothing changes, and a brand of only a name has no look", () => {
  for (const { design } of DESIGNS) {
    assert.equal(withBrandLook(design, null), design);
    assert.equal(withBrandLook(design, { name: "Acme" }), design);
  }
  for (const sample of DESIGNS) assert.equal(brandCopy(sample, null), sample);
  const { theme } = emptyDocument();
  assert.equal(brandTheme(theme, null), theme);
  assert.deepEqual(brandTheme(theme, { name: "Acme", accent: "not a color" }), theme);
  assert.equal(newButtonLook(null, "#ffffff"), null);
  const bare = (l: (typeof SECTION_LAYOUTS)[number], blocks: unknown) =>
    JSON.stringify(blocks).replace(/"id":"[^"]*"/g, '"id":""') + l.key;
  for (const l of SECTION_LAYOUTS)
    assert.equal(bare(l, brandLayout(l, null).blocks), bare(l, l.build().blocks));
});

test("every layout stays readable, and carries the brand's name and logo", () => {
  const { theme } = emptyDocument();
  for (const accent of ACCENTS)
    for (const layout of SECTION_LAYOUTS) {
      const brand = { accent, name: "Cleo", logo: "/img/1", logoCanvas: "dark" } as const;
      const { blocks } = brandLayout(layout, brand);
      const before = readability(theme, layout.build().blocks);
      const worst = Math.min(4.45, ...before.map((b) => b.ratio));
      for (const seen of readability(theme, blocks))
        assert.ok(seen.ratio >= worst - 0.05, `${layout.key} in ${accent}: ${seen.what}`);
      const json = JSON.stringify(blocks);
      assert.ok(!json.includes(DEFAULT_LOGO_URL), layout.key);
      // A white logo sits on something dark.
      if (json.includes("/img/1")) assert.match(json, /"backgroundColor":"#18181b"/, layout.key);
    }
});

test("a new button can be seen on its paper and read", () => {
  for (const paper of ["#ffffff", "#fafafa", "#fde68a", "#111827", "#0f766e"])
    for (const accent of [...ACCENTS, paper]) {
      const look = newButtonLook({ accent }, paper)!;
      const { backgroundColor, textColor } = look;
      assert.ok(contrastRatio(backgroundColor, paper)! >= 1.3, `${accent} on ${paper}`);
      assert.ok(contrastRatio(textColor, backgroundColor)! >= 4.45, `${accent} on ${paper}`);
    }
  // The email's own buttons come first.
  const own = { backgroundColor: "#166534", textColor: "#ffffff", borderRadius: 4 };
  assert.deepEqual(newButtonLook({ accent: "#6d28d9" }, "#ffffff", own), own);
});

test("a blank email's links are the brand's color, readable on its paper", () => {
  const { theme } = emptyDocument();
  const pale = brandTheme(theme, { accent: "#fde68a", bodyFont: INTER });
  assert.ok(contrastRatio(pale.linkColor, theme.bodyColor)! >= 4.5);
  assert.equal(pale.fontFamily, INTER);
  assert.equal(brandTheme(theme, { accent: "#6d28d9" }).linkColor, "#6d28d9");
  assert.equal(brandTheme(theme, { headingFont: LORA }).fontFamily, theme.fontFamily);
});

test("a template keeps the look it was made with when the brand changes", () => {
  const was = { name: "Cleo", accent: "#0f766e", headingFont: LORA, bodyFont: INTER };
  const now = { name: "Cleo Home", accent: "#be123c", headingFont: INTER, bodyFont: LORA };
  for (const sample of DESIGNS) {
    const made = brandCopy(sample, was);
    const saved = JSON.stringify(made.design);
    // The next template is in the new look; the saved one holds plain values
    // of its own, and nothing in it names the brand to read it again.
    assert.notEqual(JSON.stringify(brandCopy(sample, now).design), saved, sample.key);
    assert.equal(JSON.stringify(made.design), saved);
    assert.ok(EmailDocumentSchema.safeParse(JSON.parse(saved)).success);
    const sent = renderToHtml(JSON.parse(saved));
    const html = (typeof sent === "string" ? sent : JSON.stringify(sent)).toLowerCase();
    assert.ok(!html.includes(now.accent), sample.key);
  }
  const block = brandLayout(SECTION_LAYOUTS[0]!, was).blocks;
  const inserted = JSON.stringify(block);
  brandLayout(SECTION_LAYOUTS[0]!, now);
  assert.equal(JSON.stringify(block), inserted);
});

test("a name in the logo's place follows the email's text color, except on a panel", () => {
  const color = (key: string) => {
    const layout = SECTION_LAYOUTS.find((l) => l.key === key)!;
    const { blocks } = brandLayout(layout, { name: "Cleo", accent: "#0f766e" });
    return all(blocks, "text").find((b) => b.text === "Cleo")!.color;
  };
  // A fixed ink would vanish on the dark card of an email with darkMode "auto".
  assert.equal(color("header-logo"), undefined);
  assert.ok(color("content-announcement"));
});
