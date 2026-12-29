// SIMPLE-EMAIL RENDERER — the mail-client fragment.
//
// A Simple email must land in the inbox looking like a message a person typed
// in Gmail / Outlook / Spark. Those clients do NOT send plain text: they send
// `text/html` whose body is a BARE FRAGMENT — `<div dir="ltr">` with one
// `<div>` per line, `<b>/<i>/<u>`, `<a>`, `<ul>/<ol>`, Gmail's blockquote,
// a pasted image as a bare `<img>` on its own line, and inline `color` /
// `font-size` ONLY where the author set them. No doctype,
// no <head><style>, no wrapper <table>, no width, no background, no font
// stack. The receiving client renders that inside its own reading pane, so it
// inherits the client's font, colour and white background and reads as text.
//
// The designed renderer (render.ts) produces the opposite — a backdrop table,
// a 640px centred content table, a forced font stack, media queries, a
// managed footer and the "Sent with Unitpost" pill — which is why a "Simple" email used
// to arrive looking like a template (Mike, 2026-09-26, Spark ↔ Gmail compare).
//
// Rules, in order of how much they matter:
//  1. Emit EXACTLY the shapes Gmail emits (below). Not "semantically similar" —
//     the same tags and the same inline styles, so every client's stylesheet
//     treats it the way it treats a Gmail message.
//  2. Nothing structural. No tables, no widths, no backgrounds, no fonts.
//  3. The footer is TEXT. Marketing gets one muted line with the unsubscribe
//     link and the sender's name/address (Substack / Superhuman shape),
//     unless the email links to {{unsubscribe_url}} itself (ADR-0269);
//     transactional gets nothing. The "Sent with Unitpost" mark, when shown,
//     is one short text link — never the pill.
//  4. The text/plain alternative comes from the same blocks (text.ts).
//  5. An image is `<img>` with src (https only), alt, width (integer px) and
//     the one style `max-width:100%;height:auto` — nothing else (2026-10-12:
//     a newsletter author pastes screenshots into plain, reads-as-text mail).

import { expandLogic, HTML_METER } from "./logic-blocks";
import type {
  Block,
  EmailDocument,
  HeadingBlock,
  ImageBlock,
  ListBlock,
  TextBlock,
} from "./schema";
import {
  cssValue,
  escapeHtml,
  inlineStyle,
  interpolate,
  legacyFill,
  renderText,
  type Fill,
} from "./util";
import { hasAnnotations, isBlankFill, isEmptyFill, stripAnnotations } from "./annotate";
import { safeUrl } from "./sanitize";
import { resolveImageSrc } from "./library-image-url";
import { expandSimpleBlocks } from "./simple";
import type { GatedRun } from "./styled-tags";
import { documentFontStacks, loadWebFonts } from "./web-fonts";

export type SimpleRenderOptions = {
  variables?: Record<string, string>;
  /** Resolves the body's data (fill.ts); default: legacy over `variables`. The footer line always uses `variables`. */
  fill?: Fill;
  /** Marketing footer text pieces; omitted / undefined ⇒ no footer line. */
  footer?: {
    unsubscribeUrl?: string;
    companyName?: string;
    companyAddress?: string;
  } | null;
  /**
   * Given the rendered body, whether the footer line's sender and unsubscribe
   * pieces stay (render.ts: the email's own link to {{unsubscribe_url}}
   * replaces them, ADR-0269). Omitted ⇒ they stay.
   */
  keepFooter?: (bodyHtml: string) => boolean;
  /** Handed the body before anything goes under it (RenderOptions.onBody). */
  onBody?: (bodyHtml: string) => void;
  /**
   * Handed every line the body renders for this recipient, with its fill and
   * its HTML (render.ts: whether the email's own unsubscribe link showed,
   * ADR-0269).
   */
  onLeaf?: (block: Block, fill: Fill, html: string) => void;
  /** The minimal "Sent with Unitpost" line (resolveShowPoweredBy decides). */
  showPoweredBy?: boolean;
  /**
   * Base a hosted library image's relative `/img/{id}` src resolves against:
   * the same `effectiveAssetBase(...)` designed emails get (render.ts passes
   * `RenderOptions.assetBaseUrl` through). Every send path sets it; dashboard
   * previews leave it empty and keep the same-origin path.
   */
  assetBaseUrl?: string;
};

