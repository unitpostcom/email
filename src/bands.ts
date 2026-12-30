// Themed bands — the building blocks of the EMAIL_DESIGN.md system
// (design-guide.ts).
//
// Each builder returns one full-bleed band (a <Section> or top-level <Row>)
// that carries its own 32px side gutter, so an email built from them uses
// `body-padding={0}`.
//
// The look is that of our own emails (docs/product/INTERNAL_EMAIL.md §4b):
// black on white, everything left-aligned, one light card for what the email
// is about, lists as rows with hairlines, one dark card at most. The only
// color besides the brand's is the state word (green, amber, red).
// Every builder takes a BrandPalette, so the same band renders in the
// neutral ink system or in a workspace's brand colours, and its copy, so a
// recipe can fill it with words that fit the email type. layouts.ts registers
// each band (with neutral palette and sample copy) for the editor's Layouts
// rail and design_library; design-guide.ts composes them into whole emails.
//
// No stock-photo URLs here: a band takes its imagery as an argument (the
// sender's own image, a Brand Kit graphic, our hosted icons and neutral
// placeholders from email-assets.ts). The gallery samples pass stock photos.
//
// The openers and the newer sections below (heroBanner … brandSignature)
// come from the 2026-11-06 research (.audit/email-design-2026-11-06): every
// strong email carries ONE visual anchor in its first screen, built from a
// recipe the sender can repeat each send, and no two sections in a row share
// a shape. design-guide.ts names which opener and sections each email type
// uses.

import { newBlockId } from "./blocks";
import { mapOutsideVariables } from "./linear-scans";
import {
  contrastRatio,
  deepensToBrown,
  isDark,
  mix,
  normalizeHex,
  parseColor,
  readableTextOn,
  shadeToContrast,
} from "./color";
import {
  EMAIL_ICON_SIZE,
  emailIconUrl,
  emailPlaceholderUrl,
  type EmailIconName,
  type EmailIconVariant,
} from "./email-assets";

/** Side gutter (px) of every themed band. */
export const BAND_GUTTER = 32;
/** Vertical padding (px) of a content band; adjacent bands sit twice this apart. */
export const BAND_Y = 28;
/** Vertical padding around a card band (callout, offer, closing CTA): cards sit 32px apart, 44px from text bands. */
export const CARD_BAND_Y = 16;
/** Content width (px) the bands are drawn for; images inside a band are this minus both gutters. */
export const BAND_CONTENT_WIDTH = 600;
const INNER = BAND_CONTENT_WIDTH - 2 * BAND_GUTTER;
/** Corners: a card or panel, a picture inside a band, a table. */
export const CARD_RADIUS = 20;
export const PICTURE_RADIUS = 16;
const TABLE_RADIUS = 12;

export type BrandPalette = {
  /** Headings and the strongest text. */
  ink: string;
  /** Body copy. */
  body: string;
  /** Secondary copy, labels. */
  muted: string;
  /** The email card. */
  surface: string;
  /** The backdrop around the card. */
  page: string;
  /** Hairlines and dividers. */
  border: string;
  /** The light card: what the email is about, a code, a note. */
  tint: string;
  /** The brand colour: primary button fill. */
  accent: string;
  /** Button label on `accent`. */
  onAccent: string;
  /** `accent` shaded to read as small text on `surface` (links). */
  accentText: string;
  /** Very light accent wash (a pale panel). */
  accentTint: string;
  accentBorder: string;
  /** Contrast band fill (hero, offer, CTA card); also the gradient's solid fallback. */
  band: string;
  /** Second stop of the gradient hero. */
  bandTo: string;
  onBand: string;
  onBandMuted: string;
  /** Button on a contrast band. */
  bandButton: string;
  bandButtonText: string;
  /** The three state colours, dark enough for small text on `surface` and `tint`. They are the only colour of a plain email. */
  success: string;
  warning: string;
  critical: string;
};

export const NEUTRAL_INK = "#18181b";

/**
 * The palette every themed band draws from. With no accent it is the neutral
 * ink system (the safe default for a workspace with no Brand Kit); with a
 * brand accent, the button, overlines, links, washes and contrast bands all
 * derive from it, and every text colour is chosen to pass contrast on the
 * background it sits on.
 */
export function brandPalette(opts: { accent?: string | null } = {}): BrandPalette {
  const accent = opts.accent && parseColor(opts.accent) ? normalizeHex(opts.accent) : NEUTRAL_INK;
  const neutral = accent === NEUTRAL_INK;
  const surface = "#ffffff";
  // A light brand colour can't carry white text on a contrast band; deepen it.
  // A yellow would come out brown: its bands are ink, its button on them yellow.
  const inkBand = neutral || deepensToBrown(accent);
  const band = inkBand
    ? NEUTRAL_INK
    : isDark(accent) || (contrastRatio(accent, "#ffffff") ?? 0) >= 4.5
      ? accent
      : shadeToContrast(accent, "#ffffff", 4.5);
  const onBand = readableTextOn(band);
  // Secondary text on the band: a softened onBand, unless that drops under AA.
  const softened = onBand === "#ffffff" ? mix(band, "#ffffff", 0.82) : mix(band, NEUTRAL_INK, 0.75);
  const onBandMuted = (contrastRatio(softened, band) ?? 0) >= 4.5 ? softened : onBand;
  return {
    ink: NEUTRAL_INK,
    body: "#3f3f46",
    muted: "#6e6e73",
    surface,
    page: "#f4f4f5",
    border: "#e4e4e7",
    tint: "#f7f7f8",
    accent,
    onAccent: readableTextOn(accent),
    accentText: neutral ? NEUTRAL_INK : shadeToContrast(accent, surface, 4.5),
    accentTint: neutral ? "#f4f4f5" : mix(accent, "#ffffff", 0.92),
    accentBorder: neutral ? "#e4e4e7" : mix(accent, "#ffffff", 0.78),
    band,
    bandTo: inkBand ? "#3f3f46" : mix(band, "#000000", 0.35),
    onBand,
    onBandMuted,
    bandButton: inkBand && !neutral ? accent : onBand === "#ffffff" ? "#ffffff" : NEUTRAL_INK,
    bandButtonText:
      onBand === "#ffffff"
        ? inkBand
          ? NEUTRAL_INK
          : shadeToContrast(band, "#ffffff", 4.5)
        : "#ffffff",
    success: "#086b44",
    warning: "#7d5600",
    critical: "#b42328",
  };
}

export const NEUTRAL_PALETTE: BrandPalette = brandPalette();

/** Who the email is from: the wordmark / logo in the header and the sign-off. */
export type BandBrand = {
  name: string;
  logo?: string | null;
  /**
   * The background the logo needs (the Brand Kit graphic's `canvas`). `dark`
   * (white ink) sits on a small chip in the brand's ink, so it shows on the
   * light header; anything else is placed as is.
   */
  logoCanvas?: "light" | "dark" | "any" | "own" | null;
  /** The logo's width over its height, when known. */
  logoAspect?: number | null;
};

/** From here on a logo is a wordmark: it holds the name, and is sized by its height. */
const isWideLogo = (brand: Pick<BandBrand, "logoAspect">): boolean =>
  (brand.logoAspect ?? 1) >= 1.6;

/** The width of a logo where a square mark is `mark` px. A tall one is at most twice that high. */
export const logoWidth = (brand: Pick<BandBrand, "logoAspect">, mark: number): number =>
  isWideLogo(brand)
    ? Math.min(180, Math.round(Math.max(24, mark * 0.8) * brand.logoAspect!))
    : Math.max(1, Math.round(mark * Math.min(1, 2 * (brand.logoAspect ?? 1))));

/**
 * A chip behind a logo that wouldn't show on the paper. Its border is what
 * keeps the logo off its edge: an image's padding goes around its frame.
 */
export const logoChip = (color: string) => ({
  backgroundColor: color,
  borderRadius: 8,
  border: { width: 6, style: "solid" as const, color },
});
/** A white logo's backing: a chip in the brand's ink. */
const logoBacking = (p: BrandPalette, brand: BandBrand): B =>
  brand.logoCanvas === "dark" ? logoChip(p.ink) : {};

// ------------------------------------------------------------ primitives --

/** A block literal before schema parsing (defaults fill in on parse). */
export type BandBlock = Record<string, unknown>;
type B = BandBlock;
export type Cta = { label: string; href: string };

const id = () => newBlockId();
const textBlock = (t: string, extra: B = {}): B => ({ type: "text", id: id(), text: t, ...extra });
const headingBlock = (t: string, extra: B = {}): B => ({
  type: "heading",
  id: id(),
  text: t,
  ...extra,
});
/**
 * A section's padding is the space around its content: the last block keeps no
 * bottom margin, or the two would stack (uneven space, doubled gaps).
 */
const settle = (children: B[]): B[] =>
  children.map((c, i) =>
    i === children.length - 1 && c.type !== "section" && c.type !== "spacer"
      ? { ...c, marginBottom: 0 }
      : c,
  );
// A band with no vertical padding (tight) spaces with its last block's margin, so that one stays.
const section = (children: B[], extra: B = {}): B => ({
  type: "section",
  id: id(),
  children: extra.paddingY === 0 ? children : settle(children),
  ...extra,
});
const row = (columns: B[], extra: B = {}): B => ({ type: "row", id: id(), columns, ...extra });
const column = (children: B[], width: number, extra: B = {}): B => ({
  type: "column",
  id: id(),
  width,
  children,
  ...extra,
});
const imageBlock = (src: string, alt: string, extra: B = {}): B => ({
  type: "image",
  id: id(),
  src,
  alt,
  align: "left",
  marginBottom: 0,
  ...extra,
});

