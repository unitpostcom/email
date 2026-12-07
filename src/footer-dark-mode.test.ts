import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { parseTsxDocument } from "./codec";
import { mix } from "./color";
import { darkModeCss, darkPalette } from "./dark-mode";
import { buildMarketingFooterFragment } from "./marketing-footer-branding";
import { renderToHtml } from "./render";
import { FOOTER_SNAPSHOT_CASES, renderFooterSnapshotCase } from "./footer-snapshot-cases";

// 2026-12-03: the November newsletter (a white card that never opted into dark
// mode, with the workspace's black footer band) reached Gmail on iOS inverted:
// a dark card above a white footer band. Two changes in 0.7.0, pinned here:
//   1. light-only emails say `light only`, the spelling the Gmail apps honour;
//      nothing else in them changes (fixture frozen with the 0.6.5 renderer);
//   2. an email that opted into dark mode takes its footer along when the
//      footer band is the card's own colour.

const API = { parseTsxDocument, buildMarketingFooterFragment, renderToHtml };
const FIXTURE: Record<string, string> = JSON.parse(
  readFileSync(new URL("./fixtures/footer-light-0.6.5.json", import.meta.url), "utf8"),
);

/** 0.6.5 output with the light-only declaration in its 0.7.0 spelling. */
function as070(html065: string): string {
  return html065
    .replace(
      /<meta name="(color-scheme|supported-color-schemes)" content="light" \/>/g,
      '<meta name="$1" content="light only" />',
    )
    .replace(
      ":root{color-scheme:light;supported-color-schemes:light;}",
      ":root{color-scheme:light only;supported-color-schemes:light only;}",
    );
}

/**
 * Output with 0.8.0's word-break declarations taken out (render.ts: the body
 * and footer cells break a word too long for its line; headings and column
 * cells keep whole words), so what remains can be held to 0.6.5 byte for byte.
 */