// Gmail's exact blockquote shape — clients recognise it as a quote.
const GMAIL_QUOTE_STYLE =
  "margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex";
// Gmail's indent step (Ctrl+]).
const INDENT_STEP_PX = 40;
// Muted footer text: readable on light and dark reading panes.
const FOOTER_COLOR = "#888888";

/** Inline runs → Gmail-shaped inline HTML: <b>/<i>/<u>/<strike>, <a>, span color/size. */
export function renderSimpleRuns(
  runs: GatedRun[],
  variables: Record<string, string> | Fill,
): string {
  const fill = asFill(variables);
  return runs
    .map((run) => {
      let html = fill.html(run.text).replace(/\n/g, "<br>");
      if (run.gate && isEmptyFill(html, fill)) return html;
      const m = run.marks ?? {};
      if (m.bold) html = `<b>${html}</b>`;
      if (m.italic) html = `<i>${html}</i>`;
      if (m.underline) html = `<u>${html}</u>`;
      if (m.strike) html = `<strike>${html}</strike>`;
      // Only what the author explicitly set — the client supplies the rest.
      // Gmail emits font-family / color / size on a <span> exactly like this.
      // Values are author-controlled: cssValue keeps them inside the
      // attribute (inlineStyle runs every value through it).
      const style = inlineStyle({
        "font-family": m.fontFamily,
        color: m.color,
        "background-color": m.background,
        "font-size": m.fontSize ? `${m.fontSize}px` : undefined,
      });
      if (m.link) {
        const href = escapeHtml(safeUrl(fill.text(m.link)));
        const aStyle =
          m.underline === false ? `${style ? `${style};` : ""}text-decoration:none` : style;
        html = `<a href="${href}" target="_blank"${aStyle ? ` style="${aStyle}"` : ""}>${html}</a>`;
      } else if (style) {
        html = `<span style="${style}">${html}</span>`;
      }
      return html;
    })
    .join("");
}

function asFill(v: Record<string, string> | Fill): Fill {
  return typeof (v as Fill).text === "function"
    ? (v as Fill)
    : legacyFill(v as Record<string, string>);
}

function lineStyle(block: TextBlock | HeadingBlock): string {
  const parts: string[] = [];
  const indent = block.padding?.left;
  if (indent && indent > 0)
    parts.push(`margin-left:${Math.round(indent / INDENT_STEP_PX) * INDENT_STEP_PX || indent}px`);
  if (block.align && block.align !== "left") parts.push(`text-align:${block.align}`);
  // Explicit author styling only — a default text colour / size is the
  // client's business, exactly like Gmail leaves them off.
  if (block.color && cssValue(block.color)) parts.push(`color:${cssValue(block.color)}`);
  return parts.join(";");
}

function renderLine(block: TextBlock, fill: Fill): string {
  const inner =
    block.content && block.content.length
      ? renderSimpleRuns(block.content, fill)
      : fill.html(block.text).replace(/\n/g, "<br>");
  const style = lineStyle(block);
  // A blank line is `<div><br></div>` — Gmail's Enter-twice.
  if (isBlankFill(inner, fill)) return `<div${style ? ` style="${style}"` : ""}><br></div>`;
  return `<div${style ? ` style="${style}"` : ""}>${inner}</div>`;
}

function renderHeadingLine(block: HeadingBlock, fill: Fill): string {
  // A "heading" in a Simple email is just a bold line, a little larger — the
  // way you'd make a heading in Gmail (Ctrl+B + font size), not an <h1>.
  const inner =
    block.content && block.content.length
      ? renderSimpleRuns(block.content, fill)
      : fill.html(block.text);
  const size = block.level === 1 ? "large" : block.level === 2 ? "medium" : undefined;
  const style = lineStyle(block);
  const body = size ? `<span style="font-size:${size}"><b>${inner}</b></span>` : `<b>${inner}</b>`;
  return `<div${style ? ` style="${style}"` : ""}>${body}</div>`;
}