const band = (children: B[], extra: B = {}): B =>
  section(children, { paddingX: BAND_GUTTER, paddingY: BAND_Y, ...extra });
/**
 * Upper-case a label but leave {{variables}} as written (they're case-sensitive).
 * mapOutsideVariables is label.replace(/(\{\{[^}]*\}\})|([^{]+|\{)/g, …) in linear
 * time: the regex rescanned to the next "}" from every "{{".
 */
export const upperLabel = (label: string): string =>
  mapOutsideVariables(label, (t) => t.toUpperCase());
/** The small line over a title, in plain words: the state, the occasion, the section. */
const overline = (label: string, color: string, extra: B = {}): B =>
  textBlock(label, {
    fontSize: 14,
    fontWeight: "600",
    color,
    marginBottom: 8,
    ...extra,
  });
const h1 = (t: string, color: string, extra: B = {}): B =>
  headingBlock(t, {
    level: 1,
    fontSize: 32,
    fontWeight: "600",
    lineHeight: "1.15",
    letterSpacing: -0.7,
    color,
    marginBottom: 12,
    ...extra,
  });
const h2 = (t: string, color: string, extra: B = {}): B =>
  headingBlock(t, {
    level: 2,
    fontSize: 20,
    fontWeight: "600",
    lineHeight: "1.3",
    letterSpacing: -0.3,
    color,
    marginBottom: 12,
    ...extra,
  });
const lead = (t: string, color: string, extra: B = {}): B =>
  textBlock(t, { fontSize: 17, lineHeight: "1.5", color, marginBottom: 24, ...extra });
const copy = (t: string, color: string, extra: B = {}): B =>
  textBlock(t, { fontSize: 15, lineHeight: "1.6", color, marginBottom: 16, ...extra });
const pill = (cta: Cta, bg: string, fg: string, extra: B = {}): B => ({
  type: "button",
  id: id(),
  text: cta.label,
  href: cta.href,
  align: "left",
  backgroundColor: bg,
  textColor: fg,
  borderRadius: 9999,
  innerPaddingX: 26,
  innerPaddingY: 14,
  fontSize: 16,
  fontWeight: "600",
  marginBottom: 0,
  ...extra,
});
const arrowLink = (cta: Cta, color: string, extra: B = {}): B => ({
  type: "link",
  id: id(),
  text: cta.label,
  href: cta.href,
  align: "left",
  fontSize: 15,
  color,
  underline: false,
  marginBottom: 0,
  customCss: "font-weight: 600",
  ...extra,
});
const icon = (name: EmailIconName, variant: EmailIconVariant, extra: B = {}): B =>
  imageBlock(emailIconUrl(name, variant), "", { width: EMAIL_ICON_SIZE[variant], ...extra });
const listBlock = (items: string[], color: string, extra: B = {}): B => ({
  type: "list",
  id: id(),
  items: items.map((t) => ({ text: t })),
  fontSize: 15,
  lineHeight: "1.6",
  color,
  marginBottom: 16,
  ...extra,
});
/** An icon in the colour of the text: white on a dark card. */
const lineArt = (p: BrandPalette, name: EmailIconName, extra: B = {}): B =>
  icon(name, isDark(p.surface) ? "white" : "ink", { width: EMAIL_ICON_SIZE.ink, ...extra });
/** An icon beside a line of text, level with its first line. */
const lineIcon = (p: BrandPalette, name: EmailIconName): B =>
  column([lineArt(p, name, { width: 20 })], 8, {
    paddingX: 0,
    customCss: "width: 36px; vertical-align: top",
  });
const divider = (color: string): B => ({ type: "divider", id: id(), color, marginBottom: 0 });
const spacer = (height: number): B => ({ type: "spacer", id: id(), height });
// Vertical rhythm uses only what TSX can carry (padding-x / padding-y,
// margin-bottom, <Spacer>): the codec drops per-side padding and margin
// boxes, and agents author these bands as TSX.
/** A band with no vertical padding, wrapped in spacers for uneven space above and below. */
const tight = (children: B[], top: number, bottom: number): B[] => [
  ...(top > 0 ? [spacer(top)] : []),
  band(children, { paddingY: 0 }),
  ...(bottom > 0 ? [spacer(bottom)] : []),
];

/** A hairline inside the gutter. */
const rule = (color: string): B[] => [band([divider(color)], { paddingY: 0 })];
/** A list: a hairline over each row, so one row reads as a list too. */
const ruled = (p: BrandPalette, rows: B[]): B[] => rows.flatMap((r) => [...rule(p.border), r]);

// ---------------------------------------------------------------- bands --

const headerLabel = (label: string, p: BrandPalette): B =>
  textBlock(label, { align: "right", fontSize: 14, color: p.muted, marginBottom: 0 });

/** Logo + brand name on the left, an optional plain label on the right. Without a logo it is the wordmark header. */
export function headerBrand(
  p: BrandPalette,
  brand: BandBrand,
  opts: { label?: string | null } = {},
): B[] {
  const label = opts.label?.trim();
  const wide = Boolean(brand.logo) && isWideLogo(brand);
  const name = (width: number) =>
    column(
      [
        textBlock(brand.name, {
          fontSize: brand.logo ? 16 : 18,
          fontWeight: "600",
          letterSpacing: brand.logo ? -0.16 : -0.36,
          color: p.ink,
          marginBottom: 0,
        }),
      ],
      width,
      {
        paddingX: 0,
        customCss: "vertical-align: middle",
      },
    );
  const columns = [
    ...(brand.logo
      ? [
          column(
            [
              imageBlock(brand.logo, brand.name, {
                width: logoWidth(brand, 28),
                borderRadius: wide ? 0 : 8,
                ...logoBacking(p, brand),
              }),
            ],
            wide ? 100 - (label ? 40 : 0) : 10,
            {
              paddingX: 0,
              customCss: wide
                ? "vertical-align: middle"
                : `vertical-align: middle; width: ${brand.logoCanvas === "dark" ? 52 : 40}px`,
            },
          ),
        ]
      : []),
    ...(wide ? [] : [name((brand.logo ? 90 : 100) - (label ? 40 : 0))]),
    ...(label
      ? [
          column([headerLabel(label, p)], 40, {
            paddingX: 0,
            customCss: "vertical-align: middle; text-align: right",
          }),
        ]
      : []),
  ];
  return [
    row(columns, { paddingX: BAND_GUTTER, paddingY: 24, columnGap: 0, stackOnMobile: false }),
  ];
}

/** The brand name as a wordmark (no logo image), with an optional plain label. */
export function headerWordmark(
  p: BrandPalette,
  brand: BandBrand,
  opts: { label?: string | null } = {},
): B[] {
  return headerBrand(p, { name: brand.name, logo: null }, opts);
}

export type HeroCopy = { overline?: string; title: string; lead: string; cta?: Cta };

export function heroHeadline(p: BrandPalette, c: HeroCopy): B[] {
  return [
    band(
      [
        ...(c.overline ? [overline(c.overline, p.muted)] : []),
        h1(c.title, p.ink),
        lead(c.lead, p.body, c.cta ? {} : { marginBottom: 0 }),
        ...(c.cta ? [pill(c.cta, p.accent, p.onAccent)] : []),
      ],
      { paddingY: 28 },
    ),
  ];
}

function heroOnBand(p: BrandPalette, c: HeroCopy, extra: B): B[] {
  return [
    band(
      [
        ...(c.overline ? [overline(c.overline, p.onBandMuted)] : []),
        h1(c.title, p.onBand),
        lead(c.lead, p.onBandMuted, c.cta ? {} : { marginBottom: 0 }),
        ...(c.cta ? [pill(c.cta, p.bandButton, p.bandButtonText)] : []),
      ],
      { backgroundColor: p.band, paddingY: 44, ...extra },
    ),
  ];
}

export const heroContrast = (p: BrandPalette, c: HeroCopy): B[] => heroOnBand(p, c, {});

/**
 * Solid `band` colour first (Outlook, Yahoo and Outlook.com show only that), the gradient as the `background` shorthand (Gmail Android corrupts inline background-image).
 * The shorthand repeats the solid colour: on its own it resets background-color, and mail apps that "fix" invisible text then see white on nothing and darken the headline.
 */
export const heroGradient = (p: BrandPalette, c: HeroCopy): B[] =>
  heroOnBand(p, c, {
    customCss: `background: ${p.band} linear-gradient(135deg, ${p.band} 0%, ${p.bandTo} 100%)`,
  });

/** The state in its colour, what happened, and one line on what it means. */
export function heroStatus(
  p: BrandPalette,
  c: { state: string; title: string; line: string; tone?: StateTone },
): B[] {
  return [
    band(
      [
        overline(c.state, stateColor(p, c.tone ?? "success")),
        h1(c.title, p.ink),
        lead(c.line, p.body, { marginBottom: 0 }),
      ],
      { paddingY: 28 },
    ),
  ];
}

export type StateTone = "success" | "warning" | "critical" | "neutral";
const stateColor = (p: BrandPalette, tone: StateTone): string =>
  tone === "neutral" ? p.muted : p[tone];

/**
 * The light card: what the email is about by its name (an order, a plan, a
 * file), and under it how that is: a state of one or two words in its colour,
 * then a few plain words. A photo of the thing may stand beside them.
 */
