// Web fonts: which ones an email can load, and how the renderer loads them
// (docs/product/CUSTOM_FONTS.md).
//
// A web font is a font stack like any other: the family in quotes, then one of
// our email-safe stacks (FONT_STACKS) as its fallback:
//
//   'Inter', Arial, Helvetica, sans-serif
//
// Nothing else marks it, so every place that holds a font (the theme, a block,
// a word) takes one, in the editor, TSX and the API alike. Only this exact form
// loads: a stack that merely names a font (`Inter, Arial, sans-serif`), as
// templates written before web fonts do, renders as it always did until someone
// picks or writes the font again (canonicalFontStack).

import { EMAIL_ASSETS_BASE } from "./email-assets";
import { FONT_STACKS, type EmailDocument } from "./schema";
import { WEB_FONT_FILES } from "./web-fonts.data";

export type WebFontCategory = "sans" | "serif" | "script" | "mono";

export type WebFont = {
  family: string;
  category: WebFontCategory;
  /** The weights there is a file for, of 400, 500, 600 and 700. Always 400. */
  weights: readonly number[];
  /** The fallback it starts with: the email-safe stack nearest its style. */
  fallback: string;
};

/**
 * Where the files are: ours, on production, for good (ADR-0300). Google's own
 * server would learn the IP address of every reader whose app loads one.
 */
export const WEB_FONT_FILES_BASE = `${EMAIL_ASSETS_BASE}/fonts`;

const stackOf = (label: (typeof FONT_STACKS)[number]["label"]): string =>
  FONT_STACKS.find((f) => f.label === label)!.value;

const CATEGORY_FALLBACK: Record<WebFontCategory, string> = {
  // The reader's own system font (San Francisco, Segoe UI, Roboto): nearer to
  // these fonts than Arial, and most have the medium weight Arial lacks
  // (owner, 2026-12-28).
  sans: stackOf("System default"),
  serif: stackOf("Georgia"),
  script: stackOf("Georgia"),
  mono: stackOf("Courier New"),
};

/** The Google Fonts an email can load, by name. */
export const WEB_FONTS: readonly WebFont[] = WEB_FONT_FILES.map(
  ([family, category, , weights]) => ({
    family,
    category,
    weights,
    fallback: CATEGORY_FALLBACK[category],
  }),
).sort((a, b) => a.family.localeCompare(b.family, "en"));

// What every surface that describes fonts says about them, so the number and
// the apps are written once (API, MCP, docs, Ask Unit).
const EXAMPLE = "`'Inter', Arial, Helvetica, sans-serif`";

/** Which fonts load, how one is written and who sees it. */
export const WEB_FONTS_FACT = `An email can load ${WEB_FONTS.length} Google Fonts, each written with the email-safe font that stands in for it: ${EXAMPLE}. The name alone gets one of its kind, the reader's system font for a sans font. Apple Mail, Samsung Email and Thunderbird show the font; Gmail, Outlook and Yahoo show the fallback. Any other font isn't loaded. The names: unitpost.com/docs/templates#tpl-fonts.`;

/** What a Brand Kit's heading and body font may be. */
export const BRAND_FONT_RULE = `an email-safe font, or one of the ${WEB_FONTS.length} Google Fonts an email can load, by name (\`Inter\`) or with its fallback (${EXAMPLE}). Gmail and Outlook show the fallback. Any other font is refused.`;

const byName = new Map(WEB_FONTS.map((f) => [f.family.toLowerCase(), f]));
const filesByName = new Map(WEB_FONT_FILES.map(([family, , files]) => [family, files]));

/** The web font with this name, any case; undefined for one we don't load. */
export function findWebFont(name: string): WebFont | undefined {
  return byName.get(name.trim().toLowerCase());
}

/** The hosted file (WEB_FONT_FILES_BASE) of a web font nearest to `weight`. */
export function webFontFile(family: string, weight: number): { file: string; weight: number } {
  const [, , files, weights] = WEB_FONT_FILES.find(([name]) => name === family)!;
  const nearest = weights.reduce((best, w) =>
    Math.abs(w - weight) < Math.abs(best - weight) ? w : best,
  );
  return { file: `${files}-${nearest}.woff2`, weight: nearest };
}

