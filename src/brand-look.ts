// A design in a brand's look (docs/product/CUSTOM_FONTS.md, "New templates
// start on brand").
//
// What a new template, a gallery design, a section layout and a new button
// start with when the workspace has a Brand Kit: its fonts, its accent color,
// its logo and its name. Three rules hold everywhere:
//
// - By role, not by hue. The gallery's designs are drawn from a BrandPalette
//   (bands.ts), so each color is looked up as what it is for (a button, a
//   wash, a band) and replaced by the brand's color for that role. Neutrals,
//   success green and pictures stay.
// - Readable. A label, a link or a line of text reads at least as well as in
//   the original, or at 4.5:1; a button too pale for its paper is deepened.
// - No brand, no change: every function returns what it was given.
//
// It is applied once, when a design is copied or inserted. A saved template is
// never recolored, and the renderer knows nothing of this.

import {
  brandPalette,
  logoChip,
  logoWidth,
  NEUTRAL_INK,
  type BandBrand,
  type BrandPalette,
} from "./bands";
import { buildThemedLayout, isThemedLayout, type SectionLayout } from "./layouts";
import {
  contrastRatio,
  isDark,
  mix,
  normalizeHex,
  opaqueHex,
  parseColor,
  readableTextOn,
  rotateHue,
  shadeToContrast,
} from "./color";
import { ACCENTS, DARK_PALETTE, DEFAULT_LOGO_URL, isDefaultLogo } from "./sample-kit";
import { literalName, storeBrandText } from "./samples-store";
import type { ComponentFragment, EmailDocument } from "./schema";

export type EmailBrand = {
  /** The brand's name, for a header that shows one. */
  name?: string | null;
  /** The brand's main color, as hex. */
  accent?: string | null;
  /** Font stacks (web-fonts.ts brandFontStack). */
  headingFont?: string | null;
  bodyFont?: string | null;
  /** The logo's image URL, and the background it needs. */
  logo?: string | null;
  logoCanvas?: BandBrand["logoCanvas"];
  /** The logo's width over its height. */
  logoAspect?: number | null;
};

type Theme = EmailDocument["theme"];
type Json = Record<string, unknown>;

const AA = 4.5;

const contrast = (a: string, b: string): number => contrastRatio(a, b) ?? 21;

const accentOf = (brand: EmailBrand | null | undefined): string | null =>
  brand?.accent && opaqueHex(brand.accent) ? normalizeHex(brand.accent) : null;

const hasFonts = (brand: EmailBrand): boolean => Boolean(brand.bodyFont || brand.headingFont);

// ---------------------------------------------------------------- pieces --

/** `accent` as a fill people can see on `paper`: a pale one is deepened a little. */
function visibleOn(accent: string, paper: string): string {
  return contrast(accent, paper) < 1.3 ? shadeToContrast(accent, paper, 1.6) : accent;
}

/**
 * A button in `accent` on `paper`: its fill, and a label that reads on it. A
 * dark accent that would vanish into dark paper makes a white button instead.
 */
export function accentButton(
  accent: string,
  paper = "#ffffff",
): { backgroundColor: string; textColor: string } {
  if (isDark(paper) && contrast(accent, paper) < 1.3 && contrast(accent, "#ffffff") >= AA)
    return { backgroundColor: "#ffffff", textColor: accent };
  const fill = visibleOn(accent, paper);
  const label = readableTextOn(fill);
  // The few mid-tones neither white nor ink reads on at AA go a shade darker.
  return contrast(label, fill) >= AA
    ? { backgroundColor: fill, textColor: label }
    : { backgroundColor: shadeToContrast(fill, "#ffffff", AA), textColor: "#ffffff" };
}

/** The brand's palette. Its text shade reads on the light washes too, not only on white. */
function lookPalette(accent: string | null): BrandPalette {
  const p = brandPalette({ accent });
  const onWash = shadeToContrast(p.accentText, p.accentTint, AA);
  return { ...p, accentText: shadeToContrast(onWash, p.tint, AA) };
}

