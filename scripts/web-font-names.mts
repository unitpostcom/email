// Writes apps/web/src/lib/email/web-font-names.data.ts: each web font's name as
// an outline, drawn in the font itself, so a list of fonts shows every one of
// them without loading every font file. It reads the files we already serve, so
// it runs offline:
//
//   npx tsx packages/email/scripts/web-font-names.mts
//
// Run it after scripts/web-fonts.mts changed the list. A WOFF2 file keeps its
// outlines packed (https://www.w3.org/TR/WOFF2/, §5); only what names need is
// unpacked here: cmap, hhea, hmtx, and the simple and composite glyphs.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";

import { WEB_FONT_FILES } from "../src/web-fonts.data";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const FILES = join(ROOT, "apps/web/public/email-assets/fonts");
const OUT = join(ROOT, "apps/web/src/lib/email/web-font-names.data.ts");

// The table a one-byte tag stands for (WOFF2 §4.1).
const TAGS =
  "cmap head hhea hmtx maxp name OS/2 post cvt  fpgm glyf loca prep CFF  VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG  sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill"
    .match(/.{4}(?: |$)/g)!
    .map((t) => t.slice(0, 4));

class Reader {
  constructor(
    readonly b: Buffer,
    public at = 0,
  ) {}
  u8 = () => this.b.readUInt8(this.at++);
  u16 = () => ((this.at += 2), this.b.readUInt16BE(this.at - 2));
  i16 = () => ((this.at += 2), this.b.readInt16BE(this.at - 2));
  u32 = () => ((this.at += 4), this.b.readUInt32BE(this.at - 4));
  /** UIntBase128 */
  base128 = () => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const c = this.u8();
      v = v * 128 + (c & 0x7f);
      if (!(c & 0x80)) return v;
    }
    throw new Error("bad UIntBase128");
  };
  /** 255UInt16 */
  short255 = () => {
    const c = this.u8();
    if (c === 253) return this.u16();
    if (c === 255) return this.u8() + 253;
    if (c === 254) return this.u8() + 506;
    return c;
  };
}

type Point = { x: number; y: number; on: boolean };
type Contours = Point[][];

function tables(file: string): Map<string, Buffer> {
  const r = new Reader(readFileSync(file));
  if (r.u32() !== 0x774f4632) throw new Error(`${file} is not WOFF2`);
  r.at = 12;
  const count = r.u16();
  r.at = 20;
  const packed = r.u32();
  r.at = 48;
  const dir: { tag: string; size: number }[] = [];
  for (let i = 0; i < count; i++) {
    const flags = r.u8();
    const tag = (flags & 63) === 63 ? r.b.toString("latin1", r.at, (r.at += 4)) : TAGS[flags & 63]!;
    const version = flags >> 6;
    const plain = r.base128();
    const packedTable = tag === "glyf" || tag === "loca" ? version !== 3 : version !== 0;
    if (tag === "hmtx" && packedTable) throw new Error("hmtx is packed: not supported");
    dir.push({ tag, size: packedTable ? r.base128() : plain });
  }
  const data = brotliDecompressSync(r.b.subarray(r.at, r.at + packed));
  let at = 0;
  return new Map(dir.map(({ tag, size }) => [tag, data.subarray(at, (at += size))]));
}

