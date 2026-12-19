import {
  BlockSchema,
  ButtonBlockSchema,
  ConditionBlockSchema,
  LoopBlockSchema,
  CodeBlockSchema,
  ColumnBlockSchema,
  DividerBlockSchema,
  HeadingBlockSchema,
  HtmlBlockSchema,
  ImageBlockSchema,
  LeafBlockSchema,
  LinkBlockSchema,
  MarkdownBlockSchema,
  RowBlockSchema,
  SectionBlockSchema,
  SpacerBlockSchema,
  TextBlockSchema,
  EmailDocumentSchema,
  type Block,
  type ColumnBlock,
  type ComponentFragment,
  type EmailDocument,
  type InlineRun,
  type LeafBlock,
  type SectionBlock,
  type SectionChild,
  type ConditionBlock,
  type LogicBlock,
} from "./schema";
import { newBlockId } from "./blocks";
import { isLogicBlock } from "./logic-blocks";
import { normalizeBorderAttrs } from "./border-attrs";
import { dedentText } from "./dedent";
import { applyDocumentAttrs, printDocumentOpenTag } from "./document-attrs";
import { decodeCharacterReferences, escapeTsxAttr, escapeTsxText } from "./entities";
import {
  isWordOrDash,
  matchAtRunStarts,
  scanInlineTokens,
  scanListItems,
  stripDelimited,
  stripDoctypes,
  stripElements,
  stripTags,
} from "./linear-scans";
import {
  COLUMN_OUTSIDE_ROW,
  ROW_CHILD_NOT_COLUMN,
  ROW_IN_SECTION,
  containerInColumn,
} from "./nesting-errors";

// Constrained TSX <-> JSON codec.
//
// The "code mode" editor speaks a RESTRICTED JSX dialect: only our components,
// attributes map to block props, and dynamic data uses {{variable}} (no JS
// expressions, loops, or conditionals). Because the grammar is constrained,
// parseTsx -> JSON is reliable and printTsx -> string is a clean pretty-print,
// so both editors round-trip against the same canonical document.
//
// Component <-> block-type mapping:
//   <Section>  section (container; may hold leaf blocks)
//   <Row>      row     (container; holds <Column> children)
//   <Column>   column  (container; holds leaf blocks; only valid inside <Row>)
//   <Heading>  heading
//   <Text>     text
//   <Button>   button
//   <Image>    image
//   <Divider>  divider
//   <Link>     link
//   <Spacer>   spacer
//   <Markdown> markdown
//   <Code>     code
//
// Plus one optional DOCUMENT element, <Email>, wrapping the whole body: its
// attributes are the page-level settings (theme, preview text, category) — see
// document-attrs.ts. It is lifted off before the blocks are parsed.

const TAG_TO_TYPE: Record<string, Block["type"] | "column"> = {
  Condition: "condition",
  Loop: "loop",
  Section: "section",
  Row: "row",
  Column: "column",
  Heading: "heading",
  Text: "text",
  Button: "button",
  Image: "image",
  Divider: "divider",
  Link: "link",
  Spacer: "spacer",
  Markdown: "markdown",
  Code: "code",
  List: "list",
};

const TYPE_TO_TAG: Record<Block["type"] | "column", string> = {
  condition: "Condition",
  loop: "Loop",
  section: "Section",
  row: "Row",
  column: "Column",
  heading: "Heading",
  text: "Text",
  button: "Button",
  image: "Image",
  divider: "Divider",
  link: "Link",
  spacer: "Spacer",
  markdown: "Markdown",
  code: "Code",
  list: "List",
  // `html` blocks don't have a component tag; their content IS raw markup and
  // is emitted verbatim (see printBlock).
  html: "",
};

// Known component tags (everything else is treated as raw HTML — Tier 2). We
// keep matching CASE-INSENSITIVELY against this set so `<text>` still maps to
// the Text block, but truly unknown tags (`<div>`, `<table>`, ...) fall back to
// an `html` block instead of throwing.
// <Branch> is known too, but only inside a <Condition> (consumeCondition).
// The logic tags (M1) match only as written: `<loop>` or `<condition>` in an
// older template was raw HTML and stays raw HTML.
const LOGIC_TAGS = new Set(["Condition", "Loop", "Branch"]);
const KNOWN_TAGS = new Set([...Object.keys(TAG_TO_TYPE), "Branch"]);
// Off while parseTsxDocument reads a body for template language v1 (its
// `logic: false`): the logic tags are then raw HTML, as before M1. The parse
// is synchronous, so the flag never outlives the call.
let logicTagsOn = true;
function resolveKnownTag(tag: string): string | null {
  if (!logicTagsOn && LOGIC_TAGS.has(tag)) return null;
  if (KNOWN_TAGS.has(tag)) return tag;
  const match = [...KNOWN_TAGS].find(
    (t) => !LOGIC_TAGS.has(t) && t.toLowerCase() === tag.toLowerCase(),
  );
  return match ?? null;
}

// Leaf tags whose inner text maps to a `text` prop.
const TEXT_BEARING = new Set(["Text", "Heading", "Button", "Link"]);

// Attribute names use kebab-case in TSX (e.g. margin-bottom) but camelCase in
// the JSON model (marginBottom). Convert between them.
function kebabToCamel(s: string): string {
  return s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}
function camelToKebab(s: string): string {
  return s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

// ---------------------------------------------------------------------------
// Inline runs <-> inline HTML (for code mode round-trip)
// ---------------------------------------------------------------------------
// Text/Heading blocks may carry inline formatting as `content` runs. In code
// mode we print those as inline HTML (<strong>/<em>/<u>/<a>/<span style>) inside
// the <Text>/<Heading> tag and parse them back into runs. {{variables}} stay
// literal (not interpolated) so they survive the round-trip.

function escapeInline(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// True when any run carries marks (so it must be printed as inline HTML).
function runsHaveMarks(runs: InlineRun[] | undefined): boolean {
  return Boolean(runs && runs.some((r) => r.marks));
}

function printInlineRuns(runs: InlineRun[]): string {
  return runs
    .map((run) => {
      // A soft line break ("\n", Shift+Enter in the editor) prints as <br />:
      // a newline in the markup is only formatting and would read back as a
      // space.
      let html = escapeInline(run.text).replace(/\n/g, "<br />");
      const m = run.marks ?? {};
      if (m.bold) html = `<strong>${html}</strong>`;
      if (m.italic) html = `<em>${html}</em>`;
      if (m.underline) html = `<u>${html}</u>`;
      if (m.strike) html = `<s>${html}</s>`;
      const styles: string[] = [];
      if (m.color) styles.push(`color: ${m.color}`);
      if (m.background) styles.push(`background-color: ${m.background}`);
      if (m.link != null && m.underline === false) styles.push("text-decoration: none");
      if (m.link != null) {
        const style = styles.length ? ` style="${styles.join("; ")}"` : "";
        html = `<a href="${escapeInline(m.link)}"${style}>${html}</a>`;
      } else if (styles.length) {
        html = `<span style="${styles.join("; ")}">${html}</span>`;
      }
      return html;
    })
    .join("");
}

// Parse a fragment of inline HTML back into runs. Tolerant: unknown tags are
// stripped (their text is kept). Recognizes strong/b, em/i, u, a[href], span,
// and reads color / background-color from inline style attributes.
function parseInlineRuns(html: string): InlineRun[] {
  type Active = NonNullable<InlineRun["marks"]>;
  const runs: InlineRun[] = [];
  const stack: Active[] = [];
  const merged = (): Active => Object.assign({}, ...stack);

  // The tokens of /<\/?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g, read by a scan
  // (linear-scans.ts): the regex rescanned to the end from every "<" with no
  // ">" after it.
  // A soft line break ("\n" in a run's text) folds into the neighbouring run
  // with the same marks, as the editor stores it (tiptap.ts readRuns).
  const sameMarks = (a: InlineRun["marks"], b: InlineRun["marks"]) =>
    JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
  const pushRun = (text: string, marks: Active) => {
    const prev = runs[runs.length - 1];
    const own = Object.keys(marks).length ? marks : undefined;
    if (prev && (text === "\n" || prev.text.endsWith("\n")) && sameMarks(prev.marks, own)) {
      prev.text += text;
      return;
    }
    runs.push(own ? { text, marks: own } : { text });
  };
  // Whitespace next to a <br> is the markup's formatting, not text.
  let afterBreak = false;
  for (const [whole, tagName, attrs, textChunk] of scanInlineTokens(html)) {
    if (textChunk != null) {
      let text = decodeInline(textChunk).replace(/\s+/g, " ");
      if (afterBreak) text = text.replace(/^ /, "");
      afterBreak = false;
      if (text) pushRun(text, merged());
      continue;
    }
    const isClose = whole.startsWith("</");
    const tag = tagName!.toLowerCase();
    if (tag === "br") {
      // <br>, <br/>, <br /> (and a stray </br>): a line break, never a mark.
      if (isClose) continue;
      const prev = runs[runs.length - 1];
      if (prev && prev.text.endsWith(" ")) {
        prev.text = prev.text.replace(/ +$/, "");
        if (!prev.text) runs.pop();
      }
      pushRun("\n", merged());
      afterBreak = true;
      continue;
    }
    if (isClose) {
      stack.pop();
      continue;
    }
    // Self-closing/void inline tags carry no formatting we model — skip.
    const mark: Active = {};
    if (tag === "strong" || tag === "b") mark.bold = true;
    else if (tag === "em" || tag === "i") mark.italic = true;
    else if (tag === "u") mark.underline = true;
    else if (tag === "s" || tag === "del" || tag === "strike") mark.strike = true;
    else if (tag === "a") {
      // Any quoting, as a browser reads it: only double quotes were read, so
      // `<a href='…'>` and unquoted hrefs lost their link when a template
      // moved from Code to Design (link-safety audit A4, 2026-12-15).
      mark.link = attrOf(` ${attrs ?? ""}`, "href") ?? "";
      readStyle(attrs ?? "", mark);
    } else if (tag === "span") {
      readStyle(attrs ?? "", mark);
    }
    // Push even an empty mark so the matching close tag pops correctly.
    stack.push(mark);
    if (whole.endsWith("/>")) stack.pop();
  }
  return runs;
}

function readStyle(attrs: string, mark: NonNullable<InlineRun["marks"]>) {
  const style = /style\s*=\s*"([^"]*)"/.exec(attrs);
  if (!style) return;
  for (const decl of style[1].split(";")) {
    const [k, v] = decl.split(":");
    if (!k || !v) continue;
    const key = k.trim().toLowerCase();
    const val = v.trim();
    if (key === "color") mark.color = val;
    else if (key === "background-color" || key === "background") mark.background = val;
    else if (key === "text-decoration" && val.toLowerCase() === "none" && mark.link != null)
      mark.underline = false;
  }
}