/** A new email's theme: the brand's fonts, and its color for links. */
export function brandTheme(theme: Theme, brand: EmailBrand | null | undefined): Theme {
  if (!brand) return theme;
  const accent = accentOf(brand);
  return {
    ...withThemeFonts(theme, brand),
    ...(accent ? { linkColor: shadeToContrast(accent, theme.bodyColor, AA) } : {}),
  };
}

function withThemeFonts(theme: Theme, brand: EmailBrand): Theme {
  if (!hasFonts(brand)) return theme;
  const { headingFontFamily: _own, ...rest } = theme;
  const body = brand.bodyFont || theme.fontFamily;
  const heading = brand.headingFont || body;
  return { ...rest, fontFamily: body, ...(heading === body ? {} : { headingFontFamily: heading }) };
}

// --------------------------------------------------------------- recolor --

/** The palette a light curated design was drawn from: the one whose colors it has most of. */
function paletteOf(json: string): BrandPalette {
  const text = json.toLowerCase();
  const own = (p: BrandPalette) =>
    [p.accent, p.accentText, p.accentTint, p.accentBorder, p.band].filter((c) => text.includes(c))
      .length;
  let best = brandPalette();
  let most = 0;
  for (const accent of Object.values(ACCENTS)) {
    if (accent === null) continue;
    const p = brandPalette({ accent });
    const n = own(p);
    if (n > most) [best, most] = [p, n];
  }
  return best;
}

/** The brand on the dark designs' near-black card. */
function darkPalette(accent: string): BrandPalette {
  const { surface } = DARK_PALETTE;
  const light = lookPalette(accent);
  const { backgroundColor, textColor } = accentButton(accent, surface);
  return {
    ...DARK_PALETTE,
    accent: backgroundColor,
    onAccent: textColor,
    accentText: shadeToContrast(accent, surface, 7),
    accentTint: mix(accent, surface, 0.88),
    accentBorder: mix(accent, surface, 0.7),
    band: light.band,
    bandTo: light.bandTo,
    onBand: light.onBand,
    onBandMuted: light.onBandMuted,
    bandButton: light.bandButton,
    bandButtonText: light.bandButtonText,
  };
}

type Kind = "fill" | "text" | "line";
type Paper = { was: string; is: string };

class Recolor {
  private readonly neutral: boolean;
  constructor(
    private readonly from: BrandPalette,
    private readonly to: BrandPalette,
  ) {
    this.neutral = from.accent === from.ink;
  }

  /** One color by its role; null when it has none (a neutral, a store badge's black). */
  private role(color: string, kind: Kind): string | null {
    const c = normalizeHex(color);
    // White is paper, also where a palette's text on a band is white.
    if (c === "#ffffff") return null;
    const { from: a, to: b } = this;
    if (this.neutral) {
      // The neutral designs' accent is their text color (ink, white on a dark
      // card): only a fill of it is the accent.
      if (kind !== "fill") return null;
      return c === a.band ? b.band : null;
    }
    const pairs: [string, string][] =
      kind === "text"
        ? [
            [a.accentText, b.accentText],
            [a.accent, b.accentText],
            [a.onBandMuted, b.onBandMuted],
            [a.bandButtonText, b.bandButtonText],
          ]
        : [
            [a.accentTint, b.accentTint],
            [a.accentBorder, b.accentBorder],
            [a.band, b.band],
            [a.accent, kind === "line" ? b.accent : b.band],
            [a.accentText, b.accentText],
            [a.bandTo, b.bandTo],
            [a.onBandMuted, b.onBandMuted],
          ];
    const known = pairs.find(([was]) => normalizeHex(was) === c);
    return known ? known[1] : this.derived(c, kind);
  }

  /** A shade or a tint of the accent, or of the hue its gradients end on: the same step of the brand's. */
  private derived(c: string, kind: Kind): string | null {
    const { from: a, to: b } = this;
    const bases: [string, string][] = [a.accent, a.band].flatMap((was, i) => {
      const is = i === 0 ? b.accent : b.band;
      return [
        [was, is],
        [rotateHue(was, 40), rotateHue(is, 40)],
      ] as [string, string][];
    });
    for (const [was, is] of bases)
      for (const end of ["#ffffff", "#000000"]) {
        const t = stepBetween(c, was, end);
        if (t === null) continue;
        const color = mix(is, end, t);
        // One that carries white text goes on carrying it.
        return kind === "fill" && contrast(c, "#ffffff") >= AA
          ? shadeToContrast(color, "#ffffff", AA)
          : color;
      }
    return null;
  }