/** The stack that loads `family`, over `fallback` (one of FONT_STACKS). */
export function webFontStack(family: string, fallback?: string): string {
  const font = findWebFont(family);
  if (!font) throw new Error(`${family} is not one of WEB_FONTS`);
  const safe = FONT_STACKS.some((f) => f.value === fallback) ? fallback! : font.fallback;
  return `'${font.family}', ${safe}`;
}

const SAFE_STACKS = new Set<string>(FONT_STACKS.map((f) => f.value));
const WEB_STACK_RE = /^'([^']+)', (.+)$/;

/** The web font a stack loads and the fallback behind it, or null. */
export function parseWebFontStack(
  stack: string | null | undefined,
): { font: WebFont; fallback: string } | null {
  const m = stack ? WEB_STACK_RE.exec(stack) : null;
  if (!m || !SAFE_STACKS.has(m[2]!)) return null;
  const font = byName.get(m[1]!.toLowerCase());
  return font && font.family === m[1] ? { font, fallback: m[2]! } : null;
}

function families(stack: string): string[] {
  return stack
    .split(",")
    .map((f) => f.trim().replace(/^['"]+|['"]+$/g, ""))
    .filter(Boolean);
}

/** The first family of a stack, unquoted: what people call the font. */
export function fontFamilyName(stack: string): string {
  return families(stack)[0] ?? "";
}

/** A stack's name in a picker: "Inter", "Arial", "System sans". */
export function fontLabel(stack: string): string {
  return FONT_STACKS.find((f) => f.value === stack)?.label ?? fontFamilyName(stack);
}

// The email-safe stack that starts with this family, or whose name it is.
function safeStackNamed(name: string): string | undefined {
  const wanted = name.toLowerCase();
  return FONT_STACKS.find(
    (f) => f.label.toLowerCase() === wanted || families(f.value)[0]!.toLowerCase() === wanted,
  )?.value;
}

/**
 * A font as someone writes it, in the form that loads: `Inter`,
 * `Inter, Arial, sans-serif` and `"Inter", Arial` all become
 * `'Inter', Arial, Helvetica, sans-serif`. The first email-safe font they name
 * after it is the fallback, else the one nearest its style. A stack that
 * starts with any other font comes back as it is.
 *
 * For what people write (a picker, a paste, TSX, the API), never for what is
 * stored: a renderer that read stored stacks this way would change emails
 * nobody touched.
 */
export function canonicalFontStack(stack: string): string {
  if (parseWebFontStack(stack)) return stack;
  const [first, ...rest] = families(stack);
  const font = first ? findWebFont(first) : undefined;
  return font ? webFontStack(font.family, rest.map(safeStackNamed).find(Boolean)) : stack;
}

/**
 * One of our own stacks as a browser hands it back. Copied text comes through
 * the browser's CSS, which rewrites the quotes (`Lora, Georgia, "Times New
 * Roman", serif`); in that form a web font wouldn't load. A stack that isn't
 * ours comes back as it is.
 */
export function ownFontStack(css: string): string {
  const names = families(css).join();
  return (
    [canonicalFontStack(css), ...SAFE_STACKS].find(
      (stack) =>
        (SAFE_STACKS.has(stack) || parseWebFontStack(stack)) && families(stack).join() === names,
    ) ?? css
  );
}

/**
 * A font for a Brand Kit: a web font or an email-safe one, by its name or as a
 * stack. Null for any other, which no reader would see.
 */
export function brandFontStack(font: string): string | null {
  const stack = canonicalFontStack(font);
  if (parseWebFontStack(stack) || SAFE_STACKS.has(stack)) return stack;
  return safeStackNamed(fontFamilyName(stack)) ?? null;
}

const FONT_KEYS = new Set(["fontFamily", "headingFontFamily"]);

// Every font a document's own settings hold, each handed to `fn` for the value
// to keep. Unchanged parts are the same objects.
function mapFontStacks<T>(value: T, fn: (stack: string) => string): T {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((v) => {
      const mapped = mapFontStacks(v, fn);
      changed ||= mapped !== v;
      return mapped;
    });
    return changed ? (next as T) : value;
  }
  let next: Record<string, unknown> | null = null;
  for (const [key, v] of Object.entries(value)) {
    const mapped = FONT_KEYS.has(key) && typeof v === "string" ? fn(v) : mapFontStacks(v, fn);
    if (mapped !== v) (next ??= { ...(value as Record<string, unknown>) })[key] = mapped;
  }
  return (next ?? value) as T;
}

type FontHolder = Pick<EmailDocument, "theme" | "blocks" | "variables">;

const storedStacks = (stored?: FontHolder | null): string[] =>
  stored ? documentFontStacks(stored) : [];

/** Every font a document names (its theme, blocks, words and variables). */
export function documentFontStacks(doc: FontHolder): string[] {
  const out = new Set<string>();
  const collect = (stack: string) => {
    out.add(stack);
    return stack;
  };
  mapFontStacks([doc.theme, doc.blocks, doc.variables], collect);
  return [...out];
}

// TSX prints a font in single quotes, whichever the document holds.
const spelled = (stack: string): string => stack.replace(/"/g, "'");

/**
 * A document someone wrote, with each web font it names in the form that
 * loads. A font `stored` already has (the document it replaces, or a list of
 * fonts) stays as it is: editing one line of a template's code doesn't change
 * the rest of it.
 */
export function withCanonicalFonts<T extends FontHolder>(
  doc: T,
  stored?: FontHolder | readonly string[] | null,
): T {
  const had = stored && "theme" in stored ? storedStacks(stored) : (stored ?? []);
  const kept = new Set(had.map(spelled));
  const [theme, blocks, variables] = [doc.theme, doc.blocks, doc.variables].map((part) =>
    mapFontStacks(part, (stack) => (kept.has(spelled(stack)) ? stack : canonicalFontStack(stack))),
  ) as [T["theme"], T["blocks"], T["variables"]];
  return theme === doc.theme && blocks === doc.blocks && variables === doc.variables
    ? doc
    : { ...doc, theme, blocks, variables };
}

// Families a mail app has without loading anything: naming one first is fine.
const INSTALLED = new Set(
  [
    ...FONT_STACKS.flatMap((f) => families(f.value)),
    ...["Helvetica Neue", "Lucida Sans Unicode", "Lucida Sans", "Palatino", "Palatino Linotype"],
    ...["Book Antiqua", "Garamond", "Impact", "Consolas", "Menlo", "Monaco", "SFMono-Regular"],
    ...["Segoe UI", "Calibri", "Cambria", "Candara", "Avenir", "Avenir Next", "Futura", "Optima"],
    ...["Gill Sans", "Didot", "Baskerville", "Hoefler Text", "Comic Sans MS", "Arial Black"],
    ...["system-ui", "ui-sans-serif", "ui-serif", "ui-monospace", "sans-serif", "serif"],
    ...["monospace", "cursive", "fantasy", "inherit", "initial", "unset"],
  ].map((f) => f.toLowerCase()),
);

/**
 * The font a stack asks for that no reader will see unless it is on their own
 * device: neither one we load nor one mail apps come with. Null when it's fine.
 */
export function unloadedFontName(stack: string | null | undefined): string | null {
  if (!stack || parseWebFontStack(stack)) return null;
  const name = fontFamilyName(stack);
  return name && !INSTALLED.has(name.toLowerCase()) ? name : null;
}

/** What to tell the author of a stack whose font no reader will see. */
export function fontNotLoadedNote(stack: string): string | null {
  const full = unloadedFontName(stack);
  if (!full) return null;
  const name = full.length > 60 ? `${full.slice(0, 60)}…` : full;
  const loads = canonicalFontStack(stack);
  return loads === stack
    ? `The font ${name} isn't loaded, so readers without it see the next one in its stack. Use a Google Font from our list or an email-safe font.`
    : `The font ${name} isn't loaded the way it is written. Write \`${loads}\`.`;
}

// The families an email's own HTML loads with an `@font-face` of its author's.
function ownFaces(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) ownFaces(v, out);
  else if (value && typeof value === "object")
    for (const [key, v] of Object.entries(value)) {
      if (key !== "html" || typeof v !== "string") ownFaces(v, out);
      else
        for (const rule of v.split(/@font-face/i).slice(1)) {
          const css = rule.slice(0, 2_000).split("}", 1)[0]!;
          const name = /font-family\s*:\s*["']?([^"';]+)/i.exec(css)?.[1];
          if (name) out.add(name.trim().toLowerCase());
        }
    }
  return out;
}

/**
 * What to tell the author about fonts of a document that no reader will see.
 * Not about one its own HTML loads, and not about one `stored`, the document
 * it replaces, already had: a word about that invites a change nobody asked
 * for.
 */
export function documentFontNotes(doc: FontHolder, stored?: FontHolder | null): string[] {
  const had = new Set(storedStacks(stored).map(spelled));
  const stacks = documentFontStacks(doc).filter(
    (stack) => !had.has(spelled(stack)) && unloadedFontName(stack),
  );
  if (stacks.length === 0) return [];
  const own = ownFaces(doc.blocks);
  return [
    ...new Set(
      stacks
        .filter((stack) => !own.has(fontFamilyName(stack).toLowerCase()))
        .flatMap((stack) => fontNotLoadedNote(stack) ?? []),
    ),
  ];
}

// ---------------------------------------------------------------- rendering --

// The weight a browser would pick of those a font has (CSS Fonts 4 §5.2).
function nearestWeight(weights: readonly number[], wanted: number): number {
  if (weights.includes(wanted)) return wanted;
  const below = weights.filter((w) => w < wanted).sort((a, b) => b - a);
  const above = weights.filter((w) => w > wanted).sort((a, b) => a - b);
  if (wanted >= 400 && wanted <= 500)
    return above.find((w) => w <= 500) ?? below[0] ?? above[0] ?? 400;
  return (wanted < 400 ? (below[0] ?? above[0]) : (above[0] ?? below[0])) ?? 400;
}

/**
 * One `@font-face` rule per weight. A file holds all the alphabets we take
 * (Latin, Cyrillic, Greek, Vietnamese), so a rule needs no `unicode-range`;
 * `swap` shows the fallback until the file is there, and for good when it is
 * blocked. `base` is for a page of ours that draws the font: the app it runs in
 * has the same files.
 */
export function webFontFaceCss(
  font: WebFont,
  weights: Iterable<number> = font.weights,
  base: string = WEB_FONT_FILES_BASE,
): string {
  const files = filesByName.get(font.family)!;
  return [...new Set([...weights].map((w) => nearestWeight(font.weights, w)))]
    .sort((a, b) => a - b)
    .map(
      (w) =>
        `@font-face{font-family:'${font.family}';font-style:normal;font-weight:${w};font-display:swap;src:url(${base}/${files}-${w}.woff2) format('woff2');}`,
    )
    .join("");
}

// The fallback as Outlook for Windows gets it. It reads the first font of a
// list and, not knowing it, takes Times New Roman; so the ones Windows doesn't
// have (Apple's, Roboto, Helvetica) go.
function outlookStack(fallback: string): string {
  return families(fallback)
    .filter((f) => !/^(?:-apple-system|BlinkMacSystemFont|Roboto|Helvetica)$/.test(f))
    .map((f) => (/\s/.test(f) ? `'${f}'` : f))
    .join(",");
}

// The class that sets each fallback in Outlook. Named after the fallback, not
// numbered: an email can hold a copy of another one of ours (pasted, or turned
// into HTML), and there the same name has to mean the same font.
const OUTLOOK_CLASS = new Map<string, string>(
  FONT_STACKS.map((f) => [f.value, `up-f-${f.label.toLowerCase().replace(/ /g, "-")}`]),
);

const WEB_STACK_IN_CSS_RE = new RegExp(
  `font-family:\\s*'([^'"<>;{}]{1,60})', (${[...SAFE_STACKS]
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})(?=[;"}\\s!]|$)`,
  "g",
);

const WEIGHT_RE = /font-weight:\s*(\d{3}|bold|normal)|<(?:strong|b|h[1-6]|th)(?=[\s>])/g;

const FONT_BLOCK_OPEN = "<!--[if !mso]><!--><style>@font-face";
const FONT_BLOCK_CLOSE = "<!--<![endif]-->";
const OUTLOOK_OPEN = "<!--[if mso]><style>.up-f-";
const OUTLOOK_CLOSE = "</style><![endif]-->";
const SIMPLE_OPEN = '<div dir="ltr">';

type Found = { at: number; end: number; font: WebFont; fallback: string };

function findWebFontStacks(html: string): Found[] {
  const out: Found[] = [];
  // Most emails have none: one search, and the renderer hands back its string.
  if (!html.includes("font-family:")) return out;
  WEB_STACK_IN_CSS_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = WEB_STACK_IN_CSS_RE.exec(html))) {
    const font = byName.get(m[1]!.toLowerCase());
    if (font?.family === m[1])
      out.push({ at: m.index, end: m.index + m[0].length, font, fallback: m[2]! });
  }
  return out;
}

type Tag = {
  /** Where its (first) style attribute starts, and the last font it sets there. */
  style: { at: number; fontAt: number } | null;
  /** Its class attribute's value, when it has one. */
  classes: { from: number; to: number } | null;
};

const TAG_NAME_RE = /<[a-z][^\s<>"'=]*/iy;
const FONT_DECL_RE = /(?:^|;)\s*(font(?:-family)?)\s*:/gi;
const ATTR_RE = /[\s/]*([^\s<>"'=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|[^\s<>"'=]+))?/y;

function readTag(html: string, lt: number): Tag | null {
  TAG_NAME_RE.lastIndex = lt;
  if (!TAG_NAME_RE.test(html)) return null;
  const tag: Tag = { style: null, classes: null };
  ATTR_RE.lastIndex = TAG_NAME_RE.lastIndex;
  let m: RegExpExecArray | null;
  while ((m = ATTR_RE.exec(html))) {
    const value = m[2] ?? m[3];
    if (value === undefined) continue;
    const to = ATTR_RE.lastIndex - 1;
    const from = to - value.length;
    const name = m[1]!.toLowerCase();
    if (name === "class") tag.classes ??= { from, to };
    else if (name === "style" && !tag.style) {
      const last = [...value.matchAll(FONT_DECL_RE)].at(-1);
      const fontAt = last ? from + last.index + last[0].indexOf(last[1]!) : -1;
      tag.style = { at: m.index, fontAt };
    }
  }
  return tag;
}

// The class for Outlook on each tag whose own style sets a web font. A rule in
// a <style> gets none, and neither does a tag whose own CSS sets another font
// after it. Each tag is read once, however many fonts it names.
function outlookClasses(html: string, found: readonly Found[]) {
  const inserts: { at: number; text: string }[] = [];
  const used = new Set<string>();
  let tag: Tag | null = null;
  let seen = 0;
  for (const f of found) {
    const lt = html.slice(seen, f.at).lastIndexOf("<");
    if (lt !== -1) tag = readTag(html, seen + lt);
    seen = f.at;
    if (!tag?.style || tag.style.fontAt !== f.at) continue;
    const name = OUTLOOK_CLASS.get(f.fallback)!;
    used.add(f.fallback);
    const own = tag.classes;
    if (!own) inserts.push({ at: tag.style.at, text: ` class="${name}"` });
    else if (!html.slice(own.from, own.to).split(/\s+/).includes(name))
      inserts.push({ at: own.from, text: `${name} ` });
  }
  return { inserts, used };
}

/**
 * Load the web fonts an email's own settings name (`stacks`), just before
 * `</head>` (at the top of a Simple email, which has no head):
 *
 *  - an `@font-face` for each weight the email uses. In its own `<style>`,
 *    which Outlook for Windows never sees (a font it can't load makes it drop
 *    the whole stack) and Gmail can throw away without the email's other rules;
 *  - for Outlook only, a class on each element that names the font, set to the
 *    fallback.
 *
 * An email without one comes back untouched, the same string. So does HTML an
 * author wrote that happens to name one: it is theirs, `@font-face` and all.
 * What the HTML already has isn't added again: a copy of our own (a design turned
 * into Code), or an email that has been through here.
 */
export function loadWebFonts(html: string, stacks: () => readonly string[]): string {
  let found = findWebFontStacks(html);
  if (found.length === 0) return html;
  const named = new Set(stacks().map((s) => parseWebFontStack(s)?.font));
  found = found.filter((f) => named.has(f.font));
  if (found.length === 0) return html;
  const simple = html.startsWith(SIMPLE_OPEN);
  const headAt = simple ? SIMPLE_OPEN.length : html.indexOf("</head>");
  if (headAt === -1) return html;

  // Every weight in the email, for each of its fonts. Which text is in which
  // font at which weight is the reader's browser's to work out: it downloads
  // the file of a rule only when some text needs it.
  const weights = new Set([400]);
  for (const m of html.matchAll(WEIGHT_RE))
    weights.add(m[1] === undefined || m[1] === "bold" ? 700 : Number(m[1]) || 400);

  const { inserts, used } = outlookClasses(html, found);
  const missing = (rule: string) => !html.includes(rule);
  const faces = [...new Set(found.map((f) => f.font))]
    .flatMap((font) => [...weights].sort((a, b) => a - b).map((w) => webFontFaceCss(font, [w])))
    .filter((rule, i, all) => all.indexOf(rule) === i && missing(rule));
  const outlook = [...used]
    .map((stack) => `.${OUTLOOK_CLASS.get(stack)}{font-family:${outlookStack(stack)} !important;}`)
    .filter(missing);
  const block = [
    faces.length ? `<!--[if !mso]><!--><style>${faces.join("")}</style>${FONT_BLOCK_CLOSE}` : "",
    outlook.length ? `<!--[if mso]><style>${outlook.join("")}${OUTLOOK_CLOSE}` : "",
  ].filter(Boolean);
  if (block.length)
    inserts.push({ at: headAt, text: simple ? block.join("") : `${block.join("\n")}\n` });

  inserts.sort((a, b) => a.at - b.at);
  let out = "";
  let from = 0;
  for (const { at, text } of inserts) {
    out += html.slice(from, at) + text;
    from = at;
  }
  return out + html.slice(from);
}

// A rule webFontFaceCss wrote, wherever it stands: in a design turned into Code
// the sanitizer keeps the rule and drops the comment around its <style>.
const OWN_FACE_RE =
  /@font-face\{font-family:'([^']{1,60})';font-style:normal;font-weight:\d{3};font-display:swap;/g;

function loadedFamilies(html: string): Set<string> {
  return new Set([...html.matchAll(OWN_FACE_RE)].map((m) => m[1]!));
}

function loadedStacks(html: string): Found[] {
  const loaded = loadedFamilies(html);
  return loaded.size === 0 ? [] : findWebFontStacks(html).filter((f) => loaded.has(f.font.family));
}

/** The web fonts a rendered email loads, each with the fallback behind it. */
export function webFontsIn(html: string): { family: string; fallback: string }[] {
  const out = new Map<string, { family: string; fallback: string }>();
  for (const { font, fallback } of loadedStacks(html))
    out.set(`${font.family}|${fallback}`, { family: font.family, fallback });
  return [...out.values()];
}

function cut(html: string, open: string, close: string): string {
  let out = "";
  let from = 0;
  for (let at = html.indexOf(open); at !== -1; at = html.indexOf(open, from)) {
    const end = html.indexOf(close, at);
    if (end === -1) break;
    out += html.slice(from, at);
    from = end + close.length;
  }
  return out + html.slice(from);
}

/**
 * The same email as a reader whose app doesn't load web fonts sees it (Gmail,
 * Outlook): the fallback in place of each one. For previews.
 */
export function withFallbackFonts(html: string): string {
  const found = loadedStacks(html);
  if (found.length === 0) return html;
  let out = "";
  let from = 0;
  for (const f of found) {
    out += `${html.slice(from, f.at)}font-family:${f.fallback}`;
    from = f.end;
  }
  out += html.slice(from);
  return cut(cut(out, FONT_BLOCK_OPEN, FONT_BLOCK_CLOSE), OUTLOOK_OPEN, OUTLOOK_CLOSE);
}