export function statusCard(
  p: BrandPalette,
  c: {
    name: string;
    state?: string;
    tone?: StateTone;
    more?: string;
    image?: { src: string; alt: string };
  },
): B[] {
  const runs = [
    ...(c.state
      ? [{ text: c.state, marks: { bold: true, color: stateColor(p, c.tone ?? "success") } }]
      : []),
    ...(c.more ? [{ text: c.state ? ` · ${c.more}` : c.more }] : []),
  ];
  const words = [
    headingBlock(c.name, {
      level: 3,
      fontSize: 20,
      fontWeight: "600",
      lineHeight: "1.3",
      letterSpacing: -0.3,
      color: p.ink,
      marginBottom: runs.length ? 4 : 0,
    }),
    ...(runs.length
      ? [
          {
            ...textBlock(runs.map((r) => r.text).join(""), {
              fontSize: 15,
              lineHeight: "1.45",
              color: p.body,
              marginBottom: 0,
            }),
            ...(c.state ? { content: runs } : {}),
          },
        ]
      : []),
  ];
  return [
    row(
      c.image
        ? [
            column([imageBlock(c.image.src, c.image.alt, { width: 72, borderRadius: 12 })], 18, {
              paddingX: 0,
              customCss: "width: 92px; vertical-align: middle",
            }),
            column(words, 82, { paddingX: 0, customCss: "vertical-align: middle" }),
          ]
        : [column(words, 100, { paddingX: 0 })],
      {
        insetX: BAND_GUTTER,
        paddingX: 24,
        paddingY: 24,
        columnGap: 0,
        backgroundColor: p.tint,
        border: { radius: CARD_RADIUS },
        stackOnMobile: false,
      },
    ),
  ];
}

export function heroMedia(p: BrandPalette, c: HeroCopy & { image?: string; alt: string }): B[] {
  return [
    ...tight(
      [
        imageBlock(c.image ?? emailPlaceholderUrl("wide"), c.alt, {
          width: INNER,
          borderRadius: PICTURE_RADIUS,
        }),
      ],
      8,
      0,
    ),
    ...heroHeadline(p, c),
  ];
}

export function textBand(
  p: BrandPalette,
  c: { paragraphs: string[]; cta?: Cta; align?: "left" | "center" },
): B[] {
  const align = c.align ?? "left";
  return [
    band([
      ...c.paragraphs.map((t, i) =>
        copy(t, p.body, { align, marginBottom: i === c.paragraphs.length - 1 && !c.cta ? 0 : 16 }),
      ),
      ...(c.cta ? [spacer(8), pill(c.cta, p.accent, p.onAccent, { align })] : []),
    ]),
  ];
}

export function feature(
  p: BrandPalette,
  c: {
    overline?: string;
    title: string;
    body: string;
    bullets?: string[];
    link?: Cta;
    image?: { src: string; alt: string };
  },
): B[] {
  return [
    band([
      ...(c.overline ? [overline(c.overline, p.muted)] : []),
      h2(c.title, p.ink),
      ...(c.image
        ? [
            imageBlock(c.image.src, c.image.alt, {
              width: INNER,
              borderRadius: PICTURE_RADIUS,
              marginBottom: 16,
            }),
          ]
        : []),
      copy(c.body, p.body, !c.bullets?.length && !c.link ? { marginBottom: 0 } : {}),
      ...(c.bullets?.length
        ? [listBlock(c.bullets, p.body, c.link ? {} : { marginBottom: 0 })]
        : []),
      ...(c.link ? [arrowLink(c.link, p.accentText)] : []),
    ]),
  ];
}

export type IconRow = { icon: EmailIconName; title: string; line: string; link?: Cta };

/** A list of a few bold words each with the rest under them. The icon says what a line is about. */
export function iconRows(p: BrandPalette, c: { title?: string; rows: IconRow[] }): B[] {
  const rows = c.rows.map((r) =>
    row(
      [
        lineIcon(p, r.icon),
        column(
          [
            textBlock(r.title, {
              fontSize: 15,
              fontWeight: "600",
              lineHeight: "1.4",
              color: p.ink,
              marginBottom: 2,
            }),
            textBlock(r.line, {
              fontSize: 15,
              lineHeight: "1.5",
              color: p.muted,
              marginBottom: r.link ? 6 : 0,
            }),
            ...(r.link ? [arrowLink(r.link, p.accentText, { fontSize: 15 })] : []),
          ],
          92,
          { paddingX: 0 },
        ),
      ],
      { paddingX: BAND_GUTTER, paddingY: 14, columnGap: 0, stackOnMobile: false },
    ),
  );
  return [...listTitle(p, c.title), ...ruled(p, rows), spacer(14)];
}

/** The name of a list, over its first hairline. */
const listTitle = (p: BrandPalette, title?: string): B[] =>
  title ? tight([h2(title, p.ink, { marginBottom: 14 })], 20, 0) : [spacer(14)];

export function stats(p: BrandPalette, c: { items: { value: string; label: string }[] }): B[] {
  const w = Math.floor(100 / c.items.length);
  return [
    row(
      c.items.map((s, i) =>
        column(
          [
            headingBlock(s.value, {
              level: 3,
              fontSize: 26,
              fontWeight: "600",
              lineHeight: "1.15",
              letterSpacing: -0.5,
              align: "center",
              color: p.ink,
              marginBottom: 4,
            }),
            textBlock(s.label, { fontSize: 13, align: "center", color: p.muted, marginBottom: 0 }),
          ],
          i === c.items.length - 1 ? 100 - w * (c.items.length - 1) : w,
          { paddingX: 4 },
        ),
      ),
      {
        insetX: BAND_GUTTER,
        paddingX: 12,
        paddingY: 24,
        columnGap: 8,
        backgroundColor: p.tint,
        border: { radius: CARD_RADIUS },
        stackOnMobile: false,
      },
    ),
    spacer(16),
  ];
}

export type SummaryLine = { label: string; value: string };

/**
 * A receipt: its name, then a bordered table with one Row per line, closed by
 * the total on a filled line. Never the labels in one column and the values in
 * the other: one label that wraps on a phone then pushes every value below it
 * out of step (a receipt read "Tax … $84.00", 2026-12-23).
 */
export function summary(
  p: BrandPalette,
  c: { heading?: string; meta?: string; lines: SummaryLine[]; total?: SummaryLine },
): B[] {
  const edge = `1px solid ${p.border}`;
  const line = (l: SummaryLine, i: number, strong: boolean) => {
    const first = i === 0;
    const last = strong || (!c.total && i === c.lines.length - 1);
    const look = {
      fontSize: 15,
      lineHeight: "1.4",
      ...(strong ? { fontWeight: "600" } : {}),
      marginBottom: 0,
    };
    const r = TABLE_RADIUS;
    return row(
      [
        column([textBlock(l.label, { ...look, color: strong ? p.ink : p.muted })], 56, {
          paddingX: 0,
        }),
        column([textBlock(l.value, { ...look, align: "right", color: p.ink })], 44, {
          paddingX: 0,
        }),
      ],
      {
        insetX: BAND_GUTTER,
        paddingX: 16,
        paddingY: strong ? 16 : 13,
        columnGap: 8,
        stackOnMobile: false,
        ...(strong ? { backgroundColor: p.tint } : {}),
        customCss: `border: ${edge}${first ? "" : "; border-top: 0"}; border-radius: ${first ? `${r}px ${r}px` : "0 0"} ${last ? `${r}px ${r}px` : "0 0"}`,
      },
    );
  };
  return [
    ...(c.heading
      ? [
          spacer(28),
          row(
            [
              column([h2(c.heading, p.ink, { marginBottom: 0 })], c.meta ? 62 : 100, {
                paddingX: 0,
                customCss: "vertical-align: middle",
              }),
              ...(c.meta
                ? [
                    column(
                      [
                        textBlock(c.meta, {
                          align: "right",
                          fontSize: 14,
                          color: p.muted,
                          marginBottom: 0,
                        }),
                      ],
                      38,
                      { paddingX: 0, customCss: "vertical-align: middle" },
                    ),
                  ]
                : []),
            ],
            { paddingX: BAND_GUTTER, paddingY: 0, columnGap: 8, stackOnMobile: false },
          ),
          spacer(14),
        ]
      : [spacer(12)]),
    ...c.lines.map((l, i) => line(l, i, false)),
    ...(c.total ? [line(c.total, c.lines.length, true)] : []),
    spacer(16),
  ];
}

/** A code to type, in the middle of the light card. */
export function codeCard(p: BrandPalette, c: { label?: string; code: string; note?: string }): B[] {
  return [
    band(
      [
        section(
          [
            ...(c.label
              ? [
                  textBlock(c.label, {
                    align: "center",
                    fontSize: 14,
                    color: p.muted,
                    marginBottom: 8,
                  }),
                ]
              : []),
            headingBlock(c.code, {
              level: 2,
              align: "center",
              fontSize: 40,
              fontWeight: "600",
              lineHeight: "1.15",
              letterSpacing: 4,
              color: p.ink,
              marginBottom: 8,
            }),
            ...(c.note
              ? [
                  textBlock(c.note, {
                    align: "center",
                    fontSize: 14,
                    color: p.muted,
                    marginBottom: 0,
                  }),
                ]
              : []),
          ],
          {
            backgroundColor: p.tint,
            paddingX: 16,
            paddingY: 26,
            border: { radius: CARD_RADIUS },
          },
        ),
      ],
      { paddingY: 0 },
    ),
    spacer(28),
  ];
}

