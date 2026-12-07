import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createBlock } from "./blocks";
import { parseTsx } from "./codec";
import { fitImportedHtml } from "./html-import";
import { SECTION_LAYOUTS } from "./layouts";
import { renderToHtml } from "./render";
import { SAMPLE_TEMPLATES } from "./samples";
import { EmailDocumentSchema } from "./schema";

// 2026-12-05: on a 375px phone, emails with a 536px image stayed 600px wide,
// although the `(max-width:600px)` query matched and `.ee-body` went
// `width:100%`. Each image frame was `<span style="display:inline-block;
// max-width:100%;width:536px">`. Every email is a stack of auto-layout tables,
// and a table cell can't be narrower than its content's min-content width: a
// fixed px width counts in full there, and the percentage max-width is ignored
// while that is worked out. The frame held its cell, and the card, at 600px.
// A frame's set width is now a cap (`width:100%;max-width:{w}px`), the
// fluid-hybrid idiom, which fills the same w px wherever there's room.

const frameOf = (html: string) => html.match(/<span style="(display:inline-block;[^"]*)">/)?.[1];

describe("image frames are fluid: a set width caps them, never fixes them", () => {
  test("a set width renders as max-width, with the image's width attribute kept for Outlook", () => {
    const html = renderToHtml(
      parseTsx(`<Image src="https://example.com/a.png" alt="A" width={536} />`),
    );
    assert.equal(frameOf(html), "display:inline-block;max-width:536px;width:100%;line-height:0");
    assert.match(html, /<img src="https:\/\/example\.com\/a\.png" alt="A" width="536" /);
    assert.doesNotMatch(html, /[;"]width:536px/);
  });

  test("a frame with no width renders exactly as before", () => {
    const html = renderToHtml(parseTsx(`<Image src="https://example.com/a.png" alt="A" />`));
    assert.equal(frameOf(html), "display:inline-block;max-width:100%;width:100%;line-height:0");
  });

  test("a pinned height, border and radius ride along unchanged", () => {
    const html = renderToHtml(
      parseTsx(
        `<Image src="https://example.com/a.png" alt="" width={240} height={160} border-radius={12} border-width={1} border-style="solid" border-color="#e4e4e7" />`,
      ),
    );
    assert.equal(
      frameOf(html),
      "display:inline-block;max-width:240px;width:100%;height:160px;border:1px solid #e4e4e7;border-radius:12px;overflow:hidden;line-height:0",
    );
    assert.match(html, / width="240" height="160" /);
  });

  test("a linked frame's link carries the same cap, so the frame sizes against a definite box", () => {
    const html = renderToHtml(
      parseTsx(
        `<Image src="https://example.com/a.png" alt="A" width={152} href="https://example.com/x" />`,
      ),
    );
    assert.match(
      html,
      /<a href="https:\/\/example\.com\/x" target="_blank" style="display:inline-block;max-width:152px;width:100%"><span style="display:inline-block;max-width:152px;width:100%;line-height:0">/,
    );
  });

  test("a linked frame with no width keeps its old link markup", () => {
    const html = renderToHtml(
      parseTsx(`<Image src="https://example.com/a.png" alt="A" href="https://example.com/x" />`),
    );
    assert.match(
      html,
      /<a href="https:\/\/example\.com\/x" target="_blank" style="display:inline-block;max-width:100%"><span style="display:inline-block;max-width:100%;width:100%;line-height:0">/,
    );
  });
});

// A word longer than its line (a "copy this link" URL, an email address, an
// order id) set the table's min-content width just as a fixed width does, and
// held the card open on a phone. The body and footer cells break such a word
// where it must; headings and columns keep whole words, since there a lower
// min-content broke display words and squeezed narrow columns below their
// longest word in emails that used to fit (measured on the kit, 2026-12-05).
describe("long words break in body copy, never in headings or columns", () => {
  const html = renderToHtml(
    parseTsx(
      `<Section><Heading level={1}>Hi</Heading><Text>https://example.com/a</Text></Section><Row><Column><Text>A</Text></Column><Column><Text>B</Text></Column></Row>`,
    ),
  );

  test("the body cell carries word-break:break-word, inline", () => {
    assert.match(html, /<tr><td style="padding:24px;word-break:break-word">/);
  });

  test("the marketing footer cell carries it too", () => {
    const marketing = renderToHtml(
      { ...parseTsx(`<Text>Hi</Text>`), category: "marketing" as const },
      { unsubscribe_url: "https://example.com/u" },
    );
    assert.match(marketing, /<tr><td style="padding:0;word-break:break-word;">/);
  });

  test("a heading and a column cell reset it to normal", () => {
    assert.match(html, /<h1 style="[^"]*;word-break:normal">Hi<\/h1>/);
    assert.match(html, /<td class="ee-col"[^>]*style="[^"]*word-break:normal[^"]*">/);
  });

  test("a heading's own custom CSS still wins", () => {
    const own = renderToHtml(
      parseTsx(`<Heading level={1} custom-css="word-break:break-word">x</Heading>`),
    );
    assert.match(own, /word-break:normal;word-break:break-word">x<\/h1>/);
  });
});

// Promotion audit, 2026-12-06: inherited by an author's own table (a Code
// template, a migrated one, an Html block in a Design email), `break-word`
// lowered every cell's min-content width, and an auto-layout table squeezed
// its short cells below their words: "Descri/ption", "Qua/ntity", "$1,29/9.00"
// in Chromium and WebKit at 600 and 800px, where 0.7 kept them whole. An Html
// block's markup now sits in a `word-break:normal` div of its own, so it is
// laid out as before 0.8, while our own text blocks keep breaking long words.
describe("an author's own HTML keeps its word breaking", () => {
  const RESET = '<div class="ee-html" style="word-break:normal">';
  const RECEIPT =
    '<table role="presentation" width="100%" cellpadding="6" cellspacing="0"><tr><th align="left">Item</th><th>Quantity</th><th align="right">Amount</th></tr><tr><td>Premium annual subscription including priority support and onboarding sessions</td><td align="center">12</td><td align="right">$1,299.00</td></tr></table>';
  const html = (overrides: Record<string, unknown> = {}) =>
    createBlock("html", { html: RECEIPT, ...overrides });

  test("an Html block's table sits in the reset; the body cell still breaks long words", () => {
    const out = renderToHtml(
      EmailDocumentSchema.parse({
        blocks: [createBlock("text", { text: "https://example.com/a" }), html()],
      }),
    );
    assert.ok(out.includes(`${RESET}<table role="presentation"`), "the reset wraps the table");
    assert.match(out, /<tr><td style="padding:24px;word-break:break-word">/);
  });

  test("a block with spacing keeps its wrapper, with the reset inside it", () => {
    const out = renderToHtml(EmailDocumentSchema.parse({ blocks: [html({ marginBottom: 16 })] }));
    assert.ok(out.includes(`<div style="margin:0 0 16px 0">${RESET}<table`));
  });

  test("a whole email in a Code template sits in the reset too", () => {
    const whole = `<!doctype html><html><body><table role="presentation" width="600" cellpadding="0" cellspacing="0"><tr><td>${RECEIPT}</td></tr></table></body></html>`;
    const doc = fitImportedHtml(
      EmailDocumentSchema.parse({ blocks: [createBlock("html", { html: whole })] }),
    );
    const out = renderToHtml(doc);
    assert.equal(out.split(RESET).length - 1, 1, "one reset, around the author's email");
    assert.match(out, new RegExp(`${RESET}<table role="presentation" width="600"`));
  });

  test("the workspace's own footer HTML gets the reset as well", () => {
    const out = renderToHtml(
      {
        ...EmailDocumentSchema.parse({ blocks: [createBlock("text", { text: "Hi" })] }),
        category: "marketing" as const,
      },
      { unsubscribe_url: "https://example.com/u" },
      {
        marketingFooter: {
          blocks: [
            createBlock("html", {
              html: '<table><tr><td>Acme Inc.</td><td>1 Main Street, Springfield</td></tr></table><a href="{{unsubscribe_url}}">Unsubscribe</a>',
            }),
          ],
        },
      },
    );
    assert.ok(out.includes(`${RESET}<table><tr><td>Acme Inc.</td>`));
  });

  test("the block's own custom CSS for word-break reaches the author's HTML, as before 0.8", () => {
    const out = renderToHtml(
      EmailDocumentSchema.parse({ blocks: [html({ customCss: "word-break: break-all" })] }),
    );
    assert.ok(!out.includes(RESET), "no reset over the author's choice");
    assert.match(out, /<div style="word-break: break-all"><table role="presentation"/);
  });
});

// The guard for whatever the renderer emits next. Outside Outlook's conditional
// comments, a fixed px width may sit only on an element something else makes
// fluid: the `.ee-body` card (the fluid media query), a column cell and the gap
// cell (the stacking media query; a non-stacking column is the author's fixed
// size), or an <img> (a replaced element: a fixed width there is a small icon or
// badge, which the table can't shrink below anyway). Anything else, like a span,
// div or link of a fixed width, holds its table open on a phone, as above.
describe("no element pins a table open on a phone", () => {
  const ALLOWED = [/^table\.ee-body\b/, /^td\.ee-col\b/, /^td\.ee-gap\b/, /^img\b/];

  const offenders = (html: string) => {
    const visible = html
      .replace(/<!--\[if [^\]]*mso[^\]]*\]>[\s\S]*?<!\[endif\]-->/g, "")
      .replace(/<!--\[if !mso\]><!-->|<!--<!\[endif\]-->/g, "");
    const out: string[] = [];
    for (const m of visible.matchAll(/<(\w+)([^>]*?)\sstyle="([^"]*)"/g)) {
      const [, tag, attrs, style] = m;
      if (!/(?:^|;)\s*(?:min-)?width\s*:\s*\d+(?:\.\d+)?px/.test(style)) continue;
      const cls = attrs.match(/class="([^"]*)"/)?.[1]?.split(/\s+/)[0];
      const key = cls ? `${tag}.${cls}` : tag;
      if (!ALLOWED.some((re) => re.test(key))) out.push(`<${key} style="${style.slice(0, 80)}">`);
    }
    return out;
  };

  test("every sample template, light and dark", () => {
    for (const s of SAMPLE_TEMPLATES) {
      for (const design of [
        s.design,
        { ...s.design, theme: { ...s.design.theme, darkMode: "auto" as const } },
      ]) {
        const html = renderToHtml(design, s.sampleValues, { showPoweredBy: true });
        assert.deepEqual(offenders(html), [], `${s.key}`);
      }
    }
  });

  test("every section layout", () => {
    for (const l of SECTION_LAYOUTS) {
      const html = renderToHtml(EmailDocumentSchema.parse({ blocks: l.build().blocks }));
      assert.deepEqual(offenders(html), [], l.key);
    }
  });

  test("the guard catches the old frame", () => {
    assert.deepEqual(
      offenders(`<span style="display:inline-block;max-width:100%;width:536px;line-height:0">`),
      [`<span style="display:inline-block;max-width:100%;width:536px;line-height:0">`],
    );
  });
});
