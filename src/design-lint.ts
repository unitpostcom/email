// ---------------------------------------------------------------------------
// Design lint — deterministic quality checks for a Designed email.
//
// `collectDocumentWarnings` (diagnostics.ts) flags what will MISRENDER. This
// pass flags what renders fine but reads badly: a button whose label fails
// contrast, an image with no alt text, a link still pointing at example.com,
// three competing primary buttons, 11px body copy, a gradient band with no
// solid fallback for Outlook. The rules are the measurable half of
// EMAIL_DESIGN.md (design-guide.ts), so an agent that wrote the email can fix
// them in the same turn and the evals can grade them without a model.
//
// Pure: no I/O, no rendering. Every hint names the block it concerns.
// ---------------------------------------------------------------------------

import {
  documentLinksToUnsubscribeUrl,
  effectiveUnitpostFooter,
  mentionsUnsubscribeToken,
  unsubscribeHints,
} from "./unsubscribe-link";
import { deadLinks, isDeadHref, isPlaceholderHref } from "./dead-links";
import { forEachBlockDeep, isLogicBlock, logicChildren } from "./logic-blocks";
import { BUILT_IN_VARIABLES } from "./variables/registry";
import type {
  Block,
  ButtonBlock,
  EmailDocument,
  ImageBlock,
  InlineRun,
  LeafBlock,
  SectionChild,
} from "./schema";
import { STYLE_TOKENS } from "./schema";
import { contrastRatio, readableTextOn, shadeToContrast } from "./color";
import { CONDITIONAL_BG_RE, darkContrast, darkModeEnabled, darkPalette } from "./dark-mode";
import {
  EMAIL_ASSETS_BASE,
  emailIconUrl,
  parseEmailIconUrl,
  type EmailIconName,
} from "./email-assets";
import { documentFontNotes } from "./web-fonts";
import { hasLintMarkdown, isLetterOrDash, removeAtRunStarts, trimEndChars } from "./linear-scans";

export type DesignHintRule =
  | "no-heading"
  | "multiple-h1"
  | "no-action"
  | "too-many-buttons"
  | "button-style"
  | "button-contrast"
  | "icon-contrast"
  | "logo-contrast"
  | "text-contrast"
  | "image-alt"
  | "placeholder-link"
  | "placeholder-image"
  | "placeholder-copy"
  | "small-text"
  | "font-not-loaded"
  | "centered-long-copy"
  | "gradient-fallback"
  | "background-image-fallback"
  | "markdown-syntax"
  | "footer-in-body"
  | "unsubscribe-token-as-text"
  | "unsubscribe-token-in-url"
  | "unsubscribe-link-hidden"
  | "own-unsubscribe-link"
  | "no-postal-address"
  | "no-preview-text"
  | "variable-heavy"
  | "tight-spacing"
  | "loose-spacing"
  | "loose-loop"
  | "spacing-doubled"
  | "edge-gutter"
  | "unsafe-css"
  | "dark-contrast"
  | "paired-columns";

export type DesignHint = {
  rule: DesignHintRule;
  /** "fix" = the email reads worse than it should; "check" = worth a look. */
  severity: "fix" | "check";
  /** One actionable line, written for the author (human or agent). */
  message: string;
  blockId: string | null;
};

// The stroke colour of our `ink` icons (render-email-assets.mts).
const ICON_INK = "#18181b";

// What an email fills by itself: the built-in registry's email names.
const SELF_FILLING = new Set(
  BUILT_IN_VARIABLES.filter((v) => v.channels.includes("email")).map((v) => v.name),
);

/** Ids of blocks (any depth) whose className carries a conditional background. */
function conditionalBgBlocks(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) for (const n of node) conditionalBgBlocks(n, out);
  else if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    if (
      typeof o.id === "string" &&
      typeof o.className === "string" &&
      CONDITIONAL_BG_RE.test(o.className)
    )
      out.push(o.id);
    for (const v of Object.values(o)) if (v && typeof v === "object") conditionalBgBlocks(v, out);
  }
  return out;
}

/** Below 3:1 nobody reads it comfortably ("fix"); up to `need` it misses WCAG AA ("check"). */
function contrastSeverity(ratio: number | null, need: number): DesignHint["severity"] | null {
  if (ratio === null || ratio >= need) return null;
  return ratio < 3 ? "fix" : "check";
}

// ------------------------------------------------------------ walking --

// `bgUnknown`: a container on the way down paints its background from
// customCss or a bg- class, which this walk doesn't resolve, so `bg` may not
// be what the reader sees (the icon check stays quiet then).
// `onCard`: nothing on the way down paints a background, so in dark mode the
// block sits on the dark card (render.ts surfaceCtx).
type Ctx = { bg: string; doc: EmailDocument; bgUnknown?: boolean; onCard?: boolean };
type Visit = (block: LeafBlock, ctx: Ctx) => void;
/** Section / Row / Column: what the lint reads off a container. */
type Container = {
  id: string;
  customCss?: string;
  className?: string;
  backgroundColor?: string;
  backgroundImage?: { src: string };
};

/** A background set from customCss or a (possibly variant) bg- class. */
function paintsCssBackground(b: { customCss?: string; className?: string }): boolean {
  return (
    /(^|;)\s*background(-color|-image)?\s*:/i.test(b.customCss ?? "") ||
    /(^|\s)(?:[\w-]+:)*bg-/.test(b.className ?? "")
  );
}

/** The solid colour a leaf paints behind itself in custom-css (an inline-block chip or pill), if any. */
function ownBackground(customCss: string | undefined): string | null {
  const m = /(?:^|;)\s*background(?:-color)?\s*:\s*(#[0-9a-f]{6}|#[0-9a-f]{3})\b/i.exec(
    customCss ?? "",
  );
  return m ? m[1]! : null;
}

/** The context inside a container: its own colour, and whether CSS may override it. */
function inside(
  ctx: Ctx,
  b: {
    backgroundColor?: string;
    customCss?: string;
    className?: string;
    backgroundImage?: unknown;
  },
): Ctx {
  return {
    ...ctx,
    bg: b.backgroundColor || ctx.bg,
    onCard: ctx.onCard && !b.backgroundColor && !b.backgroundImage && !paintsCssBackground(b),
    // Over a background picture the colour under an icon isn't knowable; the icon check stays quiet.
    bgUnknown:
      paintsCssBackground(b) ||
      Boolean(b.backgroundImage) ||
      (!b.backgroundColor && Boolean(ctx.bgUnknown)),
  };
}
type ContainerVisit = (block: Container) => void;

function walkChildren(
  children: SectionChild[],
  ctx: Ctx,
  visit: Visit,
  containers: ContainerVisit,
): void {
  for (const child of children) {
    if (isLogicBlock(child)) {
      // A Condition or a Loop has no look: its children sit on the same surface.
      walkChildren(logicChildren(child) as SectionChild[], ctx, visit, containers);
    } else if (child.type === "section") {
      containers(child);
      walkChildren(child.children, inside(ctx, child), visit, containers);
    } else visit(child, ctx);
  }
}

