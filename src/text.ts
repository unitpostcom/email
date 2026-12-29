import { POWERED_BY_SENTINEL, POWERED_BY_TEXT } from "./brand-mark";
import type sanitizeHtml from "sanitize-html";
import {
  EmailDocumentSchema,
  normalizeMarketingFooterFragment,
  type Block,
  type ComponentFragment,
  type EmailDocument,
  type ImageBlock,
  type LeafBlock,
  type SectionChild,
  type ColumnChild,
} from "./schema";
import { replaceListMarkers, replaceMarkdownLinks } from "./linear-scans";
import {
  editOutsideUrls,
  markUnderscores,
  NO_EMPHASIS_TAGS,
  readUnderscores,
} from "./markdown-urls";
import { filledMarkupText } from "./html-block-cache";
import { sanitizeNested } from "./nesting";
import { safeUrl, sanitizeEmailHtml } from "./sanitize";
import { interpolate, legacyFill, type Fill } from "./util";
import { appendUnitpostFooter, renderToHtml } from "./render";
import {
  documentMentionsUnsubscribeToken,
  effectiveUnitpostFooter,
  rawMarketingAddsFooter,
  unsubscribeTokenPattern,
  normalizeDocumentHrefs,
  type UnitpostFooterMode,
  normalizeRawMarketingHrefs,
  normalizeVariableHrefs,
  resolvedUnsubscribeUrl,
  textHasPostalAddress,
} from "./unsubscribe-link";
import { textWithOurUnsubscribeTag } from "./unsubscribe-tags";
import { documentFill, type TemplateLogic } from "./fill";
import { stripAnnotations } from "./annotate";
import { expandLogic, isLogicBlock, TEXT_METER } from "./logic-blocks";
import type { GatedRun } from "./styled-tags";

type Vars = Record<string, string>;

export type TextRenderOptions = {
  marketingFooter?: ComponentFragment;
  footerVars?: Record<string, string>;
  // The one-line "Sent with Unitpost" mark. Off unless asked for (see
  // RenderOptions.showPoweredBy).
  showPoweredBy?: boolean;
  // false: body links print their label only, never the URL (our own system
  // emails). "action": the same, except a button prints "Label: url" on one
  // line, for an email whose one action is that link (a team invite). The
  // marketing footer and the powered-by line are unaffected.
  links?: TextLinks;
  // Template language v2: the message's session (RenderOptions.logic).
  logic?: TemplateLogic;
  // Whether the HTML part got the Unitpost footer (RenderOptions.
  // onUnitpostFooter), so both parts agree. Omitted: decided here the same
  // way, from the body rendered without a logic session.
  unitpostFooter?: boolean;
};

export type TextLinks = boolean | "action";

const NAMED_TEXT_REFS: Readonly<Record<string, string>> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

// One pass, left to right: `&amp;lt;` is the text "&lt;", never "<". (It used
// to replace `&amp;` first and then `&lt;`, decoding twice.)
function decodeEntities(value: string): string {
  const decodeCodePoint = (raw: string, radix: 10 | 16): string => {
    const point = Number.parseInt(raw, radix);
    return Number.isSafeInteger(point) && point >= 0 && point <= 0x10ffff
      ? String.fromCodePoint(point)
      : "�";
  };
  return value.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(nbsp|amp|lt|gt|quot|apos));/gi,
    (_match, dec?: string, hex?: string, name?: string) =>
      dec !== undefined
        ? decodeCodePoint(dec, 10)
        : hex !== undefined
          ? decodeCodePoint(hex, 16)
          : NAMED_TEXT_REFS[name!.toLowerCase()]!,
  );
}

