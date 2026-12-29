// In-app previews only: where a template's values, its {% if %} / {% for %}
// tags and its Condition and Loop blocks are, drawn the way the editor canvas
// draws them (ADR-0275). A send never asks for it: the send path refuses the
// option (template-send.ts), and a test renders the template corpus through
// it to prove no mark reaches a sent email.
//
// How a mark gets from the renderer to the page:
//
// - The template language (evaluate.ts) and the logic blocks (logic-blocks.ts)
//   write sentinels around what they print. Sentinels are Unicode
//   noncharacters (U+FDD0–U+FDD7): set aside for a program's own use, never
//   assigned, so no font draws them and no customer text means anything by
//   them. Text bound for HTML is escaped after it is rendered, and markup
//   can't hold a span inside an attribute, so the renderer can't write the
//   spans itself: the sentinels pass through escaping unchanged.
// - annotateHtml() then turns the sentinels into spans and frames, in visible
//   text only. Inside a tag (an href, an alt text), a comment, a <style> or
//   <title>, or between table rows, they are dropped and the text is left as
//   it would be sent.
// - The preview frames (HtmlPreview, EmailThumb, Admin's sandboxed preview)
//   add PREVIEW_ANNOTATION_CSS. The HTML carries no style of its own.

import type { Fill } from "./util";
import { variableKind } from "./variables/registry";

// ---- sentinels ----------------------------------------------------------------

const VAR_OPEN = "\uFDD0";
const ATTRS_END = "\uFDD1";
const VAR_CLOSE = "\uFDD2";
const TAG_OPEN = "\uFDD3";
const TAG_CLOSE = "\uFDD4";
const BLOCK_OPEN = "\uFDD5";
const BLOCK_ATTRS_END = "\uFDD6";
const BLOCK_CLOSE = "\uFDD7";

/** Every code point a mark is made of; for the leak tests. */
export const ANNOTATION_SENTINELS: readonly string[] = [
  VAR_OPEN,
  ATTRS_END,
  VAR_CLOSE,
  TAG_OPEN,
  TAG_CLOSE,
  BLOCK_OPEN,
  BLOCK_ATTRS_END,
  BLOCK_CLOSE,
];

/** The classes annotateHtml writes; for the leak tests. */
export const ANNOTATION_CLASSES: readonly string[] = [
  "up-var",
  "up-tag",
  "up-logic",
  "up-logic-tab",
  "up-logic-body",
];

const ANY_SENTINEL = /[\uFDD0-\uFDD7]/;

// Values travel inside a sentinel as `k:v;k:v`, each value percent-encoded to
// [A-Za-z0-9_.%-]: escapeHtml (& < > " ') and sanitize-html leave every one of
// those characters as it is, whichever renderer the text went through.
function encodeValue(v: string): string {
  return encodeURIComponent(v).replace(
    /[!'()*~]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeAttrs(attrs: Record<string, string | number | undefined>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === "") continue;
    parts.push(`${k}:${encodeValue(String(v))}`);
  }
  return parts.join(";");
}

function decodeAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(";")) {
    const at = part.indexOf(":");
    if (at <= 0) continue;
    try {
      out[part.slice(0, at)] = decodeURIComponent(part.slice(at + 1));
    } catch {
      // A value that doesn't decode is dropped; the mark still draws.
    }
  }
  return out;
}

export type VariableState = "filled" | "fallback" | "missing";

export type VariableMark = { path?: string; state: VariableState; written: string };

/** The marks around a printed value, or a missing one kept as written (evaluate.ts). */
export function variableMarks(mark: VariableMark): { open: string; close: string } {
  return {
    open: `${VAR_OPEN}${encodeAttrs({ p: mark.path, s: mark.state, w: mark.written })}${ATTRS_END}`,
    close: VAR_CLOSE,
  };
}

/** A printed value between its marks. */
export function markVariable(printed: string, mark: VariableMark): string {
  const { open, close } = variableMarks(mark);
  return `${open}${printed}${close}`;
}

export type TagMark = {
  /** The tag as written: `{% if plan == "pro" %}`, `{% endif %}`. */
  written: string;
  /** "taken": its body shows; "skipped": nothing under it shows; "end": a closing tag. */
  state: "taken" | "skipped" | "end";
  /** A {% for %}: how many times its body ran. */
  count?: number;
};

