import {
  Fragment,
  isValidElement,
  type FunctionComponent,
  type ReactElement,
  type ReactNode,
} from "react";
import type * as z from "zod";
import {
  ButtonBlockSchema,
  CodeBlockSchema,
  ColumnBlockSchema,
  ConditionBlockSchema,
  DividerBlockSchema,
  EmailDocumentSchema,
  HeadingBlockSchema,
  HtmlBlockSchema,
  ImageBlockSchema,
  LinkBlockSchema,
  ListBlockSchema,
  LoopBlockSchema,
  MarkdownBlockSchema,
  RowBlockSchema,
  SpacerBlockSchema,
  TextBlockSchema,
  type Block,
  type ColumnBlock,
  type EmailDocument,
  type InlineRun,
  type LeafBlock,
  type ListBlock,
  type LogicBlock,
  type SectionBlock,
  type TemplateCategory,
  type TextBlock,
  type Theme,
} from "./schema";
import { createBlock, newBlockId } from "./blocks";
import { wordSize } from "./word-size";
import { normalizeBorderAttrs } from "./border-attrs";
import { dedentText } from "./dedent";
import {
  COLUMN_OUTSIDE_ROW,
  ROW_CHILD_NOT_COLUMN,
  ROW_IN_SECTION,
  containerInColumn,
} from "./nesting-errors";
import { renderToHtml, type RenderOptions } from "./render";
import { LINKED_FALLBACK_FOOTER_ONLY } from "./render-flags";
import type { UnitpostFooterMode } from "./unsubscribe-link";
import { applyDocumentAttrs } from "./document-attrs";

// React authoring codec. Components are typed host tags; `fromJsx` / `render`
// walk the element tree into EmailDocument and the existing renderer. React
// never paints these — pass them to render(), not ReactDOM. The engine and
// parseTsx stay React-free (import this module only from `@unitpost/email/react`).

const HOST = Symbol.for("unitpost.email.host");

type HostType = Block["type"] | "column" | "branch";

type HostComponent<P> = FunctionComponent<P> & {
  [HOST]: HostType;
  displayName: string;
};

function host<P>(name: string, type: HostType): HostComponent<P> {
  const Comp = ((props: P) => {
    void props;
    throw new Error(
      `${name} is an email component — pass it to render() from @unitpost/email/react, not ReactDOM.`,
    );
  }) as unknown as HostComponent<P>;
  Comp.displayName = name;
  Comp[HOST] = type;
  return Comp;
}

function isHost(type: unknown): type is HostComponent<Record<string, unknown>> {
  return (
    typeof type === "function" &&
    HOST in type &&
    typeof (type as HostComponent<Record<string, unknown>>)[HOST] === "string"
  );
}

type WithChildren<T> = Omit<T, "type" | "id"> & { children?: ReactNode };

// Keys the schema fills in when they're left out (`.default()` / `.optional()`).
type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];

// Props as an author writes them: the schema's value types, with every prop
// that has a default optional. (The output type alone would make `<Text>` demand
// fontSize, align and marginBottom.)
type AuthorProps<S extends z.ZodType> = Omit<
  z.output<S>,
  OptionalKeys<z.input<S>> | "type" | "id"
> &
  Partial<Pick<z.output<S>, Extract<OptionalKeys<z.input<S>>, keyof z.output<S>>>>;

// The scalar border props the docs list (and the TSX dialect uses). fromJsx
// folds them into the nested `border` object.
export type BorderShorthandProps = {
  borderWidth?: number;
  borderStyle?: "solid" | "dashed" | "dotted";
  borderColor?: string;
  borderRadius?: number;
};

// Section's schema is recursive (z.lazy with an explicit output type), so its
// defaulted props are listed by hand.
export type SectionProps = WithChildren<Omit<SectionBlock, "children" | "paddingX" | "paddingY">> &
  Partial<Pick<SectionBlock, "paddingX" | "paddingY">> &
  BorderShorthandProps;
export type RowProps = WithChildren<Omit<AuthorProps<typeof RowBlockSchema>, "columns">> &
  BorderShorthandProps;