/** The glyph of each character (cmap format 4 or 12). */
function charMap(cmap: Buffer): (char: number) => number {
  const r = new Reader(cmap, 2);
  const offsets = Array.from({ length: r.u16() }, () => ((r.at += 4), r.u32()));
  for (const at of offsets) {
    const format = cmap.readUInt16BE(at);
    if (format === 12) {
      const groups = cmap.readUInt32BE(at + 12);
      return (c) => {
        for (let g = 0; g < groups; g++) {
          const p = at + 16 + g * 12;
          const from = cmap.readUInt32BE(p);
          if (c >= from && c <= cmap.readUInt32BE(p + 4))
            return cmap.readUInt32BE(p + 8) + c - from;
        }
        return 0;
      };
    }
    if (format !== 4) continue;
    const segs = cmap.readUInt16BE(at + 6);
    return (c) => {
      for (let s = 0; s < segs; s += 2) {
        if (cmap.readUInt16BE(at + 14 + s) < c) continue;
        const start = cmap.readUInt16BE(at + 16 + segs + s);
        if (c < start) return 0;
        const delta = cmap.readUInt16BE(at + 16 + segs * 2 + s);
        const rangeAt = at + 16 + segs * 3 + s;
        const range = cmap.readUInt16BE(rangeAt);
        if (!range) return (c + delta) & 0xffff;
        const g = cmap.readUInt16BE(rangeAt + range + (c - start) * 2);
        return g ? (g + delta) & 0xffff : 0;
      }
      return 0;
    };
  }
  throw new Error("no cmap we can read");
}

/** A point's step from the one before it (WOFF2 §5.2, the triplet encoding). */
function step(flag: number, r: Reader): [number, number] {
  const f = flag & 0x7f;
  const sign = (bit: number, v: number) => (bit & 1 ? v : -v);
  if (f < 10) return [0, sign(f, ((f & 14) << 7) + r.u8())];
  if (f < 20) return [sign(f, (((f - 10) & 14) << 7) + r.u8()), 0];
  if (f < 84) {
    const b0 = f - 20;
    const b1 = r.u8();
    return [sign(f, 1 + (b0 & 0x30) + (b1 >> 4)), sign(f >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 15))];
  }
  if (f < 120) {
    const b0 = f - 84;
    return [
      sign(f, 1 + (Math.floor(b0 / 12) << 8) + r.u8()),
      sign(f >> 1, 1 + (((b0 % 12) >> 2) << 8) + r.u8()),
    ];
  }
  if (f < 124) {
    const [b1, b2, b3] = [r.u8(), r.u8(), r.u8()];
    return [sign(f, (b1 << 4) + (b2 >> 4)), sign(f >> 1, ((b2 & 15) << 8) + b3)];
  }
  return [sign(f, r.u16()), sign(f >> 1, r.u16())];
}

/** Every glyph's outline, from the packed glyf table (WOFF2 §5.1). */
function outlines(glyf: Buffer): (glyph: number) => Contours {
  const head = new Reader(glyf, 4);
  const count = head.u16();
  head.at = 8;
  const sizes = Array.from({ length: 7 }, head.u32);
  let at = head.at;
  const [contours, points, flags, coords, composites, boxes, hints] = sizes.map((size) => {
    const r = new Reader(glyf.subarray(at, at + size));
    at += size;
    return r;
  }) as [Reader, Reader, Reader, Reader, Reader, Reader, Reader];
  void boxes;
  void hints;

  type Part = { glyph: number; dx: number; dy: number; m: [number, number, number, number] };
  const glyphs: (Contours | Part[])[] = [];
  for (let i = 0; i < count; i++) {
    const n = contours.i16();
    if (n === -1) {
      const parts: Part[] = [];
      for (let more = true, instructed = false; more;) {
        const f = composites.u16();
        const glyph = composites.u16();
        const [dx, dy] =
          f & 1
            ? [composites.i16(), composites.i16()]
            : [(composites.u8() << 24) >> 24, (composites.u8() << 24) >> 24];
        if (!(f & 2)) throw new Error("a part placed by points: not supported");
        const scale = () => composites.i16() / 16384;
        let m: Part["m"] = [1, 0, 0, 1];
        if (f & 8) {
          const s = scale();
          m = [s, 0, 0, s];
        } else if (f & 0x40) m = [scale(), 0, 0, scale()];
        else if (f & 0x80) m = [scale(), scale(), scale(), scale()];
        parts.push({ glyph, dx, dy, m });
        instructed ||= Boolean(f & 0x100);
        more = Boolean(f & 0x20);
        if (!more && instructed) coords.short255();
      }
      glyphs.push(parts);
      continue;
    }
    const lengths = Array.from({ length: n }, points.short255);
    let [x, y] = [0, 0];
    const outline = lengths.map((length) =>
      Array.from({ length }, () => {
        const flag = flags.u8();
        const [dx, dy] = step(flag, coords);
        x += dx;
        y += dy;
        return { x, y, on: !(flag & 0x80) };
      }),
    );
    if (n > 0) coords.short255();
    glyphs.push(outline);
  }

  const get = (glyph: number): Contours => {
    const g = glyphs[glyph] ?? [];
    if (g.length === 0 || Array.isArray(g[0])) return g as Contours;
    return (g as Part[]).flatMap(({ glyph: part, dx, dy, m }) =>
      get(part).map((c) =>
        c.map((p) => ({
          on: p.on,
          x: p.x * m[0] + p.y * m[2] + dx,
          y: p.x * m[1] + p.y * m[3] + dy,
        })),
      ),
    );
  };
  return get;
}

