// Format in Code mode: the same code, indented by what is in what, with long
// tags and long text broken over lines. It never changes the email: only the
// spaces the parser doesn't read are moved, every block is read again on its
// own to prove it, and then the whole code. Anything that would read
// differently stays as it was written.

import { parseTsx } from "./codec";
import {
  isRealTag,
  readAttrs,
  readCode,
  VOID_ELEMENTS,
  type CodeNode,
  type CodeToken,
  type CodeTree,
} from "./code-tree";
import { dedentText } from "./dedent";
import type { EmailDocument } from "./schema";
import { findClose } from "./template-language/lexer";

const DEFAULT_WIDTH = 80;
/** Text gets at least this many characters a line, however deep it sits. */
const MIN_TEXT = 32;

/**
 * `code` laid out in lines of about `width` characters. The code itself comes
 * back when the parser refuses it. `base`: the document the code belongs to.
 */
export function formatCode(
  code: string,
  { width = DEFAULT_WIDTH, base }: { width?: number; base?: EmailDocument } = {},
): string {
  const tree = readCode(code);
  if (!tree) return code;
  const { email } = tree;
  // Something after </Email>: it is part of the email, but not of its layout.
  if (email?.close && code.slice(email.close.to).trim()) return code;
  const out: string[] = [];
  const lines = new Lines(tree, width);
  if (email) {
    const open = lines.tag(email.open, "");
    if (email.open.selfClose) out.push(open, ...lines.children(tree.root.children, ""));
    else out.push(open, ...lines.children(tree.root.children, "  "), "</Email>");
  } else out.push(...lines.children(tree.root.children, ""));
  const formatted = out.join("\n");
  return formatted !== code && readsTheSame(code, formatted, base) ? formatted : code;
}

/** Whether two codes are the same document, apart from the ids the parser makes up. */
export function readsTheSame(a: string, b: string, base?: EmailDocument): boolean {
  try {
    return fingerprint(a, base) === fingerprint(b, base);
  } catch {
    return false;
  }
}

function fingerprint(code: string, base?: EmailDocument): string {
  return JSON.stringify(parseTsx(code, base), (_, value: unknown) => {
    if (!value || typeof value !== "object" || !("type" in value) || !("id" in value)) return value;
    const { id, ...rest } = value as { id: unknown };
    // An id written in the code counts; a made-up one is new on every read.
    return typeof id === "string" && code.includes(id) ? { ...rest, "=id": id } : rest;
  });
}

class Lines {
  constructor(
    private readonly tree: CodeTree,
    private readonly width: number,
  ) {}

  children(nodes: readonly CodeNode[], indent: string): string[] {
    const { code } = this.tree;
    const out: string[] = [];
    let end: number | null = null;
    for (const node of nodes) {
      // A blank line someone left between two blocks stays, one of them.
      if (end !== null && /\n[ \t\r]*\n/.test(code.slice(end, node.from))) out.push("");
      out.push(...this.node(node, indent));
      end = node.to;
    }
    return out;
  }

  private node(node: CodeNode, indent: string): string[] {
    if (node.kind === "container") {
      const open = this.tag(this.tree.tokens[node.tokens[0]]!, indent);
      if (node.closeFrom === null) return [open];
      const close = `</${node.name}>`;
      return node.children.length
        ? [open, ...this.children(node.children, `${indent}  `), indent + close]
        : [open + close];
    }
    const { code } = this.tree;
    const written = code.slice(node.from, node.to);
    const laidOut = node.kind === "raw" ? this.raw(node, indent) : this.leaf(node, indent);
    return [
      laidOut !== null && readsTheSame(written, laidOut) ? laidOut : this.asWritten(node, indent),
    ];
  }

  /** The block as it was written; its tag may still move onto its own line. */
  private asWritten(node: CodeNode, indent: string): string {
    return indent + this.tree.code.slice(node.from, node.to);
  }

  /** An opening tag, its settings filled into lines. */
  tag(token: CodeToken, indent: string): string {
    const { code } = this.tree;
    const written = code.slice(token.from, token.to);
    const attrs = readAttrs(code, token);
    let at = token.from + 1 + token.tag.length;
    if (!attrs || code.slice(token.from + 1, at) !== token.tag) return indent + written;
    const end = token.selfClose ? " />" : ">";
    const lines = [`${indent}<${token.tag}`];
    for (const attr of attrs) {
      // Something between two settings that isn't a space: not ours to move.
      if (code.slice(at, attr.from).trim()) return indent + written;
      at = attr.to;
      const text = code.slice(attr.from, attr.to);
      const last = lines.length - 1;
      if (lines[last]!.length + 1 + text.length > this.width && lines[last]!.trim() !== "")
        lines.push(`${indent}    ${text}`);
      else lines[last] += ` ${text}`;
    }
    const rest = code.slice(at, token.to - 1).trim();
    if (rest !== (token.selfClose ? "/" : "")) return indent + written;
    return lines.join("\n") + end;
  }