// Text put back into the HTML that the last pass of htmlToPlainText parses
// again. Escaped, so that pass decodes it exactly once: unescaped, a link's
// `&region=us` read as `®ion=us` (legacy `&reg` with no semicolon) and a
// decoded `<` started a tag that swallowed the rest of the line.
function escapeForReparse(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function cleanLines(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[\t ]+/g, " ").trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Where a block element opened, until the tags around it are gone.
const BLOCK_START = "\u0001";

/**
 * A line break before a block that follows words on the same line. None after
 * a list bullet ("• <p>One</p>" stays one line) or a table cell's tab.
 */
function breakBeforeBlocks(value: string): string {
  if (!value.includes(BLOCK_START)) return value;
  return value
    .split("\n")
    .map((line) => {
      // What the output line holds so far, and whether it ends at a cell's
      // tab. Kept as the line grows: reading all of it again at each block
      // took seconds for 512 KB of table cells and blocks.
      let holds: "nothing" | "bullet" | "words" = "nothing";
      let tab = false;
      return line
        .split(BLOCK_START)
        .map((part) => {
          const own = part.trim();
          const breaks = own !== "" && holds === "words" && !tab;
          if (own !== "")
            holds = own === "•" && (breaks || holds === "nothing") ? "bullet" : "words";
          tab = /\t *$/.test(part) || (!breaks && tab && /^ *$/.test(part));
          return breaks ? `\n${part}` : part;
        })
        .join("");
    })
    .join("\n");
}

// Inline-CSS patterns that hide an element from the rendered email. Anything
// matching is invisible in the HTML variant, so it must not surface in the text
// variant either (the classic leak is the hidden inbox "preheader" span, which
// otherwise becomes the first line of the plain-text alternative).
const HIDDEN_STYLE =
  /display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|opacity\s*:\s*0(?:[;\s]|$)|max-height\s*:\s*0(?:px)?(?:[;\s]|$)/i;

function isHiddenFrame(frame: sanitizeHtml.IFrame): boolean {
  const attribs = frame.attribs ?? {};
  // (The bare `hidden` attribute is stripped by sanitize-html before this
  // filter runs, so it can't be checked here; email templates hide via CSS.)
  if ((attribs["aria-hidden"] ?? "").toLowerCase() === "true") return true;
  if (HIDDEN_STYLE.test(attribs.style ?? "")) return true;
  // Common template-builder conventions for the hidden inbox snippet.
  return /(?:^|\s)(?:preheader|preview-text|hidden)(?:\s|$)/i.test(attribs.class ?? "");
}

// Drop everything that never renders as visible body text: document metadata
// (<head>, <title>, <style>) and hidden elements with their contents. Tags
// themselves are all kept so the block-to-newline pass below still sees
// structure. Runs BEFORE sanitizeEmailHtml because that pass discards
// <head>/<title> tags while keeping their inner text.
// sanitize-html's `nonTextTags` only applies to tags that are NOT allowed, so
// with every tag allowed the metadata tags go through exclusiveFilter instead
// (true = drop the element together with its contents). `allowVulnerableTags`
// only silences the warning about <script>/<style> in `allowedTags`; both are
// removed here, and the output is reduced to text before anything consumes it.
const NON_VISIBLE_TAGS = new Set(["head", "title", "style", "script", "noscript", "template"]);

function stripInvisible(html: string): string {
  return sanitizeNested(html, {
    allowedTags: false,
    allowedAttributes: false,
    allowVulnerableTags: true,
    exclusiveFilter: (frame) =>
      NON_VISIBLE_TAGS.has(frame.tag.toLowerCase()) || isHiddenFrame(frame),
  });
}

// Gmail's text/plain rendering of an inline image is "[image: <alt>]". Images
// with no alt (tracking pixels, spacers, decorative gifs) leave nothing behind.
function imagePlaceholder(tag: string): string {
  const match = /\balt\s*=\s*(["'])(.*?)\1/i.exec(tag);
  const alt = match ? decodeEntities(match[2]).replace(/\s+/g, " ").trim() : "";
  return alt ? escapeForReparse(`[image: ${alt}]`) : "";
}

/** Convert a safe HTML fragment into readable text without pretending styles survive. */
export function htmlToPlainText(input: string): string {
  const safe = sanitizeEmailHtml(stripInvisible(input)).html.replace(
    /<img\b[^>]*>/gi,
    imagePlaceholder,
  );
  const linked = safe.replace(
    /<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi,
    (_match, _quote: string, rawHref: string, rawLabel: string) => {
      const label = decodeEntities(
        sanitizeNested(rawLabel, { allowedTags: [], allowedAttributes: {} }),
      ).trim();
      const href = safeUrl(decodeEntities(rawHref)).trim();
      // Our own mark keeps its words and drops the URL — never "Sent with
      // Unitpost (https://www.unitpost.com?utm_source=…)". The pill links the
      // whole phrase; Simple's line links only "Unitpost" ("Sent with " sits
      // outside the <a>), so the label alone is right for both.
      if (href.includes(POWERED_BY_SENTINEL)) {
        return escapeForReparse(label.replace(/\s+/g, " ") || POWERED_BY_TEXT);
      }
      if (!href || href === "#" || href === label) return escapeForReparse(label || href);
      return escapeForReparse(label ? `${label} (${href})` : href);
    },
  );
  const withBreaks = linked
    .replaceAll(BLOCK_START, "")
    // A block starts on its own line. Marked here and settled once the tags
    // are gone (breakBeforeBlocks): "Hello<div>second" read "Hellosecond", and
    // our mark ran into the sender's last word.
    .replace(/<(?:p|div|h[1-6]|table|ul|ol|blockquote|pre)\b[^>]*>/gi, BLOCK_START)
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    // Adjacent table cells collapse into one word ("Subtotal$10") without a
    // separator; a tab is normalized to a single space by cleanLines.
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<\/(?:p|div|h[1-6]|li|tr|table|blockquote|pre)>/gi, "\n")
    .replace(/<hr\b[^>]*>/gi, "\n———\n");
  return cleanLines(
    decodeEntities(
      breakBeforeBlocks(sanitizeNested(withBreaks, { allowedTags: [], allowedAttributes: {} })),
    ),
  );
}

function inlineRunsToText(runs: GatedRun[], fill: Fill, links: TextLinks): string {
  return runs
    .map((run) => {
      const label = fill.text(run.text);
      if (links !== true || (run.gate && label === "")) return label;
      const href = run.marks?.link ? safeUrl(fill.text(run.marks.link)).trim() : "";
      if (!href || href === "#" || href === label) return label || href;
      return label ? `${label} (${href})` : href;
    })
    .join("");
}

function markdownToText(markdown: string, links: TextLinks): string {
  // Links, bullets and numbers are scans (linear-scans.ts); the link scan
  // keeps balanced parentheses in an href. The heading, emphasis and code
  // regexes run with every URL masked (markdown-urls.ts): `_…_` used to strip
  // the underscores out of `utm_source=email&utm_medium=newsletter`.
  return cleanLines(
    editOutsideUrls(
      markdown,
      (s, keep) =>
        replaceMarkdownLinks(s, (text, href) =>
          links === true ? `${text} (${keep(href)})` : text,
        ),
      (linked) => {
        const unheaded = linked.replace(/^\s{0,3}#{1,6}\s+/gm, "");
        const bulleted = replaceListMarkers(unheaded, "bullet", () => "• ");
        const numbered = replaceListMarkers(bulleted, "numbered", (n) => `${n}. `);
        return numbered
          .replace(/\*\*([^*]+)\*\*/g, "$1")
          .replace(/\*([^*]+)\*/g, "$1")
          .replace(/`([^`]+)`/g, "$1");
      },
    ),
  );
}

function leafToText(block: LeafBlock, fill: Fill, links: TextLinks): string {
  switch (block.type) {
    case "text":
    case "heading":
      return block.content?.length
        ? inlineRunsToText(block.content, fill, links)
        : fill.text(block.text);
    case "list":
      return block.items
        .map((item, i) => {
          const line = item.content?.length
            ? inlineRunsToText(item.content, fill, links)
            : fill.text(item.text);
          return `${block.ordered ? `${i + 1}.` : "•"} ${line}`;
        })
        .join("\n");
    case "button": {
      const label = fill.text(block.text).trim();
      if (links === false) return label;
      const href = safeUrl(fill.text(block.href)).trim();
      if (!href || href === "#" || href === label) return label || href;
      if (links === "action") return label ? `${label}: ${href}` : href;
      return label ? `${label}\n${href}` : href;
    }
    case "link": {
      const label = fill.text(block.text).trim();
      if (links !== true) return label;
      const href = safeUrl(fill.text(block.href)).trim();
      if (!href || href === "#" || href === label) return label || href;
      return label ? `${label} (${href})` : href;
    }
    case "image": {
      // Same "[image: alt]" convention as the HTML-to-text path (Gmail parity)
      // so a designed image and a raw <img> read identically in text/plain.
      // One with no picture isn't in the HTML either.
      if (!fill.text(block.src).trim()) return "";
      const alt = fill.text(block.alt).replace(/\s+/g, " ").trim();
      const label = alt ? `[image: ${alt}]` : "";
      if (links !== true) return label;
      const target = block.href ? safeUrl(fill.text(block.href)).trim() : "";
      if (!target || target === "#") return label;
      return label ? `${label} (${target})` : target;
    }
    case "divider":
      return "———";
    case "spacer":
      return "";
    case "markdown":
      return readUnderscores(
        markdownToText(fill.text(markUnderscores(block.markdown)), links),
        NO_EMPHASIS_TAGS,
      );
    case "code":
      return fill.text(block.code);
    case "html": {
      const source = normalizeVariableHrefs(block.html);
      if (!fill.checkOnly && fill.markupPrinted)
        return filledMarkupText(fill.markupPrinted(source), htmlToPlainText);
      const markup = fill.markup(source);
      // A check reads only what the tags reported (Fill.checkOnly).
      if (fill.checkOnly) return markup;
      // A preview's marks (annotate.ts) go before the markup becomes text,
      // so its spacing is what a send's is.
      return htmlToPlainText(fill.marks ? stripAnnotations(markup) : markup);
    }
  }
}

// A Simple image is content the author pasted (a screenshot of a table, a
// photo), not decoration, so it always leaves its own line: Gmail's
// "[image: alt]", "[image]" when it has no alt, and the link it opens.
function simpleImageText(block: ImageBlock, fill: Fill, links: TextLinks): string {
  const alt = fill.text(block.alt).replace(/\s+/g, " ").trim();
  const target = block.href ? safeUrl(fill.text(block.href)).trim() : "";
  const link = links === true && target && target !== "#" ? target : "";
  // One with no picture isn't in the HTML either.
  if (!fill.text(block.src).trim()) return "";
  const label = alt ? `[image: ${alt}]` : "[image]";
  return link ? `${label} (${link})` : label;
}

function nodeToParts(
  block: Block | SectionChild | ColumnChild,
  fill: Fill,
  links: TextLinks = true,
  // A Simple email's image line reads as a placeholder, not a designed image.
  simple = false,
): string[] {
  // A Condition or a Loop (v2): its children's parts in its place.
  if (isLogicBlock(block)) {
    return expandLogic(
      block,
      fill,
      (child) => nodeToParts(child, fill, links, simple),
      TEXT_METER,
    ).flat();
  }
  if (simple && block.type === "image") {
    const text = simpleImageText(block, fill, links);
    return text ? [text] : [];
  }
  if (block.type === "section") {
    return block.children.flatMap((child) => nodeToParts(child, fill, links));
  }
  if (block.type === "row") {
    return block.columns.flatMap((column) =>
      column.children.flatMap((child) => nodeToParts(child, fill, links)),
    );
  }
  // A check keeps the leaf as written (see `tidy` in renderToText): an HTML
  // block's leaf is its whole markup.
  const leaf = leafToText(block, fill, links);
  const text = fill.checkOnly ? leaf : cleanLines(leaf);
  return text ? [text] : [];
}

/** "Acme ·" and "· 1 Main St" without the dot; "·" alone is nothing. */
function trimHangingDot(part: string): string {
  const start = part.startsWith("·") ? part.slice(1).trimStart() : part;
  return start.endsWith("·") ? start.slice(0, -1).trimEnd() : start;
}

// Our footer tokens, not the customer's data: always legacy.
function fragmentToText(fragment: ComponentFragment, vars: Vars): string[] {
  const fill = legacyFill(vars);
  // As in the HTML: a company line with no address loses its hanging " · ",
  // and one with neither goes.
  return normalizeMarketingFooterFragment(fragment)
    .blocks.flatMap((block) => nodeToParts(block, fill))
    .map(trimHangingDot)
    .filter(Boolean);
}

/**
 * Render the same versioned document used for HTML into its deterministic
 * text/plain MIME alternative. Formatting is removed, link destinations are
 * retained (unless `links: false`), variables use the same resolved bag, and
 * marketing compliance is appended from the same footer fragment/variables as
 * the HTML renderer.
 */
export function renderToText(
  rawDoc: EmailDocument,
  variables: Vars = {},
  options: TextRenderOptions = {},
): string {
  const doc = normalizeDocumentHrefs(rawDoc);
  const simple = doc.compositionMode === "simple";
  const links = options.links ?? true;
  const fill = documentFill(doc, variables, options);
  // A check (Fill.checkOnly) throws the text away: tidying its lines only
  // shapes output nobody reads, and an HTML block's whole markup is in it
  // (nodeToParts hands it back as written), so that tidying was a quarter of
  // a member's cost. The tags have all run by then; what they reported is
  // the same.
  const tidy = fill.checkOnly ? (value: string) => value : cleanLines;
  const parts = doc.blocks.flatMap((block) => nodeToParts(block, fill, links, simple));
  // ADR-0269: the HTML's decision. When the email's own link replaces our
  // footer, the text part still carries the URL: one "Unsubscribe: <url>"
  // line when the body text doesn't print it already.
  const marketing = doc.category === "marketing";
  const addFooter =
    marketing && (options.unitpostFooter ?? textAddsFooter(doc, variables, options));
  if (marketing && !addFooter) {
    const url = resolvedUnsubscribeUrl(variables, options.footerVars);
    const safe = url ? safeUrl(url).trim() : "";
    if (safe && !parts.some((p) => p.includes(safe))) parts.push(`Unsubscribe: ${safe}`);
  }

  if (simple) {
    // Simple: the footer is ONE line, mirroring the HTML fragment's single
    // muted line — a signature, not a footer block.
    const fv: Vars = {
      company_name: "",
      company_address: "",
      ...variables,
      ...(options.footerVars ?? {}),
    };
    const pieces: string[] = [];
    if (addFooter) {
      const who = [
        interpolate("{{company_name}}", fv).trim(),
        interpolate("{{company_address}}", fv).trim(),
      ]
        .filter((x) => x && !/^\{\{/.test(x))
        .join(", ");
      if (who) pieces.push(`Sent by ${who}`);
      const unsub = safeUrl(interpolate("{{unsubscribe_url}}", fv)).trim();
      if (unsub && unsub !== "{{unsubscribe_url}}") pieces.push(`Unsubscribe: ${unsub}`);
    }
    // The same one-line mark as every other text part (POWERED_BY_TEXT).
    if (options.showPoweredBy ?? false) pieces.push(POWERED_BY_TEXT);
    if (pieces.length) parts.push(pieces.join(" · "));
    return tidy(parts.filter(Boolean).join("\n\n"));
  }

  if (addFooter && !fill.checkOnly) {
    const footerVars: Vars = {
      company_name: "",
      company_address: "",
      ...variables,
      ...(options.footerVars ?? {}),
    };
    if (options.marketingFooter?.blocks.length) {
      parts.push(...fragmentToText(options.marketingFooter, footerVars));
    } else {
      const address = interpolate("{{company_address}}", footerVars).trim();
      const unsubscribe = safeUrl(interpolate("{{unsubscribe_url}}", footerVars)).trim();
      parts.push("You are receiving this email because you opted in.");
      parts.push(
        unsubscribe && unsubscribe !== "{{unsubscribe_url}}"
          ? `Unsubscribe\n${unsubscribe}`
          : "Unsubscribe",
      );
      if (address && address !== "{{company_address}}") parts.push(address);
    }
  }

  if (options.showPoweredBy ?? false) {
    parts.push(POWERED_BY_TEXT);
  }

  return tidy(parts.filter(Boolean).join("\n\n"));
}

// The footer decision for a text part rendered on its own (no HTML decision
// handed over): the same rule, on the body rendered without a logic session.
function textAddsFooter(doc: EmailDocument, variables: Vars, options: TextRenderOptions): boolean {
  if (effectiveUnitpostFooter(doc) === "auto" && !documentMentionsUnsubscribeToken(doc))
    return true;
  let added = true;
  renderToHtml(doc, variables, {
    footerVars: options.footerVars,
    onUnitpostFooter: (a) => {
      added = a;
    },
  });
  return added;
}

/** The Unitpost footer's text, on its own (a raw-HTML marketing send's text part, ADR-0269). */
export function unitpostFooterText(options: {
  marketingFooter?: ComponentFragment;
  footerVars?: Record<string, string>;
}): string {
  return renderToText(
    EmailDocumentSchema.parse({ category: "marketing", unitpostFooter: "auto" }),
    {},
    {
      marketingFooter: options.marketingFooter,
      footerVars: options.footerVars,
      unitpostFooter: true,
    },
  );
}

/**
 * A raw-HTML marketing send (ADR-0269): {{unsubscribe_url}} filled with the
 * recipient's link in both parts, our footer under the HTML unless it shows
 * its own link to it (rawMarketingAddsFooter), and the text part carrying the
 * link once.
 */
export function prepareRawMarketing(input: {
  html?: string;
  text?: string;
  unsubscribeUrl: string;
  marketingFooter?: ComponentFragment;
  footerVars?: Record<string, string>;
  /** The send's `unitpost_footer` (rawMarketingAddsFooter). */
  unitpostFooter?: UnitpostFooterMode;
}): { html?: string; text?: string; footerAdded: boolean } {
  const url = input.unsubscribeUrl;
  const token = unsubscribeTokenPattern();
  const footerVars = { ...(input.footerVars ?? {}), unsubscribe_url: url };
  // A link written as entities, percent-encoded, in triple braces or as
  // another tool's tag fills like the plain one (normalizeRawMarketingHrefs).
  const html = input.html
    ? normalizeRawMarketingHrefs(input.html).replace(token, escapeAttr(url))
    : input.html;
  const footerAdded = rawMarketingAddsFooter(html, input.unitpostFooter, url);
  const outHtml =
    html && footerAdded
      ? appendUnitpostFooter(html, { marketingFooter: input.marketingFooter, footerVars })
      : html;
  let text = input.text && textWithOurUnsubscribeTag(input.text).replace(token, url);
  if (text !== undefined) {
    const tail = rawMarketingTextTail(text, {
      url,
      footerAdded,
      marketingFooter: input.marketingFooter,
      footerVars,
    });
    if (tail) text = `${text.trimEnd()}\n\n${tail}`;
  }
  return { html: outHtml, text, footerAdded };
}

/**
 * What a raw marketing send's own text part gets appended (ADR-0269: the text
 * follows the HTML's footer decision). Core E2E 2026-12-18, F2: a text that
 * already printed the unsubscribe link used to get nothing at all, so a
 * text-only send had no postal address anywhere.
 *
 *   - no unsubscribe link in the text: our footer when the HTML gets it,
 *     otherwise the one "Unsubscribe: <url>" line;
 *   - the text has the link, and our footer is added (the HTML has no link of
 *     its own, or there is no HTML): no second unsubscribe link, only the
 *     sender's postal address, when the text doesn't already print it;
 *   - the text has the link and our footer is dropped (the HTML shows its
 *     own): nothing, as the HTML gets nothing.
 */
function rawMarketingTextTail(
  text: string,
  input: {
    url: string;
    footerAdded: boolean;
    marketingFooter?: ComponentFragment;
    footerVars: Record<string, string>;
  },
): string {
  if (!textLinksTo(text, input.url)) {
    return input.footerAdded
      ? unitpostFooterText({ marketingFooter: input.marketingFooter, footerVars: input.footerVars })
      : `Unsubscribe: ${input.url}`;
  }
  if (!input.footerAdded) return "";
  return postalAddressLine(text, input.footerVars);
}

/**
 * Is `url` an address of its own in this text? Inside another one
 * (`https://shop.example/?u=<url>`) it opts nobody out.
 */
function textLinksTo(text: string, url: string): boolean {
  for (let at = text.indexOf(url); at >= 0; at = text.indexOf(url, at + url.length)) {
    const before = /[^\s<>()[\]"'{}|,;]*$/.exec(text.slice(Math.max(0, at - 500), at))![0];
    const after = text[at + url.length] ?? "";
    if (!/[/=?&]/.test(before) && !/[\w/&?=#%-]/.test(after)) return true;
  }
  return false;
}

/**
 * The sender's postal address as one line ("Sent by <company>, <address>",
 * the Simple footer's wording), or "" when the workspace has no address or
 * the text already prints it. No link: the text copy prints none but the
 * unsubscribe one.
 */
function postalAddressLine(text: string, footerVars: Record<string, string>): string {
  const raw = footerVars.company_address ?? "";
  const address = raw.replace(/\s*\n\s*/g, ", ").trim();
  if (!address) return "";
  // Already printed? The HTML side's rule (whole address or its street line,
  // case and spacing ignored), plus the whole address with its commas,
  // periods and semicolons ignored too: "1 Main St\nSpringfield" is in a text
  // that says "1 Main St, Springfield" or "1 Main St. Springfield".
  const fold = (s: string) =>
    s
      .toLowerCase()
      .replace(/[\s,.;]+/g, " ")
      .trim();
  if (textHasPostalAddress(text, raw) || fold(text).includes(fold(raw))) return "";
  const company = (footerVars.company_name ?? "").trim();
  return `Sent by ${[company, address].filter(Boolean).join(", ")}`;
}

function escapeAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