/** An inline {% if %} / {% for %} tag where it stood (evaluate.ts). */
export function markTag(mark: TagMark): string {
  return `${TAG_OPEN}${encodeAttrs({ w: mark.written, s: mark.state, n: mark.count })}${TAG_CLOSE}`;
}

/** What a Condition or a Loop block showed, for its frame (logic-blocks.ts). */
export type LogicMark =
  | {
      kind: "condition";
      /** The branch that showed, or -1 when none did. */
      branch: number;
      /** Each branch's condition; undefined is an Otherwise. */
      conditions: readonly (string | undefined)[];
    }
  | { kind: "loop"; as: string; each: string; count: number };

/** The marks around a logic block's renders (logic-blocks.ts expandLogic). */
export function logicBlockMarks(mark: LogicMark): { open: string; close: string } {
  const attrs =
    mark.kind === "loop"
      ? { k: "loop", a: mark.as, e: mark.each, n: mark.count }
      : {
          k: "condition",
          b: mark.branch,
          c: mark.conditions.length,
          // The label is the branch that showed, else the first one.
          i: mark.conditions[Math.max(0, mark.branch)] ?? "",
        };
  return { open: `${BLOCK_OPEN}${encodeAttrs(attrs)}${BLOCK_ATTRS_END}`, close: BLOCK_CLOSE };
}

/** A logic block's renders inside one frame. */
export function markLogicBlock(mark: LogicMark, inner: string): string {
  const { open, close } = logicBlockMarks(mark);
  return `${open}${inner}${close}`;
}

/** Whether a text still holds a mark. */
export function hasAnnotations(text: string): boolean {
  return ANY_SENTINEL.test(text);
}

// A whole mark's opening (sentinel and values), or any stray sentinel.
// A mark's values never hold a sentinel, so each try stops at the next one:
// linear however the marks are cut.
const MARK_PARTS =
  /\uFDD0[^\uFDD0-\uFDD7]*\uFDD1|\uFDD3[^\uFDD0-\uFDD7]*\uFDD4|\uFDD5[^\uFDD0-\uFDD7]*\uFDD6|[\uFDD0-\uFDD7]/g;

/** The text as it would be sent: every mark removed, what it marked kept. */
export function stripAnnotations(text: string): string {
  if (!hasAnnotations(text)) return text;
  return text.replace(MARK_PARTS, "");
}

/**
 * Whether filled text prints nothing. A preview's marks (Fill.marks) aren't
 * text, so a blank value keeps its &nbsp; there too; a send's fill has none
 * and is read exactly as it always was.
 */
export function isBlankFill(html: string, fill: Pick<Fill, "marks">): boolean {
  return (fill.marks ? stripAnnotations(html) : html).trim() === "";
}

/** Whether filled text is empty as it would be sent: a preview's marks don't count. */
export function isEmptyFill(html: string, fill: Pick<Fill, "marks">): boolean {
  return (fill.marks ? stripAnnotations(html) : html) === "";
}

// ---- sentinels → markup --------------------------------------------------------

type Markup = {
  /** Where the comment or tag ends, a raw-text element's text included. */
  stop: number;
  /** The tag, or undefined for a comment. */
  tag?: { name: string; closing: boolean; selfClosing: boolean };
};

// The comment (MSO conditionals included) or tag that starts at `i`, or null
// when that `<` is only a character. A tag runs to its `>` outside quotes; a
// raw-text element (style, title, ...) takes its text with it.
function markupAt(html: string, i: number): Markup | null {
  const n = html.length;
  if (html.startsWith("<!--", i)) {
    const end = html.indexOf("-->", i + 4);
    return { stop: end === -1 ? n : end + 3 };
  }
  const tagMatch = /^<(\/?)([A-Za-z][A-Za-z0-9:-]*)/.exec(html.slice(i, i + 64));
  if (!tagMatch) return null;
  let j = i + tagMatch[0].length;
  let quote: string | null = null;
  while (j < n) {
    const c = html[j]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") break;
    j++;
  }
  let stop = Math.min(n, j + 1);
  const closing = tagMatch[1] === "/";
  const name = tagMatch[2]!.toLowerCase();
  const selfClosing = html.slice(i, stop).endsWith("/>");
  if (!closing && RAW_TEXT.has(name) && !selfClosing) {
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- `name` is a member of RAW_TEXT (a fixed set of tag names), checked on the line above.
    const endTag = new RegExp(`</${name}`, "ig");
    endTag.lastIndex = stop;
    stop = endTag.exec(html)?.index ?? n;
  }
  return { stop, tag: { name, closing, selfClosing } };
}