export type ColumnProps = WithChildren<Omit<AuthorProps<typeof ColumnBlockSchema>, "children">> &
  BorderShorthandProps;
// The schema reads a weight as a string or a number (700 or "700").
type Weight = { fontWeight?: string | number };
export type HeadingProps = WithChildren<
  Omit<AuthorProps<typeof HeadingBlockSchema>, "text" | "content" | "fontWeight">
> & { text?: string } & Weight;
export type TextProps = WithChildren<
  Omit<AuthorProps<typeof TextBlockSchema>, "text" | "content" | "fontWeight">
> & {
  text?: string;
} & Weight;
export type ListProps = WithChildren<Omit<AuthorProps<typeof ListBlockSchema>, "items">> & {
  items?: ListBlock["items"];
};
export type ButtonProps = WithChildren<
  Omit<AuthorProps<typeof ButtonBlockSchema>, "text" | "fontWeight">
> & {
  text?: string;
} & Weight &
  // The stroke as scalars too (folded into `border`), as in the TSX dialect.
  Omit<BorderShorthandProps, "borderRadius">;
export type LinkProps = WithChildren<Omit<AuthorProps<typeof LinkBlockSchema>, "text">> & {
  text?: string;
};
export type ImageProps = AuthorProps<typeof ImageBlockSchema> & BorderShorthandProps;
export type DividerProps = AuthorProps<typeof DividerBlockSchema>;
export type SpacerProps = AuthorProps<typeof SpacerBlockSchema>;
export type MarkdownProps = WithChildren<
  Omit<AuthorProps<typeof MarkdownBlockSchema>, "markdown">
> & {
  markdown?: string;
};
export type CodeProps = WithChildren<Omit<AuthorProps<typeof CodeBlockSchema>, "code">> & {
  code?: string;
};
export type HtmlProps = WithChildren<Omit<AuthorProps<typeof HtmlBlockSchema>, "html">> & {
  html?: string;
};

// Logic blocks (template language v2). They render nothing of their own: a
// Loop repeats its children once per item, a Condition shows the first branch
// whose `if` holds. Same tags and attributes as the TSX dialect.
export type LoopProps = { each: string; as?: string; max?: number; children?: ReactNode };
export type ConditionProps = { if?: string; children?: ReactNode };
export type BranchProps = { if?: string; children?: ReactNode };

export const Section = host<SectionProps>("Section", "section");
export const Row = host<RowProps>("Row", "row");
export const Column = host<ColumnProps>("Column", "column");
export const Heading = host<HeadingProps>("Heading", "heading");
export const Text = host<TextProps>("Text", "text");
export const Button = host<ButtonProps>("Button", "button");
export const Link = host<LinkProps>("Link", "link");
export const List = host<ListProps>("List", "list");
export const Image = host<ImageProps>("Image", "image");
export const Divider = host<DividerProps>("Divider", "divider");
export const Spacer = host<SpacerProps>("Spacer", "spacer");
export const Markdown = host<MarkdownProps>("Markdown", "markdown");
export const Code = host<CodeProps>("Code", "code");
export const Html = host<HtmlProps>("Html", "html");
export const Loop = host<LoopProps>("Loop", "loop");
export const Condition = host<ConditionProps>("Condition", "condition");
export const Branch = host<BranchProps>("Branch", "branch");

// The document element: wraps the whole email and carries its page-level
// settings — the theme, inbox preview text and category — the same attributes
// as <Email> in the TSX dialect (document-attrs.ts). Optional: without it the
// email gets the default theme (or the `base` document's).
const EMAIL_ROOT = Symbol.for("unitpost.email.root");