function walkBlocks(doc: EmailDocument, visit: Visit, containers: ContainerVisit): void {
  const root: Ctx = { bg: doc.theme.bodyColor, doc, onCard: true };
  const top = (blocks: Block[]) => {
    for (const block of blocks) {
      if (isLogicBlock(block)) top(logicChildren(block));
      else if (block.type === "section") {
        containers(block);
        walkChildren(block.children, inside(root, block), visit, containers);
      } else if (block.type === "row") {
        containers(block);
        const rowCtx = inside(root, block);
        for (const col of block.columns) {
          containers(col);
          walkChildren(col.children, inside(rowCtx, col), visit, containers);
        }
      } else visit(block as LeafBlock, root);
    }
  };
  top(doc.blocks as Block[]);
}

const plain = (text: string | undefined, content?: InlineRun[]) =>
  (content && content.length ? content.map((r) => r.text).join("") : (text ?? "")).trim();

/** Why a dead link opens nothing, after the name of what holds it. */
function deadWords(href: string): string {
  const h = href.trim();
  if (!h) return "links to nothing";
  return isPlaceholderHref(h)
    ? `links to ${h}`
    : `links to ${h}, which has no https:// and opens nothing in an inbox`;
}
const GENERIC_ALT =
  /^(image|img|photo|picture|hero|banner|graphic|placeholder|icon|logo|untitled|screenshot)\s*\d*$/i;
const PLACEHOLDER_COPY =
  /\blorem ipsum\b|\bTODO\b|\[(your|insert|add|company|product|name)[^\]]*\]|\bXXX\b/i;
/**
 * Sample lines from our own layout bands and recipe starters (bands.ts,
 * layouts.ts, design-guide.ts). They're there to be rewritten; one left in a
 * finished email reads as a template, so it's a "fix". Short titles count only
 * as the whole line ("The biggest update"), sample sentences by how they open
 * ("One line on…"), so real copy that happens to share words doesn't trip it.
 */
export const STARTER_FILLER_LINES: readonly string[] = [
  "The first benefit",
  "The second benefit",
  "The third benefit",
  "The headline goes here",
  "A section headline",
  "The first detail",
  "The second detail",
  "The biggest update",
  "The second update",
  "The third update",
  "Do the first thing",
  "A short headline",
  "The first takeaway",
  "The second takeaway",
  "Name, role",
  "Feature headline",
  "Product name",
];
export const STARTER_FILLER_OPENINGS: readonly string[] = [
  "A clear headline that states the point",
  "One or two sentences on",
  "One sentence on what",
  "One line on",
  "A short line that sells the click",
  "Two or three sentences that explain",
  "A sentence or two that names",
  "One or two lines about it",
  "Say who gets it and when",
  "One line that removes the last bit of friction",
  "A line about what's on the way",
  "One line from a customer or the team",
];
export const STARTER_FILLER: readonly string[] = [
  ...STARTER_FILLER_LINES,
  ...STARTER_FILLER_OPENINGS,
];
// trimEndChars is .replace(/[.!?…]+$/, ""), which retried every position of a
// long run that did not end the line.
const norm = (t: string) => trimEndChars(t.trim(), ".!?…").toLowerCase();
const FILLER_LINES = new Set(STARTER_FILLER_LINES.map(norm));
// A quote band wraps its line in curly quotes; read the line inside them.
const unquote = (t: string) => t.trim().replace(/^[“"]|[”"]$/g, "");
/** Also a real table header ("Product name", "Price"): sample text only beside a gray picture. */
const HEADER_LIKE_FILLER = "product name";
const isStarterFiller = (t: string, grayPicture: boolean) =>
  (FILLER_LINES.has(norm(unquote(t))) &&
    (grayPicture || norm(unquote(t)) !== HEADER_LIKE_FILLER)) ||
  STARTER_FILLER_OPENINGS.some((o) => unquote(t).toLowerCase().startsWith(o.toLowerCase()));
// Markdown syntax in copy: hasLintMarkdown(t) is
//   /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:[^)\s]+\)|^#{1,4}\s|^\s*[-*]\s+\S/m.test(t)
// in linear time (the link and list branches backtracked; linear-scans.ts).
// The managed footer's own lines, not copy that merely mentions unsubscribing.
const FOOTER_COPY =
  /\{\{\s*unsubscribe_url\s*\}\}|\byou(?:'| a)re receiving this (email|message)\b|^\s*(unsubscribe|manage (your )?(email )?preferences)\s*\.?$/i;

const quoted = (names: readonly string[]) =>
  [...new Set(names.filter(Boolean))]
    .slice(0, 3)
    .map((n) => `"${n.slice(0, 40)}"`)
    .join(", ");

/** An Image block with no picture: it goes, and so does its link. */
const emptyImage = (b: ImageBlock) =>
  `An Image block has no picture, so the email leaves it out${b.href?.trim() ? `, and its link to ${b.href.trim()} with it` : ""}; give it a src or delete the block.`;

/**
 * What a layout or a starter left in the email that a reader would see: links
 * that go nowhere, gray pictures, sample text. One plain sentence each, for the
 * person who publishes or sends it (the design hints below are for whoever
 * writes it).
 */
export function leftoverNotes(doc: EmailDocument): string[] {
  const hints = lintEmailDesign(doc, { max: Infinity });
  const of = (rule: DesignHintRule) => hints.filter((h) => h.rule === rule);
  // Each hint quotes the label, or the copy, first.
  const label = (h: DesignHint) => /"([^"]*)"/.exec(h.message)?.[1] ?? "";
  const links = deadLinks(doc);
  const images = of("placeholder-image").filter(
    (h) => !h.message.startsWith("An Image block has no picture"),
  );
  const copy = of("placeholder-copy");
  const notes: string[] = [];
  if (links.length > 0) {
    const one = links.length === 1;
    const names = quoted(links.flatMap((l) => l.label || []));
    notes.push(
      `${links.length} ${one ? "link goes" : "links go"} nowhere yet${names ? ` (${names})` : ""}. Add ${one ? "its address" : "their addresses"}.`,
    );
  }
  if (images.length > 0)
    notes.push(
      images.length === 1
        ? "1 picture is still a gray placeholder. Replace it or delete it."
        : `${images.length} pictures are still gray placeholders. Replace them or delete them.`,
    );
  if (copy.length > 0) notes.push(`Sample text is still in it: ${quoted(copy.map(label))}.`);
  let empty = 0;
  let emptyLinked = 0;
  let emptyCode = 0;
  // The layouts' own alt text, kept on a picture somebody did replace.
  let undescribed = 0;
  forEachBlockDeep(doc.blocks, (b) => {
    if (b.type === "image" && !b.src.trim()) {
      empty++;
      if (b.href?.trim()) emptyLinked++;
    } else if (
      b.type === "image" &&
      b.alt === "Describe the image" &&
      !b.src.startsWith(`${EMAIL_ASSETS_BASE}/placeholders/`)
    )
      undescribed++;
    else if (b.type === "code" && !b.code.trim()) emptyCode++;
  });
  if (empty > 0)
    notes.push(
      empty === 1
        ? `1 Image block has no picture, so the email leaves it out${emptyLinked ? ", and its link too" : ""}. Add one or delete the block.`
        : `${empty} Image blocks have no picture, so the email leaves them out${emptyLinked ? ", and their links too" : ""}. Add one to each or delete the blocks.`,
    );
  if (emptyCode > 0)
    notes.push(
      emptyCode === 1
        ? "1 Code block is empty and shows as an empty box. Fill it in or delete the block."
        : `${emptyCode} Code blocks are empty and show as empty boxes. Fill them in or delete the blocks.`,
    );
  if (undescribed > 0)
    notes.push(
      undescribed === 1
        ? '1 picture still has the description "Describe the image". Say what it shows.'
        : `${undescribed} pictures still have the description "Describe the image". Say what they show.`,
    );
  return notes;
}

