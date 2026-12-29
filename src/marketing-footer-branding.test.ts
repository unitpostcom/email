import assert from "node:assert/strict";
import { test } from "node:test";

import { contrastRatio } from "./color";
import { parseDocument } from "./schema";
import { renderToHtml } from "./render";
import {
  buildMarketingFooterFragment,
  fitMarketingFooter,
  readableOn,
  resolveShowPoweredBy,
} from "./marketing-footer-branding";

function marketingDoc() {
  return parseDocument({
    version: 1,
    category: "marketing",
    from: "hi@acme.test",
    previewText: "",
    theme: {},
    variables: [],
    blocks: [{ type: "text", id: "t1", text: "Hello" }],
  });
}

test("buildMarketingFooterFragment puts the brand accent on the unsubscribe <a>", () => {
  const accent = "#16a34a"; // Work Reactor–style green; readable on white
  const footer = buildMarketingFooterFragment(
    {
      brandAccentColor: accent,
      brandTextColor: "#18181b",
      brandFooterBgColor: "#ffffff",
      footerUnsubLabel: "Manage email preferences",
    },
    "tokens",
  );
  const html = renderToHtml(
    marketingDoc(),
    { unsubscribe_url: "https://example.test/u" },
    { marketingFooter: footer, showPoweredBy: false },
  );
  assert.match(html, /Manage email preferences/);
  const expected = readableOn(accent, "#ffffff", 3);
  assert.match(
    html,
    new RegExp(`<a href="https://example\\.test/u"[^>]*style="[^"]*color:${expected}[^"]*"`),
  );
});

test("preview and tokens modes share the same accent on the link block", () => {
  const accent = "#0ea5e9";
  const tokens = buildMarketingFooterFragment({ brandAccentColor: accent }, "tokens");
  const preview = buildMarketingFooterFragment(
    {
      brandAccentColor: accent,
      companyName: "Acme",
      companyAddress: "1 Main",
    },
    "preview",
  );
  const linkTokens = tokens.blocks[0];
  const linkPreview = preview.blocks[0];
  assert.equal(linkTokens?.type, "section");
  assert.equal(linkPreview?.type, "section");
  if (linkTokens?.type !== "section" || linkPreview?.type !== "section") return;
  const a = linkTokens.children.find((c) => c.type === "link");
  const b = linkPreview.children.find((c) => c.type === "link");
  assert.ok(a && a.type === "link");
  assert.ok(b && b.type === "link");
  if (a?.type === "link" && b?.type === "link") {
    assert.equal(a.color, b.color);
    // Made readable per email: on white it darkens, on a dark email it stays.
    const linkOn = (card: string) => {
      const band = fitMarketingFooter(tokens, card).blocks[0];
      return band?.type === "section" ? band.children.find((c) => c.type === "link") : undefined;
    };
    const color = (card: string) => (linkOn(card) as { color?: string } | undefined)?.color;
    assert.equal(color("#ffffff"), readableOn(accent, "#ffffff", 3));
    assert.equal(color("#18181b"), accent);
  }
});

test("on a dark email with no footer color, the unsubscribe link is lifted until it reads", () => {
  const link = (brand: Parameters<typeof buildMarketingFooterFragment>[0], card: string) => {
    const band = fitMarketingFooter(buildMarketingFooterFragment(brand, "tokens"), card).blocks[0];
    const child = band?.type === "section" && band.children.find((c) => c.type === "link");
    return (child as { color: string }).color;
  };
  for (const card of ["#000000", "#0d0d0f", "#18181b", "#1e3a8a"])
    for (const accent of [null, "#2563eb", "#166534", "#111111", "#7c2d12"]) {
      const color = link({ brandAccentColor: accent }, card);
      assert.ok((contrastRatio(color, card) ?? 0) >= 4.5, `${accent} on ${card}: ${color}`);
    }
  // Still blue, not white.
  assert.notEqual(link({}, "#0d0d0f"), "#ffffff");
  // A footer color the workspace picked keeps its link as it was.
  assert.equal(
    link({ brandFooterBgColor: "#18181b", brandAccentColor: "#2563eb" }, "#000000"),
    "#2563eb",
  );
  // White emails: unchanged.
  assert.equal(link({}, "#ffffff"), "#2563eb");
});

test("brandFontFamily is baked onto footer text and link blocks", () => {
  const font = 'Georgia, "Times New Roman", Times, serif';
  const footer = buildMarketingFooterFragment(
    {
      brandAccentColor: "#16a34a",
      brandFontFamily: font,
    },
    "tokens",
  );
  const html = renderToHtml(
    marketingDoc(),
    { unsubscribe_url: "https://example.test/u" },
    { marketingFooter: footer, showPoweredBy: false },
  );
  assert.match(html, /font-family:Georgia/);
});

test("resolveShowPoweredBy: protected workspaces always show the pill", () => {
  assert.equal(
    resolveShowPoweredBy({
      isProtected: true,
      brandHideBranding: true,
      canRemoveBranding: true,
    }),
    true,
  );
});

test("resolveShowPoweredBy: customers suppress only when entitled + opted out", () => {
  assert.equal(
    resolveShowPoweredBy({
      isProtected: false,
      brandHideBranding: true,
      canRemoveBranding: true,
    }),
    false,
  );
  assert.equal(
    resolveShowPoweredBy({
      isProtected: false,
      brandHideBranding: true,
      canRemoveBranding: false,
    }),
    true,
  );
  assert.equal(
    resolveShowPoweredBy({
      isProtected: false,
      brandHideBranding: false,
      canRemoveBranding: true,
    }),
    true,
  );
});

test("a three-digit colour is judged like its six-digit spelling", () => {
  assert.equal(readableOn("#18181b", "#000"), "#ffffff");
  assert.equal(readableOn("#777", "#fff", 3), "#777");
  const footer = (bg: string) =>
    JSON.stringify(buildMarketingFooterFragment({ brandFooterBgColor: bg }, "tokens")).replace(
      /"#0{3}(?:0{3})?"/g,
      '"black"',
    );
  assert.equal(footer("#000"), footer("#000000"));
});