export type EmailProps = Partial<Omit<Theme, "bodyBorder" | "bodyPaddingSides">> & {
  bodyBorder?: Theme["bodyBorder"];
  bodyBorderWidth?: number;
  bodyBorderStyle?: "solid" | "dashed" | "dotted";
  bodyBorderColor?: string;
  bodyPaddingSides?: Theme["bodyPaddingSides"];
  previewText?: string;
  category?: TemplateCategory;
  /**
   * Marketing: when Unitpost adds its unsubscribe footer at send, as the
   * API's `unitpost_footer` (ADR-0269). "auto", the same as leaving it out:
   * unless the email has a link to {{unsubscribe_url}} readers can see.
   * "own": never ours, the email keeps its own link. "always" is accepted
   * and means "auto". render() itself adds no footer: send its
   * HTML with `category: "marketing"` (and `unitpost_footer: "own"` to keep
   * only yours) and Unitpost adds the workspace's footer.
   */
  unitpostFooter?: UnitpostFooterMode;
  className?: string;
  children?: ReactNode;
};

export const Email = Object.assign(
  ((props: EmailProps) => {
    void props;
    throw new Error(
      "Email is the email document element — pass it to render() from @unitpost/email/react, not ReactDOM.",
    );
  }) as FunctionComponent<EmailProps>,
  { displayName: "Email", [EMAIL_ROOT]: true },
);

function isEmailRoot(type: unknown): boolean {
  return typeof type === "function" && EMAIL_ROOT in type;
}

export class JsxRenderError extends Error {}

function nodesOf(children: ReactNode): ReactNode[] {
  if (children == null || typeof children === "boolean") return [];
  if (Array.isArray(children)) return children.flatMap(nodesOf);
  return [children];
}