/**
 * The buttons whose label nobody can read on the button's own color: white on
 * white. Below 3:1 only; the hint for agents starts at 4.5:1. A button colored
 * by its own CSS or classes isn't judged.
 */
export function hardToReadButtons(doc: EmailDocument): { id: string; text: string }[] {
  const found: { id: string; text: string }[] = [];
  forEachBlockDeep(doc.blocks, (b) => {
    if (b.type !== "button" || !b.text.trim() || paintsCssBackground(b)) return;
    if (/(^|;)\s*color\s*:/i.test(b.customCss ?? "") || /(^|\s)text-/.test(b.className ?? ""))
      return;
    if (contrastSeverity(contrastRatio(b.textColor, b.backgroundColor), 4.5) === "fix")
      found.push({ id: b.id, text: b.text.trim() });
  });
  return found;
}

/** What the person who publishes reads about them. */
export function hardToReadButtonsNote(doc: EmailDocument): string | null {
  const names = hardToReadButtons(doc).map((b) => b.text);
  if (names.length === 0) return null;
  return names.length === 1
    ? `The button ${quoted(names)} is hard to read: its text is too close to its color. Change one of them.`
    : `${names.length} buttons are hard to read (${quoted(names)}): their text is too close to their color. Change one of them.`;
}

/** A library image's id in an image src: `/img/{id}`, bare or on the asset host. */
const LIBRARY_IMAGE_SRC = /\/img\/([A-Za-z0-9_-]{6,80})(?:\.[a-z]{3,4})?(?:$|[?#])/;

const GRADIENT_RE = /[a-z-]*gradient\((?:[^()]|\([^()]*\))*\)/iy;

/**
 * Design-quality hints for a Designed email, most severe first. Returns []
 * for a Simple email (it has no layout to lint) and for an empty body.
 */
export function lintEmailDesign(
  doc: EmailDocument,
  opts: {
    max?: number;
    companyAddress?: string | null;
    /**
     * The background each of the workspace's Brand Kit graphics needs, by
     * library image id (`/img/{id}`): its `canvas`. A white logo (`dark`) on
     * a light background, or a dark one (`light`) on a dark background, is a
     * `logo-contrast` fix.
     */
    logoCanvases?: Readonly<Record<string, "light" | "dark" | "any" | "own" | null | undefined>>;
  } = {},
): DesignHint[] {
  if (doc.compositionMode === "simple" || doc.blocks.length === 0) return [];
  // The email's own unsubscribe link takes our footer's place (ADR-0269).
  // Seen or not: a hidden one has its own hint.
  const ownLink = effectiveUnitpostFooter(doc) === "own" || documentLinksToUnsubscribeUrl(doc);
  const out: DesignHint[] = [];
  const add = (
    rule: DesignHintRule,
    severity: DesignHint["severity"],
    message: string,
    blockId: string | null = null,
  ) => out.push({ rule, severity, message, blockId });

  const headings: { level: number; id: string }[] = [];
  const buttons: ButtonBlock[] = [];
  let links = 0;
  const textColor = doc.theme.textColor;
  // Dark mode swaps the theme's text and link colors only; a block with its
  // own keeps it, on the dark card.
  const darkCard = darkModeEnabled(doc.theme) ? darkPalette(doc.theme).bodyColor : null;
  const lostInDark: { id: string; text: string; ratio: number }[] = [];
  const checkOnDarkCard = (
    b: { id: string; color?: string; customCss?: string; className?: string },
    text: string,
    themeColor: string,
    ctx: Ctx,
  ) => {
    if (!darkCard || !ctx.onCard || !b.color || !text.trim() || paintsCssBackground(b)) return;
    if (b.color.toLowerCase() === themeColor.toLowerCase()) return;
    const ratio = contrastRatio(b.color, darkCard);
    if (ratio !== null && ratio < 3) lostInDark.push({ id: b.id, text, ratio });
  };

  const visit: Visit = (b, ctx) => {
    switch (b.type) {
      case "heading": {
        headings.push({ level: b.level, id: b.id });
        checkOnDarkCard(b, plain(b.text, b.content), textColor, ctx);
        const size = b.fontSize ?? STYLE_TOKENS.headingSize[b.level];
        const ratio = contrastRatio(b.color ?? textColor, ctx.bg);
        const sev = contrastSeverity(ratio, size >= 24 ? 3 : 4.5);
        if (sev) {
          add(
            "text-contrast",
            sev,
            `Heading "${plain(b.text, b.content).slice(0, 40)}" is hard to read (${ratio!.toFixed(1)}:1 on ${ctx.bg}); use ${shadeToContrast(b.color ?? textColor, ctx.bg, size >= 24 ? 3 : 4.5)}.`,
            b.id,
          );
        }
        checkCopy(b.id, plain(b.text, b.content));
        break;
      }
      case "text": {
        const t = plain(b.text, b.content);
        if (!b.backgroundColor) checkOnDarkCard(b, t, textColor, ctx);
        if (b.content?.some((r) => r.marks?.link))
          links += b.content.filter((r) => r.marks?.link).length;
        for (const r of b.content ?? []) {
          if (r.marks?.link && isDeadHref(r.marks.link)) {
            add(
              "placeholder-link",
              "fix",
              `The link "${r.text.slice(0, 30)}" ${deadWords(r.marks.link)}; use the real URL (or a {{variable}}).`,
              b.id,
            );
          }
        }
        // A chip paints its own background; read the text against that.
        const bg = ownBackground(b.customCss) ?? ctx.bg;
        const ratio = contrastRatio(b.color ?? textColor, bg);
        const sev = contrastSeverity(ratio, b.fontSize >= 24 ? 3 : 4.5);
        if (t && sev) {
          add(
            "text-contrast",
            sev,
            `Text "${t.slice(0, 40)}" is hard to read (${ratio!.toFixed(1)}:1 on ${bg}); use ${shadeToContrast(b.color ?? textColor, bg)}.`,
            b.id,
          );
        }
        if (t.length > 0 && b.fontSize < 12) {
          add(
            "small-text",
            "fix",
            `Text "${t.slice(0, 30)}" is ${b.fontSize}px; keep body copy at 14–16px and fine print at 12px or more.`,
            b.id,
          );
        } else if (t.length > 160 && b.fontSize < 14) {
          add(
            "small-text",
            "check",
            `A ${t.length}-character paragraph is set at ${b.fontSize}px; body copy reads best at 15–16px.`,
            b.id,
          );
        }
        if (b.align === "center" && t.length > 320) {
          add(
            "centered-long-copy",
            "check",
            "A long paragraph is centred; left-align anything longer than two or three lines.",
            b.id,
          );
        }
        checkCopy(b.id, t);
        break;
      }
      case "list":
        for (const item of b.items) checkCopy(b.id, plain(item.text, item.content));
        break;
      case "button": {
        buttons.push(b);
        if (isDeadHref(b.href)) {
          add(
            "placeholder-link",
            "fix",
            `Button "${b.text}" ${deadWords(b.href)}; give it the real destination (or a {{variable}} like {{cta_url}}).`,
            b.id,
          );
        }
        const ratio = contrastRatio(b.textColor, b.backgroundColor);
        if (ratio !== null && ratio < 4.5) {
          add(
            "button-contrast",
            "fix",
            `Button "${b.text}" label is ${ratio.toFixed(1)}:1 on ${b.backgroundColor}; set text-color="${readableTextOn(b.backgroundColor)}" (keep the brand colour as the background).`,
            b.id,
          );
        }
        break;
      }
      case "link": {
        links += 1;
        checkOnDarkCard(b, b.text, doc.theme.linkColor, ctx);
        checkCopy(b.id, b.text);
        if (isDeadHref(b.href)) {
          add(
            "placeholder-link",
            "fix",
            `Link "${b.text}" ${deadWords(b.href)}; use the real URL.`,
            b.id,
          );
        }
        break;
      }
      case "image":
        checkImage(b);
        if (b.src.trim() && b.href?.trim() && isDeadHref(b.href)) {
          add(
            "placeholder-link",
            "fix",
            `The picture "${b.alt.slice(0, 30)}" ${deadWords(b.href)}; use the real URL (or a {{variable}}), or drop its link.`,
            b.id,
          );
        }
        if (!ctx.bgUnknown && !paintsCssBackground(b)) {
          checkIconOn(b, b.backgroundColor ?? ctx.bg);
          checkLogoOn(b, b.backgroundColor ?? ctx.bg);
        }
        break;
      case "markdown":
        // A Markdown block renders its own syntax; only the copy rules apply.
        checkCopy(b.id, b.markdown, { markdown: true });
        break;
      default:
        break;
    }
  };

  // `background: linear-gradient(…)` with no colour of its own resets the
  // band's background-color to transparent.
  const gradientShorthandWithoutColor = (css: string) => {
    const value = /(?:^|;)\s*background\s*:([^;]*)/i.exec(css)?.[1] ?? "";
    if (!value.includes("gradient(")) return false;
    // value.replace(/[a-z-]*gradient\((?:[^()]|\([^()]*\))*\)/gi, ""), tried only
    // at the start of each [a-z-] run: "gradient(" has to end its run, so a
    // start inside the run reads the same match. The regex rescanned the run
    // from every position ("grad" 5,000 times took 250 ms).
    const rest = removeAtRunStarts(value, GRADIENT_RE, isLetterOrDash);
    return !/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i.test(rest);
  };

  const containers: ContainerVisit = (b) => {
    if (b.backgroundImage && !b.backgroundColor) {
      add(
        "background-image-fallback",
        "fix",
        "A section with a background image has no background-color; set one the text reads on (the image's main colour). It's what shows with images off and in clients that drop background images, and the text contrast is checked against it.",
        b.id,
      );
    }
    if (/gradient\(/i.test(b.customCss ?? "") && !b.backgroundColor) {
      add(
        "gradient-fallback",
        "fix",
        "A gradient band has no background-color; set one (the gradient's main colour) so Outlook and images-off clients still show the band and its text stays readable.",
        b.id,
      );
    } else if (gradientShorthandWithoutColor(b.customCss ?? "")) {
      add(
        "gradient-fallback",
        "fix",
        "The `background:` shorthand clears background-color, so put the solid colour inside it too: `background: #4f46e5 linear-gradient(…)`. Without it some mail apps see white text on no background and darken it.",
        b.id,
      );
    }
  };

  function checkImage(b: ImageBlock) {
    if (!b.src.trim()) {
      add("placeholder-image", "fix", emptyImage(b), b.id);
      return;
    }
    const alt = b.alt.trim();
    // Our hosted icons sit beside a text label: alt="" is right for them.
    const decorativeIcon = b.src.startsWith(`${EMAIL_ASSETS_BASE}/icons/`);
    if ((!alt && !decorativeIcon) || (alt && GENERIC_ALT.test(alt))) {
      add(
        "image-alt",
        "fix",
        `An image has ${alt ? `generic alt text ("${alt}")` : "no alt text"}; describe what it shows (or the brand name for a logo) — many inboxes block images by default.`,
        b.id,
      );
    }
    if (b.src.startsWith(`${EMAIL_ASSETS_BASE}/placeholders/`)) {
      add(
        "placeholder-image",
        "check",
        "A placeholder image is still in the email; swap it for a real image before sending.",
        b.id,
      );
    }
  }

  // Our transparent icons are one colour: `ink` for light backgrounds, `white`
  // for dark or brand ones. On the wrong one it barely shows. (The soft and
  // solid looks carry their own chip and read anywhere.)
  function checkIconOn(b: ImageBlock, bg: string) {
    const icon = parseEmailIconUrl(b.src);
    if (!icon || (icon.variant !== "ink" && icon.variant !== "white")) return;
    const ratio = contrastRatio(icon.variant === "ink" ? ICON_INK : "#ffffff", bg);
    if (ratio === null || ratio >= 3) return;
    const other = icon.variant === "ink" ? "white" : "ink";
    add(
      "icon-contrast",
      "fix",
      `The ${icon.name} icon is ${icon.variant === "ink" ? "near-black" : "white"} on ${bg} and barely shows; use the ${other} look (${emailIconUrl(icon.name as EmailIconName, other)}), or the soft / solid chip.`,
      b.id,
    );
  }

  // A Brand Kit logo knows the background it needs (its canvas): white ink
  // vanishes on a light band, dark ink on a dark one. Judged against the
  // logo canvases' own ink: white, and #111111.
  function checkLogoOn(b: ImageBlock, bg: string) {
    if (!opts.logoCanvases) return;
    const id = LIBRARY_IMAGE_SRC.exec(b.src)?.[1];
    const canvas = id ? opts.logoCanvases[id] : undefined;
    if (canvas !== "dark" && canvas !== "light") return;
    const ratio = contrastRatio(canvas === "dark" ? "#ffffff" : "#111111", bg);
    if (ratio === null || ratio >= 2) return;
    add(
      "logo-contrast",
      "fix",
      canvas === "dark"
        ? `This logo is white and doesn't show on ${bg}: put it on a dark band, give the image a dark backgroundColor and padding (a chip), or use the Brand Kit's dark version.`
        : `This logo is dark and doesn't show on ${bg}: put it on a light band, give the image a white backgroundColor and padding (a chip), or use the Brand Kit's white version.`,
      b.id,
    );
  }

  let hasGrayPicture: boolean | undefined;
  function grayPicture(): boolean {
    if (hasGrayPicture === undefined) {
      hasGrayPicture = false;
      forEachBlockDeep(doc.blocks, (b) => {
        if (b.type === "image" && b.src.startsWith(`${EMAIL_ASSETS_BASE}/placeholders/`))
          hasGrayPicture = true;
      });
    }
    return hasGrayPicture;
  }

  function checkCopy(id: string, t: string, opts: { markdown?: boolean } = {}) {
    if (!t) return;
    if (PLACEHOLDER_COPY.test(t))
      add(
        "placeholder-copy",
        "fix",
        `Placeholder copy left in: "${t.slice(0, 50)}"; write the real text.`,
        id,
      );
    else if (isStarterFiller(t, grayPicture()))
      add(
        "placeholder-copy",
        "fix",
        `Starter sample copy left in: "${t.slice(0, 50)}"; write it for this email (or delete the band).`,
        id,
      );
    if (!opts.markdown && hasLintMarkdown(t))
      add(
        "markdown-syntax",
        "fix",
        `Markdown syntax in "${t.slice(0, 40)}" shows literally in email; use <strong>, <a href> or a <List>.`,
        id,
      );
    // Footer copy with no link to {{unsubscribe_url}}: ours is added under it
    // (ADR-0269). With the link, the email's own footer replaces ours.
    if (
      doc.category === "marketing" &&
      !ownLink &&
      FOOTER_COPY.test(t) &&
      !mentionsUnsubscribeToken(t)
    ) {
      add(
        "footer-in-body",
        "fix",
        "The body has footer copy but no link to {{unsubscribe_url}}, so the Unitpost footer is added under it. Point its Unsubscribe link to {{unsubscribe_url}} to use your footer instead, or remove the copy.",
        id,
      );
    }
  }

  // The unsubscribe-link warnings (unsubscribe-link.ts), the same words the
  // editor's footer zone shows. They never block a save or a send.
  for (const h of unsubscribeHints(doc, { companyAddress: opts.companyAddress })) {
    const severity = h.rule === "no-postal-address" ? "check" : "fix";
    add(h.rule, severity, h.message, h.blockId);
  }
  walkBlocks(doc, visit, containers);
  for (const h of layoutHints(doc)) add(h.rule, h.severity, h.message, h.blockId);

  if (headings.length === 0) {
    add(
      "no-heading",
      "fix",
      "No heading: open with one <Heading level={1}> that states the point of the email.",
    );
  }
  const h1 = headings.filter((h) => h.level === 1);
  if (h1.length > 1)
    add(
      "multiple-h1",
      "check",
      `${h1.length} level-1 headings; keep one H1 and use level 2 for section titles.`,
      h1[1]!.id,
    );
  if (doc.category === "marketing" && buttons.length === 0 && links === 0) {
    add(
      "no-action",
      "fix",
      "A marketing email with no button or link: give it one clear primary action.",
    );
  }
  const primaryish = buttons.filter((b) => b.backgroundColor.toLowerCase() !== "transparent");
  if (primaryish.length > 3) {
    add(
      "too-many-buttons",
      "check",
      `${primaryish.length} buttons compete; one primary action (repeated once at the end at most), and text links for the rest.`,
      primaryish[3]!.id,
    );
  }
  for (const h of buttonStyleHints(primaryish)) add(h.rule, h.severity, h.message, h.blockId);
  // Variables that fill themselves (contact fields, workspace branding,
  // the managed footer) don't count against the email, nor does what a loop
  // fills: a list's items are data by design.
  const json = JSON.stringify(doc.blocks);
  const looped = new Set(["forloop"]);
  for (const m of json.matchAll(/\{%-?\s*for\s+(\w+)\s+in\s/g)) looped.add(m[1]!);
  forEachBlockDeep(doc.blocks, (b) => {
    if (b.type === "loop") looped.add(b.as);
  });
  const custom = new Set(
    [...json.matchAll(/\{\{\s*([a-zA-Z_][\w.]*)\s*\}\}/g)]
      .map((m) => m[1]!)
      .filter((v) => !SELF_FILLING.has(v.toLowerCase()) && !looped.has(v.split(".")[0]!)),
  );
  if (custom.size > 6) {
    add(
      "variable-heavy",
      "check",
      `${custom.size} custom {{variables}} (${[...custom].slice(0, 8).join(", ")}); write in what you already know and keep variables for per-recipient or per-send data.`,
    );
  }
  for (const note of documentFontNotes(doc)) add("font-not-loaded", "check", note);
  if (!doc.previewText.trim()) {
    add(
      "no-preview-text",
      "check",
      "No preview text: add a short line that complements the subject (inboxes show it right after it).",
    );
  }
  // Dark mode (dark-mode.ts): the dark palette's text and links must read on
  // its card, or readers on a dark device get copy they can't see.
  if (darkModeEnabled(doc.theme)) {
    const dark = darkContrast(doc.theme);
    const palette = darkPalette(doc.theme);
    const textSev = dark.text === null ? "fix" : contrastSeverity(dark.text, 4.5);
    if (textSev) {
      add(
        "dark-contrast",
        textSev,
        `In dark mode the text (${palette.textColor}) is hard to read on the card (${palette.bodyColor}${dark.text === null ? "" : `, ${dark.text.toFixed(1)}:1`}); set theme.darkColors.textColor to ${shadeToContrast(palette.textColor, palette.bodyColor, 4.5)}, or darkMode "off".`,
      );
    }
    const linkSev = dark.link === null ? "fix" : contrastSeverity(dark.link, 4.5);
    if (linkSev) {
      add(
        "dark-contrast",
        linkSev,
        `In dark mode the links (${palette.linkColor}) are hard to read on the card (${palette.bodyColor}); set theme.darkColors.linkColor to ${shadeToContrast(palette.linkColor, palette.bodyColor, 4.5)}.`,
      );
    }
    if (lostInDark.length > 0) {
      const [first] = lostInDark;
      const more = lostInDark.length - 1;
      add(
        "dark-contrast",
        "fix",
        `In dark mode "${first!.text.slice(0, 40)}"${more ? ` and ${more} more` : ""} can't be read: ${more ? "they keep their" : "it keeps its"} own color on the dark card (${first!.ratio.toFixed(1)}:1 on ${palette.bodyColor}). Leave color out so it follows the theme, put it on a background of its own, or set darkMode "off".`,
        first!.id,
      );
    }
    // Verifier on #1056: where a conditional background doesn't apply, that
    // block's dark copy sits on the dark card.
    for (const id of conditionalBgBlocks(doc.blocks)) {
      add(
        "dark-contrast",
        "check",
        `In dark mode a background that applies only at some widths or states (sm:, hover:, …) keeps this block's text in its light-mode colour everywhere, so where the background doesn't apply the text is hard to read on the dark card; use an unconditional bg- class, or darkMode "off".`,
        id,
      );
    }
  }
  const order = { fix: 0, check: 1 } as const;
  const seen = new Set<string>();
  return out
    .sort((a, b) => order[a.severity] - order[b.severity])
    .filter((h) => {
      const k = `${h.rule}:${h.blockId}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, opts.max ?? 8);
}

// ---------------------------------------------------------------------------
// Buttons in one email share one look. A button added to an existing email
// came out square-cornered next to the email's fully rounded one (owner
// report 2026-10-26): the author wrote a new <Button> without the existing
// one's border-radius, so it took the default. The shape the most buttons
// already have wins (the first one's on a tie); a different shape is a "fix",
// a different fill only a "check" (a light button on a dark band can be right).
// ---------------------------------------------------------------------------

function mostCommon<T extends string | number>(values: T[]): T {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = values[0] as T;
  for (const v of values) if (counts.get(v)! > counts.get(best)!) best = v;
  return best;
}

export function buttonStyleHints(buttons: ButtonBlock[]): DesignHint[] {
  if (buttons.length < 2) return [];
  const out: DesignHint[] = [];
  const radius = mostCommon(buttons.map((b) => b.borderRadius));
  const model = buttons.find((b) => b.borderRadius === radius)!;
  for (const b of buttons) {
    if (b.borderRadius !== radius) {
      out.push({
        rule: "button-style",
        severity: "fix",
        message: `Button "${b.text}" has border-radius={${b.borderRadius}} but "${model.text}" has border-radius={${radius}}; buttons in one email share one shape, so give it border-radius={${radius}}${b.innerPaddingY !== model.innerPaddingY || b.innerPaddingX !== model.innerPaddingX ? ` and the same inner padding (inner-padding-x={${model.innerPaddingX}} inner-padding-y={${model.innerPaddingY}})` : ""}.`,
        blockId: b.id,
      });
    }
  }
  const fill = mostCommon(buttons.map((b) => b.backgroundColor.toLowerCase()));
  const filled = buttons.find((b) => b.backgroundColor.toLowerCase() === fill)!;
  for (const b of buttons) {
    if (b.backgroundColor.toLowerCase() !== fill) {
      out.push({
        rule: "button-style",
        severity: "check",
        message: `Button "${b.text}" is ${b.backgroundColor} while "${filled.text}" is ${filled.backgroundColor}; use the same colours for every button unless this one sits on a band where that colour wouldn't show.`,
        blockId: b.id,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Layout: spacing rhythm and email-safe CSS.
//
// One source per gap: a band's padding is the space around its content, the
// last block in a band has no bottom margin, and nothing else (a spacer, a
// margin) is stacked on top. Adjacent bands' paddings add up (table cells
// don't collapse), so two 28px bands sit 56px apart — that's the rhythm.
// CSS sticks to what tables + inline styles carry in Gmail and Outlook.
// ---------------------------------------------------------------------------

type Spaced = {
  padding?: { top?: number; right?: number; bottom?: number; left?: number };
  paddingX?: number;
  paddingY?: number;
};
const padOf = (b: Spaced) => ({
  top: b.padding?.top ?? b.paddingY ?? 0,
  bottom: b.padding?.bottom ?? b.paddingY ?? 0,
  left: b.padding?.left ?? b.paddingX ?? 0,
});
const marginBottomOf = (b: unknown) => {
  const m = b as { margin?: { bottom?: number }; marginBottom?: number };
  return m.margin?.bottom ?? m.marginBottom ?? 0;
};
const TAG: Record<string, string> = {
  text: "Text",
  heading: "Heading",
  list: "List",
  button: "Button",
  link: "Link",
  code: "Code",
  markdown: "Markdown",
};

// Gmail / Outlook (Word) drop or mangle these; layout comes from tables.
const UNSAFE_CSS =
  /display\s*:\s*(inline-)?(flex|grid)|position\s*:\s*(absolute|fixed|relative|sticky)|\bfloat\s*:|(^|;)\s*(row-|column-)?gap\s*:|(?<![\w-])transform\s*:|calc\(|var\(--|\d(vh|vw|dvh)\b|\b(animation|transition|clip-path|z-index)\s*:|margin[a-z-]*\s*:\s*-\d/i;
const UNSAFE_CLASS =
  /(^|\s)(sm:|md:|lg:)?(flex|inline-flex|grid|absolute|fixed|relative|sticky|float-\w+|gap-\S+|-?translate-\S+|z-\S+|-m[trblxy]?-\S+)(\s|$)/;

// custom-css `width` / `min-width` in px, and the widest one that still fits a
// 320px phone inside the 32px gutters (320 - 64 = 256, rounded down).
const FIXED_WIDTH_CSS = /(?:^|;)\s*((?:min-)?width)\s*:\s*(\d+(?:\.\d+)?)px/gi;
const PHONE_SAFE_WIDTH = 240;

/** Spacing and CSS hints for the top-level band structure. */
export function layoutHints(doc: EmailDocument): DesignHint[] {
  const out: DesignHint[] = [];
  const add = (
    rule: DesignHintRule,
    severity: DesignHint["severity"],
    message: string,
    blockId: string | null = null,
  ) => out.push({ rule, severity, message, blockId });
  const bodyPad = doc.theme.bodyPaddingSides?.left ?? doc.theme.bodyPadding;

  // CSS anywhere in the tree.
  const cssOf = (b: { id: string; type: string; customCss?: string; className?: string }) => {
    const css = b.customCss ?? "";
    // A fixed px width wider than a phone's column: a table cell can't be
    // narrower than its content, so the email stays that wide on a phone
    // (2026-12-05: 536px image frames held 375px phones at 600px). Narrow icon
    // and avatar columns are what a fixed width is for. Every declaration
    // counts, not only the first (`width: 200px; min-width: 400px` holds 400).
    const fixed = [...css.matchAll(FIXED_WIDTH_CSS)].reduce<RegExpMatchArray | null>(
      (widest, w) => (!widest || Number(w[2]) > Number(widest[2]) ? w : widest),
      null,
    );
    if (fixed && b.type !== "column" && Number(fixed[2]) > PHONE_SAFE_WIDTH)
      add(
        "unsafe-css",
        "check",
        `custom-css "${fixed[1]}: ${fixed[2]}px" keeps the email at least ${fixed[2]}px wide on a phone, since a table can't shrink below it. Give an image its width prop (it scales down to fit), set column widths on the Row, or use max-width.`,
        b.id,
      );
    const m = UNSAFE_CSS.exec(css);
    if (m)
      add(
        "unsafe-css",
        "fix",
        `custom-css "${m[0].trim()}" isn't supported by Gmail or Outlook; get the layout from Section/Row/Column padding and alignment instead.`,
        b.id,
      );
    else if (/background-image\s*:\s*url\(/i.test(css))
      add(
        "unsafe-css",
        "check",
        "A CSS background image doesn't show in Outlook desktop; use a solid background-color, or an <Image> block.",
        b.id,
      );
    else if (/background-image\s*:\s*linear-gradient/i.test(css))
      add(
        "unsafe-css",
        "check",
        "Write a gradient as `background: #4f46e5 linear-gradient(…)` (the shorthand, solid colour first) with a background-color: Gmail on Android corrupts background-image gradients.",
        b.id,
      );
    const c = UNSAFE_CLASS.exec(b.className ?? "");
    if (c)
      add(
        "unsafe-css",
        "fix",
        `className "${c[2]}" compiles to CSS Gmail or Outlook don't support; use the components' own props.`,
        b.id,
      );
  };
  const walk = (blocks: unknown[]) => {
    for (const raw of blocks) {
      const b = raw as {
        id: string;
        type: string;
        children?: unknown[];
        columns?: unknown[];
        branches?: { children?: unknown[] }[];
        customCss?: string;
        className?: string;
      };
      cssOf(b);
      if (pairedColumns(raw))
        add(
          "paired-columns",
          "check",
          "These columns pair up line by line (a label left, its value right). When one line wraps on a phone, every line below it slips next to the wrong one; give each pair its own Row.",
          b.id,
        );
      if (b.children) walk(b.children);
      if (b.columns) walk(b.columns);
      for (const branch of b.branches ?? []) walk(branch.children ?? []);
    }
  };
  walk(doc.blocks as unknown[]);

  // Last block in a padded container: its margin stacks on the padding.
  let doubled = 0;
  let doubledId: string | null = null;
  const lastMargins = (blocks: unknown[]) => {
    for (const raw of blocks) {
      const b = raw as {
        id: string;
        type: string;
        children?: unknown[];
        columns?: unknown[];
      } & Spaced;
      const kids = b.type === "section" ? b.children : b.type === "column" ? b.children : undefined;
      if (kids?.length) {
        const last = kids[kids.length - 1] as { type: string };
        const pad = padOf(b).bottom;
        if (
          last.type !== "section" &&
          last.type !== "spacer" &&
          pad >= 12 &&
          marginBottomOf(last) >= 12
        ) {
          doubled++;
          doubledId ??= b.id;
        }
        lastMargins(kids);
      }
      if (b.columns) lastMargins(b.columns);
    }
  };
  lastMargins(doc.blocks as unknown[]);
  if (doubled) {
    add(
      "spacing-doubled",
      "check",
      `${doubled} section${doubled === 1 ? "" : "s"} end with a block whose margin-bottom stacks on the section's padding (uneven space top vs bottom); set margin-bottom={0} on the last block.`,
      doubledId,
    );
  }

  // Top-level rhythm: the space between consecutive bands.
  type Band = {
    id: string;
    type: string;
    top: number;
    bottom: number;
    bg: string;
    content: boolean;
    line?: boolean;
  };
  let prev: Band | null = null;
  let spacer = 0;
  // The tint of a spacer-only section just above: it adds to the next band's top padding when the colours match.
  let spacerBg: string | null = null;
  for (const raw of doc.blocks as unknown[]) {
    const b = raw as {
      id: string;
      type: string;
      height?: number;
      backgroundColor?: string;
      children?: unknown[];
      columns?: unknown[];
      width?: number;
    } & Spaced;
    const only = (type: string) =>
      b.type === "section" &&
      (b.children?.length ?? 0) > 0 &&
      (b.children as { type: string }[]).every((c) => c.type === type);
    if (b.type === "spacer" || only("spacer")) {
      // A section holding only spacers is space, in its own colour (a tinted band's top or bottom).
      spacer +=
        b.type === "spacer"
          ? (b.height ?? 0)
          : (b.children as { height?: number }[]).reduce((n, c) => n + (c.height ?? 0), 0) +
            padOf(b).top +
            padOf(b).bottom;
      if (b.type === "section" && b.backgroundColor) spacerBg = b.backgroundColor.toLowerCase();
      continue;
    }
    // A section holding only a hairline is a divider inside the gutter.
    if (
      b.type === "divider" ||
      (only("divider") && b.children!.length === 1 && padOf(b).top === 0)
    ) {
      // A hairline separates; each side needs its own breathing room.
      if (
        prev &&
        prev.content &&
        (prev.type === "section" || prev.type === "row") &&
        prev.bottom + spacer < 12
      )
        add(
          "tight-spacing",
          "check",
          `Content sits ${prev.bottom + spacer}px above a divider; give the section above padding-y of 24 or more.`,
          prev.id,
        );
      prev = {
        id: b.id,
        type: "divider",
        top: 0,
        bottom: b.type === "divider" ? marginBottomOf(b) : padOf(b).bottom,
        bg: "",
        content: false,
      };
      spacer = 0;
      spacerBg = null;
      continue;
    }
    const container = b.type === "section" || b.type === "row";
    const kids = (b.type === "section" ? b.children : undefined) ?? [];
    const lastKid = kids[kids.length - 1];
    const pad = container ? padOf(b) : { top: 0, bottom: 0, left: 0 };
    const cur: Band = {
      id: b.id,
      type: b.type,
      top: pad.top,
      bottom: pad.bottom + (lastKid ? marginBottomOf(lastKid) : container ? 0 : marginBottomOf(b)),
      bg: (b.backgroundColor ?? doc.theme.bodyColor).toLowerCase(),
      content: container ? kids.length > 0 || (b.columns?.length ?? 0) > 0 : b.type !== "html",
      line: tableLine(raw),
    };
    // A leaf (or a band with no side padding) straight in an edge-to-edge card touches the card's edges.
    if (bodyPad < 12 && cur.content && b.type !== "image") {
      if (!container && TAG[b.type])
        add(
          "edge-gutter",
          "fix",
          `A <${TAG[b.type]}> sits directly in the card with no side padding (body-padding is ${bodyPad}); put it inside a <Section padding-x={32}>.`,
          b.id,
        );
      // A section holding only images is a photo meant to bleed to the edges.
      else if (
        container &&
        pad.left < 12 &&
        !b.backgroundColor &&
        !(kids.length > 0 && (kids as { type: string }[]).every((k) => k.type === "image"))
      )
        add(
          "edge-gutter",
          "check",
          `A ${b.type === "row" ? "<Row>" : "<Section>"} has ${pad.left}px side padding in an edge-to-edge card, so its content touches the edges; use padding-x={32}.`,
          b.id,
        );
    }
    // Rhythm is between bands (Sections, Rows). Loose top-level blocks in a
    // padded card space like paragraphs, with their own margins.
    if (
      prev &&
      cur.content &&
      container &&
      (prev.type === "divider" || prev.type === "section" || prev.type === "row")
    ) {
      const sameBg = prev.bg === cur.bg;
      if (prev.type === "divider") {
        if (cur.top + spacer < 12)
          add(
            "tight-spacing",
            "check",
            `Content starts ${cur.top + spacer}px below a divider; give the section padding-y of 24 or more.`,
            cur.id,
          );
      } else if (prev.line && cur.line && sameBg) {
        // Lines of one table (a receipt): their texts' margins space them.
      } else if (prev.content && sameBg) {
        const gap = prev.bottom + spacer + cur.top;
        if (gap < 20)
          add(
            "tight-spacing",
            gap < 12 ? "fix" : "check",
            `Two sections sit ${gap}px apart; give each padding-y of 24–32 — the padding is the gap, no extra spacers.`,
            cur.id,
          );
        else if (gap > 96)
          add(
            "loose-spacing",
            "check",
            `${gap}px of empty space between two sections (padding ${prev.bottom} + spacer ${spacer} + padding ${cur.top}); padding alone spaces sections, so drop the spacer or a margin.`,
            cur.id,
          );
      } else if (prev.content && !sameBg) {
        // A colour change separates on its own; each band still needs room inside.
        const tintAbove = spacerBg === cur.bg ? spacer : 0;
        if (container && b.backgroundColor && cur.top + tintAbove < 16)
          add(
            "tight-spacing",
            "check",
            `Content starts ${cur.top}px from the top of a coloured band; give it padding-y of 24 or more.`,
            cur.id,
          );
      }
    }
    prev = cur;
    spacer = 0;
    spacerBg = null;
  }
  for (const h of loopSpacingHints(doc.blocks as unknown[], doc.theme.bodyColor)) out.push(h);
  return out;
}

// ---- Loops: the space between repeated items ------------------------------------------------

type Boxed = {
  id: string;
  type: string;
  children?: unknown[];
  columns?: unknown[];
  branches?: { children?: unknown[] }[];
  height?: number;
  width?: number;
  margin?: { top?: number; bottom?: number };
  backgroundColor?: string;
  backgroundImage?: string;
  border?: { width?: number };
} & Spaced;

// Line items read as one list up to about this much space between them; the
// store designs use 20 (a Row with padding-y 10 and no margin under its text).
const LOOP_LINE_GAP = 32;
// A card per item (a button, or an image wider than a thumbnail) can breathe more.
const LOOP_CARD_GAP = 64;
const THUMBNAIL_MAX = 120;

// A box you can see (its own colour or a border) ends the space: padding
// inside a tinted card is part of the card, not room between items.
const visibleBox = (b: Boxed, page: string) =>
  Boolean(
    (b.backgroundColor && b.backgroundColor.toLowerCase() !== page) ||
    b.backgroundImage ||
    (b.border?.width ?? 0) > 0,
  );

/** One line of a table: columns kept side by side, one text in each. */
function tableLine(raw: unknown): boolean {
  const b = raw as { type: string; stackOnMobile?: boolean; columns?: Boxed[] };
  return (
    b.type === "row" &&
    b.stackOnMobile === false &&
    (b.columns ?? []).every((c) => {
      const kids = (c.children ?? []) as Boxed[];
      return kids.length === 1 && LINE_TYPES.has(kids[0]!.type);
    })
  );
}

const LINE_TYPES = new Set(["text", "heading", "link", "spacer", "condition"]);
/** Two columns kept side by side, each with the same three or more lines: a table drawn sideways. */
function pairedColumns(raw: unknown): boolean {
  const b = raw as { type: string; stackOnMobile?: boolean; columns?: Boxed[] };
  if (b.type !== "row" || b.stackOnMobile !== false || b.columns?.length !== 2) return false;
  const [left, right] = b.columns.map((c) => (c.children ?? []) as Boxed[]) as [Boxed[], Boxed[]];
  return (
    left.length >= 3 &&
    left.length === right.length &&
    [...left, ...right].every((c) => LINE_TYPES.has(c.type))
  );
}

/** The space a block keeps above its first content. */
function spaceAbove(raw: unknown, page: string): number {
  const b = raw as Boxed;
  if (visibleBox(b, page)) return 0;
  switch (b.type) {
    case "condition":
      return Math.max(
        0,
        ...(b.branches ?? []).map((br) =>
          br.children?.length ? spaceAbove(br.children[0], page) : 0,
        ),
      );
    case "loop":
      return 0;
    case "spacer":
      return b.height ?? 0;
    case "section":
    case "column":
      return padOf(b).top + (b.children?.length ? spaceAbove(b.children[0], page) : 0);
    case "row":
      return padOf(b).top + Math.max(0, ...(b.columns ?? []).map((c) => spaceAbove(c, page)));
    default:
      return b.margin?.top ?? 0;
  }
}

/** The space a block keeps below its last content. */
function spaceBelow(raw: unknown, page: string): number {
  const b = raw as Boxed;
  const last = (kids?: unknown[]) => (kids?.length ? spaceBelow(kids[kids.length - 1], page) : 0);
  if (visibleBox(b, page)) return 0;
  switch (b.type) {
    case "condition":
      return Math.max(0, ...(b.branches ?? []).map((br) => last(br.children)));
    case "loop":
      return 0;
    case "spacer":
      return b.height ?? 0;
    case "section":
    case "column":
      return padOf(b).bottom + last(b.children);
    case "row":
      return padOf(b).bottom + Math.max(0, ...(b.columns ?? []).map((c) => spaceBelow(c, page)));
    default:
      return marginBottomOf(b);
  }
}

/** An item that is a card (a button, or a picture bigger than a thumbnail), not a line. */
function isCard(blocks: unknown[]): boolean {
  return blocks.some((raw) => {
    const b = raw as Boxed;
    if (b.type === "button") return true;
    if (b.type === "image") return !(b.width && b.width <= THUMBNAIL_MAX);
    const kids = [
      ...(b.children ?? []),
      ...(b.columns ?? []),
      ...(b.branches ?? []).flatMap((br) => br.children ?? []),
    ];
    return kids.length > 0 && isCard(kids);
  });
}

const LOOP_TAG: Record<string, string> = { section: "Section", row: "Row", column: "Column" };

/**
 * A Loop repeats its blocks' outer space once per item. Wrapping each line
 * item in the page's band padding (24 above, 24 below) plus a Text's 16px
 * margin puts 64px between 24px lines, and the list reads as separate blocks
 * (owner, 2026-12-11, the E2E abandoned-cart reminder). The hint reaches the
 * dashboard editor, Unit's design saves and MCP template writes alike.
 */
export function loopSpacingHints(blocks: unknown[], bodyColor = ""): DesignHint[] {
  const page = bodyColor.toLowerCase();
  const out: DesignHint[] = [];
  const walk = (list: unknown[]) => {
    for (const raw of list) {
      const b = raw as Boxed;
      if (b.type === "loop" && b.children?.length) {
        const items = b.children;
        const first = items[0];
        const lastBlock = items[items.length - 1];
        const gap = spaceBelow(lastBlock, page) + spaceAbove(first, page);
        const card = isCard(items);
        if (gap > (card ? LOOP_CARD_GAP : LOOP_LINE_GAP)) {
          const one = items.length === 1 ? (first as Boxed) : null;
          const tag = one ? LOOP_TAG[one.type] : undefined;
          const pad = one && tag ? padOf(one) : null;
          const why =
            one && tag && pad
              ? `padding-y ${pad.top === pad.bottom ? pad.top : `${pad.top}/${pad.bottom}`} on each item's <${tag}>, plus ${gap - pad.top - pad.bottom}px of margins inside`
              : "padding and margins around each item";
          out.push({
            rule: "loose-loop",
            severity: card ? "check" : "fix",
            message: card
              ? `Each card this Loop repeats sits ${gap}px from the next (${why}); about ${LOOP_CARD_GAP / 2}px between cards is plenty.`
              : `Each item this Loop repeats sits ${gap}px from the next (${why}), so the list reads as separate blocks, not lines. Make each item one <Row> with padding-y of about 8–12 and margin-bottom={0} on the last block in it (about 20px between items).`,
            blockId: b.id,
          });
        }
      }
      walk([
        ...(b.children ?? []),
        ...(b.columns ?? []),
        ...(b.branches ?? []).flatMap((br) => br.children ?? []),
      ]);
    }
  };
  walk(blocks);
  return out;
}