export function callout(
  p: BrandPalette,
  c: { overline?: string; title: string; body: string; link?: Cta },
): B[] {
  return [
    band(
      [
        section(
          [
            ...(c.overline ? [overline(c.overline, p.muted, { marginBottom: 4 })] : []),
            headingBlock(c.title, {
              level: 3,
              fontSize: 17,
              fontWeight: "600",
              lineHeight: "1.4",
              color: p.ink,
              marginBottom: 6,
            }),
            copy(c.body, p.body, { marginBottom: c.link ? 12 : 0 }),
            ...(c.link ? [arrowLink(c.link, p.accentText)] : []),
          ],
          {
            backgroundColor: p.tint,
            paddingX: 24,
            paddingY: 24,
            border: { radius: CARD_RADIUS },
          },
        ),
      ],
      { paddingY: CARD_BAND_Y },
    ),
  ];
}

export function offer(
  p: BrandPalette,
  c: { overline?: string; title: string; line?: string; code?: string; cta: Cta; terms?: string },
): B[] {
  return [
    band(
      [
        section(
          [
            ...(c.overline ? [overline(c.overline, p.onBandMuted)] : []),
            headingBlock(c.title, {
              level: 2,
              fontSize: 34,
              fontWeight: "600",
              lineHeight: "1.15",
              letterSpacing: -0.7,
              color: p.onBand,
              marginBottom: 12,
            }),
            ...(c.line
              ? [
                  textBlock(c.line, {
                    fontSize: 15,
                    lineHeight: "1.55",
                    color: p.onBandMuted,
                    marginBottom: c.code ? 16 : 20,
                  }),
                ]
              : []),
            ...(c.code
              ? [
                  textBlock(c.code, {
                    fontSize: 17,
                    fontWeight: "600",
                    letterSpacing: 1,
                    color: p.onBand,
                    marginBottom: 20,
                    customCss: `display: inline-block; padding: 7px 16px; border: 1px solid ${mix(p.band, p.onBand, 0.35)}; border-radius: 10px`,
                  }),
                ]
              : []),
            pill(c.cta, p.bandButton, p.bandButtonText),
          ],
          {
            backgroundColor: p.band,
            paddingX: 32,
            paddingY: 36,
            border: { radius: CARD_RADIUS },
          },
        ),
        ...(c.terms
          ? [
              spacer(12),
              textBlock(c.terms, {
                fontSize: 13,
                color: p.muted,
                marginBottom: 0,
              }),
            ]
          : []),
      ],
      { paddingY: CARD_BAND_Y },
    ),
  ];
}

/** The facts of a thing (when, where, with whom): an icon, the fact's name, the fact. */
export function eventDetails(
  p: BrandPalette,
  c: { title?: string; rows: { icon: EmailIconName; label: string; value: string }[]; link?: Cta },
): B[] {
  const rows = c.rows.map((r) =>
    row(
      [
        lineIcon(p, r.icon),
        column(
          [
            textBlock(r.label, {
              fontSize: 15,
              fontWeight: "600",
              lineHeight: "1.4",
              color: p.ink,
              marginBottom: 2,
            }),
            textBlock(r.value, { fontSize: 15, lineHeight: "1.5", color: p.body, marginBottom: 0 }),
          ],
          92,
          { paddingX: 0 },
        ),
      ],
      { paddingX: BAND_GUTTER, paddingY: 14, columnGap: 0, stackOnMobile: false },
    ),
  );
  return [
    ...listTitle(p, c.title ?? "Details"),
    ...ruled(p, rows),
    ...(c.link ? tight([arrowLink(c.link, p.accentText)], 8, 16) : [spacer(14)]),
  ];
}

export type ProductTile = { name: string; price: string; href: string; image?: string };

export function products(p: BrandPalette, c: { items: [ProductTile, ProductTile] }): B[] {
  const tile = (t: ProductTile) =>
    column(
      [
        imageBlock(t.image ?? emailPlaceholderUrl("square"), t.name, {
          width: (INNER - 16) / 2,
          borderRadius: 12,
          marginBottom: 12,
        }),
        textBlock(t.name, { fontSize: 15, fontWeight: "600", color: p.ink, marginBottom: 2 }),
        textBlock(t.price, { fontSize: 14, color: p.muted, marginBottom: 8 }),
        arrowLink({ label: "Shop →", href: t.href }, p.accentText, { fontSize: 14 }),
      ],
      50,
      { paddingX: 0 },
    );
  return [
    row(c.items.map(tile), {
      paddingX: BAND_GUTTER,
      paddingY: 8,
      columnGap: 16,
      stackOnMobile: false,
    }),
  ];
}

export function ctaContrast(p: BrandPalette, c: { title: string; line?: string; cta: Cta }): B[] {
  return [
    band(
      [
        section(
          [
            headingBlock(c.title, {
              level: 2,
              fontSize: 24,
              fontWeight: "600",
              lineHeight: "1.25",
              letterSpacing: -0.4,
              color: p.onBand,
              marginBottom: 8,
            }),
            ...(c.line
              ? [
                  textBlock(c.line, {
                    fontSize: 15,
                    color: p.onBandMuted,
                    marginBottom: 20,
                  }),
                ]
              : []),
            pill(c.cta, p.bandButton, p.bandButtonText),
          ],
          { backgroundColor: p.band, paddingX: 32, paddingY: 36, border: { radius: CARD_RADIUS } },
        ),
      ],
      { paddingY: CARD_BAND_Y },
    ),
  ];
}

export function buttonBand(
  p: BrandPalette,
  c: { cta: Cta; align?: "left" | "center"; note?: string },
): B[] {
  return tight(
    [
      pill(c.cta, p.accent, p.onAccent, {
        align: c.align ?? "left",
        marginBottom: c.note ? 16 : 0,
      }),
      ...(c.note
        ? [
            textBlock(c.note, {
              align: c.align ?? "left",
              fontSize: 14,
              lineHeight: "1.55",
              color: p.muted,
              marginBottom: 0,
            }),
          ]
        : []),
    ],
    24,
    16,
  );
}

export function signoff(
  p: BrandPalette,
  c: { help: string; signature?: string; small?: string },
): B[] {
  return [
    spacer(12),
    ...rule(p.border),
    band([
      copy(c.help, p.body, { marginBottom: c.signature || c.small ? 8 : 0 }),
      ...(c.signature ? [copy(c.signature, p.muted, { marginBottom: c.small ? 8 : 0 })] : []),
      ...(c.small
        ? [
            textBlock(c.small, {
              fontSize: 13,
              lineHeight: "1.55",
              color: p.muted,
              marginBottom: 0,
            }),
          ]
        : []),
    ]),
  ];
}

// ============================================================== openers ==
//
// The first screen. Each opener is one repeatable recipe for the email's
// visual anchor (design-guide.ts EMAIL_OPENERS says which type uses which):
//   heroBanner    rounded campaign art, then the headline
//   heroPanel     a rounded colour panel: small label, big title, art inside
//   heroPoster    a big title on a rounded colour panel, no image needed
//   heroMasthead  a newsletter's fixed nameplate with the issue line
//   heroSpot      one round image (or icon), title, subtitle, hairline
//   heroSplit     a colour band with the headline beside a picture
//   heroPhoto     a photo bleeding to the card's edges over a colour-matched band
// Images are cropped to their frame at the source (fixed width and ratio in the
// URL): object-fit and CSS backgrounds don't survive classic Outlook.

/** An image a band places: the source, what it shows, and an optional link. */
export type BandImage = { src: string; alt: string; href?: string };

/** The serif stack (EMAIL_DESIGN.md): mastheads, essays, editorial titles. */
export const SERIF_STACK = "Georgia, 'Times New Roman', Times, serif";

/** Inner width of a panel (a card inside the band gutter with its own 32px padding). */
const PANEL_INNER = INNER - 64;

const linked = (img: BandImage): B => (img.href ? { href: img.href } : {});

export type PanelTone = "vivid" | "wash" | "ink";

/**
 * The colours of a panel, one flat colour each. `vivid`: the brand band, light
 * text. `wash`: a pale wash of the brand, ink text. `ink`: near-black whatever
 * the brand (events, launches at night), light text.
 */
export function panelColors(p: BrandPalette, tone: PanelTone) {
  const neutral = p.accent === NEUTRAL_INK;
  if (tone === "ink") {
    const bg = NEUTRAL_INK;
    // The brand's button stands out on near-black; with no brand, or with one
    // as dark as the panel, it is white.
    const white = (contrastRatio(p.accent, bg) ?? 1) < 1.3;
    return {
      bg,
      ink: "#ffffff",
      body: "#d4d4d8",
      button: white ? "#ffffff" : p.accent,
      buttonText: white ? p.accent : p.onAccent,
    };
  }
  if (tone === "wash") {
    return {
      bg: neutral ? "#f4f4f5" : mix(p.accent, "#ffffff", 0.88),
      ink: p.ink,
      body: p.body,
      button: p.accent,
      buttonText: p.onAccent,
    };
  }
  return {
    bg: p.band,
    ink: p.onBand,
    body: p.onBandMuted,
    button: p.bandButton,
    buttonText: p.bandButtonText,
  };
}

/** Rounded campaign art inside the gutter, then the headline, a line and a button (`align` centres them). */
export function heroBanner(
  p: BrandPalette,
  c: HeroCopy & { image: BandImage; align?: "left" | "center" },
): B[] {
  const align = c.align ?? "left";
  return [
    ...tight(
      [
        imageBlock(c.image.src, c.image.alt, {
          width: INNER,
          borderRadius: PICTURE_RADIUS,
          ...linked(c.image),
        }),
      ],
      8,
      0,
    ),
    band(
      [
        ...(c.overline ? [overline(c.overline, p.muted, { align })] : []),
        h1(c.title, p.ink, { align }),
        lead(c.lead, p.body, { align, ...(c.cta ? {} : { marginBottom: 0 }) }),
        ...(c.cta ? [pill(c.cta, p.accent, p.onAccent, { align })] : []),
      ],
      { paddingY: 28 },
    ),
  ];
}

