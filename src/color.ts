// Colour helpers for email design: WCAG contrast, the label colour that reads
// on a background, same-hue shades that reach a contrast target, and light
// tints of a brand colour. Shared by the design lint (design-lint.ts) and the
// brand palette that themes layout bands (layouts.ts → brandPalette), so "does
// this read?" is answered the same way when we build an email and when we
// check one. Output is always 6-digit hex: classic Outlook rejects 3-digit hex
// and rgba() in colour attributes.

import { CSS_COLOR_NAMES } from "./color-names";

export type Rgb = [number, number, number];

// rgb()/hsl() with commas or spaces, and an optional alpha after "," or "/".
const ALPHA = String.raw`(?:\s*[,/]\s*([\d.]{1,12})(%?))?\s*\)$`;
const RGB_FN = new RegExp(
  String.raw`^rgba?\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})${ALPHA}`,
);
const HSL_FN = new RegExp(
  String.raw`^hsla?\(\s*(-?\d{1,4}(?:\.\d{1,6})?)(?:deg)?(?:\s*,\s*|\s+)(\d{1,3}(?:\.\d{1,6})?)%(?:\s*,\s*|\s+)(\d{1,3}(?:\.\d{1,6})?)%${ALPHA}`,
);

function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const [sat, light] = [Math.min(100, s) / 100, Math.min(100, l) / 100];
  const a = sat * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

/** #rgb / #rrggbb / rgb() / hsl() / a CSS color name → [r,g,b] 0–255, else null. */
export function parseColor(input: string | undefined | null): Rgb | null {
  if (!input) return null;
  let c = input.trim().toLowerCase();
  c = CSS_COLOR_NAMES.get(c) ?? c;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(c);
  if (hex) {
    const h =
      hex[1]!.length === 3
        ? hex[1]!
            .split("")
            .map((x) => x + x)
            .join("")
        : hex[1]!;
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
  }
  const rgb = RGB_FN.exec(c);
  if (rgb) return [rgb[1], rgb[2], rgb[3]].map((n) => Math.min(255, Number(n))) as Rgb;
  const hsl = HSL_FN.exec(c);
  return hsl ? hslToRgb(Number(hsl[1]), Number(hsl[2]), Number(hsl[3])) : null;
}

export function toHex(rgb: readonly number[]): string {
  return `#${rgb
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** Normalise any readable colour to 6-digit hex; unreadable input comes back unchanged. */
export function normalizeHex(input: string): string {
  const c = parseColor(input);
  return c ? toHex(c) : input;
}

/** An rgba() or hsla() color with some see-through in it; parseColor reads only its RGB. */
export function seeThrough(color: string): boolean {
  const c = color.trim().toLowerCase();
  const m = RGB_FN.exec(c) ?? HSL_FN.exec(c);
  return m?.[4] !== undefined && !(Number(m[4]) / (m[5] ? 100 : 1) >= 1);
}

/** A solid color as 6-digit hex, or null for one that is see-through or can't be read. */
export function opaqueHex(color: string | null | undefined): string | null {
  const c = color && !seeThrough(color) ? parseColor(color) : null;
  return c ? toHex(c) : null;
}

export function relativeLuminance([r, g, b]: Rgb): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2.x contrast ratio (1–21), or null when either colour can't be read. */
export function contrastRatio(
  a: string | undefined | null,
  b: string | undefined | null,
): number | null {
  const ca = parseColor(a);
  const cb = parseColor(b);
  if (!ca || !cb) return null;
  const [hi, lo] = [relativeLuminance(ca), relativeLuminance(cb)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * A yellow or an amber: the hues that turn brown when they are deepened until
 * white text reads on them.
 */
export function deepensToBrown(color: string): boolean {
  const rgb = parseColor(color);
  if (!rgb || (contrastRatio(color, "#ffffff") ?? 21) >= 3) return false;
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const span = max - Math.min(r, g, b);
  if (span < 24 || max === b) return false;
  const hue = max === r ? 60 * ((g - b) / span) : 60 * (2 + (b - r) / span);
  return hue >= 35 && hue <= 75;
}

/** True when the colour is dark enough that light text belongs on it. */
export function isDark(color: string): boolean {
  const c = parseColor(color);
  return c ? relativeLuminance(c) < 0.18 : false;
}

/** The label colour (white or near-black ink) that reads best on `background`. */
export function readableTextOn(background: string, ink = "#18181b"): string {
  const onWhite = contrastRatio(background, "#ffffff") ?? 0;
  const onInk = contrastRatio(background, ink) ?? 0;
  return onWhite >= onInk ? "#ffffff" : ink;
}

/** Mix `a` toward `b` by `t` (0 = a, 1 = b). */
export function mix(a: string, b: string, t: number): string {
  const ca = parseColor(a);
  const cb = parseColor(b);
  if (!ca || !cb) return a;
  return toHex(ca.map((v, i) => v + (cb[i]! - v) * t));
}

/**
 * The same hue pushed toward black (on a light background) or white (on a
 * dark one) until it reaches `target` contrast, so a brand colour that's too
 * light for small text gets a darker shade of itself rather than grey.
 */
export function shadeToContrast(fg: string, bg: string, target = 4.5): string {
  const b = parseColor(bg);
  if (!parseColor(fg) || !b) return fg;
  if ((contrastRatio(fg, bg) ?? 0) >= target) return normalizeHex(fg);
  const toward = relativeLuminance(b) > 0.4 ? "#000000" : "#ffffff";
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const shade = mix(fg, toward, t);
    if ((contrastRatio(shade, bg) ?? 0) >= target) return shade;
  }
  return toward;
}

/**
 * The same colour with its hue turned by `degrees` (lightness and saturation
 * kept). Gives a one-colour brand a second, related stop for a gradient
 * panel; a grey has no hue to turn and comes back unchanged.
 */
export function rotateHue(color: string, degrees: number): string {
  const rgb = parseColor(color);
  if (!rgb) return color;
  const [r, g, b] = rgb.map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return normalizeHex(color);
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (((h * 60 + degrees) % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  return toHex([(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255]);
}