  private color(color: string, kind: Kind, paper: Paper): string {
    if (!parseColor(color)) return color;
    const next = this.role(color, kind) ?? color;
    if (kind !== "text") return next;
    // Readable where it sits now, or as readable as it was.
    const need = Math.min(AA, contrast(color, paper.was));
    return contrast(next, paper.is) >= need - 0.01 ? next : shadeToContrast(next, paper.is, AA);
  }

  private css(css: string, paper: Paper): string {
    return css
      .split(";")
      .map((d) => {
        const at = d.indexOf(":");
        if (at < 0) return d;
        const name = d.slice(0, at).trim().toLowerCase();
        const kind: Kind = name === "color" ? "text" : name.startsWith("border") ? "line" : "fill";
        return d.slice(0, at) + d.slice(at).replace(HEX, (hex) => this.color(hex, kind, paper));
      })
      .join(";");
  }

  private button(node: Json, paper: Paper): Json {
    const fill = String(node.backgroundColor ?? "");
    const label = String(node.textColor ?? "");
    // The light button of a band, its label in the band's color.
    if (
      normalizeHex(label) === normalizeHex(this.from.bandButtonText) &&
      normalizeHex(fill) === normalizeHex(this.from.bandButton) &&
      paper.is !== paper.was
    )
      return {
        ...node,
        backgroundColor: this.to.bandButton,
        textColor: this.to.bandButtonText,
      };
    if (normalizeHex(fill) === normalizeHex(this.from.accent))
      return { ...node, ...accentButton(this.to.accent, paper.is) };
    const next = this.color(label, "text", { was: fill, is: fill });
    return next === label ? node : { ...node, textColor: next };
  }

  node<T>(value: T, paper: Paper): T {
    if (Array.isArray(value)) return value.map((v) => this.node(v, paper)) as T;
    if (!value || typeof value !== "object") return value;
    let node = value as Json;
    if (node.type === "button") node = this.button(node, paper);
    const inside = this.paperOf(node, paper);
    const out: Json = {};
    for (const [key, v] of Object.entries(node)) {
      if (node.type === "button" && (key === "backgroundColor" || key === "textColor"))
        out[key] = v;
      else if (typeof v !== "string") out[key] = this.node(v, inside);
      else if (key === "backgroundColor" || key === "background" || key === "bodyColor")
        out[key] = this.color(v, "fill", paper);
      else if (key === "color" || key === "textColor" || key === "linkColor")
        out[key] = this.color(
          v,
          LINES.has(String(node.type ?? node.style)) ? "line" : "text",
          inside,
        );
      else out[key] = key === "customCss" ? this.css(v, inside) : v;
    }
    return out as T;
  }

  /** What the text inside a block sits on, before and after. */
  private paperOf(node: Json, paper: Paper): Paper {
    const was = fillOf(node);
    return was ? { was, is: opaqueHex(this.color(was, "fill", paper)) ?? was } : paper;
  }

  /** A neutral design's links are the color of its text; the brand's are its own. */
  link(color: string, paper: string): string {
    return this.neutral && normalizeHex(color) === normalizeHex(this.from.ink)
      ? shadeToContrast(this.to.accent, paper, AA)
      : this.color(color, "text", { was: paper, is: paper });
  }
}

const HEX = /#[0-9a-f]{6}\b/gi;
/** Dividers, and a border's `style`. */
const LINES = new Set(["divider", "solid", "dashed", "dotted", "double"]);

/** How far `c` is from `base` toward `end` (0–1), or null when it isn't on the way. */
function stepBetween(c: string, base: string, end: string): number | null {
  const [x, a, b] = [parseColor(c), parseColor(base), parseColor(end)];
  if (!x || !a || !b) return null;
  let widest = 0;
  for (let i = 1; i < 3; i++)
    if (Math.abs(b[i]! - a[i]!) > Math.abs(b[widest]! - a[widest]!)) widest = i;
  const span = b[widest]! - a[widest]!;
  if (span === 0) return null;
  const t = (x[widest]! - a[widest]!) / span;
  if (t < 0 || t > 0.97) return null;
  return x.every((v, i) => Math.abs(a[i]! + (b[i]! - a[i]!) * t - v) <= 1.5) ? t : null;
}

