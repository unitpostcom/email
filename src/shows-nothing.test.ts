import assert from "node:assert/strict";
import { test } from "node:test";

import { showsNothing } from "./shows-nothing";

test("nothing a reader would see", () => {
  for (const html of [
    "",
    "<table><tr><td>&nbsp;</td></tr></table>",
    "<p>\u00a0&zwnj;&#8203;</p>",
    "<!-- a note --><style>p{color:red}</style><p></p>",
    '<div style="display:none">Only in the inbox</div>',
    '<div style="display:none">Only in the inbox</div><p>&nbsp;</p>',
    "<!-- never closed",
    "<style>p{}",
  ])
    assert.equal(showsNothing(html), true, html);
});

test("words, a picture or a background is something", () => {
  for (const html of [
    "<p>Hi</p>",
    "plain words",
    "<p>0</p>",
    "<p>&copy;</p>",
    '<img src="https://a.co/a.png" alt="">',
    '<td background="https://a.co/bg.png"></td>',
    '<td style="background-image:url(https://a.co/bg.png)"></td>',
    '<div style="display:none">Inbox text</div><p>Hello</p>',
    '<div style="display:none">Inbox text</div><td style="background:red;background:url(https://a.co/bg.png)"></td>',
    '<div style="display:none">Inbox text</div><img src="https://a.co/a.png">',
    `<div style="display:none">x</div><p>${"word ".repeat(200)}</p>`,
  ])
    assert.equal(showsNothing(html), false, html);
});

test("a hostile body is read in one pass", () => {
  const started = performance.now();
  for (const part of ["<!--", "<style>", "<", "<p></p>", "&nbsp;"])
    showsNothing(part.repeat(80_000));
  for (const part of ["background:", "background ", "background=x "]) {
    showsNothing(`<p ${part.repeat(80_000)}></p>`);
    showsNothing(`<div style="display:none"></div><style>${part.repeat(80_000)}</style>`);
  }
  assert.ok(performance.now() - started < 2_000);
});
