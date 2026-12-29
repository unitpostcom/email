import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTsx, printTsx } from "./codec";
import { renderToHtml } from "./render";
import { parseDocument } from "./schema";
import { documentHasUnsubscribeLink } from "./unsubscribe-link";

// Text `backgroundColor` / `borderRadius` and Column `verticalAlign` (0.12.0).

const html = (blocks: unknown[], extra: Record<string, unknown> = {}) =>
  renderToHtml(parseDocument({ blocks, ...extra }), { showPoweredBy: false });

test("unset, a line and a column render as before", () => {
  const out = html([
    {
      type: "row",
      id: "r",
      columns: [
        { type: "column", id: "c", width: 100, children: [{ type: "text", id: "t", text: "Hi" }] },
      ],
    },
  ]);
  assert.match(out, /<td[^>]*valign="top"[^>]*vertical-align:top/);
  const p = /<p\b[^>]*>Hi/.exec(out)![0];
  assert.doesNotMatch(p, /background-color|border-radius/);
});

test("a filled line and a centred column", () => {
  const out = html([
    {
      type: "row",
      id: "r",
      columns: [
        {
          type: "column",
          id: "c",
          width: 100,
          verticalAlign: "middle",
          children: [
            { type: "text", id: "t", text: "+0.52%", backgroundColor: "#d1f2c6", borderRadius: 10 },
          ],
        },
      ],
    },
  ]);
  assert.match(out, /<td[^>]*valign="middle"[^>]*vertical-align:middle/);
  assert.match(out, /<p[^>]*background-color:#d1f2c6;border-radius:10px[^>]*>\+0\.52%/);
});

test("both survive the Code tab", () => {
  const doc = parseDocument({
    blocks: [
      {
        type: "row",
        id: "r",
        columns: [
          {
            type: "column",
            id: "c",
            width: 100,
            verticalAlign: "bottom",
            children: [
              { type: "text", id: "t", text: "x", backgroundColor: "#eeeeee", borderRadius: 6 },
            ],
          },
        ],
      },
    ],
  });
  const tsx = printTsx(doc);
  assert.match(tsx, /vertical-align="bottom"/);
  assert.match(tsx, /border-radius=\{6\}/);
  const row = parseTsx(tsx).blocks[0] as unknown as {
    columns: {
      verticalAlign?: string;
      children: { backgroundColor?: string; borderRadius?: number }[];
    }[];
  };
  assert.equal(row.columns[0]!.verticalAlign, "bottom");
  assert.equal(row.columns[0]!.children[0]!.backgroundColor, "#eeeeee");
  assert.equal(row.columns[0]!.children[0]!.borderRadius, 6);
});

test("dark mode leaves a filled line's words in their light colour", () => {
  const theme = { darkMode: "auto" };
  const line = (more: object) =>
    /<p\b[^>]*>Hi/.exec(html([{ type: "text", id: "t", text: "Hi", ...more }], { theme }))![0];
  assert.match(line({}), /class="[^"]*ee-dm/);
  assert.doesNotMatch(line({ backgroundColor: "#fff7d6" }), /ee-dm/);
});

test("an unsubscribe link in the fill's own colour isn't one readers can see", () => {
  const doc = (color: string) =>
    parseDocument({
      category: "marketing",
      blocks: [
        {
          type: "text",
          id: "t",
          text: "Unsubscribe",
          backgroundColor: "#111111",
          content: [{ text: "Unsubscribe", marks: { link: "{{unsubscribe_url}}", color } }],
        },
      ],
    });
  assert.equal(documentHasUnsubscribeLink(doc("#ffffff")), true);
  assert.equal(documentHasUnsubscribeLink(doc("#111111")), false);
});