/**
 * A rounded colour panel inside the gutter: a small label (date, issue, state),
 * a big title, a line, an optional button, and optional art inside the panel
 * (below the words, or above them with `imageFirst` for a date-first event
 * poster). The cover of a monthly update, a digest or a launch.
 */
export function heroPanel(
  p: BrandPalette,
  c: {
    label?: string;
    title: string;
    lead?: string;
    cta?: Cta;
    image?: BandImage;
    imageFirst?: boolean;
    tone?: PanelTone;
    align?: "left" | "center";
    /** A photo behind the words (Section backgroundImage, 0.6.0). Pick a dark or quiet one: the text is the tone's light text, and the tone's colour is the fallback. */
    photo?: BandImage;
  },
): B[] {
  const t = panelColors(p, c.tone ?? "vivid");
  const align = c.align ?? "left";
  const words: B[] = [
    ...(c.label ? [overline(c.label, t.body, { align })] : []),
    h1(c.title, t.ink, {
      align,
      fontSize: 34,
      marginBottom: c.lead || c.cta ? 12 : 0,
    }),
    ...(c.lead ? [lead(c.lead, t.body, { align, marginBottom: c.cta ? 24 : 0 })] : []),
    ...(c.cta ? [pill(c.cta, t.button, t.buttonText, { align })] : []),
  ];
  const art = c.image
    ? imageBlock(c.image.src, c.image.alt, {
        width: PANEL_INNER,
        borderRadius: 12,
        align,
        ...linked(c.image),
      })
    : null;
  const children = !art
    ? words
    : c.imageFirst
      ? [{ ...art, marginBottom: 24 }, ...words]
      : [...words, spacer(28), art];
  const surface = c.photo
    ? {
        backgroundImage: {
          src: c.photo.src,
          size: "cover",
          position: "center",
          repeat: "no-repeat",
        },
      }
    : {};
  return [
    band(
      [
        section(children, {
          backgroundColor: t.bg,
          ...surface,
          paddingX: 32,
          paddingY: c.photo ? 56 : 36,
          border: { radius: CARD_RADIUS },
        }),
      ],
      {
        paddingY: 8,
      },
    ),
  ];
}

/**
 * A rounded panel inset in the gutter with the words on one side and a picture
 * on the other (Row insetX, 0.6.0): a small label, a big title, a line and a button
 * beside a product shot or render. Stacks on phones, words first. The cover of
 * a monthly roundup or a launch.
 */
export function heroSplitPanel(
  p: BrandPalette,
  c: {
    label?: string;
    title: string;
    lead?: string;
    cta?: Cta;
    image: BandImage;
    tone?: PanelTone;
  },
): B[] {
  const t = panelColors(p, c.tone ?? "vivid");
  return [
    spacer(8),
    row(
      [
        column(
          [
            ...(c.label ? [overline(c.label, t.body)] : []),
            h1(c.title, t.ink, {
              fontSize: 30,
              marginBottom: c.lead || c.cta ? 12 : 0,
            }),
            ...(c.lead
              ? [lead(c.lead, t.body, { fontSize: 15, marginBottom: c.cta ? 20 : 0 })]
              : []),
            ...(c.cta ? [pill(c.cta, t.button, t.buttonText)] : []),
          ],
          56,
          { paddingX: 0, customCss: "vertical-align: middle" },
        ),
        column(
          [
            imageBlock(c.image.src, c.image.alt, {
              width: 196,
              borderRadius: 12,
              ...linked(c.image),
            }),
          ],
          44,
          { paddingX: 0, customCss: "vertical-align: middle" },
        ),
      ],
      {
        insetX: BAND_GUTTER,
        paddingX: 28,
        paddingY: 32,
        columnGap: 20,
        backgroundColor: t.bg,
        border: { radius: CARD_RADIUS },
      },
    ),
    spacer(8),
  ];
}

/**
 * A typographic poster: a big title on a panel in the brand's band
 * colour. Carries the first screen with no image at all: announcements,
 * loyalty, a sale, a statement.
 */
export function heroPoster(
  p: BrandPalette,
  c: {
    overline?: string;
    title: string;
    line?: string;
    cta?: Cta;
    /** A dark, quiet photo or texture behind the poster (Section backgroundImage, 0.6.0); the band colour is the fallback. */
    photo?: BandImage;
  },
): B[] {
  return [
    band(
      [
        section(
          [
            ...(c.overline ? [overline(c.overline, p.onBandMuted, { marginBottom: 12 })] : []),
            h1(c.title, p.onBand, {
              fontSize: 40,
              lineHeight: "1.1",
              letterSpacing: -1,
              marginBottom: c.line || c.cta ? 14 : 0,
            }),
            ...(c.line ? [lead(c.line, p.onBandMuted, { marginBottom: c.cta ? 28 : 0 })] : []),
            ...(c.cta ? [pill(c.cta, p.bandButton, p.bandButtonText)] : []),
          ],
          {
            backgroundColor: p.band,
            ...(c.photo
              ? {
                  backgroundImage: {
                    src: c.photo.src,
                    size: "cover",
                    position: "center",
                    repeat: "no-repeat",
                  },
                }
              : {}),
            paddingX: 32,
            paddingY: 48,
            border: { radius: CARD_RADIUS },
          },
        ),
      ],
      { paddingY: 8 },
    ),
  ];
}

/**
 * A newsletter's nameplate: optional masthead art, the publication's name set
 * large (serif for an editorial letter), a tagline, then the issue line
 * between two rules. The fixed frame a recurring email is recognised by; the
 * issue's own headline follows as the H1.
 */
export function heroMasthead(
  p: BrandPalette,
  c: {
    name: string;
    tagline?: string;
    issue: string;
    date?: string;
    image?: BandImage;
    serif?: boolean;
  },
): B[] {
  const type = c.serif
    ? { fontFamily: SERIF_STACK, fontWeight: "400", letterSpacing: -1.2 }
    : { fontWeight: "600", letterSpacing: -1.6 };
  const cell = (t: string, align: "left" | "right") =>
    textBlock(t, {
      align,
      fontSize: 14,
      color: align === "left" ? p.ink : p.muted,
      marginBottom: 0,
    });
  return [
    // The masthead usually opens the email, so its art keeps the card's top padding.
    ...(c.image
      ? tight(
          [
            imageBlock(c.image.src, c.image.alt, {
              width: INNER,
              borderRadius: PICTURE_RADIUS,
              ...linked(c.image),
            }),
          ],
          32,
          0,
        )
      : []),
    band(
      [
        textBlock(c.name, {
          align: "center",
          fontSize: 46,
          lineHeight: "1.05",
          color: p.ink,
          marginBottom: c.tagline ? 10 : 0,
          ...type,
        }),
        ...(c.tagline
          ? [
              textBlock(c.tagline, {
                align: "center",
                fontSize: 15,
                color: p.muted,
                marginBottom: 0,
                ...(c.serif ? { fontFamily: SERIF_STACK, customCss: "font-style: italic" } : {}),
              }),
            ]
          : []),
      ],
      { paddingY: c.image ? 24 : 32 },
    ),
    ...rule(p.border),
    row(
      [
        column([cell(c.issue, "left")], 50, { paddingX: 0 }),
        column([cell(c.date ?? " ", "right")], 50, { paddingX: 0 }),
      ],
      { paddingX: BAND_GUTTER, paddingY: 12, columnGap: 0, stackOnMobile: false },
    ),
    ...rule(p.border),
  ];
}

/**
 * One spot (a round or rounded picture, or an icon when there's no
 * art), a big title, a quiet subtitle (the month, the occasion) and a
 * hairline. A calm cover for monthly letters, welcomes and gentle news.
 */
export function heroSpot(
  p: BrandPalette,
  c: {
    image?: BandImage & { size?: number; round?: boolean };
    icon?: EmailIconName;
    title: string;
    subtitle?: string;
    lead?: string;
    cta?: Cta;
    rule?: boolean;
  },
): B[] {
  const size = c.image?.size ?? 168;
  const visual = c.image
    ? [
        imageBlock(c.image.src, c.image.alt, {
          width: size,
          borderRadius: c.image.round === false ? 24 : size / 2,
          marginBottom: 24,
          ...linked(c.image),
        }),
      ]
    : c.icon
      ? [lineArt(p, c.icon, { width: 32, marginBottom: 20 })]
      : [];
  return [
    band(
      [
        ...visual,
        h1(c.title, p.ink, {
          fontSize: 34,
          marginBottom: c.subtitle ? 8 : c.lead || c.cta ? 12 : 0,
        }),
        ...(c.subtitle
          ? [
              textBlock(c.subtitle, {
                fontSize: 15,
                color: p.muted,
                marginBottom: c.lead || c.cta ? 20 : 0,
              }),
            ]
          : []),
        ...(c.lead ? [lead(c.lead, p.body, { marginBottom: c.cta ? 24 : 0 })] : []),
        ...(c.cta ? [pill(c.cta, p.accent, p.onAccent)] : []),
      ],
      { paddingY: 36 },
    ),
    ...(c.rule === false ? [] : rule(p.border)),
  ];
}