function without080WordBreak(html: string): string {
  return html
    .replace(/(<tr><td style="padding:[^";]*);word-break:break-word">/g, '$1">')
    .replaceAll('<tr><td style="padding:0;word-break:break-word;">', '<tr><td style="padding:0;">')
    .replace(/;word-break:normal(?=[;"])/g, "");
}

/** The managed footer row (inside the card, after the body row). */
function footerRow(html: string): string {
  const start = html.search(/<tr><td style="padding:0;(?:word-break:break-word;)?">/);
  assert.ok(start > 0, "the email has a managed footer row");
  return html.slice(start, html.indexOf("</td></tr>\n</table>", start) + "</td></tr>".length);
}

describe("light-only emails: byte-for-byte as 0.6.5 apart from `light only` and 0.8.0's word-break", () => {
  for (const c of FOOTER_SNAPSHOT_CASES) {
    test(c.name, () => {
      const before = FIXTURE[c.name];
      assert.ok(before, `fixture has ${c.name}`);
      assert.match(before, /<meta name="color-scheme" content="light" \/>/, "fixture is 0.6.5");
      const now = without080WordBreak(renderFooterSnapshotCase(API, c));
      assert.equal(now, as070(before));
      assert.equal(footerRow(now), footerRow(before), "the footer itself is untouched");
    });
  }

  test("the declaration is `light only` on both meta names and in the :root rule", () => {
    const html = renderFooterSnapshotCase(API, FOOTER_SNAPSHOT_CASES[0]!);
    assert.match(html, /<meta name="color-scheme" content="light only" \/>/);
    assert.match(html, /<meta name="supported-color-schemes" content="light only" \/>/);
    assert.match(
      html,
      /:root\{color-scheme:light only;supported-color-schemes:light only;\}<\/style>/,
    );
    assert.doesNotMatch(html, /content="light" \/>|light dark|prefers-color-scheme|ee-dm-/);
  });
});

describe('dark mode "auto": the footer follows the card', () => {
  const autoCase = (footer = FOOTER_SNAPSHOT_CASES[0]!.footer, bodyColor = "#ffffff") => ({
    ...FOOTER_SNAPSHOT_CASES[0]!,
    footer,
    tsx: FOOTER_SNAPSHOT_CASES[0]!.tsx
      .replace("<Email ", '<Email dark-mode="auto" ')
      .replace('body-color="#ffffff"', `body-color="${bodyColor}"`),
  });
  const render = (c: ReturnType<typeof autoCase>) => renderFooterSnapshotCase(API, c);
  const lightTwin = (c: ReturnType<typeof autoCase>) =>
    renderFooterSnapshotCase(API, { ...c, tsx: c.tsx.replace('dark-mode="auto" ', "") });

  test("a footer band in the card's colour joins the card", () => {
    const html = render(autoCase());
    const row = footerRow(html);
    assert.doesNotMatch(row, /background-color/, "the band shows the card through");
    assert.match(row, /<p class="ee-dm-text" style="color:#191c1f;[^"]*">You are receiving/);
    assert.match(
      row,
      /<a href="https:\/\/example\.com\/unsubscribe\/abc" target="_blank" class="ee-dm-link" style="color:#191c1f;/,
    );
    assert.match(row, /<p class="ee-dm-muted" style="color:#818284;[^"]*">Work Reactor Inc\./);
    const p = darkPalette(parseTsxDocument(autoCase().tsx).doc.theme);
    const muted = mix(p.textColor, p.bodyColor, 0.45);
    assert.ok(
      html.includes(`.ee-dm-muted{color:${muted} !important;}`),
      "muted rule in the media query",
    );
    assert.ok(
      html.includes(`[data-ogsc] .ee-dm-muted{color:${muted} !important;}`),
      "and for Outlook.com",
    );
  });

  test("light-mode colours are the same as the light-only twin's (only classes and the redundant band colour differ)", () => {
    const c = autoCase();
    const withoutClasses = footerRow(render(c)).replace(/ class="ee-dm-(?:text|link|muted)"/g, "");
    const twin = footerRow(lightTwin(c));
    assert.ok(twin.includes(";background-color:#ffffff"), "the light-only band paints white");
    assert.equal(withoutClasses, twin.replace(";background-color:#ffffff", ""));
  });

  test("a band the workspace gave its own colour keeps it in both themes", () => {
    const c = autoCase({ brandFooterBgColor: "#18181b" });
    const html = render(c);
    const row = footerRow(html);
    assert.match(row, /background-color:#18181b/);
    assert.doesNotMatch(row, /ee-dm-/);
    assert.equal(row, footerRow(lightTwin(c)), "footer row as without dark mode");
    assert.doesNotMatch(html, /ee-dm-muted/, "no fine-print rule");
  });

  test("the same colour written another way still counts as the card", () => {
    const row = footerRow(render(autoCase({ brandFooterBgColor: "#FFF" })));
    assert.doesNotMatch(row, /background-color/);
    assert.match(row, /class="ee-dm-text"/);
  });

  test("a see-through card is never the band's colour: the white band stays", () => {
    for (const body of [
      "rgba(255,255,255,0)",
      "rgba(255, 255, 255, 0.5)",
      "rgba(255,255,255,50%)",
    ]) {
      const c = autoCase(undefined, body);
      const row = footerRow(render(c));
      assert.match(row, /background-color:#ffffff/, body);
      assert.doesNotMatch(row, /ee-dm-/, body);
    }
    const opaque = footerRow(render(autoCase(undefined, "rgba(255,255,255,1)")));
    assert.doesNotMatch(opaque, /background-color/, "alpha 1 is the card");
  });

  test("an email without a managed footer keeps exactly the dark CSS it had", () => {
    const { doc } = parseTsxDocument(
      `<Email dark-mode="auto" category="transactional"><Text>Your code is 123456.</Text></Email>`,
    );
    const html = renderToHtml(doc, {}, { showPoweredBy: false });
    assert.ok(html.includes(`${darkModeCss(doc.theme)}</style>`));
    assert.doesNotMatch(html, /ee-dm-muted/);
  });
});