// ----------------------------------------------------------------- fonts --

const MONO = /mono|courier|consolas|menlo/i;

/** Drops the fonts a design sets for itself: its text takes the theme's. */
function withoutOwnFonts<T>(value: T, display: string | null): T {
  if (Array.isArray(value)) return value.map((v) => withoutOwnFonts(v, display)) as T;
  if (!value || typeof value !== "object") return value;
  const node = value as Json;
  const out: Json = {};
  for (const [key, v] of Object.entries(node)) {
    if (key === "fontFamily" && typeof v === "string" && !MONO.test(v)) {
      // A wordmark or a masthead set as text is a heading to the reader.
      if (display && node.type !== "heading" && Number(node.fontSize ?? 0) >= 20)
        out[key] = display;
      continue;
    }
    out[key] = withoutOwnFonts(v, display);
  }
  // A newsletter's nameplate is text too, and has no font of its own.
  if (display && node.type === "text" && !node.fontFamily && Number(node.fontSize ?? 0) >= 40)
    out.fontFamily = display;
  return out as T;
}

// --------------------------------------------------------- logo and name --

/** The fill of a section, a column or a card; null for one that shows what is behind it. */
function fillOf(node: Json): string | null {
  const css = typeof node.customCss === "string" ? node.customCss : "";
  return opaqueHex(
    /(?:^|;)\s*background(?:-color)?\s*:\s*(#[0-9a-f]{3,6})\b/i.exec(css)?.[1] ??
      (node.backgroundColor as string | undefined),
  );
}

/** The brand's logo in place of the block `is` picks, on something it shows on. */
function withLogo<T>(
  value: T,
  brand: EmailBrand,
  alt: string,
  is: (b: Json) => boolean,
  paper: string,
): T {
  if (!brand.logo) return value;
  if (Array.isArray(value)) return value.map((v) => withLogo(v, brand, alt, is, paper)) as T;
  if (!value || typeof value !== "object") return value;
  const node = value as Json;
  if (!is(node)) {
    const on = fillOf(node) ?? paper;
    const inside = Object.entries(node).map(([key, v]) =>
      typeof v === "object" ? [key, withLogo(v, brand, alt, is, on)] : [key, v],
    );
    return Object.fromEntries(inside) as T;
  }
  // White ink needs something dark behind it, dark ink something light.
  const chip =
    brand.logoCanvas === "dark" && !isDark(paper)
      ? NEUTRAL_INK
      : brand.logoCanvas === "light" && isDark(paper)
        ? "#ffffff"
        : null;
  return {
    type: "image",
    id: node.id,
    src: brand.logo,
    alt,
    align: node.align ?? "left",
    marginBottom: node.marginBottom ?? 0,
    width: logoWidth(brand, Number(node.width ?? 36)),
    ...(chip ? logoChip(chip) : {}),
  } as T;
}

const isSampleLogo = (b: Json): boolean => b.type === "image" && isDefaultLogo(b.src);

/**
 * The brand's name as text where a plain layout has the sample logo. It takes
 * the email's own text color, which dark mode turns light; on a panel with a
 * background of its own it is `ink`.
 */
function nameForLogo<T>(value: T, name: string, ink: string, onPanel = false): T {
  if (Array.isArray(value)) return value.map((v) => nameForLogo(v, name, ink, onPanel)) as T;
  if (!value || typeof value !== "object") return value;
  const node = value as Json;
  if (!isSampleLogo(node)) {
    const panel = onPanel || Boolean(node.backgroundColor);
    return Object.fromEntries(
      Object.entries(node).map(([key, v]) => [key, nameForLogo(v, name, ink, panel)]),
    ) as T;
  }
  return {
    type: "text",
    id: node.id,
    text: name,
    align: node.align ?? "left",
    fontSize: Number(node.width) >= 48 ? 20 : 16,
    fontWeight: "700",
    letterSpacing: -0.32,
    ...(onPanel ? { color: ink } : {}),
    marginBottom: node.marginBottom ?? 0,
  } as T;
}

/** A logo column too narrow for a name or a wide logo: the logo goes above the words beside it. */
function logoAbove(block: Json): Json {
  const [mark, words, ...more] = (block.columns ?? []) as Json[];
  const logo = (mark?.children as Json[] | undefined)?.find(isSampleLogo);
  if (!logo || !words || more.length > 0 || Number(mark!.width) > 20) return block;
  const children = [{ ...logo, marginBottom: 12 }, ...(words.children as Json[])];
  return { ...block, columns: [{ ...words, width: 100, children }] };
}

/** The sample senders' names a design sets larger or smaller than the others do. */
const MASTHEADS = new Set(["ALDER & FINCH", "Open Tabs", "Marlow", "The Daily Build"]);

/** The line a design opens with, set as the sender's name: "Northwind", {{company_name}}. */
function wordmarkOf(blocks: readonly unknown[]): (Json & { text: string }) | null {
  let seen = 0;
  const find = (value: unknown): Json | null => {
    if (Array.isArray(value)) {
      for (const v of value) {
        const found = find(v);
        if (found || seen > 5) return found;
      }
      return null;
    }
    const node = value as Json;
    const inside = node.children ?? node.columns;
    if (inside) return find(inside);
    seen++;
    if (typeof node.text === "string" && MASTHEADS.has(node.text)) return node;
    const size = Number(node.fontSize);
    return node.type === "text" && size >= 18 && size <= 20 && Number(node.fontWeight) >= 600
      ? node
      : null;
  };
  return find(blocks) as (Json & { text: string }) | null;
}

/** `text` with the sample company's name, as a whole word, in the brand's. */
function renamed(text: string, from: string, to: string): string {
  if (from === to) return text;
  // "Ember Coffee" is "Ember" further down, "The Daily Build" "the Daily
  // Build". One pass: the brand's own name may hold those words too.
  const short =
    from.includes("&") || MASTHEADS.has(from) ? null : /^\p{L}{4,}(?= )/u.exec(from)?.[0];
  const names = [from, from.replace(/^The /, "the "), ...(short ? [short] : [])];
  const words = [...names, ...names.map((n) => n.toUpperCase())]
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  return text.replace(
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- `words` has every regex metacharacter escaped (above): plain names side by side.
    new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "gu"),
    (was) => (names.includes(was) || to.includes("{%") ? to : to.toUpperCase()),
  );
}

