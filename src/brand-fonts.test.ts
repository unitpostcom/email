// The email font for a brand's own font (brand-fonts.ts).
import assert from "node:assert/strict";
import { test } from "node:test";

import { emailFontFor, nearestFontNames, webFontNamed } from "./brand-fonts";
import { FONT_STACKS } from "./schema";
import { parseWebFontStack, WEB_FONTS } from "./web-fonts";

const family = (name: string, style?: "sans" | "serif" | "mono") => {
  const match = emailFontFor(name, style);
  return match && (parseWebFontStack(match.stack)?.font.family ?? match.stack.split(",")[0]);
};

test("every stand-in is one of ours, and each known font has one", () => {
  const ours = new Set(WEB_FONTS.map((f) => f.family));
  const seen = new Map<string, string>();
  for (const [standIn, names] of nearestFontNames()) {
    assert.ok(ours.has(standIn), standIn);
    for (const name of names) {
      const k = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
      assert.equal(seen.get(k) ?? standIn, standIn, name);
      seen.set(k, standIn);
      assert.equal(family(name), standIn, name);
      assert.equal(emailFontFor(name)?.exact, false, name);
    }
  }
});

test("a font we load is itself, however it is written", () => {
  for (const f of WEB_FONTS) {
    for (const name of [
      f.family,
      f.family.toUpperCase(),
      f.family.replace(/ /g, "-"),
      f.family.replace(/ /g, ""),
    ]) {
      assert.equal(webFontNamed(name), f.family);
      assert.equal(family(name), f.family);
      assert.equal(emailFontFor(name)?.exact, true);
    }
  }
  for (const f of FONT_STACKS) assert.equal(emailFontFor(f.label)?.stack, f.value, f.label);
});

test("cuts and own versions, then the style, then nothing", () => {
  const cases: [name: string, style: "sans" | "serif" | "mono" | undefined, want: string | null][] =
    [
      ["Shopify Inter", undefined, "Inter"],
      ["Inter Website", undefined, "Inter"],
      // One of ours in the name wins over "any grotesque is Inter".
      ["Host Grotesk Variable", undefined, "Host Grotesk"],
      ["Acme Grotesk", undefined, "Inter"],
      ["AvenirNextLTW02", undefined, "Figtree"],
      ["ITC Garamond Condensed", "serif", "EB Garamond"],
      ["Headspace Apercu", "sans", "Karla"],
      // "Interstate" and "Latona" are no Inter and no Lato.
      ["Interstate", undefined, "Work Sans"],
      ["Latona", "serif", "Georgia"],
      ["Acme Sans", "sans", "Arial"],
      ["Acme Text", undefined, null],
      ["", undefined, null],
    ];
  for (const [name, style, want] of cases) assert.equal(family(name, style), want, name);
});