/**
 * A colour band, edge to edge: the headline, line and button on one side, a
 * rounded picture on the other. Stacks on phones, words first. Webinars,
 * reports, B2B news.
 */
export function heroSplit(
  p: BrandPalette,
  c: HeroCopy & { image: BandImage; tone?: "band" | "tint" },
): B[] {
  const dark = c.tone !== "tint";
  const bg = dark ? p.band : p.accentTint;
  const ink = dark ? p.onBand : p.ink;
  const body = dark ? p.onBandMuted : p.body;
  return [
    row(
      [
        column(
          [
            ...(c.overline ? [overline(c.overline, dark ? p.onBandMuted : p.muted)] : []),
            h1(c.title, ink, { fontSize: 30 }),
            lead(c.lead, body, c.cta ? { fontSize: 15 } : { fontSize: 15, marginBottom: 0 }),
            ...(c.cta
              ? [pill(c.cta, dark ? p.bandButton : p.accent, dark ? p.bandButtonText : p.onAccent)]
              : []),
          ],
          56,
          { paddingX: 0, customCss: "vertical-align: middle" },
        ),
        column(
          [
            imageBlock(c.image.src, c.image.alt, {
              width: 216,
              borderRadius: 14,
              ...linked(c.image),
            }),
          ],
          44,
          {
            paddingX: 0,
            customCss: "vertical-align: middle",
          },
        ),
      ],
      { paddingX: BAND_GUTTER, paddingY: 40, columnGap: 24, backgroundColor: bg },
    ),
  ];
}

/**
 * A photo bleeding to the card's edges, then the headline on a band of the
 * brand colour (or on the card). Put it under the header: the card's top
 * corners are rounded and the photo's are square. Promos, launches, recaps.
 */
export function heroPhoto(
  p: BrandPalette,
  c: HeroCopy & { image: BandImage; tone?: "band" | "surface" },
): B[] {
  const onBand = c.tone !== "surface";
  return [
    section(
      [imageBlock(c.image.src, c.image.alt, { width: BAND_CONTENT_WIDTH, ...linked(c.image) })],
      { paddingX: 0, paddingY: 0 },
    ),
    band(
      [
        ...(c.overline ? [overline(c.overline, onBand ? p.onBandMuted : p.muted)] : []),
        h1(c.title, onBand ? p.onBand : p.ink),
        lead(c.lead, onBand ? p.onBandMuted : p.body, c.cta ? {} : { marginBottom: 0 }),
        ...(c.cta
          ? [pill(c.cta, onBand ? p.bandButton : p.accent, onBand ? p.bandButtonText : p.onAccent)]
          : []),
      ],
      { paddingY: 36, ...(onBand ? { backgroundColor: p.band } : {}) },
    ),
  ];
}

/** The logo (or wordmark) centred, with an optional small line under it (issue, date, "Your monthly letter"). */
export function headerCentered(
  p: BrandPalette,
  brand: BandBrand,
  opts: { line?: string | null } = {},
): B[] {
  const line = opts.line?.trim();
  return [
    band(
      [
        brand.logo
          ? imageBlock(brand.logo, brand.name, {
              width: logoWidth(brand, 36),
              borderRadius: isWideLogo(brand) ? 0 : 10,
              align: "center",
              marginBottom: line ? 8 : 0,
              ...logoBacking(p, brand),
            })
          : textBlock(brand.name, {
              align: "center",
              fontSize: 20,
              fontWeight: "600",
              letterSpacing: -0.4,
              color: p.ink,
              marginBottom: line ? 4 : 0,
            }),
        ...(line
          ? [
              textBlock(line, {
                align: "center",
                fontSize: 14,
                color: p.muted,
                marginBottom: 0,
              }),
            ]
          : []),
      ],
      { paddingY: 24 },
    ),
  ];
}

// ============================================================= sections ==

/** Who wrote it: a round photo, the name and a meta line (date, read time), and an optional link on the right. */
export function byline(
  p: BrandPalette,
  c: { image?: string; name: string; meta: string; link?: Cta },
): B[] {
  return [
    row(
      [
        ...(c.image
          ? [
              column([imageBlock(c.image, c.name, { width: 40, borderRadius: 20 })], 10, {
                paddingX: 0,
                customCss: "width: 52px; vertical-align: middle",
              }),
            ]
          : []),
        column(
          [
            textBlock(c.name, { fontSize: 14, fontWeight: "600", color: p.ink, marginBottom: 2 }),
            textBlock(c.meta, { fontSize: 13, color: p.muted, marginBottom: 0 }),
          ],
          c.link ? 45 : 90,
          { paddingX: 0, customCss: "vertical-align: middle" },
        ),
        ...(c.link
          ? [
              column([arrowLink(c.link, p.accentText, { align: "right", fontSize: 14 })], 45, {
                paddingX: 0,
                customCss: "vertical-align: middle",
              }),
            ]
          : []),
      ],
      { paddingX: BAND_GUTTER, paddingY: 20, columnGap: 0, stackOnMobile: false },
    ),
  ];
}

/** "In this issue": a numbered list of what's inside, each with an optional meta (read time, section). */
export function contents(
  p: BrandPalette,
  c: { title?: string; items: { title: string; meta?: string }[] },
): B[] {
  return [
    band([
      h2(c.title ?? "In this issue", p.ink),
      {
        type: "list",
        id: id(),
        ordered: true,
        items: c.items.map((it) =>
          it.meta
            ? {
                text: `${it.title} · ${it.meta}`,
                content: [
                  { text: it.title, marks: { bold: true } },
                  { text: ` · ${it.meta}`, marks: { color: p.muted } },
                ],
              }
            : { text: it.title, content: [{ text: it.title, marks: { bold: true } }] },
        ),
        fontSize: 15,
        lineHeight: "1.8",
        color: p.ink,
        marginBottom: 0,
      },
    ]),
  ];
}

export type Story = {
  image: string;
  alt?: string;
  overline?: string;
  title: string;
  line: string;
  href: string;
};

/** Secondary stories: a rounded thumbnail beside a small label, linked title and line, a hairline over each. Stays side by side on phones. */
export function storyRows(p: BrandPalette, c: { title?: string; items: Story[] }): B[] {
  const one = (s: Story): B =>
    row(
      [
        column(
          [imageBlock(s.image, s.alt ?? s.title, { width: 152, borderRadius: 10, href: s.href })],
          32,
          { paddingX: 0, customCss: "vertical-align: top" },
        ),
        column(
          [
            ...(s.overline ? [overline(s.overline, p.muted, { marginBottom: 4 })] : []),
            {
              type: "link",
              id: id(),
              text: s.title,
              href: s.href,
              fontSize: 17,
              color: p.ink,
              underline: false,
              marginBottom: 6,
              customCss: "font-weight: 600; line-height: 1.35",
            },
            textBlock(s.line, { fontSize: 14, lineHeight: "1.55", color: p.body, marginBottom: 0 }),
          ],
          68,
          { paddingX: 0, customCss: "vertical-align: top" },
        ),
      ],
      { paddingX: BAND_GUTTER, paddingY: 16, columnGap: 20, stackOnMobile: false },
    );
  return [
    ...(c.title ? tight([h2(c.title, p.ink, { marginBottom: 14 })], 20, 0) : [spacer(12)]),
    ...c.items.flatMap((s) => [...rule(p.border), one(s)]),
    spacer(12),
  ];
}

/** A picture on one side, small label + title + paragraph + link on the other; `flip` puts the picture right. Alternate rows for rhythm. */
export function mediaRow(
  p: BrandPalette,
  c: {
    image: BandImage;
    overline?: string;
    title: string;
    body: string;
    link?: Cta;
    flip?: boolean;
    tone?: "tint";
  },
): B[] {
  const pic = column(
    [imageBlock(c.image.src, c.image.alt, { width: 248, borderRadius: 12, ...linked(c.image) })],
    48,
    { paddingX: 0, customCss: "vertical-align: middle" },
  );
  const words = column(
    [
      ...(c.overline ? [overline(c.overline, p.muted)] : []),
      headingBlock(c.title, {
        level: 3,
        fontSize: 20,
        lineHeight: "1.3",
        letterSpacing: -0.3,
        color: p.ink,
        marginBottom: 8,
      }),
      copy(c.body, p.body, c.link ? { marginBottom: 12 } : { marginBottom: 0 }),
      ...(c.link ? [arrowLink(c.link, p.accentText)] : []),
    ],
    52,
    { paddingX: 0, customCss: "vertical-align: middle" },
  );
  return [
    row(c.flip ? [words, pic] : [pic, words], {
      paddingX: BAND_GUTTER,
      paddingY: c.tone ? 32 : 20,
      columnGap: 24,
      ...(c.tone ? { backgroundColor: p.tint } : {}),
    }),
  ];
}

export type Card = {
  image?: BandImage;
  icon?: EmailIconName;
  overline?: string;
  title: string;
  line: string;
  link?: Cta;
};

/** Vertical space that keeps a band's tint (a plain <Spacer> would be card-coloured). */
const gap = (height: number, bg?: string): B =>
  bg
    ? section([spacer(height)], { paddingX: 0, paddingY: 0, backgroundColor: bg })
    : spacer(height);