function mapTexts<T>(value: T, map: (text: string) => string): T {
  if (Array.isArray(value)) return value.map((v) => mapTexts(v, map)) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key,
      typeof v === "string" ? (key === "text" || key === "alt" ? map(v) : v) : mapTexts(v, map),
    ]),
  ) as T;
}

// ------------------------------------------------------------------ whole --

/**
 * One of our curated designs (samples.ts) in the brand's look. The copy of a
 * gallery design a workspace starts from.
 */
export function withBrandLook(
  doc: EmailDocument,
  brand: EmailBrand | null | undefined,
): EmailDocument {
  if (!brand) return doc;
  let next = doc;
  const accent = accentOf(brand);
  if (accent) {
    const paper = opaqueHex(doc.theme.bodyColor) ?? "#ffffff";
    const recolor = isDark(paper)
      ? new Recolor(DARK_PALETTE, darkPalette(accent))
      : new Recolor(paletteOf(JSON.stringify([doc.theme, doc.blocks])), lookPalette(accent));
    const theme = recolor.node(doc.theme, { was: paper, is: paper });
    next = {
      ...doc,
      theme: { ...theme, linkColor: recolor.link(doc.theme.linkColor, theme.bodyColor) },
      blocks: recolor.node(doc.blocks, { was: paper, is: opaqueHex(theme.bodyColor) ?? paper }),
    };
  }
  if (hasFonts(brand))
    next = {
      ...next,
      theme: withThemeFonts(next.theme, brand),
      blocks: withoutOwnFonts(next.blocks, brand.headingFont || null),
    };
  return next;
}