/** A contour as path data: lines and quadratic curves, each point as its step from the last. */
function pathOf(contour: Point[], place: (p: Point) => [x: number, y: number]): string {
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
  const n = contour.length;
  if (n < 2) return "";
  const first = contour.findIndex((p) => p.on);
  const start = first < 0 ? mid(contour[n - 1]!, contour[0]!) : contour[first]!;
  const rest = Array.from({ length: n }, (_, i) => contour[(Math.max(first, -1) + 1 + i) % n]!);
  let at = place(start);
  let d = `M${at.join(" ")}`;
  let control: Point | null = null;
  const to = (p: Point) => {
    const next = place(p);
    const steps = (control ? [place(control), next] : [next]).flatMap(([x, y]) => [
      x - at[0],
      y - at[1],
    ]);
    if (steps.some(Boolean)) d += (control ? "q" : "l") + steps.join(" ");
    at = next;
  };
  for (const p of [...rest.slice(0, first < 0 ? n : n - 1), start]) {
    if (p.on) {
      to(p);
      control = null;
    } else {
      if (control) to(mid(control, p));
      control = p;
    }
  }
  return `${d}z`;
}

/** Text as one path on a baseline at 0, 200 units to the em. */
const EM = 200;
function draw(file: string, text: string): { width: number; d: string } {
  const t = tables(file);
  const unit = EM / t.get("head")!.readUInt16BE(18);
  const metrics = t.get("hhea")!.readUInt16BE(34);
  const hmtx = t.get("hmtx")!;
  const glyphOf = charMap(t.get("cmap")!);
  const outline = outlines(t.get("glyf")!);
  let pen = 0;
  let d = "";
  for (const char of text) {
    const glyph = glyphOf(char.codePointAt(0)!);
    if (!glyph) throw new Error(`${file} has no "${char}"`);
    const left = pen;
    for (const contour of outline(glyph)) {
      d += pathOf(contour, (p) => [Math.round((left + p.x) * unit), Math.round(-p.y * unit)]);
    }
    pen += hmtx.readUInt16BE(Math.min(glyph, metrics - 1) * 4);
  }
  // "10 -5" and "10-5" are the same point.
  return { width: Math.round(pen * unit), d: d.replace(/ -/g, "-") };
}

const rows = WEB_FONT_FILES.map(([family, , files]) => {
  const { width, d } = draw(join(FILES, `${files}-400.woff2`), family);
  return `  ${JSON.stringify(family)}: [${width}, ${JSON.stringify(d)}],`;
});

writeFileSync(
  OUT,
  `// Written by packages/email/scripts/web-font-names.mts. Do not edit by hand.
//
// Each web font's name drawn in the font itself: its width and its outline, on
// a baseline at 0, ${EM} units to the em.
export const WEB_FONT_NAMES: Readonly<Record<string, readonly [width: number, d: string]>> = {
${rows.join("\n")}
};
`,
);
console.log(`${rows.length} names, ${Math.round(rows.join("\n").length / 1024)} KB`);