// Character references decode as in real JSX (`&rarr;` is an arrow), in one
// pass so `&amp;rarr;` stays the literal text (entities.ts).
function decodeInline(s: string): string {
  return decodeCharacterReferences(s);
}

// ---------------------------------------------------------------------------
// Nested `border` <-> scalar border-* attributes
// ---------------------------------------------------------------------------
// The model's `border` prop is a nested object ({width,style,color,radius}) on
// sections/rows/columns/images, but the TSX attribute grammar is scalar-only
// (name="…" | name={…} — no nested braces). So the codec flattens it into
// scalar attributes border-width / border-style / border-color /
// border-radius and reassembles the object on parse. This keeps bordered cards
// (our pre-built layouts lean on border={radius:12}) fully expressible in code
// mode and in AI-generated TSX.
//
// Radius nuance: <Button> and <Image> already carry a SCALAR `borderRadius`
// prop, so for those `border-radius` maps to the scalar; for the containers
// (section/row/column) it maps into `border.radius`. Shared with fromJsx via
// `./border-attrs`.

export class TsxParseError extends Error {}

// ---------------------------------------------------------------------------
// Lenient block parsing — drop unparseable STYLE props instead of nuking the
// whole update.
// ---------------------------------------------------------------------------
// The codec is fed by an AI (and by hand-authored TSX), so a single stray
// attribute the schema can't accept — an expression it degraded to a string
// (`fontSize={12 + 4}` → "12 + 4"), a unit we don't model (`width="50%"`,
// `fontSize="2rem"`), an out-of-range value (`width={9999}`, a negative pad) —
// should NOT fail the entire template write with an opaque Zod union error.
// Structure is load-bearing; a decorative style prop is not. So we parse
// leniently: if a block fails validation, we DROP just the offending
// attribute(s) (identified by the Zod issue paths) and retry, keeping the block
// with its valid props and letting the schema default fill the dropped one.
//
// Only *own* style attributes are ever dropped. Structural keys (type, id,
// children, columns) are never touched — if one of those is the problem the
// error is real and propagates (surfaced as an actionable TsxParseError by the
// container parsers). `text`/content and the container child arrays are
// likewise preserved.
const PROTECTED_KEYS = new Set([
  "type",
  "id",
  "children",
  "columns",
  "text",
  "content",
  "markdown",
  "code",
  "html",
]);

// Resolve the CONCRETE block schema for a raw block by its `type` discriminant.
// Parsing against the concrete schema (rather than the BlockSchema union) gives
// unambiguous Zod issue paths — a union reports a tangle of per-branch errors,
// so a valid prop on the real branch can look "bad" under a sibling branch.
// Falls back to the given union schema when the type is missing/unknown.
function concreteSchemaFor(
  raw: Record<string, unknown>,
  fallback: { safeParse: (v: unknown) => unknown },
): { safeParse: (v: unknown) => unknown } {
  const type = typeof raw.type === "string" ? raw.type : undefined;
  switch (type) {
    case "section":
      return SectionBlockSchema;
    case "row":
      return RowBlockSchema;
    case "column":
      return ColumnBlockSchema;
    case "text":
      return TextBlockSchema;
    case "heading":
      return HeadingBlockSchema;
    case "button":
      return ButtonBlockSchema;
    case "image":
      return ImageBlockSchema;
    case "divider":
      return DividerBlockSchema;
    case "link":
      return LinkBlockSchema;
    case "spacer":
      return SpacerBlockSchema;
    case "markdown":
      return MarkdownBlockSchema;
    case "code":
      return CodeBlockSchema;
    case "html":
      return HtmlBlockSchema;
    default:
      return fallback as { safeParse: (v: unknown) => unknown };
  }
}

function lenientParse<T>(
  schema: {
    safeParse: (v: unknown) => {
      success: boolean;
      data?: T;
      error?: { issues: { path: PropertyKey[] }[] };
    };
  },
  raw: Record<string, unknown>,
): T {
  // Prefer the concrete schema (unambiguous issue paths); fall back to the
  // caller's schema for unknown types.
  const target = concreteSchemaFor(raw, schema) as typeof schema;
  let candidate: Record<string, unknown> = raw;
  // Bounded retries — at most one drop per own key, plus a final attempt.
  for (let attempt = 0; attempt <= Object.keys(raw).length + 1; attempt++) {
    const result = target.safeParse(candidate);
    if (result.success) return result.data as T;
    // Collect the TOP-LEVEL prop names the failing issues point at. A nested
    // object prop (border/margin/padding) reports its bad leaf deeper in the
    // path; we drop the whole top-level prop, which is the safe granular unit
    // (defaults refill it). For UNION schemas (BlockSchema) Zod prefixes each
    // issue path with the branch index (a number), so we scan the path for the
    // first segment that names an actual own key of the candidate rather than
    // assuming it's at position 0.
    const ownKeys = new Set(Object.keys(candidate));
    const badKeys = new Set<string>();
    for (const issue of result.error?.issues ?? []) {
      const key = issue.path.find(
        (seg): seg is string => typeof seg === "string" && ownKeys.has(seg),
      );
      if (key && !PROTECTED_KEYS.has(key)) badKeys.add(key);
    }
    if (badKeys.size === 0) {
      // The failure is structural / on a protected key — not something we can
      // fix by dropping a style prop. Surface it to the caller.
      throw result.error ?? new TsxParseError("Invalid block.");
    }
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(candidate)) {
      if (!badKeys.has(k)) next[k] = v;
    }
    candidate = next;
  }
  // Exhausted retries — parse strictly one last time so the real error throws.
  return (target.safeParse(candidate).data ?? raw) as T;
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type Token =
  | {
      kind: "open";
      tag: string;
      attrs: Record<string, unknown>;
      selfClose: boolean;
      raw: string;
    }
  | { kind: "close"; tag: string; raw: string }
  | { kind: "text"; value: string; raw: string };

// Find the index just past the `{` at `openIdx` that BALANCES it — i.e. the
// matching `}` for nested braces (an inline object literal like
// `border={{ style: "solid" }}`), skipping over braces inside quoted strings
// so a literal "}" in a color/string value can't close the expression early.
// Returns -1 if unbalanced (caller falls back to treating the rest as text).
function findBalancedBraceEnd(input: string, openIdx: number): number {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  for (let i = openIdx; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === "\\") i++; // skip escaped char inside the string
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// One `key: value` pair of parseObjectLiteral (sticky: see matchAtRunStarts).
const PAIR_RE = /([\w-]+)\s*:\s*(?:"([^"]*)"|'([^']*)'|(-?\d+(?:\.\d+)?)|(\w+))\s*,?/y;