/**
 * Marked HTML with the marks inside its tags, comments and styles removed and
 * the ones around text kept. The sanitizer has to read an author's
 * `style="color:{{ c }}"` or `href="{{ url }}"` as the send's does: with a mark
 * in it, it dropped the whole style and let a `javascript:` address through.
 */
export function dropMarkupMarks(html: string): string {
  if (!hasAnnotations(html)) return html;
  let out = "";
  let i = 0;
  for (let at = html.indexOf("<"); at !== -1; at = html.indexOf("<", i)) {
    out += html.slice(i, at);
    const markup = markupAt(html, at);
    i = markup ? markup.stop : at + 1;
    out += markup ? stripAnnotations(html.slice(at, i)) : "<";
  }
  return out + html.slice(i);
}

export type AnnotateOptions = {
  /** A bare key that is a contact field (a custom field, a declared contact variable): its chip gets the person icon. */
  isContactField?: (key: string) => boolean;
  /**
   * Only marks that take no room, so lines break where the sent email's do (a
   * card): no inline tags, and nothing for a block that shows nothing.
   */
  asLaidOut?: boolean;
  /**
   * A Condition's or Loop's logic in plain words for its tab ("order total is
   * at least 100"); null, or left out, shows it as written. The tooltip always
   * has it as written.
   */
  words?: {
    condition: (expression: string) => string | null;
    list: (each: string) => string | null;
  };
};

/**
 * A document's own contact variables (declared with source "contact"), for
 * AnnotateOptions.isContactField when the caller knows no more.
 */
export function declaredContactField(doc: {
  variables?: readonly { name: string; source?: string }[] | null;
}): (key: string) => boolean {
  const names = new Set(
    (doc.variables ?? []).filter((v) => v.source === "contact").map((v) => v.name),
  );
  return (key) => names.has(key);
}