function renderSimpleList(block: ListBlock, fill: Fill): string {
  const tag = block.ordered ? "ol" : "ul";
  const items = block.items
    .map((item) => {
      const inner =
        item.content && item.content.length
          ? renderSimpleRuns(item.content, fill)
          : fill.html(item.text).replace(/\n/g, "<br>");
      return `<li>${isBlankFill(inner, fill) ? "<br>" : inner}</li>`;
    })
    .join("");
  return `<${tag}>${items}</${tag}>`;
}

// The one inline style a Simple <img> carries: never wider than the reader's
// column, height from the aspect ratio. `display:block` is added only on a
// left-aligned line (it drops the inline descender gap; a centred line needs
// the image inline so `text-align` can place it).
export const SIMPLE_IMAGE_STYLE = "max-width:100%;height:auto";
/** The only attributes a Simple <img> may carry. */
export const SIMPLE_IMAGE_ATTRS = ["src", "alt", "width", "style"] as const;

// A hosted library image, still relative: the same-origin path a dashboard
// preview loads (`/img/{id}`, or the legacy byte proxy). Only ever emitted
// when no asset base was given, i.e. never on a send.
const LIBRARY_RELATIVE_SRC_RE =
  /^\/(?:img\/[0-9a-fA-F-]{8,}|api\/library-images\/[0-9a-fA-F-]{8,}\/raw)$/;

/**
 * The src a Simple <img> may carry, or null when the image cannot go out.
 * Variables interpolate first, then a hosted library path resolves through the
 * designed renderer's asset-host logic (resolveImageSrc). What survives is an
 * absolute `https://host/…` URL — never http:, data:, cid:, javascript: or a
 * host-less value — or, with no asset base (a dashboard preview), the
 * same-origin library path.
 */
