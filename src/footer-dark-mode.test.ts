import assert from "node:assert/strict";
import { withMarkBeforeGuard } from "./fixtures/mark-before-guard";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { parseTsxDocument } from "./codec";
import { mix } from "./color";
import { darkModeCss, darkPalette } from "./dark-mode";
import { buildMarketingFooterFragment } from "./marketing-footer-branding";
import { renderToHtml, unitpostFooterHtml } from "./render";
import { MARKETING_FOOTER_BAND_PADDING_Y, MARKETING_FOOTER_LINE_GAP } from "./schema";
import { prepareRawMarketing } from "./text";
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

/**
 * Output with our footer as tall as it was until 2026-12-23 (32px above and
 * below, 12px between its lines), so the rest can be held to 0.6.5.
 */
function withTallFooter(html: string): string {
  const row = footerRow(html);
  const tall = row
    .replace(`padding:${MARKETING_FOOTER_BAND_PADDING_Y}px 0px`, "padding:32px 0px")
    .replaceAll(`margin:0 0 ${MARKETING_FOOTER_LINE_GAP}px 0`, "margin:0 0 12px 0");
  assert.notEqual(tall, row, "the footer has its spacing");
  return html.replace(row, () => tall);
}

/** The managed footer row (inside the card, after the body row). */
function footerRow(html: string): string {
  const start = html.search(/<tr><td style="padding:0;(?:word-break:break-word;)?">/);
  assert.ok(start > 0, "the email has a managed footer row");
  return html.slice(start, html.indexOf("</td></tr>\n</table>", start) + "</td></tr>".length);
}