function escapeAttr(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const escapeText = escapeAttr;

// Elements whose content is text, not markup: a mark there would print.
const RAW_TEXT = new Set(["style", "script", "title", "textarea", "xmp", "noscript"]);
// Table structure: between rows a span would be moved out of the table.
const TABLE_PARTS = new Set(["table", "thead", "tbody", "tfoot", "tr"]);
const TABLE_CELLS = new Set(["td", "th", "caption"]);

function variableSpan(attrs: Record<string, string>, content: string, o: AnnotateOptions): string {
  const path = attrs.p;
  const state = attrs.s === "fallback" || attrs.s === "missing" ? attrs.s : "filled";
  const kind = path ? variableKind(path, o.isContactField) : "plain";
  const title = attrs.w ? ` title="${escapeAttr(attrs.w)}"` : "";
  const dataPath = path ? ` data-path="${escapeAttr(path)}"` : "";
  return `<span class="up-var" data-kind="${kind}" data-state="${state}"${dataPath}${title}>${content}</span>`;
}

function tagSpan(attrs: Record<string, string>): string {
  const written = attrs.w ?? "";
  const m = /^\{%-?\s*([A-Za-z_]+)([\s\S]*?)-?%\}$/.exec(written);
  const kw = m?.[1] ?? "";
  const rest = (m?.[2] ?? "").trim();
  const state = attrs.s === "skipped" || attrs.s === "end" ? attrs.s : "taken";
  const count = attrs.n !== undefined ? Number(attrs.n) : undefined;
  const note =
    count !== undefined && Number.isFinite(count)
      ? `<span class="up-tag-note">· ${count} ${count === 1 ? "item" : "items"}</span>`
      : "";
  const title =
    state === "skipped"
      ? `${written} · nothing under it shows with this data`
      : count !== undefined
        ? `${written} · repeats ${count} ${count === 1 ? "time" : "times"}`
        : written;
  const body = m
    ? `<span class="up-tag-delim">{%</span> <span class="up-tag-kw">${escapeText(kw)}</span>${rest ? ` ${escapeText(rest)}` : ""} <span class="up-tag-delim">%}</span>`
    : escapeText(written);
  return `<span class="up-tag" data-tag="${escapeAttr(kw)}" data-state="${state}" title="${escapeAttr(title)}">${body}${note}</span>`;
}

/** What a tab says after its keyword: words, or the expression as written. */
function logicSaying(written: string, words: string | null | undefined): string {
  if (!written) return "";
  return words
    ? `<span class="up-logic-words">${escapeText(words)}</span>`
    : `<span class="up-logic-expr">${escapeText(written)}</span>`;
}

function logicOpen(attrs: Record<string, string>, o: AnnotateOptions): string {
  if (attrs.k === "loop") {
    const count = Number(attrs.n ?? 0);
    const label = `For every ${attrs.a ?? "item"} in`;
    const note = `· ${count} ${count === 1 ? "item" : "items"}`;
    return (
      `<div class="up-logic" data-kind="loop" data-state="${count > 0 ? "taken" : "skipped"}" data-count="${count}">` +
      `<div class="up-logic-tab" title="${escapeAttr(`${label} ${attrs.e ?? ""} ${note}`)}">` +
      `<span class="up-logic-kw">${escapeText(label)}</span> ${logicSaying(attrs.e ?? "", o.words?.list(attrs.e ?? ""))} <span class="up-logic-note">${escapeText(note)}</span></div>` +
      `<div class="up-logic-body">`
    );
  }
  const branch = Number(attrs.b ?? -1);
  const branches = Number(attrs.c ?? 1);
  const cond = attrs.i ?? "";
  const shown = branch >= 0;
  const index = shown ? branch : 0;
  const keyword = index === 0 ? (cond ? "If" : "Condition") : cond ? "Else if" : "Otherwise";
  const note = shown ? "" : "· nothing shows";
  const title = [`${keyword}${cond ? ` ${cond}` : ""}`, note].filter(Boolean).join(" ");
  return (
    `<div class="up-logic" data-kind="condition" data-state="${shown ? "taken" : "skipped"}" data-branch="${branch}" data-branches="${branches}">` +
    `<div class="up-logic-tab" title="${escapeAttr(title)}">` +
    `<span class="up-logic-kw">${escapeText(keyword)}</span>${cond ? ` ${logicSaying(cond, o.words?.condition(cond))}` : ""}${note ? ` <span class="up-logic-note">${escapeText(note)}</span>` : ""}</div>` +
    `<div class="up-logic-body">`
  );
}

/**
 * HTML from a preview render (RenderOptions.annotate) with its marks drawn:
 * values and kept tags as `up-var` spans, inline tags as `up-tag` pills,
 * Condition and Loop blocks as `up-logic` frames. One pass, linear in the
 * length. Marks inside a tag, a comment, a raw-text element or between table
 * rows are dropped, so links, alt texts, styles and tables read as sent.
 */
export function annotateHtml(html: string, options: AnnotateOptions = {}): string {
  if (!hasAnnotations(html)) return html;
  let out = "";
  let i = 0;
  const n = html.length;
  // Open table elements, innermost last; a mark is drawn only outside a table
  // or inside a cell.
  const tables: string[] = [];
  // Each open logic frame: whether its opening was drawn (its close then is).
  const frames: boolean[] = [];
  // The next sentinel after `from` (index and character), or none.
  const sentinel = /[\uFDD0-\uFDD7]/g;
  const nextSentinel = (from: number): { at: number; ch: string } | undefined => {
    sentinel.lastIndex = from;
    const m = sentinel.exec(html);
    return m ? { at: m.index, ch: m[0] } : undefined;
  };
  const drawable = () => {
    const top = tables[tables.length - 1];
    return top === undefined || TABLE_CELLS.has(top);
  };
  const special = /[<\uFDD0-\uFDD7]/g;
  while (i < n) {
    special.lastIndex = i;
    const hit = special.exec(html);
    if (!hit) {
      out += html.slice(i);
      break;
    }
    if (hit.index > i) {
      out += html.slice(i, hit.index);
      i = hit.index;
    }
    const ch = html[i]!;
    if (ch === "<") {
      const markup = markupAt(html, i);
      if (!markup) {
        out += ch;
        i++;
        continue;
      }
      out += stripAnnotations(html.slice(i, markup.stop));
      i = markup.stop;
      if (!markup.tag) continue;
      const { name, closing, selfClosing } = markup.tag;
      if (TABLE_PARTS.has(name) || TABLE_CELLS.has(name)) {
        if (closing) {
          const at = tables.lastIndexOf(name);
          if (at !== -1) tables.length = at;
        } else if (!selfClosing) {
          tables.push(name);
        }
      }
      continue;
    }
    // Each search below stops at the next sentinel, and a mark that isn't
    // whole there is dropped: no search runs past another mark.
    if (ch === VAR_OPEN) {
      const attrsEnd = nextSentinel(i + 1);
      if (attrsEnd?.ch !== ATTRS_END) {
        i++;
        continue;
      }
      const close = nextSentinel(attrsEnd.at + 1);
      const content = close?.ch === VAR_CLOSE ? html.slice(attrsEnd.at + 1, close.at) : undefined;
      // Only plain text is wrapped: a value that printed markup (`| raw`) is
      // left as it is, so every span closes where it opens.
      if (close && content !== undefined && drawable() && !/[<>]/.test(content)) {
        out += variableSpan(decodeAttrs(html.slice(i + 1, attrsEnd.at)), content, options);
        i = close.at + 1;
      } else {
        i = attrsEnd.at + 1;
      }
      continue;
    }
    if (ch === TAG_OPEN) {
      const end = nextSentinel(i + 1);
      if (end?.ch !== TAG_CLOSE) {
        i++;
        continue;
      }
      if (drawable() && !options.asLaidOut) out += tagSpan(decodeAttrs(html.slice(i + 1, end.at)));
      i = end.at + 1;
      continue;
    }
    if (ch === BLOCK_OPEN) {
      const found = nextSentinel(i + 1);
      const end = found?.ch === BLOCK_ATTRS_END ? found.at : -1;
      if (end === -1) {
        i++;
        continue;
      }
      const attrs = decodeAttrs(html.slice(i + 1, end));
      const empty = attrs.k === "loop" ? attrs.n === "0" : attrs.b === "-1";
      const draw = drawable() && !(empty && options.asLaidOut);
      frames.push(draw);
      if (draw) out += logicOpen(attrs, options);
      i = end + 1;
      continue;
    }
    if (ch === BLOCK_CLOSE) {
      if (frames.pop()) out += "</div></div>";
      i++;
      continue;
    }
    // A stray sentinel.
    i++;
  }
  // A frame never closed (a render cut short) still closes.
  while (frames.length) if (frames.pop()) out += "</div></div>";
  return out;
}

// ---- the look -------------------------------------------------------------------

// 12px glyphs from lucide 1.43 (User, Building2, Split, Repeat2), drawn as CSS
// masks in the text's own colour: the HTML carries no icon.
const svg = (body: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>${body}</svg>`,
  )}")`;

const ICON_USER = svg(
  "<path d='M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2'/><circle cx='12' cy='7' r='4'/>",
);
const ICON_BUILDING = svg(
  "<path d='M10 12h4'/><path d='M10 8h4'/><path d='M14 21v-3a2 2 0 0 0-4 0v3'/><path d='M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2'/><path d='M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16'/>",
);
const ICON_SPLIT = svg(
  "<path d='M16 3h5v5'/><path d='M8 3H3v5'/><path d='M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3'/><path d='m15 9 6-6'/>",
);
const ICON_REPEAT = svg(
  "<path d='m2 9 3-3 3 3'/><path d='M13 18H7a2 2 0 0 1-2-2V6'/><path d='m22 15-3 3-3-3'/><path d='M11 6h6a2 2 0 0 1 2 2v10'/>",
);

// The editor accent (packages/ui theme.css --editor-accent / -foreground).
// The email is drawn on its own light paper in every theme, so the light
// values hold in a dark app too.
const ACCENT = "#276ef1";
const ACCENT_FG = "#ffffff";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const SANS = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";

/**
 * The look of the marks, for the in-app preview frames only (never in a
 * sent email). It copies the editor canvas (apps/web globals.css): a kept
 * tag is the `.ee-var` pill, a neutral tint of the text's own colour, with
 * the person or building icon by kind; a value is underlined with dots, a
 * fallback in muted italic; a tag is the segmented `.ee-var-tag` pill; a
 * Condition or Loop is the dashed `.ee-logic-frame` with its accent tab.
 */
export const PREVIEW_ANNOTATION_CSS = [
  `.up-var{box-decoration-break:clone;-webkit-box-decoration-break:clone}`,
  `.up-var[data-state="missing"]{border-radius:4px;padding:0 3px;background-color:color-mix(in oklab,currentColor 10%,transparent);color:inherit;font-weight:500}`,
  `.up-var[data-state="filled"],.up-var[data-state="fallback"]{text-decoration-line:underline;text-decoration-style:dotted;text-decoration-thickness:1px;text-decoration-color:color-mix(in oklab,currentColor 55%,transparent);text-underline-offset:2px}`,
  `.up-var[data-state="fallback"]{font-style:italic;color:color-mix(in oklab,currentColor 65%,transparent)}`,
  `.up-var[data-state="missing"][data-kind="contact"]::before,.up-var[data-state="missing"][data-kind="company"]::before{content:"";display:inline-block;width:12px;height:12px;margin-right:2px;vertical-align:-1px;background-color:currentColor;-webkit-mask:var(--up-icon) center/contain no-repeat;mask:var(--up-icon) center/contain no-repeat}`,
  `.up-var[data-kind="contact"]{--up-icon:${ICON_USER}}`,
  `.up-var[data-kind="company"]{--up-icon:${ICON_BUILDING}}`,
  `.up-tag{font-family:${MONO};font-size:.85em;font-weight:400;padding:0 3px;border-radius:4px;background-color:color-mix(in oklab,currentColor 10%,transparent);box-decoration-break:clone;-webkit-box-decoration-break:clone;white-space:nowrap}`,
  `.up-tag-delim{-webkit-text-fill-color:color-mix(in oklab,currentColor 45%,transparent)}`,
  `.up-tag-kw{-webkit-text-fill-color:${ACCENT};font-weight:600}`,
  `.up-tag-note{margin-left:4px;font-family:${SANS};opacity:.7}`,
  `.up-tag[data-state="skipped"]{opacity:.55}`,
  // The tab hangs inside the frame's top-right corner (the canvas's
  // `data-inside` tab): above the frame it would cover the line before it,
  // and room for it would move the email's lines.
  `.up-logic{position:relative;border-radius:3px;outline:1px dashed color-mix(in oklab,${ACCENT} 60%,transparent);outline-offset:2px}`,
  `.up-logic>.up-logic-tab{position:absolute;right:8px;top:0;z-index:1;opacity:.85;display:inline-flex;align-items:center;gap:4px;max-width:min(100%,28rem);height:16px;padding:0 6px;border-radius:0 0 3px 3px;background:color-mix(in oklab,${ACCENT} 80%,transparent);color:${ACCENT_FG};font:500 10px/1 ${SANS};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;-webkit-text-fill-color:${ACCENT_FG};text-decoration:none;font-style:normal;letter-spacing:normal;text-transform:none;text-align:left}`,
  `.up-logic>.up-logic-tab::before{content:"";flex:none;width:12px;height:12px;background-color:currentColor;-webkit-mask:var(--up-icon) center/contain no-repeat;mask:var(--up-icon) center/contain no-repeat}`,
  `.up-logic[data-kind="condition"]>.up-logic-tab{--up-icon:${ICON_SPLIT}}`,
  `.up-logic[data-kind="loop"]>.up-logic-tab{--up-icon:${ICON_REPEAT}}`,
  `.up-logic-expr{font-family:${MONO};overflow:hidden;text-overflow:ellipsis}`,
  `.up-logic-words{overflow:hidden;text-overflow:ellipsis}`,
  `.up-logic-note{opacity:.8}`,
  `.up-logic:hover>.up-logic-tab{opacity:1}`,
  // Nothing shows under a skipped one: it keeps just the room for its tab.
  `.up-logic[data-state="skipped"]{min-height:18px}`,
  `.up-logic[data-state="skipped"]>.up-logic-tab{background:color-mix(in oklab,${ACCENT} 50%,transparent)}`,
  // On a phone's width there is no free corner: the tab lay over the line it
  // names ("See all 5 items"), so there it takes a row of its own.
  `@media (max-width:480px){.up-logic>.up-logic-tab{position:static;display:flex;width:fit-content;margin:0 8px 2px auto}}`,
].join("\n");

/** The preview look added to a preview's HTML, for an in-app frame (never a send). */
export function withPreviewAnnotationStyles(html: string): string {
  const style = `<style data-up-preview>\n${PREVIEW_ANNOTATION_CSS}\n</style>`;
  const head = /<\/head\s*>/i.exec(html);
  if (head) return html.slice(0, head.index) + style + html.slice(head.index);
  return style + html;
}