/** Two cards side by side: picture (or icon), small label, title, two lines, a link. Two pictures stay side by side on phones; words alone stack. Optionally on a tinted band. */
export function cards(
  p: BrandPalette,
  c: { title?: string; items: [Card, Card]; tone?: "tint" },
): B[] {
  const w = (INNER - 20) / 2;
  const bg = c.tone ? p.tint : undefined;
  const card = (k: Card) =>
    column(
      [
        ...(k.image
          ? [
              imageBlock(k.image.src, k.image.alt, {
                width: w,
                borderRadius: 12,
                marginBottom: 14,
                ...linked(k.image),
              }),
            ]
          : []),
        ...(!k.image && k.icon ? [lineArt(p, k.icon, { marginBottom: 12 })] : []),
        ...(k.overline ? [overline(k.overline, p.muted, { marginBottom: 4 })] : []),
        headingBlock(k.title, {
          level: 3,
          fontSize: 17,
          lineHeight: "1.35",
          color: p.ink,
          marginBottom: 6,
        }),
        textBlock(k.line, {
          fontSize: 14,
          lineHeight: "1.55",
          color: p.body,
          marginBottom: k.link ? 10 : 0,
        }),
        ...(k.link ? [arrowLink(k.link, p.accentText, { fontSize: 14 })] : []),
      ],
      50,
      { paddingX: 0, customCss: "vertical-align: top" },
    );
  return [
    gap(bg ? 32 : 28, bg),
    ...(c.title
      ? [
          band([h2(c.title, p.ink, { marginBottom: 20 })], {
            paddingY: 0,
            ...(bg ? { backgroundColor: bg } : {}),
          }),
        ]
      : []),
    row(c.items.map(card), {
      paddingX: BAND_GUTTER,
      paddingY: 0,
      columnGap: 20,
      // A picture as wide as half the card leaves a hole beside it once stacked.
      ...(c.items.every((k) => k.image) ? { stackOnMobile: false } : {}),
      ...(bg ? { backgroundColor: bg } : {}),
    }),
    gap(bg ? 32 : 28, bg),
  ];
}

/** Two or three pictures in a row, each with an optional caption: a collection, a recap, a gallery. Stays side by side on phones. */
export function gallery(p: BrandPalette, c: { images: (BandImage & { caption?: string })[] }): B[] {
  const n = c.images.length;
  const gapPx = 12;
  const w = Math.floor((INNER - gapPx * (n - 1)) / n);
  // The same share for each: a wider last one stands taller than its neighbours.
  const pct = 100 / n;
  return [
    row(
      c.images.map((img) =>
        column(
          [
            imageBlock(img.src, img.alt, {
              width: w,
              borderRadius: 10,
              marginBottom: img.caption ? 8 : 0,
              ...linked(img),
            }),
            ...(img.caption
              ? [textBlock(img.caption, { fontSize: 13, color: p.muted, marginBottom: 0 })]
              : []),
          ],
          pct,
          { paddingX: 0, customCss: "vertical-align: top" },
        ),
      ),
      { paddingX: BAND_GUTTER, paddingY: 8, columnGap: gapPx, stackOnMobile: false },
    ),
  ];
}

/**
 * A quote that gets its own moment: large type (serif if you like), and who
 * said it with an optional round photo. `tint` sets it on the light card, `band`
 * on a card in the brand colour, `plain` beside a rule.
 */
export function quote(
  p: BrandPalette,
  c: {
    quote: string;
    name?: string;
    role?: string;
    image?: string;
    tone?: "plain" | "tint" | "band";
    serif?: boolean;
  },
): B[] {
  const tone = c.tone ?? "tint";
  const onBand = tone === "band";
  const ink = onBand ? p.onBand : p.ink;
  const muted = onBand ? p.onBandMuted : p.muted;
  const serif = c.serif ? { fontFamily: SERIF_STACK } : {};
  const who = c.name
    ? c.image
      ? [
          row(
            [
              column([imageBlock(c.image, c.name, { width: 40, borderRadius: 20 })], 10, {
                paddingX: 0,
                customCss: "width: 52px; vertical-align: middle",
              }),
              column(
                [
                  textBlock(c.name, {
                    fontSize: 14,
                    fontWeight: "600",
                    color: ink,
                    marginBottom: 2,
                  }),
                  ...(c.role
                    ? [textBlock(c.role, { fontSize: 13, color: muted, marginBottom: 0 })]
                    : []),
                ],
                90,
                { paddingX: 0, customCss: "vertical-align: middle" },
              ),
            ],
            {
              paddingX: BAND_GUTTER,
              paddingY: 0,
              columnGap: 0,
              stackOnMobile: false,
              ...(tone !== "plain" ? { backgroundColor: onBand ? p.band : p.tint } : {}),
            },
          ),
        ]
      : null
    : null;
  const words = [
    textBlock(tone === "plain" ? c.quote : `“${c.quote}”`, {
      fontSize: 20,
      lineHeight: "1.45",
      letterSpacing: -0.2,
      color: ink,
      marginBottom: c.name && !who ? 16 : 0,
      ...serif,
    }),
    ...(c.name && !who
      ? [
          textBlock(`${c.name}${c.role ? `, ${c.role}` : ""}`, {
            fontSize: 14,
            color: muted,
            marginBottom: 0,
          }),
        ]
      : []),
  ];
  if (tone === "plain") {
    const ruled = band(
      [
        section(words, {
          paddingX: 20,
          paddingY: 4,
          customCss: `border-left: 2px solid ${p.ink}`,
        }),
      ],
      { paddingY: who ? 0 : 28 },
    );
    return who ? [spacer(28), ruled, spacer(16), ...who, spacer(28)] : [ruled];
  }
  // The words, the person and the space under them are three rows of one card.
  const bg = onBand ? p.band : p.tint;
  const r = CARD_RADIUS;
  const slice = (children: B[], paddingY: number, radius: string): B =>
    row([column(children, 100, { paddingX: 0 })], {
      insetX: BAND_GUTTER,
      paddingX: 24,
      paddingY,
      columnGap: 0,
      backgroundColor: bg,
      stackOnMobile: false,
      customCss: `border-radius: ${radius}`,
    });
  return [
    spacer(16),
    ...(who
      ? [
          slice(words, 28, `${r}px ${r}px 0 0`),
          ...who.map((w) => ({ ...w, insetX: BAND_GUTTER, paddingX: 24 })),
          slice([spacer(4)], 12, `0 0 ${r}px ${r}px`),
        ]
      : [slice(words, 28, `${r}px`)]),
    spacer(16),
  ];
}

/** A paid placement, labelled as one: "Together with …", a title, two lines and a link in a bordered card, in the issue's own item format. */
export function sponsor(
  p: BrandPalette,
  c: { sponsor: string; title: string; body: string; link: Cta; label?: string },
): B[] {
  return [
    band(
      [
        section(
          [
            overline(`${c.label ?? "Together with"} ${c.sponsor}`, p.muted),
            headingBlock(c.title, {
              level: 3,
              fontSize: 17,
              lineHeight: "1.35",
              color: p.ink,
              marginBottom: 6,
            }),
            copy(c.body, p.body, { marginBottom: 12 }),
            arrowLink(c.link, p.accentText),
          ],
          {
            paddingX: 24,
            paddingY: 20,
            border: { width: 1, style: "solid", color: p.border, radius: CARD_RADIUS },
          },
        ),
      ],
      { paddingY: CARD_BAND_Y },
    ),
  ];
}

export type LinkItem = { title: string; href: string; summary: string; source: string };

/** Curated links: a quiet number, the linked title, one line on why, and the source with its read time. */
export function linkList(p: BrandPalette, c: { title?: string; items: LinkItem[] }): B[] {
  const one = (l: LinkItem, n: number): B =>
    row(
      [
        column(
          [
            textBlock(String(n), {
              fontSize: 17,
              fontWeight: "600",
              lineHeight: "1.35",
              color: p.muted,
              marginBottom: 0,
            }),
          ],
          8,
          {
            paddingX: 0,
            customCss: "width: 36px; vertical-align: top",
          },
        ),
        column(
          [
            {
              type: "link",
              id: id(),
              text: l.title,
              href: l.href,
              fontSize: 17,
              color: p.ink,
              underline: false,
              marginBottom: 4,
              customCss: "font-weight: 600; line-height: 1.35",
            },
            textBlock(l.summary, {
              fontSize: 15,
              lineHeight: "1.55",
              color: p.body,
              marginBottom: 4,
            }),
            textBlock(l.source, { fontSize: 13, color: p.muted, marginBottom: 0 }),
          ],
          92,
          { paddingX: 0, customCss: "vertical-align: top" },
        ),
      ],
      { paddingX: BAND_GUTTER, paddingY: 14, columnGap: 0, stackOnMobile: false },
    );
  return [
    ...listTitle(p, c.title),
    ...ruled(
      p,
      c.items.map((l, i) => one(l, i + 1)),
    ),
    spacer(14),
  ];
}

/** The name of a newsletter section over a hairline, with an optional icon. */
export function sectionLabel(p: BrandPalette, c: { label: string; icon?: EmailIconName }): B[] {
  return [
    ...rule(p.border),
    row(
      [
        ...(c.icon ? [lineIcon(p, c.icon)] : []),
        column(
          [
            textBlock(c.label, {
              fontSize: 17,
              fontWeight: "600",
              lineHeight: "1.3",
              color: p.ink,
              marginBottom: 0,
            }),
          ],
          c.icon ? 92 : 100,
          { paddingX: 0, customCss: "vertical-align: middle" },
        ),
      ],
      { paddingX: BAND_GUTTER, paddingY: 16, columnGap: 0, stackOnMobile: false },
    ),
  ];
}