// A JSX attribute value can be a plain scalar (`{600}`, `{true}`) OR a small
// inline object literal (`border={{ style: "solid", width: 1, radius: 12 }}`)
// — the natural way to author a nested prop like `border`/`margin`/`padding`.
// This isn't a full JS expression evaluator: it only understands flat
// `key: value` pairs with string/number/boolean values, which is all our
// component props ever nest. Anything else degrades to the raw string (same
// as before) so lossless Tier-2 fallback still applies.
function parseObjectLiteral(expr: string): Record<string, unknown> | null {
  if (!expr.startsWith("{") || !expr.endsWith("}")) return null;
  const body = expr.slice(1, -1);
  const out: Record<string, unknown> = {};
  let matched = false;
  // Tried only at the start of each `[\w-]` run (matchAtRunStarts): the key
  // must end where its run ends, so a start inside a run reads the same
  // tail. The global regex rescanned the run from every position in it.
  for (const m of matchAtRunStarts(body, PAIR_RE, isWordOrDash)) {
    matched = true;
    const key = kebabToCamel(m[1]);
    // String values decode references, like string attributes.
    if (m[2] !== undefined) out[key] = decodeInline(m[2]);
    else if (m[3] !== undefined) out[key] = decodeInline(m[3]);
    else if (m[4] !== undefined) out[key] = Number(m[4]);
    else if (m[5] === "true") out[key] = true;
    else if (m[5] === "false") out[key] = false;
    else out[key] = m[5];
  }
  return matched ? out : null;
}

function parseAttrs(raw: string): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  // Matches, as in JSX: name="..."  |  name='...'  |  name={  |  a bare name,
  // which is `true` (`<List ordered>`). The `{...}` payload is captured
  // separately below via findBalancedBraceEnd so a nested object literal's
  // inner braces don't truncate the match. A `{` with no name before it (a
  // spread) is skipped whole, so the words inside never read as bare names.
  const re = /\{|([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    if (m[1] === undefined) {
      const end = findBalancedBraceEnd(raw, m.index);
      if (end === -1) break;
      re.lastIndex = end + 1;
      continue;
    }
    // Tailwind classes: accept both the HTML `class` and the JSX `className`
    // attribute (and a short `tw` alias) and normalize to the
    // canonical `className` block prop. Don't kebab-case the name.
    const rawName = m[1];
    const key =
      rawName === "class" || rawName === "className" || rawName === "tw"
        ? "className"
        : kebabToCamel(rawName);
    const quoted = m[2] ?? m[3];
    if (quoted !== undefined) {
      attrs[key] = decodeInline(quoted); // string literal: references decode, as in JSX
      continue;
    }
    if (m[4] === undefined) {
      attrs[key] = true;
      continue;
    }
    // `{` case: m.index + full match length - 1 is the position of the `{`.
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = findBalancedBraceEnd(raw, openIdx);
    if (closeIdx === -1) {
      // Unbalanced — bail out on this attribute rather than scanning forever;
      // leave it unset (Tier 2 lossless fallback still keeps the block).
      break;
    }
    const expr = raw.slice(openIdx + 1, closeIdx).trim();
    re.lastIndex = closeIdx + 1;
    if (expr === "true") attrs[key] = true;
    else if (expr === "false") attrs[key] = false;
    else if (/^-?\d+(\.\d+)?$/.test(expr)) attrs[key] = Number(expr);
    else {
      const obj = parseObjectLiteral(expr);
      attrs[key] = obj ?? expr.replace(/^["']|["']$/g, ""); // tolerate {'x'}
    }
  }
  return attrs;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      pushText(tokens, input.slice(i));
      break;
    }
    if (lt > i) pushText(tokens, input.slice(i, lt));

    // HTML comments (<!-- ... -->) are kept verbatim as raw text so they can be
    // preserved inside html blocks rather than mistaken for tags.
    if (input.startsWith("<!--", lt)) {
      const end = input.indexOf("-->", lt + 4);
      const close = end === -1 ? input.length : end + 3;
      pushText(tokens, input.slice(lt, close));
      i = close;
      continue;
    }

    const gt = tagEnd(input, lt);
    if (gt === -1) {
      // No closing '>': treat the rest as raw text (don't throw — Tier 2).
      pushText(tokens, input.slice(lt));
      break;
    }
    const rawTag = input.slice(lt, gt + 1);
    const inner = input.slice(lt + 1, gt).trim();

    if (inner.startsWith("/")) {
      tokens.push({ kind: "close", tag: inner.slice(1).trim(), raw: rawTag });
    } else {
      const selfClose = inner.endsWith("/");
      const body = selfClose ? inner.slice(0, -1).trim() : inner;
      const sp = body.search(/\s/);
      const tag = sp === -1 ? body : body.slice(0, sp);
      const attrsRaw = sp === -1 ? "" : body.slice(sp);
      tokens.push({
        kind: "open",
        tag,
        attrs: parseAttrs(attrsRaw),
        selfClose,
        raw: rawTag,
      });
    }
    i = gt + 1;
  }
  return tokens;
}

// The `>` that closes the tag opening at `lt`. In a real tag (`<Name`, `</`)
// a `>` inside a quoted attribute value is part of the value, as in JSX, so
// `<Condition if="order.total > 100">` reads whole. A quote that never closes
// falls back to the first `>` (the old reading), so stray text can't swallow
// the rest of the input.
function tagEnd(input: string, lt: number): number {
  const first = input.indexOf(">", lt);
  if (!/[A-Za-z/]/.test(input[lt + 1] ?? "")) return first;
  let quote: string | null = null;
  for (let i = lt + 1; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return i;
    else if (ch === "<") break;
  }
  return first;
}

function pushText(tokens: Token[], raw: string) {
  // Keep meaningful text. We now ALSO keep whitespace-only chunks (as a single
  // collapsed space) so inline HTML inside <Text>/<Heading> preserves the space
  // between adjacent inline tags (e.g. `</span> <a>`). Container parsers skip
  // whitespace-only text tokens explicitly (see isBlankText).
  if (!raw) return;
  if (!raw.trim()) {
    tokens.push({ kind: "text", value: " ", raw: " " });
    return;
  }
  const value = raw.replace(/\s+/g, " ").trim();
  tokens.push({ kind: "text", value, raw });
}

// True for a text token that is only whitespace (used by container parsers to
// ignore inter-tag gaps without turning them into html blocks).
function isBlankText(t: Token): boolean {
  return t.kind === "text" && !t.value.trim();
}

// ---------------------------------------------------------------------------
// Parser: tokens -> blocks
// ---------------------------------------------------------------------------

function attrsToBlock(tag: string, attrs: Record<string, unknown>, text: string | null): Block {
  const resolved = resolveKnownTag(tag);
  const type = resolved ? TAG_TO_TYPE[resolved] : undefined;
  if (!type) {
    // Unknown tag — should not reach here (callers pre-screen with
    // resolveKnownTag), but stay lossless: wrap as an html block.
    return {
      type: "html",
      id: typeof attrs.id === "string" ? attrs.id : newBlockId(),
      html: text ?? "",
      marginBottom: 0,
    } as unknown as Block;
  }
  const base: Record<string, unknown> = {
    type,
    id: typeof attrs.id === "string" ? attrs.id : newBlockId(),
    ...normalizeBorderAttrs(type, attrs),
  };
  // Text-bearing blocks take their inner text as the relevant content prop.
  if (text != null) {
    if (type === "text" || type === "heading") {
      // Inner content may include inline HTML (<strong>/<a>/<span ...>). If so,
      // parse it into runs and derive the plain `text` from them; otherwise keep
      // it as plain text.
      if (/<[a-zA-Z]/.test(text)) {
        const runs = parseInlineRuns(text);
        base.text = runs.map((r) => r.text).join("");
        if (runs.some((r) => r.marks)) base.content = runs;
      } else {
        base.text = decodeInline(text).replace(/\s+/g, " ").trim();
      }
    } else if (type === "button" || type === "link") {
      base.text = decodeInline(text);
    } else if (type === "markdown") {
      base.markdown = text;
    } else if (type === "code") {
      base.code = text;
    } else if (type === "list" && attrs.items == null) {
      base.items = parseListItems(text);
    }
  }
  return base as unknown as Block;
}

// <List> inner content is one <li>…</li> per item (the printer's shape; also
// what people naturally type in Code mode). Each item is parsed like a Text
// block's inner content: inline HTML becomes runs, plain text stays plain.
// Anything outside <li> tags is ignored.
function parseListItems(inner: string): Array<{ text: string; content?: InlineRun[] }> {
  const items: Array<{ text: string; content?: InlineRun[] }> = [];
  // Each body of /<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi (a linear scan).
  for (const body of scanListItems(inner)) {
    if (/<[a-zA-Z]/.test(body)) {
      const runs = parseInlineRuns(body.trim());
      const text = runs.map((r) => r.text).join("");
      items.push(runs.some((r) => r.marks || r.variable) ? { text, content: runs } : { text });
    } else {
      items.push({ text: decodeInline(body).replace(/\s+/g, " ").trim() });
    }
  }
  return items;
}

// Lift the optional <Email> document element off the token stream: its
// attributes (decoded) plus the tokens with its open/close tags removed.
//
// Recognized ONLY when it is the first thing in the source (the outermost
// element), closed by the last </Email> (or self-closing: theme only). Any
// other <Email> — inside a <Code> sample, a stray tag mid-document — parses
// exactly as it always did (Tier 2 raw HTML), so no existing input changes
// meaning.
function liftDocumentElement(tokens: Token[]): {
  tokens: Token[];
  attrs: Record<string, unknown> | null;
} {
  const open = tokens.findIndex((t) => !isBlankText(t));
  const openTok = tokens[open];
  if (!openTok || openTok.kind !== "open" || openTok.tag.toLowerCase() !== "email") {
    return { tokens, attrs: null };
  }
  let close = -1;
  if (!openTok.selfClose) {
    for (let i = tokens.length - 1; i > open; i--) {
      const t = tokens[i];
      if (t.kind === "close" && t.tag.toLowerCase() === "email") {
        close = i;
        break;
      }
    }
    if (close === -1)
      throw new TsxParseError("Unclosed <Email>. Close it with </Email> after the last block.");
  }
  const attrs: Record<string, unknown> = {};
  // parseAttrs already decoded the string values.
  for (const [k, v] of Object.entries(openTok.attrs)) attrs[k] = v;
  return { tokens: tokens.filter((_, i) => i !== open && i !== close), attrs };
}

export function parseTsx(code: string, base?: EmailDocument): EmailDocument {
  return parseTsxDocument(code, base).doc;
}

/**
 * parseTsx plus what the <Email> document element couldn't use (an unknown
 * attribute, an invalid theme value), in plain words — for callers that report
 * back (the API, MCP, Ask Unit). Block-level props are lenient as in parseTsx.
 */
export function parseTsxDocument(
  code: string,
  base?: EmailDocument,
  // `logic: false`: a body for template language v1, where <Loop>,
  // <Condition> and <Branch> are kept as raw HTML, as they were before M1.
  options: { logic?: boolean } = {},
): { doc: EmailDocument; warnings: string[] } {
  if (options.logic !== false) return parseTsxBody(code, base);
  logicTagsOn = false;
  try {
    return parseTsxBody(code, base);
  } finally {
    logicTagsOn = true;
  }
}

function parseTsxBody(
  code: string,
  base?: EmailDocument,
): { doc: EmailDocument; warnings: string[] } {
  const lifted = liftDocumentElement(tokenize(code));
  const tokens = lifted.tokens;
  const blocks: Block[] = [];

  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    // Tier 2: anything we don't recognize as a known component is preserved
    // verbatim as an `html` block rather than throwing. Stray text and unknown
    // tags both fall through to the raw collector.
    if (tok.kind === "text") {
      if (isBlankText(tok)) {
        idx++;
        continue;
      }
      pushHtmlBlock(blocks, tok.raw);
      idx++;
      continue;
    }
    if (tok.kind === "close") {
      // A dangling close tag — keep it verbatim.
      pushHtmlBlock(blocks, tok.raw);
      idx++;
      continue;
    }
    if (!resolveKnownTag(tok.tag)) {
      const raw = consumeRawElement(tokens, idx);
      pushHtmlBlock(blocks, raw.html);
      idx = raw.next;
      continue;
    }
    const result = consumeElement(tokens, idx);
    // Top-level leaf blocks come straight from attrsToBlock and are only
    // validated at the final EmailDocumentSchema.parse below — which is
    // all-or-nothing. Sanitize each here (dropping only unparseable style props)
    // so one bad attribute on a top-level Text can't fail the whole document.
    // Containers (section/row) were already lenient-parsed by consumeNode.
    blocks.push(
      result.block.type === "section" || result.block.type === "row" || isLogicBlock(result.block)
        ? result.block
        : lenientParse<Block>(BlockSchema, result.block as unknown as Record<string, unknown>),
    );
    idx = result.next;
  }

  // The TSX surface only encodes the block TREE — theme, category, previewText,
  // `from`, and declared variables live OUTSIDE the code (edited via the
  // inspector / category toggle) and are NOT printed by printTsx. So when a
  // `base` document is supplied (the round-trip case: Code editor re-parsing
  // after each keystroke), preserve all of that non-block metadata and only
  // swap in the freshly parsed blocks. Without this, every parse would reset
  // the theme (bodyColor → white), the category (→ transactional), etc. back to
  // schema defaults — silently wiping the user's body background / category on
  // reopen and on the next autosave. When no base is given (e.g. importing bare
  // snippet code) we fall back to a schema-default document.
  //
  // The <Email> element, when present, then sets the page-level settings on
  // top of that base (document-attrs.ts).
  const doc = base
    ? EmailDocumentSchema.parse({ ...base, blocks })
    : EmailDocumentSchema.parse({ blocks });
  return lifted.attrs ? applyDocumentAttrs(doc, lifted.attrs) : { doc, warnings: [] };
}