  private leaf(node: CodeNode, indent: string): string | null {
    const { code, tokens } = this.tree;
    const open = this.tag(tokens[node.tokens[0]]!, indent);
    if (node.closeFrom === null) return open;
    const close = code.slice(node.closeFrom, node.to);
    const content = code.slice(node.openTo, node.closeFrom);
    if (!content.trim()) return open + close;
    const inner = `${indent}  `;
    const around = (lines: readonly string[]) => [open, ...lines, indent + close].join("\n");
    switch (node.name) {
      case "Text":
      case "Heading":
        return around(this.fill(content, inner, inner));
      case "List": {
        const items = this.items(node);
        return items && around(items.flatMap((item) => this.fill(item, inner, `${inner}  `)));
      }
      case "Markdown":
      case "Code":
        // Its own line breaks and indents are the text; only the margin moves.
        return around(
          dedentText(content)
            .split("\n")
            .map((line) => (line ? inner + line : "")),
        );
      case "Button":
      case "Link":
        // Spaces and line breaks inside a label are kept as they are.
        return around([inner + content.trim()]);
      default:
        return null;
    }
  }

  /** Each `<li>…</li>`, or null when the list holds anything else. */
  private items(node: CodeNode): string[] | null {
    const { code, tokens } = this.tree;
    const out: string[] = [];
    for (let i = node.tokens[0] + 1; i < node.tokens[1]; i++) {
      const t = tokens[i]!;
      if (t.blank) continue;
      if (t.kind !== "open" || t.tag.toLowerCase() !== "li") return null;
      const from = t.from;
      while (
        i < node.tokens[1] &&
        !(tokens[i]!.kind === "close" && tokens[i]!.tag.toLowerCase() === "li")
      )
        i++;
      if (i === node.tokens[1]) return null;
      out.push(code.slice(from, tokens[i]!.to));
    }
    return out;
  }

  /** Text in lines, broken only where it has a space, never inside a tag or a `{{ … }}`. */
  private fill(text: string, first: string, rest: string): string[] {
    const lines: string[] = [];
    const room = Math.max(MIN_TEXT, this.width - rest.length);
    let line = "";
    for (const word of words(text)) {
      if (line && line.length + 1 + word.length > room) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) lines.push(line);
    return lines.map((l, i) => (i === 0 ? first : rest) + l);
  }

  /** Raw HTML: its own text and tags untouched, one tag a line where it has a gap. */
  private raw(node: CodeNode, indent: string): string {
    const { code, tokens } = this.tree;
    const open: string[] = [];
    const starts = new Set(node.pieces.map((p) => p.from));
    let out = "";
    let gap = false;
    let before = false;
    for (let i = node.tokens[0]; i <= node.tokens[1]; i++) {
      const t = tokens[i]!;
      if (t.blank) {
        gap = true;
        continue;
      }
      const tag = isRealTag(code, t) ? t.tag.toLowerCase() : "";
      const comment = t.kind === "text" && code.startsWith("<!--", t.from);
      const block = comment || (tag !== "" && !INLINE.has(tag));
      if (starts.has(t.from) && open.every((o) => o !== "")) open.length = 0;
      if (t.kind === "close" && block) {
        const at = open.lastIndexOf(tag);
        if (at !== -1) open.length = at;
      } else if (t.kind === "open" && open.at(-1) === tag && CLOSED_BY_THE_NEXT.has(tag))
        open.pop();
      const alone = starts.has(t.from) && t.kind === "text";
      const written = alone ? code.slice(t.from, t.to).trim() : code.slice(t.from, t.to);
      if (out === "") out = indent + written;
      else if (starts.has(t.from) || (gap && (block || before)))
        out += `\n${indent}${"  ".repeat(open.length)}${written}`;
      else out += (gap ? " " : "") + written;
      if (t.kind === "open" && block && !t.selfClose && !VOID_ELEMENTS.has(tag)) open.push(tag);
      gap = false;
      before = block;
    }
    return out;
  }
}

const CLOSED_BY_THE_NEXT: ReadonlySet<string> = new Set("dd dt li option p td th tr".split(" "));

const INLINE: ReadonlySet<string> = new Set(
  (
    "a abbr acronym b bdi bdo big cite code data del dfn em font i ins kbd label mark o:p q s " +
    "samp small span strike strong sub sup time tt u var wbr"
  ).split(" "),
);

/** `text` cut at its spaces; a tag and a `{{ … }}` with spaces in it are one word. */
function words(text: string): string[] {
  const out: string[] = [];
  let word = "";
  for (let i = 0; i < text.length;) {
    const ch = text[i]!;
    if (ch === " " || ch === "\n" || ch === "\t" || ch === "\r") {
      if (word) out.push(word);
      word = "";
      i++;
      continue;
    }
    let end = i + 1;
    if (ch === "{" && (text[i + 1] === "{" || text[i + 1] === "%")) {
      const close = findClose(text, i + 2, text[i + 1] === "{" ? "}}" : "%}");
      if (close !== -1) end = close + 2;
    } else if (ch === "<" && /[A-Za-z/!]/.test(text[i + 1] ?? "")) {
      const close = text.startsWith("<!--", i)
        ? text.indexOf("-->", i + 4) + 2
        : findClose(text, i + 1, ">");
      if (close > i) end = close + 1;
    }
    word += text.slice(i, end);
    i = end;
  }
  if (word) out.push(word);
  return out;
}