/**
 * A gallery design as a workspace's own first draft: in the brand's look, with
 * its logo where the sample company's name stood, and its name wherever the
 * design says that company's. A name the design leaves to {{company_name}} or
 * {{product_name}} stays a variable.
 */
export function brandCopy<T extends { design: EmailDocument; subject: string }>(
  sample: T,
  brand: EmailBrand | null | undefined,
): T {
  if (!brand) return sample;
  const design = withBrandLook(sample.design, brand);
  const mark = wordmarkOf(design.blocks);
  if (!mark) return { ...sample, design };
  const plain = storeBrandText(brand.name);
  // As written, in texts and in the logo's alt: a name isn't a tag to run.
  const name = plain && literalName(plain, design.language);
  const rename = (text: string) =>
    name && !mark.text.includes("{{") ? renamed(text, mark.text, name) : text;
  const blocks = withLogo(
    mapTexts(design.blocks, rename),
    brand,
    name ?? mark.text,
    (b) => b.id === mark.id,
    opaqueHex(design.theme.bodyColor) ?? "#ffffff",
  );
  return { ...sample, subject: rename(sample.subject), design: { ...design, blocks } };
}

/**
 * A section layout for an email of this brand. `accent` is the email's own
 * when its buttons have another color, so a new section fits the email it
 * goes into.
 */
export function brandLayout(
  layout: SectionLayout,
  brand: EmailBrand | null | undefined,
  accent: string | null = accentOf(brand),
): ComponentFragment {
  if (!brand) return layout.build();
  const palette = lookPalette(accent);
  const plain = storeBrandText(brand.name);
  // A layout can't tell which email it goes into. "v2": raw tags also turn an
  // older email's template language on when they are inserted.
  const name = plain && literalName(plain, "v2");
  const band: BandBrand = {
    name: name ?? "Acme",
    logo: brand.logo || (name ? null : DEFAULT_LOGO_URL),
    logoCanvas: brand.logoCanvas ?? null,
    logoAspect: brand.logoAspect ?? null,
  };
  let fragment = isThemedLayout(layout.key)
    ? buildThemedLayout(layout.key, palette, band)!
    : layout.build();
  if (!isThemedLayout(layout.key) && accent)
    fragment = {
      ...fragment,
      blocks: new Recolor(brandPalette(), palette).node(fragment.blocks, {
        was: "#ffffff",
        is: "#ffffff",
      }),
    };
  if (!isThemedLayout(layout.key)) {
    // The sample sender of the plain layouts: its name, and its logo.
    let { blocks } = fragment;
    if (name) blocks = mapTexts(blocks, (text) => renamed(text, "Acme", name));
    if (brand.logo ? logoWidth(brand, 40) > 40 : name)
      blocks = blocks.map(logoAbove) as typeof blocks;
    if (name && !brand.logo) blocks = nameForLogo(blocks, name, palette.ink);
    fragment = {
      ...fragment,
      blocks: withLogo(blocks, brand, name ?? "Logo", isSampleLogo, "#ffffff"),
    };
  }
  return hasFonts(brand)
    ? { ...fragment, blocks: withoutOwnFonts(fragment.blocks, null) }
    : fragment;
}

/**
 * The fields a new button starts with on `paper`: like `sibling`, the email's
 * own button on the same background, else in the brand's color.
 */
export function newButtonLook(
  brand: EmailBrand | null | undefined,
  paper: string,
  sibling?: { backgroundColor: string; textColor: string; borderRadius?: number } | null,
): { backgroundColor: string; textColor: string; borderRadius?: number } | null {
  if (!brand) return null;
  if (sibling) {
    const { backgroundColor, textColor, borderRadius } = sibling;
    return { backgroundColor, textColor, ...(borderRadius === undefined ? {} : { borderRadius }) };
  }
  const accent = accentOf(brand);
  if (!accent) return null;
  // On a band of the brand's own color it would be the band.
  if (contrast(accent, paper) < 1.3 && isDark(paper))
    return { backgroundColor: "#ffffff", textColor: shadeToContrast(accent, "#ffffff", AA) };
  return accentButton(accent, paper);
}