// Append raw markup as an `html` block, COALESCING with a preceding html block
// so a run of unknown markup stays one block instead of fragmenting.
function pushHtmlBlock(blocks: Block[], raw: string) {
  const html = raw.trim();
  if (!html) return;
  const last = blocks[blocks.length - 1];
  if (last && last.type === "html") {
    last.html = `${last.html}\n${html}`;
    return;
  }
  blocks.push({ type: "html", id: newBlockId(), html, marginBottom: 0 });
}

// Same coalescing logic for Section children and Column leaves.
function pushHtmlChild(children: SectionChild[], raw: string) {
  const html = raw.trim();
  if (!html) return;
  const last = children[children.length - 1];
  if (last && last.type === "html") {
    last.html = `${last.html}\n${html}`;
    return;
  }
  children.push(
    LeafBlockSchema.parse({
      type: "html",
      id: newBlockId(),
      html,
      marginBottom: 0,
    }),
  );
}
function pushHtmlLeaf(children: (LeafBlock | LogicBlock)[], raw: string) {
  const html = raw.trim();
  if (!html) return;
  const last = children[children.length - 1];
  if (last && last.type === "html") {
    last.html = `${last.html}\n${html}`;
    return;
  }
  children.push(
    LeafBlockSchema.parse({
      type: "html",
      id: newBlockId(),
      html,
      marginBottom: 0,
    }),
  );
}

// Consume an unknown element (or self-closing tag) starting at `start`,
// returning its full raw source. Balances nesting of the SAME unknown tag so we
// don't stop at an inner close. If unbalanced, consumes to end of input.
function consumeRawElement(tokens: Token[], start: number): { html: string; next: number } {
  const open = tokens[start];
  if (open.kind !== "open") return { html: open.raw, next: start + 1 };
  if (open.selfClose) return { html: open.raw, next: start + 1 };

  const tag = open.tag.toLowerCase();
  let depth = 1;
  let html = open.raw;
  let i = start + 1;
  while (i < tokens.length && depth > 0) {
    const t = tokens[i];
    html += t.kind === "text" ? t.raw : t.raw;
    if (t.kind === "open" && !t.selfClose && t.tag.toLowerCase() === tag) {
      depth++;
    } else if (t.kind === "close" && t.tag.toLowerCase() === tag) {
      depth--;
    }
    i++;
  }
  return { html, next: i };
}

function consumeElement(tokens: Token[], start: number): { block: Block; next: number } {
  const r = consumeNode(tokens, start, "top");
  if (r.block.type === "column") {
    throw new TsxParseError(COLUMN_OUTSIDE_ROW);
  }
  return r as { block: Block; next: number };
}