/** Numbered steps or reasons: a quiet number, a title and a line each. Onboarding, how-tos, "three reasons". */
export function steps(
  p: BrandPalette,
  c: { title?: string; items: { title: string; line: string }[] },
): B[] {
  const one = (s: { title: string; line: string }, n: number): B =>
    row(
      [
        column(
          [
            textBlock(String(n), {
              fontSize: 15,
              fontWeight: "600",
              lineHeight: "1.4",
              color: p.muted,
              marginBottom: 0,
            }),
          ],
          8,
          { paddingX: 0, customCss: "width: 36px; vertical-align: top" },
        ),
        column(
          [
            textBlock(s.title, {
              fontSize: 15,
              fontWeight: "600",
              lineHeight: "1.4",
              color: p.ink,
              marginBottom: 2,
            }),
            textBlock(s.line, { fontSize: 15, lineHeight: "1.5", color: p.muted, marginBottom: 0 }),
          ],
          92,
          { paddingX: 0, customCss: "vertical-align: top" },
        ),
      ],
      { paddingX: BAND_GUTTER, paddingY: 14, columnGap: 0, stackOnMobile: false },
    );
  return [
    ...listTitle(p, c.title),
    ...ruled(
      p,
      c.items.map((s, i) => one(s, i + 1)),
    ),
    spacer(14),
  ];
}

/** The sign-off of a letter: a closing line, then a round photo with the name and role. */
export function signature(
  p: BrandPalette,
  c: { line?: string; name: string; role?: string; image?: string },
): B[] {
  return [
    // The closing line is a band of its own (its padding spaces it from the copy above); the photo follows 28 below.
    ...(c.line ? [band([copy(c.line, p.body, { marginBottom: 0 })])] : []),
    row(
      [
        ...(c.image
          ? [
              column([imageBlock(c.image, c.name, { width: 48, borderRadius: 24 })], 12, {
                paddingX: 0,
                customCss: "width: 60px; vertical-align: middle",
              }),
            ]
          : []),
        column(
          [
            textBlock(c.name, { fontSize: 15, fontWeight: "600", color: p.ink, marginBottom: 2 }),
            ...(c.role
              ? [textBlock(c.role, { fontSize: 13, color: p.muted, marginBottom: 0 })]
              : []),
          ],
          c.image ? 88 : 100,
          { paddingX: 0, customCss: "vertical-align: middle" },
        ),
      ],
      { paddingX: BAND_GUTTER, paddingY: 0, columnGap: 0, stackOnMobile: false },
    ),
    spacer(28),
  ];
}

/** The reader loop at the end of an issue: a P.S., a one-click feedback question, a "forwarded this?" line. Links only, no forms. */
export function readerLoop(
  p: BrandPalette,
  c: { ps?: string; feedback?: { question: string; yes: string; no: string }; forward?: Cta },
): B[] {
  const lines: B[] = [
    ...(c.ps ? [copy(`P.S. ${c.ps}`, p.body, { marginBottom: 16 })] : []),
    ...(c.feedback
      ? [
          {
            ...textBlock(`${c.feedback.question} Yes · No`, {
              fontSize: 14,
              color: p.body,
              marginBottom: 12,
            }),
            content: [
              { text: `${c.feedback.question} ` },
              { text: "Yes", marks: { link: c.feedback.yes, bold: true, color: p.accentText } },
              { text: " · " },
              { text: "No", marks: { link: c.feedback.no, bold: true, color: p.accentText } },
            ],
          },
        ]
      : []),
    ...(c.forward
      ? [
          {
            ...textBlock(`Forwarded this? ${c.forward.label}`, {
              fontSize: 14,
              color: p.muted,
              marginBottom: 0,
            }),
            content: [
              { text: "Forwarded this? " },
              { text: c.forward.label, marks: { link: c.forward.href, color: p.accentText } },
            ],
          },
        ]
      : []),
  ];
  return [...rule(p.border), band(lines)];
}

/** The brand's name set large in a soft grey at the very end: a quiet signature before the footer (3:1, the large-text minimum). */
export function brandSignature(
  p: BrandPalette,
  brand: BandBrand,
  opts: { align?: "left" | "center" } = {},
): B[] {
  return [
    band(
      [
        textBlock(brand.name, {
          align: opts.align ?? "center",
          fontSize: 48,
          fontWeight: "600",
          lineHeight: "1",
          letterSpacing: -1.8,
          color: shadeToContrast(p.border, p.surface, 3),
          marginBottom: 0,
        }),
      ],
      {
        paddingY: 32,
      },
    ),
  ];
}

// ============================================================ commerce ==
//
// The shop layer (research-milled-goodemailcopy.md S26–S32): utility facts,
// trust, prices and reviews, all as live text in tables (no text on images).

/**
 * A thin strip at the very top with one to three facts joined by middots:
 * free delivery over $45, the order-by date, the code. Its top corners follow
 * the card's radius, since it usually opens the email.
 */
export function headerStrip(
  p: BrandPalette,
  c: { items: string[]; tone?: "band" | "tint"; radius?: number },
): B[] {
  const dark = c.tone !== "tint";
  const radius = c.radius ?? 24;
  return [
    section(
      [
        textBlock(c.items.join(" · "), {
          align: "center",
          fontSize: 13,
          color: dark ? p.onBand : p.body,
          marginBottom: 0,
        }),
      ],
      {
        paddingX: BAND_GUTTER,
        paddingY: 10,
        backgroundColor: dark ? p.band : p.tint,
        ...(radius ? { customCss: `border-radius: ${radius}px ${radius}px 0 0` } : {}),
      },
    ),
  ];
}

/** Three or four facts that remove a doubt (delivery, returns, warranty, secure checkout): an icon over two or three words each, on the light card. */
export function trustStrip(
  p: BrandPalette,
  c: { items: { icon: EmailIconName; label: string }[] },
): B[] {
  const n = c.items.length;
  const w = Math.floor(100 / n);
  return [
    spacer(12),
    row(
      c.items.map((it, i) =>
        column(
          [
            lineArt(p, it.icon, { align: "center", marginBottom: 8 }),
            textBlock(it.label, {
              align: "center",
              fontSize: 13,
              lineHeight: "1.4",
              color: p.body,
              marginBottom: 0,
            }),
          ],
          i === n - 1 ? 100 - w * (n - 1) : w,
          { paddingX: 4, customCss: "vertical-align: top" },
        ),
      ),
      {
        insetX: BAND_GUTTER,
        paddingX: 12,
        paddingY: 22,
        columnGap: 8,
        backgroundColor: p.tint,
        border: { radius: CARD_RADIUS },
        stackOnMobile: false,
      },
    ),
    spacer(16),
  ];
}

export type PriceItem = { name: string; line?: string; price: string; was?: string };

/**
 * Menu-style price rows: the name and a line on the left, the price on the
 * right (with the old price struck through when there's a real one), one item
 * per line, hairlines between. Menus, price lists, a sale's picks.
 */
export function priceList(p: BrandPalette, c: { title?: string; items: PriceItem[] }): B[] {
  const one = (it: PriceItem): B =>
    row(
      [
        column(
          [
            textBlock(it.name, {
              fontSize: 16,
              fontWeight: "600",
              color: p.ink,
              marginBottom: it.line ? 3 : 0,
            }),
            ...(it.line
              ? [
                  textBlock(it.line, {
                    fontSize: 14,
                    lineHeight: "1.5",
                    color: p.muted,
                    marginBottom: 0,
                  }),
                ]
              : []),
          ],
          70,
          { paddingX: 0, customCss: "vertical-align: top" },
        ),
        column(
          [
            ...(it.was
              ? [
                  textBlock(`Was ${it.was}`, {
                    align: "right",
                    fontSize: 13,
                    color: p.muted,
                    marginBottom: 2,
                    customCss: "text-decoration: line-through",
                  }),
                ]
              : []),
            textBlock(it.price, {
              align: "right",
              fontSize: 16,
              fontWeight: "600",
              color: p.ink,
              marginBottom: 0,
            }),
          ],
          30,
          { paddingX: 0, customCss: "vertical-align: top" },
        ),
      ],
      { paddingX: BAND_GUTTER, paddingY: 14, columnGap: 0, stackOnMobile: false },
    );
  return [...listTitle(p, c.title), ...ruled(p, c.items.map(one)), spacer(14)];
}

export type Review = { quote: string; name: string; meta?: string; stars?: number };

/** Two short reviews side by side on tinted cards: the stars as text, the quote, the name. Stacks on phones. */
export function reviews(p: BrandPalette, c: { title?: string; items: [Review, Review] }): B[] {
  const card = (r: Review): B =>
    column(
      [
        textBlock("★".repeat(Math.max(1, Math.min(5, r.stars ?? 5))), {
          fontSize: 15,
          letterSpacing: 2,
          color: p.ink,
          marginBottom: 8,
        }),
        textBlock(`“${r.quote}”`, {
          fontSize: 15,
          lineHeight: "1.5",
          color: p.ink,
          marginBottom: 10,
        }),
        textBlock(`${r.name}${r.meta ? ` · ${r.meta}` : ""}`, {
          fontSize: 13,
          color: p.muted,
          marginBottom: 0,
        }),
      ],
      50,
      {
        paddingX: 20,
        paddingY: 20,
        backgroundColor: p.tint,
        border: { radius: CARD_RADIUS },
        customCss: "vertical-align: top",
      },
    );
  return [
    ...(c.title ? tight([h2(c.title, p.ink, { marginBottom: 18 })], 28, 0) : [spacer(12)]),
    row(c.items.map(card), { paddingX: BAND_GUTTER, paddingY: 0, columnGap: 16 }),
    spacer(28),
  ];
}