export function simpleImageSrc(
  src: string,
  variables: Record<string, string> | Fill = {},
  assetBaseUrl?: string,
): string | null {
  const resolved = resolveImageSrc(asFill(variables).text(src ?? ""), assetBaseUrl).trim();
  // oxlint-disable-next-line no-control-regex -- a URL with a control character is refused
  if (!resolved || /[\s\u0000-\u001f\u007f]/.test(resolved)) return null;
  if (/^https:\/\/[^/?#@\\]+(?:[/?#]|$)/i.test(resolved)) return resolved;
  if (!(assetBaseUrl ?? "").trim() && LIBRARY_RELATIVE_SRC_RE.test(resolved)) return resolved;
  return null;
}

/** A Simple image width: a positive integer number of px, or null (best fit). */
export function simpleImageWidth(width: unknown): number | null {
  if (typeof width !== "number" || !Number.isFinite(width)) return null;
  const px = Math.round(width);
  return px >= 1 ? px : null;
}

// One image, one line — Gmail's pasted-image shape minus Gmail's own cid:
// attachment: `<div><img src alt width style></div>`, inside `<a>` when the
// image links somewhere. One with no picture chosen is left out, as in a
// designed email. One that can't be sent (http:, a data: URI…) never emits a
// tag: its alt text stays as a line instead.
function renderSimpleImage(
  block: ImageBlock,
  fill: Fill,
  assetBaseUrl: string | undefined,
): string {
  if (!fill.text(block.src ?? "").trim()) return "";
  const alt = fill.html((block.alt ?? "").replace(/\s+/g, " ").trim());
  const rawHref = block.href ? safeUrl(fill.text(block.href)).trim() : "";
  const href = rawHref && rawHref !== "#" ? escapeHtml(rawHref) : "";
  const align = block.align === "center" || block.align === "right" ? block.align : "left";
  const line = (inner: string) =>
    `<div${align === "left" ? "" : ` style="text-align:${align}"`}>${inner}</div>`;
  const link = (inner: string) => (href ? `<a href="${href}" target="_blank">${inner}</a>` : inner);

  const src = simpleImageSrc(block.src, fill, assetBaseUrl);
  if (!src) {
    const label = isEmptyFill(alt, fill) ? (href ? "Open image" : "") : alt;
    return label ? line(link(label)) : "";
  }
  const width = simpleImageWidth(block.width);
  const style = align === "left" ? `${SIMPLE_IMAGE_STYLE};display:block` : SIMPLE_IMAGE_STYLE;
  return line(
    link(
      `<img src="${escapeHtml(src)}" alt="${alt}"${width ? ` width="${width}"` : ""} style="${style}">`,
    ),
  );
}

// `</ul><ul>` (or ol) side by side is one list split by a loop. Item text is
// escaped, so the tags matched are only ever the renderer's own.
function mergeAdjacentLists(html: string): string {
  const merged = html.replace(/<\/(ul|ol)><\1>/g, "");
  return hasAnnotations(merged) ? continueNumbering(merged) : merged;
}

// A preview draws a frame around each Condition and Loop, so two parts of one
// numbered list can't be joined across it: the next part goes on counting from
// the last one instead, as the sent list does.
function continueNumbering(html: string): string {
  let count = 0;
  let closedAt = -1;
  return html.replace(/<ol(?: start="\d+")?>|<\/ol>|<li>/g, (tag, at: number) => {
    if (tag === "<li>") count++;
    else if (tag === "</ol>") closedAt = at + tag.length;
    else {
      const goesOn = closedAt !== -1 && stripAnnotations(html.slice(closedAt, at)) === "";
      if (!goesOn) count = 0;
      return count ? `<ol start="${count + 1}">` : "<ol>";
    }
    return tag;
  });
}

function renderSimpleBlock(
  block: Block,
  fill: Fill,
  assetBaseUrl?: string,
  onLeaf?: (block: Block, fill: Fill, html: string) => void,
): string {
  if (block.type === "condition" || block.type === "loop") {
    // Its lines in its place (v2): the branch that holds, or once per item.
    // A list line repeated per item is one list, as written: each item's
    // own <ul> would space the bullets apart and restart a numbered list
    // at 1. Only here: a document without logic renders as before.
    return mergeAdjacentLists(
      expandLogic(
        block,
        fill,
        (child) => renderSimpleBlock(child, fill, assetBaseUrl, onLeaf),
        HTML_METER,
      ).join(""),
    );
  }
  const html = renderSimpleLine(block, fill, assetBaseUrl);
  onLeaf?.(block, fill, html);
  return html;
}

function renderSimpleLine(
  block: Exclude<Block, { type: "condition" | "loop" }>,
  fill: Fill,
  assetBaseUrl?: string,
): string {
  switch (block.type) {
    case "text":
      return renderLine(block, fill);
    case "heading":
      return renderHeadingLine(block, fill);
    case "list":
      return renderSimpleList(block, fill);
    case "image":
      return renderSimpleImage(block, fill, assetBaseUrl);
    case "divider":
      // Gmail has no rule in the plain composer; a thin rule is the closest
      // honest equivalent and still reads as text.
      return `<div><hr style="border:none;border-top:1px solid #cccccc;margin:8px 0"></div>`;
    default: {
      // Unreachable for documents passed through expandSimpleBlocks. Never emit
      // layout: fall back to the block's text, or nothing.
      const text =
        "text" in block && typeof (block as { text?: unknown }).text === "string"
          ? (block as { text: string }).text
          : "";
      return text.trim() ? `<div>${fill.html(text)}</div>` : "";
    }
  }
}

/** Gmail's blockquote wrapper, for quoting a block of lines. Exported for the composer preview. */
export function simpleQuote(innerHtml: string): string {
  return `<blockquote class="gmail_quote" style="${GMAIL_QUOTE_STYLE}">${innerHtml}</blockquote>`;
}

function footerLine(opts: SimpleRenderOptions, variables: Record<string, string>): string {
  const f = opts.footer;
  const pieces: string[] = [];
  if (f) {
    const who = [f.companyName, f.companyAddress]
      .map((s) => (s ? renderText(s, variables) : ""))
      .filter(Boolean)
      .join(", ");
    if (who) pieces.push(`Sent by ${who}`);
    if (f.unsubscribeUrl) {
      const href = escapeHtml(safeUrl(interpolate(f.unsubscribeUrl, variables)));
      pieces.push(
        `<a href="${href}" target="_blank" style="color:${FOOTER_COLOR}">Unsubscribe</a>`,
      );
    }
  }
  if (opts.showPoweredBy) {
    // "Sent with" stays muted text. Only the word is the link, so a mail
    // client that recolours anchors does not paint the whole phrase. The link
    // carries the footer grey too: it was #ffffff, which vanished on every
    // white reading pane (2026-10-09).
    pieces.push(
      `Sent with <a href="https://www.unitpost.com?utm_source=email_footer&utm_medium=powered_by_simple" target="_blank" style="color:${FOOTER_COLOR};text-decoration:underline"><span style="color:${FOOTER_COLOR};text-decoration:underline">Unitpost</span></a>`,
    );
  }
  if (pieces.length === 0) return "";
  // One muted line, separated from the body by a blank line — how a human
  // signature block sits. No table, no border, no background.
  return `<div><br></div><div style="color:${FOOTER_COLOR};font-size:12px">${pieces.join(" · ")}</div>`;
}

/**
 * Render a Simple document to the mail-client fragment. Returns HTML with NO
 * document shell — callers hand it to the provider as the text/html part
 * exactly like Gmail does.
 */
export function renderSimpleHtml(doc: EmailDocument, options: SimpleRenderOptions = {}): string {
  const variables = options.variables ?? {};
  const fill = options.fill ?? legacyFill(variables);
  // A Simple document can still hold blocks this fragment can't draw (a
  // <Section> written by an agent, a document saved before the validator).
  // Expand them to lines rather than dropping them: on 2026-10-13 a Simple
  // template whose copy sat inside one <Section> sent as an EMPTY email.
  const blocks = expandSimpleBlocks(doc.blocks);
  const body = blocks
    .map((b) => renderSimpleBlock(b, fill, options.assetBaseUrl, options.onLeaf))
    .filter(Boolean)
    .join("");
  options.onBody?.(body);
  const keep = options.footer ? (options.keepFooter?.(body) ?? true) : false;
  const line = footerLine(keep ? options : { ...options, footer: null }, variables);
  // Here, not only in renderToHtml: a reply from the inbox is this fragment.
  return loadWebFonts(`<div dir="ltr">${body}${line}</div>`, () => documentFontStacks(doc));
}

/** The exact tags a Simple email may contain — the composer + tests hold to this. */
export const SIMPLE_ALLOWED_TAGS = [
  "div",
  "br",
  "b",
  "i",
  "u",
  "strike",
  "a",
  "span",
  "ul",
  "ol",
  "li",
  "blockquote",
  "hr",
  "img",
] as const;

/**
 * PREVIEW ONLY. A Simple fragment has no shell by design — in the inbox the
 * client's reading pane supplies font, size, colour and background. A bare
 * <iframe> would instead show browser defaults (Times New Roman, 16px), which
 * is not what the recipient sees. Wrap the fragment in Gmail's reading-pane
 * defaults for our previews / thumbnails. Never used for sending.
 */
export function wrapSimplePreview(fragment: string): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>` +
    `<body style="margin:0;padding:16px 20px;background:#ffffff;color:#222222;font-family:Arial,Helvetica,sans-serif;font-size:small;line-height:1.5;word-wrap:break-word;">` +
    `${fragment}</body></html>`
  );
}

/** Render for a preview surface: designed docs unchanged, simple docs wrapped in the reading-pane shell. */
export function isSimpleFragment(html: string): boolean {
  return html.startsWith('<div dir="ltr">');
}