// Like consumeElement but also permits returning a Column node (used internally
// when parsing the children of a <Row>).
function consumeNode(
  tokens: Token[],
  start: number,
  // Where the element sits: a <Condition> or <Loop> holds what its parent may.
  where: NestingContext = "top",
): { block: Block | ColumnBlock; next: number } {
  const open = tokens[start];
  if (open.kind !== "open") {
    throw new TsxParseError("Expected an opening tag.");
  }

  if (open.tag === "Loop") return consumeLoop(tokens, start, where);
  if (open.tag === "Condition") return consumeCondition(tokens, start, where);
  if (open.tag === "Branch") {
    throw new TsxParseError(
      '<Branch> is only valid inside a <Condition>: <Condition><Branch if="…">…</Branch><Branch>…</Branch></Condition>.',
    );
  }

  if (open.selfClose) {
    return {
      block: attrsToBlock(open.tag, open.attrs, null) as Block | ColumnBlock,
      next: start + 1,
    };
  }

  // <Section> — container of leaf blocks and (since v3) nested <Section>s.
  if (open.tag === "Section") {
    const children: SectionChild[] = [];
    let i = start + 1;
    while (i < tokens.length) {
      const t = tokens[i];
      if (t.kind === "close" && t.tag === "Section") {
        const block = lenientParse<SectionBlock>(SectionBlockSchema, {
          type: "section",
          id: typeof open.attrs.id === "string" ? open.attrs.id : newBlockId(),
          ...normalizeBorderAttrs("section", open.attrs),
          children,
        });
        return { block, next: i + 1 };
      }
      // Tier 2: stray text or unknown tags inside a Section are preserved as an
      // html leaf rather than throwing. Whitespace-only gaps are ignored.
      if (t.kind === "text") {
        if (!isBlankText(t)) pushHtmlChild(children, t.raw);
        i++;
        continue;
      }
      if (t.kind === "close" || !resolveKnownTag(t.tag)) {
        const raw = consumeRawElement(tokens, i);
        pushHtmlChild(children, raw.html);
        i = raw.next;
        continue;
      }
      const child = consumeNode(tokens, i, "section");
      if (child.block.type === "column") throw new TsxParseError(COLUMN_OUTSIDE_ROW);
      if (child.block.type === "row") throw new TsxParseError(ROW_IN_SECTION);
      // A Section child is a nested Section, a logic block or a leaf block.
      if (child.block.type === "section" || isLogicBlock(child.block)) {
        children.push(child.block);
      } else {
        children.push(
          lenientParse<LeafBlock>(
            LeafBlockSchema,
            child.block as unknown as Record<string, unknown>,
          ),
        );
      }
      i = child.next;
    }
    throw new TsxParseError("Unclosed <Section>.");
  }

  // <Row> — container of <Column> only.
  if (open.tag === "Row") {
    const columns: ColumnBlock[] = [];
    let i = start + 1;
    while (i < tokens.length) {
      const t = tokens[i];
      if (t.kind === "close" && t.tag === "Row") {
        const block = lenientParse<Block>(BlockSchema, {
          type: "row",
          id: typeof open.attrs.id === "string" ? open.attrs.id : newBlockId(),
          ...normalizeBorderAttrs("row", open.attrs),
          columns,
        });
        return { block, next: i + 1 };
      }
      // Ignore whitespace-only gaps between <Column> tags.
      if (isBlankText(t)) {
        i++;
        continue;
      }
      if (t.kind !== "open" || t.tag !== "Column") {
        throw new TsxParseError(ROW_CHILD_NOT_COLUMN);
      }
      const child = consumeNode(tokens, i);
      columns.push(
        lenientParse<ColumnBlock>(
          ColumnBlockSchema,
          child.block as unknown as Record<string, unknown>,
        ),
      );
      i = child.next;
    }
    throw new TsxParseError("Unclosed <Row>.");
  }

  // <Column> — container of leaf blocks (only reached via <Row>).
  if (open.tag === "Column") {
    const children: (LeafBlock | LogicBlock)[] = [];
    let i = start + 1;
    while (i < tokens.length) {
      const t = tokens[i];
      if (t.kind === "close" && t.tag === "Column") {
        const block = lenientParse<ColumnBlock>(ColumnBlockSchema, {
          type: "column",
          id: typeof open.attrs.id === "string" ? open.attrs.id : newBlockId(),
          ...normalizeBorderAttrs("column", open.attrs),
          children,
        });
        return { block, next: i + 1 };
      }
      // Tier 2: stray text / unknown tags inside a Column become html leaves.
      // Whitespace-only gaps are ignored.
      if (t.kind === "text") {
        if (!isBlankText(t)) pushHtmlLeaf(children, t.raw);
        i++;
        continue;
      }
      if (t.kind === "close" || !resolveKnownTag(t.tag)) {
        const raw = consumeRawElement(tokens, i);
        pushHtmlLeaf(children, raw.html);
        i = raw.next;
        continue;
      }
      const child = consumeNode(tokens, i, "column");
      if (isLogicBlock(child.block)) {
        children.push(child.block);
        i = child.next;
        continue;
      }
      // Columns hold LEAF blocks only — a nested Section/Row/Column is a
      // structural mistake. Give the same actionable message as the Section
      // guard instead of an opaque Zod union error.
      if (
        child.block.type === "section" ||
        child.block.type === "row" ||
        child.block.type === "column"
      ) {
        throw new TsxParseError(
          containerInColumn(TYPE_TO_TAG[child.block.type] as "Section" | "Row" | "Column"),
        );
      }
      children.push(
        lenientParse<LeafBlock>(LeafBlockSchema, child.block as unknown as Record<string, unknown>),
      );
      i = child.next;
    }
    throw new TsxParseError("Unclosed <Column>.");
  }

  // Leaf with text content: gather text until the matching close tag. Unknown
  // child tags are absorbed into the text verbatim (Tier 2-tolerant). We use the
  // RAW source for text chunks here (not the whitespace-collapsed value) so
  // inline HTML inside <Text>/<Heading> keeps the spacing between words and
  // tags; attrsToBlock collapses/parses as appropriate per block type.
  let text = "";
  let i = start + 1;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.kind === "close" && t.tag === open.tag) {
      // Markdown/Code content is whitespace-SIGNIFICANT (blank lines separate
      // markdown paragraphs; code renders pre-wrap), so `trim()` alone is wrong:
      // it strips the ends but keeps the per-line indentation the printer added,
      // and each print→parse cycle would then ACCUMULATE indentation inside the
      // stored content (and blank lines would grow trailing spaces). Dedent
      // instead — strip outer blank lines plus the common leading indent — which
      // makes the print→parse round-trip an exact identity.
      const resolved = resolveKnownTag(open.tag);
      const type = resolved ? TAG_TO_TYPE[resolved] : undefined;
      const content = type === "markdown" || type === "code" ? dedentText(text) : text.trim();
      const block = attrsToBlock(open.tag, open.attrs, content || null);
      return { block, next: i + 1 };
    }
    text += t.raw;
    i++;
  }
  throw new TsxParseError(`Unclosed <${open.tag}>.`);
}

// ---------------------------------------------------------------------------
// Logic blocks: <Condition> and <Loop> (template language v2). They hold what
// their parent may hold, so their children are read in the parent's context.
//
//   <Loop each="order.items" as="item" max={20}>…</Loop>
//   <Condition if="order.discount_code != blank">…</Condition>
//   <Condition>
//     <Branch if="order.total > 100">…</Branch>
//     <Branch if="order.total > 50">…</Branch>
//     <Branch>…</Branch>                        ← no if: otherwise
//   </Condition>
// ---------------------------------------------------------------------------
type NestingContext = "top" | "section" | "column";

function checkNesting(where: NestingContext, block: Block | ColumnBlock): void {
  if (block.type === "column") throw new TsxParseError(COLUMN_OUTSIDE_ROW);
  if (where === "section" && block.type === "row") throw new TsxParseError(ROW_IN_SECTION);
  if (where === "column" && (block.type === "section" || block.type === "row")) {
    throw new TsxParseError(containerInColumn(TYPE_TO_TAG[block.type] as "Section" | "Row"));
  }
}

// The children of a logic element up to </closeTag>, read in `where`.
function consumeLogicChildren(
  tokens: Token[],
  start: number,
  closeTag: string,
  where: NestingContext,
): { children: Block[]; next: number } {
  const children: Block[] = [];
  const pushHtml = (raw: string) => {
    const html = raw.trim();
    if (!html) return;
    const last = children[children.length - 1];
    if (last && last.type === "html") last.html = `${last.html}\n${html}`;
    else children.push(HtmlBlockSchema.parse({ type: "html", id: newBlockId(), html }));
  };
  let i = start;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.kind === "close" && t.tag === closeTag) return { children, next: i + 1 };
    if (t.kind === "text") {
      if (!isBlankText(t)) pushHtml(t.raw);
      i++;
      continue;
    }
    if (t.kind === "close" || !resolveKnownTag(t.tag)) {
      const raw = consumeRawElement(tokens, i);
      pushHtml(raw.html);
      i = raw.next;
      continue;
    }
    const child = consumeNode(tokens, i, where);
    checkNesting(where, child.block);
    children.push(
      child.block.type === "section" || child.block.type === "row" || isLogicBlock(child.block)
        ? (child.block as Block)
        : lenientParse<Block>(BlockSchema, child.block as unknown as Record<string, unknown>),
    );
    i = child.next;
  }
  throw new TsxParseError(`Unclosed <${closeTag}>.`);
}