function textOf(children: ReactNode): string {
  return nodesOf(children)
    .map((n) => {
      if (typeof n === "string" || typeof n === "number") return String(n);
      if (isValidElement(n)) {
        const inner = (n.props as { children?: ReactNode }).children;
        return textOf(inner);
      }
      return "";
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

// Markdown, code and raw HTML are whitespace-significant: keep newlines and
// dedent like parseTsx does. Multi-line bodies come in as a template literal
// (`<Markdown>{`…`}</Markdown>`), since JSX itself folds newlines in text.
function rawTextOf(children: ReactNode): string {
  const raw = nodesOf(children)
    .map((n) => {
      if (typeof n === "string" || typeof n === "number") return String(n);
      if (isValidElement(n)) {
        return rawTextOf((n.props as { children?: ReactNode }).children);
      }
      return "";
    })
    .join("");
  return dedentText(raw);
}

type InlineMarks = NonNullable<InlineRun["marks"]>;

const INLINE_TAG_MARKS: Record<string, InlineMarks> = {
  strong: { bold: true },
  b: { bold: true },
  em: { italic: true },
  i: { italic: true },
  u: { underline: true },
  s: { strike: true },
  del: { strike: true },
  strike: { strike: true },
};

// color / background / font / size from a React style object (or a CSS string,
// which the TSX dialect uses).
function styleMarks(style: unknown): InlineMarks {
  const out: InlineMarks = {};
  const size = (value: unknown) => {
    const px = wordSize(value);
    if (px) out.fontSize = px;
  };
  if (typeof style === "string") {
    for (const decl of style.split(";")) {
      const at = decl.indexOf(":");
      if (at < 0) continue;
      const key = decl.slice(0, at).trim().toLowerCase();
      const value = decl.slice(at + 1).trim();
      if (key === "color") out.color = value;
      else if (key === "background-color" || key === "background") out.background = value;
      else if (key === "font-family") out.fontFamily = value;
      else if (key === "font-size") size(value);
      else if (key === "text-decoration" && value.toLowerCase() === "none") out.underline = false;
    }
  } else if (style && typeof style === "object") {
    const s = style as Record<string, unknown>;
    if (typeof s.color === "string") out.color = s.color;
    if (typeof s.textDecoration === "string" && s.textDecoration.toLowerCase() === "none")
      out.underline = false;
    const bg = s.backgroundColor ?? s.background;
    if (typeof bg === "string") out.background = bg;
    if (typeof s.fontFamily === "string") out.fontFamily = s.fontFamily;
    size(s.fontSize);
  }
  return out;
}

// Inline formatting inside <Text>, <Heading> and <li>: <strong>/<b>, <em>/<i>,
// <u>, <s>, <a href> and <span style> become marked runs, the same marks
// parseTsx reads from the TSX dialect. Anything else keeps its text.
function inlineRuns(children: ReactNode, marks: InlineMarks = {}): InlineRun[] {
  const runs: InlineRun[] = [];
  for (const n of nodesOf(children)) {
    if (typeof n === "string" || typeof n === "number") {
      const text = String(n).replace(/\s+/g, " ");
      if (!text) continue;
      runs.push(Object.keys(marks).length ? { text, marks: { ...marks } } : { text });
      continue;
    }
    if (!isValidElement(n)) continue;
    const props = n.props as { children?: ReactNode; href?: unknown; style?: unknown };
    const type = n.type as unknown;
    if (typeof type === "function" && !isHost(type)) {
      runs.push(...inlineRuns((type as (p: object) => ReactNode)(props), marks));
      continue;
    }
    if (typeof type !== "string") {
      runs.push(...inlineRuns(props.children, marks));
      continue;
    }
    const tag = type.toLowerCase();
    const next: InlineMarks = { ...marks, ...INLINE_TAG_MARKS[tag] };
    if (tag === "a") {
      next.link = typeof props.href === "string" ? props.href : "";
      Object.assign(next, styleMarks(props.style));
    } else if (tag === "span") {
      Object.assign(next, styleMarks(props.style));
    }
    runs.push(...inlineRuns(props.children, next));
  }
  return runs;
}

// Plain text + (only when something is formatted) the runs, trimmed at the
// edges like parseTsx trims a tag's inner text.
function inlineContent(children: ReactNode): { text: string; content?: InlineRun[] } {
  const runs = inlineRuns(children);
  if (runs.length) {
    runs[0] = { ...runs[0], text: runs[0].text.trimStart() };
    const last = runs.length - 1;
    runs[last] = { ...runs[last], text: runs[last].text.trimEnd() };
  }
  const kept = runs.filter((r) => r.text);
  const text = kept.map((r) => r.text).join("");
  return kept.some((r) => r.marks) ? { text, content: kept } : { text };
}

function expand(node: ReactNode): ReactNode[] {
  if (node == null || typeof node === "boolean") return [];
  if (Array.isArray(node)) return node.flatMap(expand);
  if (!isValidElement(node)) return [node];

  const type = node.type as unknown;
  if (type === Fragment || type === Symbol.for("react.fragment")) {
    return expand((node.props as { children?: ReactNode }).children);
  }
  if (typeof type === "function" && !isHost(type) && !isEmailRoot(type)) {
    const rendered = (type as (p: object) => ReactNode)(node.props as object);
    return expand(rendered);
  }
  return [node];
}

// Where a block sits: what it may hold follows its parent (a Loop or Condition
// holds what its own parent may).
type Where = "top" | "section" | "column";

function hostKind(n: ReactNode): HostType | null {
  return isValidElement(n) && isHost(n.type) ? n.type[HOST] : null;
}

// The blocks of `children` read in `where`: plain strings become text blocks.
function childBlocks(children: ReactNode, where: Where): Block[] {
  const out: Block[] = [];
  for (const n of expand(children)) {
    if (typeof n === "string" || typeof n === "number") {
      const t = String(n).trim();
      if (t) out.push(createBlock("text", { text: t }) as TextBlock);
      continue;
    }
    out.push(blockIn(n, where));
  }
  return out;
}

function blockIn(n: ReactNode, where: Where): Block {
  const kind = hostKind(n);
  if (kind === "loop" || kind === "condition") return toLogic(n, where);
  if (kind === "branch") throw new JsxRenderError(BRANCH_OUTSIDE_CONDITION);
  if (where === "column" && (kind === "section" || kind === "row" || kind === "column")) {
    throw new JsxRenderError(
      containerInColumn(kind === "section" ? "Section" : kind === "row" ? "Row" : "Column"),
    );
  }
  if (where === "section" && kind === "row") throw new JsxRenderError(ROW_IN_SECTION);
  return toBlock(n);
}

function leafBlocks(children: ReactNode): (LeafBlock | LogicBlock)[] {
  return childBlocks(children, "column") as (LeafBlock | LogicBlock)[];
}

const BRANCH_OUTSIDE_CONDITION = "<Branch> goes directly inside a <Condition>, one per case.";

function toLogic(node: ReactNode, where: Where): LogicBlock {
  const el = node as ReactElement<{ children?: ReactNode } & Record<string, unknown>>;
  const kind = hostKind(el);
  const { children, ...props } = el.props;
  if (kind === "loop") {
    const each = typeof props.each === "string" ? props.each : "";
    if (!each.trim()) {
      throw new JsxRenderError(
        '<Loop> needs each="…": the list to repeat for, like <Loop each="order.items" as="item">.',
      );
    }
    const parsed = LoopBlockSchema.safeParse({
      type: "loop",
      id: newBlockId(),
      each,
      ...(typeof props.as === "string" ? { as: props.as } : {}),
      ...(typeof props.max === "number" ? { max: props.max } : {}),
      children: childBlocks(children, where),
    });
    if (!parsed.success) {
      throw new JsxRenderError(`<Loop>: ${parsed.error.issues.map((i) => i.message).join(" ")}`);
    }
    return parsed.data;
  }
  const cond = typeof props.if === "string" ? props.if : undefined;
  const kids = expand(children).filter((c) => !(typeof c === "string" && !c.trim()));
  const isBranch = (c: ReactNode) => hostKind(c) === "branch";
  let branches: { if?: string; children: Block[] }[];
  if (cond === undefined && kids.length > 0 && isBranch(kids[0])) {
    // The <Branch> form: only branches inside.
    branches = kids.map((c) => {
      if (!isBranch(c)) {
        throw new JsxRenderError(
          "A <Condition> written with <Branch>es holds only <Branch> elements: put the blocks inside a <Branch>.",
        );
      }
      const b = (c as ReactElement<BranchProps>).props;
      return {
        ...(typeof b.if === "string" ? { if: b.if } : {}),
        children: childBlocks(b.children, where),
      };
    });
  } else {
    branches = [
      { ...(cond !== undefined ? { if: cond } : {}), children: childBlocks(children, where) },
    ];
  }
  const parsed = ConditionBlockSchema.safeParse({ type: "condition", id: newBlockId(), branches });
  if (!parsed.success) {
    throw new JsxRenderError(`<Condition>: ${parsed.error.issues.map((i) => i.message).join(" ")}`);
  }
  return parsed.data;
}

function toColumn(node: ReactNode): ColumnBlock {
  const expanded = expand(node);
  const el = expanded[0];
  if (
    expanded.length !== 1 ||
    !isValidElement(el) ||
    !isHost(el.type) ||
    el.type[HOST] !== "column"
  ) {
    throw new JsxRenderError(ROW_CHILD_NOT_COLUMN);
  }
  const { children, ...attrs } = (
    el as ReactElement<{ children?: ReactNode } & Record<string, unknown>>
  ).props;
  return ColumnBlockSchema.parse({
    type: "column",
    id: newBlockId(),
    ...normalizeBorderAttrs("column", attrs),
    children: leafBlocks(children),
  });
}

function toBlock(node: ReactNode): Block {
  const expanded = expand(node);
  if (expanded.length !== 1) {
    throw new JsxRenderError("Expected a single email element.");
  }
  const n = expanded[0];
  if (typeof n === "string" || typeof n === "number") {
    return createBlock("text", { text: String(n).trim() });
  }
  if (!isValidElement(n)) {
    throw new JsxRenderError("Expected an email component.");
  }
  const el = n as ReactElement<{ children?: ReactNode } & Record<string, unknown>>;
  const hostType = el.type;
  if (isEmailRoot(hostType)) {
    throw new JsxRenderError("<Email> wraps the whole email — it can't go inside another element.");
  }
  if (!isHost(hostType)) {
    throw new JsxRenderError(
      "Unknown element. Use catalog components (Section, Heading, Button, …) or your own function that returns them.",
    );
  }
  const kind = hostType[HOST];
  if (kind === "loop" || kind === "condition") return toLogic(el, "top");
  if (kind === "branch") throw new JsxRenderError(BRANCH_OUTSIDE_CONDITION);
  const { children, ...rest } = el.props;
  const attrs = normalizeBorderAttrs(kind, { ...rest });

  if (kind === "column") throw new JsxRenderError(COLUMN_OUTSIDE_ROW);
  if (kind === "section") {
    return createBlock("section", {
      ...attrs,
      children: childBlocks(children, "section"),
    });
  }
  if (kind === "row") {
    return createBlock("row", {
      ...attrs,
      // Whitespace between <Column>s is formatting, as in parseTsx.
      columns: expand(children)
        .filter((c) => !(typeof c === "string" && !c.trim()))
        .map(toColumn),
    });
  }

  if (kind === "list" && attrs.items == null) {
    // <List><li>…</li><li>…</li></List> — each <li> element (or plain string
    // child) is one item.
    attrs.items = expand(children).flatMap((c) => {
      if (typeof c === "string" || typeof c === "number") {
        const t = String(c).trim();
        return t ? [{ text: t }] : [];
      }
      if (isValidElement(c)) {
        const item = inlineContent((c.props as { children?: ReactNode }).children);
        return item.text ? [item] : [];
      }
      return [];
    });
  }

  if (kind === "heading" || kind === "text") {
    const inline = inlineContent(children);
    if (inline.text && attrs.text == null) {
      attrs.text = inline.text;
      if (inline.content && attrs.content == null) attrs.content = inline.content;
    }
  } else if (kind === "button" || kind === "link") {
    const inner = textOf(children);
    if (inner && attrs.text == null) attrs.text = inner;
  } else if (kind === "markdown") {
    const inner = rawTextOf(children);
    if (inner && attrs.markdown == null) attrs.markdown = inner;
  } else if (kind === "code") {
    const inner = rawTextOf(children);
    if (inner && attrs.code == null) attrs.code = inner;
  } else if (kind === "html") {
    const inner = rawTextOf(children);
    if (inner && attrs.html == null) attrs.html = inner;
  }

  return createBlock(kind, attrs);
}

export function fromJsx(node: ReactNode, base?: EmailDocument): EmailDocument {
  let top = expand(node);
  // Lift the <Email> document element: its children are the body, its props
  // the page-level settings applied after the blocks parse.
  const roots = top.filter((n) => isValidElement(n) && isEmailRoot(n.type));
  if (roots.length > 1) {
    throw new JsxRenderError("Only one <Email> element is allowed — it wraps the whole email.");
  }
  let rootProps: Record<string, unknown> | null = null;
  if (roots.length === 1) {
    const at = top.indexOf(roots[0]);
    const { children, ...props } = (roots[0] as ReactElement<EmailProps>).props;
    rootProps = props;
    top = [...top.slice(0, at), ...expand(children), ...top.slice(at + 1)];
  }
  const blocks = top.flatMap((n) => {
    if (typeof n === "string" || typeof n === "number") {
      const t = String(n).trim();
      return t ? [createBlock("text", { text: t })] : [];
    }
    return [toBlock(n)];
  });
  const doc = base
    ? EmailDocumentSchema.parse({ ...base, blocks })
    : EmailDocumentSchema.parse({ blocks });
  return rootProps ? applyDocumentAttrs(doc, rootProps).doc : doc;
}

export function render(
  node: ReactNode,
  variables: Record<string, string> = {},
  options: RenderOptions = {},
): string {
  // No fallback footer without a real unsubscribe link (F7-3): send this HTML
  // with `category: "marketing"` and Unitpost adds the workspace's footer.
  return renderToHtml(fromJsx(node), variables, {
    ...options,
    [LINKED_FALLBACK_FOOTER_ONLY]: true,
  } as RenderOptions);
}
