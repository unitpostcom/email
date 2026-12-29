// Whether an email's rendered body has anything a reader would see. The campaign
// check asks it of each recipient's email, so a template whose only condition is
// false for somebody doesn't go out to them blank (2026-12-26).
//
// A wrong "nothing" would warn about a good email, so whatever isn't plainly
// empty counts as content.

import { htmlToPlainText } from "./text";

/** Elements whose content no reader sees, each with how it ends. */
const UNSEEN = new Map([
  ["style", /<\/style/gi],
  ["script", /<\/script/gi],
  ["title", /<\/title/gi],
  ["head", /<\/head/gi],
  ["template", /<\/template/gi],
]);
/** Something to see without any words. */
const PICTURE = /^<(?:img|v:|video|svg|picture|object|input|iframe)/i;
/** A background, up to its `;` or `>`: a picture when it names an address. */
const BACKGROUND = /\bbackground(?:-image)?\s*[:=]([^;>]*)/gi;
const ADDRESS = /url\(|https?:/i;
/** matchAll goes on after each one, so no character is read twice. */
const hasBackground = (html: string) => {
  for (const [, value] of html.matchAll(BACKGROUND)) if (ADDRESS.test(value!)) return true;
  return false;
};
/** Spaces, and the invisible characters inbox-preview padding is made of. */
const INVISIBLE =
  /&(?:nbsp|zwnj|zwj|shy|ensp|emsp|thinsp|#(?:160|173|847|820[0-7]|8203|8204|8205|8199|65279)|#x(?:a0|ad|34f|200[b-d]|2007|feff));|\u034f|[\s\u00a0\u00ad\u2000-\u200f\u2060\ufeff]/gi;
const HIDES =
  /display\s*:\s*none|visibility\s*:\s*hidden|mso-hide|opacity\s*:\s*0|max-height\s*:\s*0|aria-hidden|preheader|preview-text/i;
/** More text than an inbox preview holds: some of it is visible. */
const ENOUGH = 400;

/**
 * True when `html` (a body, without our footer) shows no words and no picture.
 * One pass that stops at the first proof of content, so it costs an ordinary
 * email next to nothing.
 */
export function showsNothing(html: string): boolean {
  // Text or a picture that counts unless something in the email is hidden.
  let shown = false;
  let seen = 0;
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open !== at)
      seen += html.slice(at, open < 0 ? undefined : open).replace(INVISIBLE, "").length;
    if (seen > ENOUGH) return false;
    if (seen > 0) shown = true;
    if (open < 0) break;
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const end = html.indexOf(">", open);
    if (end < 0) break;
    const tag = html.slice(open, end + 1);
    if (!shown && (PICTURE.test(tag) || hasBackground(tag))) shown = true;
    at = end + 1;
    const close = UNSEEN.get(/^<([a-z]+)/i.exec(tag)?.[1]?.toLowerCase() ?? "");
    if (close) {
      close.lastIndex = at;
      const found = close.exec(html);
      if (!found) break;
      at = found.index;
    }
  }
  // Hidden text may be all there is: only then is it worth reading closely.
  // Asked last: it reads the whole email, and most never get here.
  if (!HIDES.test(html)) return !shown;
  // A picture may sit beside the hidden text, or in it: call it content.
  if (/<(?:img|v:|video|svg)/i.test(html) || hasBackground(html)) return false;
  return htmlToPlainText(html).replace(INVISIBLE, "") === "";
}