describe("light-only emails: byte-for-byte as 0.6.5 apart from `light only`, 0.8.0's word-break and the shorter footer", () => {
  // Not the dark card without a footer color: its footer is dark since 2026-12-23.
  for (const c of FOOTER_SNAPSHOT_CASES.filter((c) => c.name !== "dark-card-light-only")) {
    test(c.name, () => {
      const before = FIXTURE[c.name];
      assert.ok(before, `fixture has ${c.name}`);
      assert.match(before, /<meta name="color-scheme" content="light" \/>/, "fixture is 0.6.5");
      const now = withTallFooter(
        withMarkBeforeGuard(without080WordBreak(renderFooterSnapshotCase(API, c))),
      );
      assert.equal(now, as070(before));
      assert.equal(footerRow(now), footerRow(before), "the footer is shorter, and nothing else");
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

// Owner 2026-12-23: it was 140px tall for three short lines.
test("our footer is three lines close together", () => {
  const row = footerRow(renderFooterSnapshotCase(API, FOOTER_SNAPSHOT_CASES[0]!));
  const band = row.slice(row.lastIndexOf("<td style=", row.indexOf("You are receiving")));
  assert.match(band, /^<td style="padding:16px 0px/);
  assert.deepEqual(
    [...band.matchAll(/margin:0 0 (\d+)px 0/g)].map((m) => Number(m[1])),
    [4, 4],
  );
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

describe("without a footer color, the footer takes the email's own", () => {
  const dark = FOOTER_SNAPSHOT_CASES.find((c) => c.name === "dark-card-light-only")!;
  const row = (footer: typeof dark.footer, card = "#18181b") =>
    footerRow(
      renderFooterSnapshotCase(API, {
        ...dark,
        footer,
        tsx: dark.tsx.replace('body-color="#18181b"', `body-color="${card}"`),
      }),
    );

  test("a dark email gets a dark footer with readable text", () => {
    const html = row({});
    assert.match(html, /background-color:#18181b/);
    assert.doesNotMatch(html, /background-color:#ffffff/);
    assert.match(html, /<p style="color:#ffffff;[^"]*">You are receiving/);
    assert.match(html, /#969697[^"]*">Work Reactor|color:#[0-9a-f]{6};[^"]*">Work Reactor/);
  });

  test("the brand's own accent is used when it reads on the email, not one clamped for white", () => {
    assert.match(row({ brandAccentColor: "#fde047" }), /<a [^>]*style="color:#fde047;/);
    // Off white, the same yellow can't be read and turns dark, as it always did.
    assert.match(row({ brandAccentColor: "#fde047" }, "#ffffff"), /<a [^>]*style="color:#18181b;/);
  });

  test("a color the workspace chose stays, white included", () => {
    assert.match(row({ brandFooterBgColor: "#ffffff" }), /background-color:#ffffff/);
    assert.match(row({ brandFooterBgColor: "#7c3aed" }), /background-color:#7c3aed/);
  });

  test("short, rgb(), hsl() and named colors are read; a see-through or unknown one keeps the white footer", () => {
    assert.match(row({ brandTextColor: "#111" }, "#000"), /background-color:#000000/);
    assert.doesNotMatch(row({ brandTextColor: "#111" }, "#000"), /color:#111/);
    assert.match(row({}, "rgb(24, 24, 27)"), /background-color:#18181b/);
    assert.match(row({}, "rebeccapurple"), /background-color:#663399/);
    assert.match(row({}, "hsl(0 0% 9%)"), /background-color:#171717/);
    for (const card of ["rgba(0,0,0,0.4)", "transparent", "var(--card)"])
      assert.match(row({}, card), /background-color:#ffffff/, card);
  });

  // Public (public.ts), and the color lands in a style attribute.
  test("under raw HTML, only a real color reaches the page", () => {
    const footer = (color: string) =>
      unitpostFooterHtml({ marketingFooter: buildMarketingFooterFragment({}, "tokens") }, color);
    assert.match(footer("#111827"), /^<table [^>]*background-color:#111827"/);
    for (const bad of ['red"><script>x</script>', "red;position:fixed", "url(https://x.example)"])
      assert.match(footer(bad), /^<table [^>]*background-color:#ffffff"><tr>/, bad);
  });

  // M-01: many raw emails set the page color only in <style>.
  test("a raw email's page color is read from its <style> too", () => {
    const band = (html: string) => {
      const out = prepareRawMarketing({
        html,
        unsubscribeUrl: "https://u.example/x",
        marketingFooter: buildMarketingFooterFragment({}, "tokens"),
      }).html!;
      return /<table role="presentation"[^>]*max-width:600px;margin:0 auto;background-color:(#[0-9a-f]{6})/.exec(
        out,
      )?.[1];
    };
    const page = (css: string, body = "<body>") =>
      `<html><head><style>${css}</style></head>${body}<p>Hi</p></body></html>`;
    for (const [html, color] of [
      [page("body{margin:0;background-color:#111827}"), "#111827"],
      [page("body, table { background: #111827 !important; }"), "#111827"],
      [page(".page{background:navy}", '<body class="page">'), "#000080"],
      [page("html{background:#111827}"), "#111827"],
      [page("html{background:#ffffff} body{background:#111827}"), "#111827"],
      ["<style>body{background:#111827}</style><p>Hi</p>", "#111827"],
      // A body is in its html, whatever the rule says about both.
      [page("html body{background:#111827}"), "#111827"],
      [page("html > body{background:#111827}"), "#111827"],
      [page("body{background:#111827} html body{color:#fff}"), "#111827"],
      [
        '<html class="mail"><style>.mail body{background:#111827}</style><body>Hi</body></html>',
        "#111827",
      ],
      [page(".web body{background:#111827}"), "#ffffff"],
      // A style about the picture alone leaves the color to the rule.
      [
        page("body{background-color:#111827}", '<body style="background-repeat:no-repeat">'),
        "#111827",
      ],
      [
        page("body{background:#111827}", '<body style="background:url(https://x.example/a.png)">'),
        "#ffffff",
      ],
      // The tag's own style wins, and a rule wins over bgcolor.
      [page("body{background:#111827}", '<body style="background:#fafafa">'), "#fafafa"],
      [page("body{background:#111827}", '<body bgcolor="#fafafa">'), "#111827"],
      // Not the page, not always, or not a color: white, as before.
      [page(".card{background:#111827}"), "#ffffff"],
      [page("@media (prefers-color-scheme:dark){body{background:#111827}}"), "#ffffff"],
      [page("body{background:url(https://x.example/a.png)}"), "#ffffff"],
      [page("body{background:rgba(0,0,0,.4)}"), "#ffffff"],
    ] as const)
      assert.equal(band(html), color, html);
  });
});