function logicId(attrs: Record<string, unknown>): string {
  return typeof attrs.id === "string" && attrs.id ? attrs.id : newBlockId();
}

function consumeLoop(
  tokens: Token[],
  start: number,
  where: NestingContext,
): { block: Block; next: number } {
  const open = tokens[start] as Extract<Token, { kind: "open" }>;
  const read = open.selfClose
    ? { children: [] as Block[], next: start + 1 }
    : consumeLogicChildren(tokens, start + 1, open.tag, where);
  const each = typeof open.attrs.each === "string" ? open.attrs.each : "";
  if (!each.trim()) {
    throw new TsxParseError(
      '<Loop> needs each="…": the list to repeat for, like <Loop each="order.items" as="item">.',
    );
  }
  const parsed = LoopBlockSchema.safeParse({
    type: "loop",
    id: logicId(open.attrs),
    each,
    ...(typeof open.attrs.as === "string" ? { as: open.attrs.as } : {}),
    ...(typeof open.attrs.max === "number" ? { max: open.attrs.max } : {}),
    children: read.children,
  });
  if (!parsed.success) {
    throw new TsxParseError(`<Loop>: ${parsed.error.issues.map((i) => i.message).join(" ")}`);
  }
  return { block: parsed.data, next: read.next };
}

function consumeCondition(
  tokens: Token[],
  start: number,
  where: NestingContext,
): { block: Block; next: number } {
  const open = tokens[start] as Extract<Token, { kind: "open" }>;
  const cond = typeof open.attrs.if === "string" ? open.attrs.if : undefined;
  const branches: { if?: string; children: Block[] }[] = [];
  let next = start + 1;
  if (!open.selfClose) {
    // The <Branch> form: only branches (and blank text) inside.
    const firstChild = tokens.slice(start + 1).find((t) => !(t.kind === "text" && isBlankText(t)));
    if (cond === undefined && firstChild?.kind === "open" && firstChild.tag === "Branch") {
      let i = start + 1;
      for (;;) {
        const t = tokens[i];
        if (!t) throw new TsxParseError("Unclosed <Condition>.");
        if (t.kind === "close" && t.tag === open.tag) {
          next = i + 1;
          break;
        }
        if (t.kind === "text" && isBlankText(t)) {
          i++;
          continue;
        }
        if (t.kind !== "open" || t.tag !== "Branch") {
          throw new TsxParseError(
            "A <Condition> written with <Branch>es holds only <Branch> elements: put the blocks inside a <Branch>.",
          );
        }
        const read = t.selfClose
          ? { children: [] as Block[], next: i + 1 }
          : consumeLogicChildren(tokens, i + 1, "Branch", where);
        branches.push({
          ...(typeof t.attrs.if === "string" ? { if: t.attrs.if } : {}),
          children: read.children,
        });
        i = read.next;
      }
    } else {
      const read = consumeLogicChildren(tokens, start + 1, open.tag, where);
      branches.push({ ...(cond !== undefined ? { if: cond } : {}), children: read.children });
      next = read.next;
    }
  } else {
    branches.push({ ...(cond !== undefined ? { if: cond } : {}), children: [] });
  }
  const parsed = ConditionBlockSchema.safeParse({
    type: "condition",
    id: logicId(open.attrs),
    branches,
  });
  if (!parsed.success) {
    throw new TsxParseError(`<Condition>: ${parsed.error.issues.map((i) => i.message).join(" ")}`);
  }
  return { block: parsed.data, next };
}

// A logic attribute (a condition, a list) prints as written so a person or an
// AI can read it: `if="order.total > 100"`, or in single quotes when it holds
// a double quote (`if='status == "shipped"'`). The tokenizer reads a `>`
// inside quotes as part of the value. Only a value with `&` or both quote
// kinds is escaped.
function printLogicAttr(name: string, value: string): string {
  if (!value.includes("&")) {
    if (!value.includes('"')) return `${name}="${value}"`;
    if (!value.includes("'")) return `${name}='${value}'`;
  }
  return `${name}="${escapeTsxAttr(value)}"`;
}

function printLogicBlock(block: LogicBlock, indent: string): string {
  const id = ` id="${escapeTsxAttr(block.id)}"`;
  const inner = (children: Block[], at: string) =>
    children.map((c) => printBlock(c, at)).join("\n");
  const body = (children: Block[], at: string) => {
    const text = inner(children, at + "  ");
    return text ? `\n${text}\n${at}` : "";
  };
  if (block.type === "loop") {
    const attrs = [
      printLogicAttr("each", block.each),
      block.as && block.as !== "item" ? `as="${block.as}"` : "",
      block.max !== undefined ? `max={${block.max}}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    return `${indent}<Loop ${attrs}${id}>${body(block.children, indent)}</Loop>`;
  }
  const condition = block as ConditionBlock;
  if (condition.branches.length === 1) {
    const only = condition.branches[0]!;
    const attr = only.if !== undefined ? ` ${printLogicAttr("if", only.if)}` : "";
    return `${indent}<Condition${attr}${id}>${body(only.children, indent)}</Condition>`;
  }
  const branches = condition.branches
    .map((b) => {
      const attr = b.if !== undefined ? ` ${printLogicAttr("if", b.if)}` : "";
      return `${indent}  <Branch${attr}>${body(b.children, indent + "  ")}</Branch>`;
    })
    .join("\n");
  return `${indent}<Condition${id}>\n${branches}\n${indent}</Condition>`;
}

// ---------------------------------------------------------------------------
// Printer: blocks -> pretty TSX
// ---------------------------------------------------------------------------

// Props that should NOT be emitted as attributes (handled specially or noise).
const SKIP_ATTRS = new Set([
  "type",
  "id",
  "text",
  "content",
  "items",
  "children",
  "columns",
  "markdown",
  "code",
  "html",
  // `border` is a nested object ({width,style,color,radius}); it's flattened
  // into scalar border-width/style/color/radius attributes by printAttrs (and
  // reassembled by normalizeBorderAttrs on parse) so bordered cards round-trip
  // through code mode.
  "border",
]);

// Object-valued props with a TSX form (`border` has its own scalar form).
// `backgroundImage` prints as `background-image={{ src: "…", size: "cover", … }}`.
const OBJECT_ATTRS = new Set(["margin", "padding", "componentRef", "backgroundImage"]);

// `{ top: 8, left: 24 }` for a flat object of strings / numbers / booleans,
// in the grammar parseObjectLiteral reads; null when it has nothing to print
// or a nested value. Strings are escaped like attribute values: the
// tokenizer ends a tag at the first `>`, even one inside quotes (verifier on
// #1090: a component named "Tier > 1" spilled into the body). A backslash
// becomes `&#92;` too: findBalancedBraceEnd reads `\"` as an escaped quote,
// so a name ending in one swallowed the rest of the tag.
function printObjectLiteral(obj: Record<string, unknown>): string | null {
  const pairs: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "number" || typeof v === "boolean") pairs.push(`${k}: ${String(v)}`);
    else if (typeof v === "string")
      pairs.push(`${k}: "${escapeTsxAttr(v).replace(/\\/g, "&#92;")}"`);
    else return null;
  }
  return pairs.length ? `{ ${pairs.join(", ")} }` : null;
}

function printAttrs(block: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(block)) {
    if (SKIP_ATTRS.has(key)) continue;
    if (value === undefined || value === null) continue;
    if (value === "") continue;
    // Flat objects (the per-side margin / padding boxes, componentRef) print
    // as an object literal, `padding={{ top: 8, left: 24 }}`, which
    // parseObjectLiteral reads back. They used to be skipped, so a design
    // read as TSX and written back lost its inspector spacing and component
    // links (verifier on #1090). Anything else nested is skipped rather than
    // stringified into `{[object Object]}`.
    if (typeof value === "object") {
      const literal = OBJECT_ATTRS.has(key)
        ? printObjectLiteral(value as Record<string, unknown>)
        : null;
      if (literal) parts.push(`${camelToKebab(key)}={${literal}}`);
      continue;
    }
    // `className` (Tailwind utilities) prints verbatim as `className="..."`
    // rather than kebab-cased, matching JSX conventions.
    const attr = key === "className" ? "className" : camelToKebab(key);
    if (typeof value === "string") {
      // customCss may be authored multi-line; collapse to a single line and
      // strip any quote chars so it survives a double-quoted attribute.
      const safe =
        key === "customCss"
          ? value.replace(/\s+/g, " ").replace(/["<>]/g, "").trim()
          : escapeTsxAttr(value);
      parts.push(`${attr}="${safe}"`);
    } else parts.push(`${attr}={${String(value)}}`);
  }
  // Flatten the nested border object into scalar border-* attributes (see
  // normalizeBorderAttrs). For blocks with a SCALAR borderRadius prop (button/
  // image) that radius already printed above, so only the nested one is added.
  const border = block.border as
    | { width?: number; style?: string; color?: string; radius?: number }
    | undefined;
  if (border && typeof border === "object") {
    if (typeof border.width === "number") parts.push(`border-width={${border.width}}`);
    if (typeof border.style === "string") parts.push(`border-style="${border.style}"`);
    if (typeof border.color === "string") parts.push(`border-color="${border.color}"`);
    // Don't double-print radius when the block also carries the scalar
    // borderRadius prop (image can hold both; the scalar wins there).
    if (typeof border.radius === "number" && block.borderRadius === undefined)
      parts.push(`border-radius={${border.radius}}`);
  }
  return parts.length ? " " + parts.join(" ") : "";
}

function printBlock(block: Block | ColumnBlock, indent: string): string {
  if (block.type === "condition" || block.type === "loop") return printLogicBlock(block, indent);
  const tag = TYPE_TO_TAG[block.type];
  const rec = block as unknown as Record<string, unknown>;

  if (block.type === "section" || block.type === "column") {
    const inner = block.children.map((c) => printBlock(c, indent + "  ")).join("\n");
    return `${indent}<${tag}${printAttrs(rec)}>\n${inner}\n${indent}</${tag}>`;
  }

  if (block.type === "row") {
    const inner = block.columns.map((c) => printBlock(c, indent + "  ")).join("\n");
    return `${indent}<${tag}${printAttrs(rec)}>\n${inner}\n${indent}</${tag}>`;
  }

  // Text-bearing leaves (Text/Heading/Button/Link) and the markdown/code blocks
  // are PAIRED tags. Pretty-print them with the inner content on its own
  // indented line and the closing tag on a new line so the hierarchy is clear:
  //   <Text ...>
  //     content
  //   </Text>
  // Empty content collapses to `<Text ...></Text>` on one line (nothing to nest).
  // This is round-trip safe: the parser trims/collapses inner whitespace, so the
  // added indentation/newlines don't change the parsed content.
  const paired =
    (TEXT_BEARING.has(tag) && "text" in rec) ||
    block.type === "markdown" ||
    block.type === "code" ||
    block.type === "list";
  if (paired) {
    let content =
      block.type === "markdown"
        ? block.markdown
        : block.type === "code"
          ? block.code
          : block.type === "list"
            ? block.items
                .map(
                  (item) =>
                    `<li>${
                      runsHaveMarks(item.content) || item.content?.some((r) => r.variable)
                        ? printInlineRuns(item.content as InlineRun[])
                        : escapeInline(item.text).replace(/\n/g, "<br />")
                    }</li>`,
                )
                .join("\n")
            : block.type === "text" || block.type === "heading"
              ? // A soft line break prints as <br /> (it reads back as one).
                escapeTsxText((rec.text as string) ?? "").replace(/\n/g, "<br />")
              : escapeTsxText((rec.text as string) ?? "");
    // Text/Heading with inline formatting print their runs as inline HTML so
    // marks (bold/link/color/highlight) round-trip through code mode.
    if ((block.type === "text" || block.type === "heading") && runsHaveMarks(block.content)) {
      content = printInlineRuns(block.content as InlineRun[]);
    }
    const open = `${indent}<${tag}${printAttrs(rec)}>`;
    if (!content) return `${open}\n${indent}</${tag}>`;
    const inner = content
      .split("\n")
      .map((line) => `${indent}  ${line}`)
      .join("\n");
    return `${open}\n${inner}\n${indent}</${tag}>`;
  }

  if (block.type === "html") {
    // Raw HTML is emitted verbatim (no component wrapper). Re-parsing it will
    // re-collect it into an html block, so this round-trips.
    return block.html
      .split("\n")
      .map((line) => `${indent}${line}`)
      .join("\n");
  }

  // Self-closing leaves (image, divider, spacer).
  return `${indent}<${tag}${printAttrs(rec)} />`;
}

/**
 * Print a document's blocks as constrained TSX. With `document: true` the
 * blocks are wrapped in the <Email> element carrying the theme, preview text
 * and category (`meta: false`: the theme only), so the output alone recreates
 * the whole design (API / MCP read-back); without it — the default, and the
 * editor's Code tab — the bare block list, exactly as before.
 */
export function printTsx(
  doc: EmailDocument,
  options: { document?: boolean; meta?: boolean } = {},
): string {
  if (!options?.document) return doc.blocks.map((b) => printBlock(b, "")).join("\n");
  const inner = doc.blocks.map((b) => printBlock(b, "  ")).join("\n");
  return `${printDocumentOpenTag(doc, { meta: options.meta })}\n${inner}${inner ? "\n" : ""}</Email>`;
}

// Print a ComponentFragment (e.g. a pre-built section layout) as constrained
// TSX. Same printer as printTsx — fragments are just a bare block list — so a
// layout's TSX round-trips through parseTsx and can be handed to the AI as the
// exact markup to reuse/adapt when composing an email.
export function printFragmentTsx(fragment: ComponentFragment): string {
  return fragment.blocks.map((b) => printBlock(b, "")).join("\n");
}

// ---------------------------------------------------------------------------
// HTML -> components, best effort (Code -> Design)
// ---------------------------------------------------------------------------
// A Code template is raw HTML; Design edits components. Converting one into
// the other can't be exact, so this rebuilds what maps cleanly — headings,
// paragraphs, lists, images, rules, links and styled-link buttons — and keeps
// everything else verbatim as Html blocks (still editable in Code). Layout
// wrappers (html/body/div/center and layout tables) are unwrapped, so a
// multi-column table stacks and backgrounds/borders set on wrappers are lost:
// htmlToBlocks reports those counts so the caller can say so.

const UNWRAP_TAGS = new Set([
  "html",
  "body",
  "main",
  "article",
  "section",
  "header",
  "footer",
  "center",
  "div",
  "table",
  "tbody",
  "thead",
  "tfoot",
  "tr",
  "td",
  "th",
]);
const INLINE_TAGS = new Set(["span", "strong", "b", "em", "i", "u", "s", "font", "small"]);
const VOID_TAGS = new Set([
  "img",
  "hr",
  "br",
  "meta",
  "link",
  "input",
  "col",
  "wbr",
  "area",
  "source",
]);

export type HtmlImportResult = {
  blocks: Block[];
  /** Parts rebuilt as components. */
  rebuilt: number;
  /** Parts kept as raw Html blocks (no component equivalent). */
  kept: number;
  /** Layout tables unwrapped (their columns now stack). */
  tables: number;
};

function innerHtmlOf(raw: string): string {
  const open = raw.indexOf(">");
  const close = raw.lastIndexOf("</");
  if (open === -1) return "";
  return raw.slice(open + 1, close > open ? close : undefined);
}

function styleDecls(style: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof style !== "string") return out;
  for (const decl of style.split(";")) {
    const at = decl.indexOf(":");
    if (at < 0) continue;
    out[decl.slice(0, at).trim().toLowerCase()] = decl.slice(at + 1).trim();
  }
  return out;
}

// The bits of a paragraph's inline style a Text/Heading block models.
function textStyleProps(style: unknown): Record<string, unknown> {
  const s = styleDecls(style);
  const props: Record<string, unknown> = {};
  const align = s["text-align"];
  if (align === "left" || align === "center" || align === "right") props.align = align;
  if (s.color && /^(#[0-9a-f]{3,8}|rgba?\([^)]*\))$/i.test(s.color)) props.color = s.color;
  const size = /^(\d+(?:\.\d+)?)px$/i.exec(s["font-size"] ?? "");
  if (size) props.fontSize = Math.round(Number(size[1]));
  return props;
}

// Imported HTML text: references decode in ONE pass (decodeInline), so
// `&#38;rarr;` is the text "&rarr;" (verifier on #1090: numeric references
// used to be expanded first, then decoded again). Spacing email HTML is full
// of is normalised: &nbsp; is a plain space, and the zero-width preheader
// padding goes. Those two replacements can't create a new reference.
function decodeHtmlEntities(s: string): string {
  return decodeInline(s.replace(/&nbsp;/gi, " ").replace(/&(?:zwnj|zwj|shy);/gi, "")).replace(
    /[\u034f\u200b-\u200d\u00ad]/g,
    "",
  );
}

// Imported paragraph / heading content. References decode ONCE: in
// decodeInline for plain text, per text chunk in parseInlineRuns for
// formatted text, so `&&#114;arr;` stays the text "&rarr;" and an escaped
// `&lt;b&gt;` stays text (verifier on #1090: numeric references used to be
// expanded first, then decoded again). Spacing is normalised before (those
// replacements can't create a reference) and the invisible preheader
// characters are dropped after, however they were written.
const INVISIBLE = /[\u034f\u200b-\u200d\u00ad]/g;
function inlineBlockProps(inner: string): { text: string; content?: InlineRun[] } {
  // A <br> stays a line break (parseInlineRuns), as the editor's Shift+Enter.
  const html = inner
    .replace(/&nbsp;/gi, " ")
    .replace(/&(?:zwnj|zwj|shy);/gi, "")
    .trim();
  if (!/<[a-zA-Z]/.test(html))
    return { text: decodeInline(html).replace(INVISIBLE, "").replace(/\s+/g, " ").trim() };
  const runs = parseInlineRuns(html)
    .map((r) => ({ ...r, text: r.text.replace(INVISIBLE, "") }))
    .filter((r) => r.text);
  const text = runs
    .map((r) => r.text)
    .join("")
    .trim();
  return runs.some((r) => r.marks) ? { text, content: runs } : { text };
}

// One attribute of an element's OPENING tag (the inner markup never counts).
const HTML_ATTR_RE = /\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
function attrOf(raw: string, name: string): string | undefined {
  const end = raw.indexOf(">");
  const tag = end === -1 ? raw : raw.slice(0, end + 1);
  for (const m of tag.matchAll(HTML_ATTR_RE)) {
    if (m[1].toLowerCase() === name) return decodeInline(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return undefined;
}

function imageFrom(imgTag: string, href?: string): Block | null {
  const src = attrOf(imgTag, "src");
  if (!src) return null;
  const width = Number(attrOf(imgTag, "width"));
  return BlockSchema.parse({
    type: "image",
    id: newBlockId(),
    src,
    alt: attrOf(imgTag, "alt") ?? "",
    ...(href ? { href } : {}),
    ...(Number.isFinite(width) && width > 0 ? { width: Math.round(width) } : {}),
  });
}

/** Rebuild an HTML body as components where it maps cleanly (see above). */
export function htmlToBlocks(html: string): HtmlImportResult {
  // Comments, doctypes, then /<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi,
  // as linear scans: each regex rescanned to the end from every unclosed open.
  const cleaned = stripElements(stripDoctypes(stripDelimited(html, "<!--", "-->")), [
    "head",
    "style",
    "script",
    "title",
  ]);
  const tokens = tokenize(cleaned);
  const blocks: Block[] = [];
  const result: HtmlImportResult = { blocks, rebuilt: 0, kept: 0, tables: 0 };
  const add = (block: Block | null) => {
    if (!block) return;
    blocks.push(block);
    result.rebuilt++;
  };
  const keep = (raw: string) => {
    if (!raw.trim()) return;
    pushHtmlBlock(blocks, raw);
    result.kept++;
  };

  let cellBg: string | undefined;
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.kind === "text") {
      const text = decodeHtmlEntities(t.value).replace(/\s+/g, " ").trim();
      if (text) add(BlockSchema.parse({ type: "text", id: newBlockId(), text }));
      i++;
      continue;
    }
    if (t.kind === "close") {
      if (/^t[dh]$/i.test(t.tag)) cellBg = undefined;
      i++;
      continue;
    }
    const tag = t.tag.toLowerCase();
    if (UNWRAP_TAGS.has(tag)) {
      if (tag === "table") result.tables++;
      // A bulletproof button paints its color on the cell around the link.
      if (tag === "td" || tag === "th") {
        const s = styleDecls(t.attrs.style);
        cellBg =
          s["background-color"] ??
          s.background ??
          (typeof t.attrs.bgcolor === "string" ? t.attrs.bgcolor : undefined);
      }
      i++;
      continue;
    }
    const raw =
      t.selfClose || VOID_TAGS.has(tag)
        ? { html: t.raw, next: i + 1 }
        : consumeRawElement(tokens, i);
    i = raw.next;
    const inner = innerHtmlOf(raw.html);
    const imageCount = (inner.match(/<img\b/gi) ?? []).length;
    // stripTags is /<[^>]*>/g, linear. Inner is then only closed tags and
    // whitespace, so the image and link regexes below find their ">" at once.
    const onlyImage = imageCount === 1 && !stripTags(inner).trim();
    // An image that shares its element with copy or with other images (a row
    // of badges, a logo beside a line of text) has no block that holds both:
    // keep the element as HTML rather than keep one part and silently drop the
    // rest (verifier on #1036, two rounds). A single image alone becomes an
    // Image block below.
    if (imageCount > 0 && !onlyImage) {
      keep(raw.html);
      continue;
    }
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) {
      add(
        BlockSchema.parse({
          type: "heading",
          id: newBlockId(),
          level: Math.min(4, Number(heading[1])),
          ...textStyleProps(t.attrs.style),
          ...inlineBlockProps(inner),
        }),
      );
    } else if (tag === "p" || tag === "blockquote") {
      if (onlyImage) {
        const img = /<img\b[^>]*>/i.exec(inner)![0];
        const href = /<a\b[^>]*>/i.exec(inner);
        add(imageFrom(img, href ? attrOf(href[0], "href") : undefined));
        continue;
      }
      const lone = /^\s*(<a\b[^>]*>)([\s\S]*?)<\/a>\s*$/i.exec(inner);
      if (lone && /background/i.test(attrOf(lone[1], "style") ?? "")) {
        const s = styleDecls(attrOf(lone[1], "style"));
        add(
          BlockSchema.parse({
            type: "button",
            id: newBlockId(),
            text: decodeHtmlEntities(stripTags(lone[2])).replace(/\s+/g, " ").trim(),
            href: attrOf(lone[1], "href") ?? "#",
            ...(textStyleProps(t.attrs.style).align
              ? { align: textStyleProps(t.attrs.style).align }
              : {}),
            ...(s["background-color"] || s.background
              ? { backgroundColor: s["background-color"] ?? s.background }
              : {}),
            ...(s.color ? { textColor: s.color } : {}),
          }),
        );
        continue;
      }
      const props = inlineBlockProps(inner);
      if (props.text)
        add(
          BlockSchema.parse({
            type: "text",
            id: newBlockId(),
            ...textStyleProps(t.attrs.style),
            ...props,
          }),
        );
    } else if (tag === "ul" || tag === "ol") {
      const items = parseListItems(inner);
      if (items.length)
        add(BlockSchema.parse({ type: "list", id: newBlockId(), ordered: tag === "ol", items }));
    } else if (tag === "img") {
      add(imageFrom(raw.html));
    } else if (tag === "hr") {
      add(BlockSchema.parse({ type: "divider", id: newBlockId() }));
    } else if (tag === "br") {
      // spacing only
    } else if (tag === "a") {
      const href = attrOf(raw.html, "href") ?? "#";
      if (onlyImage) {
        add(imageFrom(/<img\b[^>]*>/i.exec(inner)![0], href));
        continue;
      }
      const text = decodeHtmlEntities(stripTags(inner)).replace(/\s+/g, " ").trim();
      const s = styleDecls(attrOf(raw.html, "style"));
      if (!text) continue;
      // A button: a link with its own background, or a padded inline-block
      // link (the bulletproof pattern) whose cell carries the color.
      const bg =
        s["background-color"] ??
        s.background ??
        (s.display === "inline-block" && s.padding ? cellBg : undefined);
      add(
        BlockSchema.parse(
          bg
            ? {
                type: "button",
                id: newBlockId(),
                text,
                href,
                backgroundColor: bg,
                ...(s.color ? { textColor: s.color } : {}),
              }
            : { type: "link", id: newBlockId(), text, href },
        ),
      );
    } else if (tag === "pre") {
      add(
        BlockSchema.parse({
          type: "code",
          id: newBlockId(),
          code: decodeHtmlEntities(stripTags(inner)),
        }),
      );
    } else if (INLINE_TAGS.has(tag)) {
      // A wrapped image (a rounded-corner span, a font tag) is the image.
      if (onlyImage) {
        const radius = /^(\d+)px$/.exec(styleDecls(t.attrs.style)["border-radius"] ?? "");
        const href = /<a\b[^>]*>/i.exec(inner);
        const image = imageFrom(
          /<img\b[^>]*>/i.exec(inner)![0],
          href ? attrOf(href[0], "href") : undefined,
        );
        add(
          image && radius
            ? BlockSchema.parse({ ...image, borderRadius: Number(radius[1]) })
            : image,
        );
        continue;
      }
      // Loose inline copy outside a paragraph (common in table emails).
      const props = inlineBlockProps(raw.html);
      if (props.text) add(BlockSchema.parse({ type: "text", id: newBlockId(), ...props }));
    } else {
      keep(raw.html);
    }
  }
  return result;
}
