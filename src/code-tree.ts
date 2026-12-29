// Where everything in Code mode's text is: each tag, block and piece of raw
// HTML with its place. The checker (code-check.ts), Format (code-format.ts)
// and the editor's inserts (code-places.ts) read it. It uses the codec's own
// tokenizer and takes the codec's own decisions, so what it calls a block is
// what the parser calls a block. It changes nothing: codec.ts stays the only
// one that turns code into a document.
//
// Two ways to read:
// - as the parser does (readCode): null when the parser would refuse it;
// - forgiving (readBrokenCode): goes on after a mistake and says what is wrong
//   and where.

import { componentOf, findBalancedBraceEnd, tokenize } from "./codec";
import { closest } from "./template-language/parser";

export type CodeToken = {
  kind: "open" | "close" | "text";
  /** The tag's name as written; "" for text. */
  tag: string;
  attrs: Record<string, unknown>;
  selfClose: boolean;
  /** `<section>…</section>`, HTML's own. */
  html?: true;
  /** Text that is only spaces and line breaks. */
  blank: boolean;
  from: number;
  to: number;
};

/** One tag with what's in it, a comment or a run of words, kept as raw HTML. */
export type CodePiece = {
  from: number;
  to: number;
  /** An element that never ends: it takes everything after it with it. */
  endless: boolean;
};

export type CodeNode = {
  /** raw: pieces side by side, which the parser makes one HTML block. */
  kind: "container" | "leaf" | "raw";
  /** The component ("Section"); "" for raw HTML and the whole email. */
  name: string;
  from: number;
  to: number;
  /** The end of the opening tag. */
  openTo: number;
  /** Where the closing tag starts. Null: `<Image … />`, raw HTML, or never closed. */
  closeFrom: number | null;
  attrs: Record<string, unknown>;
  children: CodeNode[];
  pieces: CodePiece[];
  /** The first and last token, both included. */
  tokens: [number, number];
};

export type CodeProblem = {
  kind:
    | "bracket"
    | "comment"
    | "language"
    | "nesting"
    | "quote"
    | "setting"
    | "stray"
    | "unclosed"
    | "unknown"
    | "variable";
  from: number;
  to: number;
  message: string;
  /** Where the raw element starts that this problem is inside of. */
  within?: number;
};

export type CodeTree = {
  code: string;
  tokens: CodeToken[];
  /** The whole email, or what is in <Email>. */
  root: CodeNode;
  /** <Email>'s own tags, when the code has it. */
  email: { open: CodeToken; close: CodeToken | null } | null;
  problems: CodeProblem[];
  /** Tokens inside <Code> and <Markdown>, which are text there. */
  asText: ReadonlySet<number>;
  /** Tags already named in a problem. */
  named: ReadonlySet<number>;
};

export const COMPONENT_NAMES = [
  "Section",
  "Row",
  "Column",
  "Heading",
  "Text",
  "Button",
  "Image",
  "Divider",
  "Link",
  "Spacer",
  "Markdown",
  "Code",
  "List",
  "Condition",
  "Branch",
  "Loop",
] as const;
const COMPONENTS: ReadonlySet<string> = new Set(COMPONENT_NAMES);
const CONTAINERS: ReadonlySet<string> = new Set([
  "Section",
  "Row",
  "Column",
  "Condition",
  "Branch",
  "Loop",
]);

export const VOID_ELEMENTS: ReadonlySet<string> = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" "),
);

/** `<b`, `</b`: not `<3`, `< 5`, `<!doctype`. */
export function isRealTag(code: string, token: CodeToken): boolean {
  return (
    token.kind !== "text" &&
    /[A-Za-z]/.test(code[token.from + (token.kind === "close" ? 2 : 1)] ?? "")
  );
}

export function readTokens(code: string): CodeToken[] {
  let at = 0;
  return tokenize(code).map((t) => {
    const from = at;
    const blank = t.kind === "text" && !t.value.trim();
    // The tokenizer writes a gap down as one space; it runs to the next tag.
    const next = blank ? code.indexOf("<", from) : 0;
    at = blank ? (next === -1 ? code.length : next) : from + t.raw.length;
    return {
      kind: t.kind,
      tag: t.kind === "text" ? "" : t.tag,
      attrs: t.kind === "open" ? t.attrs : {},
      selfClose: t.kind === "open" && t.selfClose,
      ...(t.kind === "open" && t.html ? { html: t.html } : {}),
      blank,
      from,
      to: at,
    };
  });
}

export type CodeAttr = {
  name: string;
  from: number;
  to: number;
  /** The value without its quotes; null for a bare name and for `{…}`. */
  value: [number, number] | null;
};

/** A tag's attributes with their places, as the parser reads them; null when it stops halfway. */
export function readAttrs(code: string, token: CodeToken): CodeAttr[] | null {
  const from = token.from + 1 + token.tag.length;
  const raw = code.slice(from, token.to - 1);
  const out: CodeAttr[] = [];
  const re = /\{|([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{)))?/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const start = from + m.index;
    if (m[1] === undefined || m[4] !== undefined) {
      const end = findBalancedBraceEnd(raw, m[1] === undefined ? m.index : re.lastIndex - 1);
      if (end === -1) return null;
      re.lastIndex = end + 1;
      out.push({ name: m[1] ?? "", from: start, to: from + end + 1, value: null });
      continue;
    }
    const quoted = m[2] ?? m[3];
    const to = from + re.lastIndex;
    out.push({
      name: m[1],
      from: start,
      to,
      value: quoted === undefined ? null : [to - 1 - quoted.length, to - 1],
    });
  }
  return out;
}

type Where = "top" | "section" | "row" | "column" | "branches";
type Frame = { name: string; tag: string; where: Where; up: Frame | null };

/** The parser refuses this code. */
class Refused extends Error {}

/** The code as the parser reads it, or null when the parser refuses it. */
export function readCode(code: string, tokens = readTokens(code)): CodeTree | null {
  try {
    return new Reader(code, tokens, false).read();
  } catch (err) {
    if (err instanceof Refused) return null;
    throw err;
  }
}

/** The code with every mistake in how its tags open and close. */
export function readBrokenCode(code: string, tokens = readTokens(code)): CodeTree {
  return new Reader(code, tokens, true).read();
}

class Reader {
  private readonly problems: CodeProblem[] = [];
  private readonly asText = new Set<number>();
  private readonly named = new Set<number>();
  // The places of every closing tag, by its exact name and in lower case.
  private readonly closes = new Map<string, number[]>();
  private readonly closesAnyCase = new Map<string, number[]>();

  private readonly tokens: CodeToken[];

  constructor(
    private readonly code: string,
    tokens: readonly CodeToken[],
    private readonly forgiving: boolean,
  ) {
    this.tokens = [...tokens];
  }

  read(): CodeTree {
    const all = this.tokens;
    const first = all.findIndex((t) => !t.blank);
    const open = all[first];
    let email: CodeTree["email"] = null;
    if (open?.kind === "open" && open.tag.toLowerCase() === "email") {
      let close = -1;
      if (!open.selfClose) {
        for (let i = all.length - 1; i > first && close === -1; i--) {
          if (all[i]!.kind === "close" && all[i]!.tag.toLowerCase() === "email") close = i;
        }
        if (close === -1) {
          if (!this.forgiving) throw new Refused();
          this.say(first, "unclosed", "<Email> is never closed.");
        }
      }
      email = { open, close: all[close] ?? null };
      // As the parser does: the two tags go, everything else is the email.
      const blank = (t: CodeToken): CodeToken => ({
        ...t,
        kind: "text",
        tag: "",
        attrs: {},
        blank: true,
      });
      all[first] = blank(open);
      if (close !== -1) all[close] = blank(all[close]!);
    }
    all.forEach((t, i) => {
      if (t.kind !== "close") return;
      push(this.closes, t.tag, i);
      push(this.closesAnyCase, t.tag.toLowerCase(), i);
    });
    const frame: Frame = { name: "", tag: "", where: "top", up: null };
    const { children } = this.children(frame, 0);
    // After `<Email …/>` too: nothing goes in front of it, or into it.
    const from = email?.open.to ?? 0;
    const root: CodeNode = {
      kind: "container",
      name: "",
      from: 0,
      to: this.code.length,
      openTo: from,
      closeFrom: email?.close?.from ?? this.code.length,
      attrs: {},
      children,
      pieces: [],
      tokens: [0, all.length - 1],
    };
    this.problems.sort((a, b) => a.from - b.from);
    return {
      code: this.code,
      tokens: all,
      root,
      email,
      problems: this.problems,
      asText: this.asText,
      named: this.named,
    };
  }

  private say(token: number, kind: CodeProblem["kind"], message: string): CodeProblem {
    const t = this.tokens[token]!;
    // Mark `<Section`, not the whole tag with its settings.
    const to = t.kind === "open" ? Math.min(t.to, t.from + 1 + Math.max(1, t.tag.length)) : t.to;
    const problem: CodeProblem = { kind, from: t.from, to, message };
    this.problems.push(problem);
    this.named.add(token);
    return problem;
  }

  private drop(problem: CodeProblem): void {
    const at = this.problems.indexOf(problem);
    if (at !== -1) this.problems.splice(at, 1);
  }

  private real(i: number): boolean {
    return isRealTag(this.code, this.tokens[i]!);
  }

  /** An opening or closing tag of one of ours, written as we write it. */
  private ours(t: CodeToken): boolean {
    return t.kind !== "text" && COMPONENTS.has(t.tag);
  }

  private insideOf(frame: Frame | null, tag: string): boolean {
    for (let f = frame; f; f = f.up) if (f.tag === tag) return true;
    return false;
  }

  private children(
    frame: Frame,
    start: number,
  ): { children: CodeNode[]; next: number; close: number | null } {
    const { tokens } = this;
    const children: CodeNode[] = [];
    const strays: number[] = [];
    const misplaced: CodeProblem[] = [];
    // The element inside `frame` that can't be there, or null.
    const place = (i: number, name: string) => {
      const why = whyNot(frame.where, name);
      if (!why) return;
      if (!this.forgiving) throw new Refused();
      misplaced.push(this.say(i, "nesting", why));
    };
    const piece = (from: number, to: number, endless = false) => {
      const at = { from: tokens[from]!.from, to: tokens[to]!.to, endless };
      const last = children.at(-1);
      if (last?.kind === "raw") {
        last.pieces.push(at);
        last.to = at.to;
        last.tokens[1] = to;
        return;
      }
      children.push({
        kind: "raw",
        name: "",
        from: at.from,
        to: at.to,
        openTo: at.from,
        closeFrom: null,
        attrs: {},
        children: [],
        pieces: [at],
        tokens: [from, to],
      });
    };
    const done = (next: number, close: number | null) => {
      if (close === null && frame.tag) {
        // Never closed: that is the mistake, not what then sits in it.
        misplaced.forEach((p) => this.drop(p));
        const typo = [...strays].reverse().find((i) => /^[A-Z]/.test(tokens[i]!.tag));
        if (typo !== undefined) {
          this.say(typo, "stray", `</${tokens[typo]!.tag}> should be </${frame.tag}>.`);
        } else this.say(start - 1, "unclosed", `<${frame.tag}> is never closed.`);
      } else if (this.forgiving) {
        for (const i of strays) this.nothingToClose(i);
      }
      return { children, next, close };
    };

    let i = start;
    while (i < tokens.length) {
      const t = tokens[i]!;
      if (t.blank) {
        i++;
        continue;
      }
      if (t.kind === "close") {
        if (frame.tag && t.tag === frame.tag) return done(i + 1, i);
        if (this.forgiving && this.insideOf(frame.up, t.tag)) return done(i, null);
        place(i, "");
        if (this.real(i)) strays.push(i);
        piece(i, i);
        i++;
        continue;
      }
      if (t.kind === "text") {
        place(i, "");
        piece(i, i);
        i++;
        continue;
      }
      const name = componentOf(t);
      if (!name) {
        place(i, "");
        const end = this.rawElement(frame, i);
        piece(i, end.last, end.endless);
        i = end.last + 1;
        continue;
      }
      if (this.forgiving) {
        // A second <Column> or <Branch> where the first is still open: the
        // first was never closed.
        const owner = t.tag === "Column" ? "row" : t.tag === "Branch" ? "branches" : null;
        if (owner && frame.where !== owner) {
          for (let f: Frame | null = frame.up; f; f = f.up)
            if (f.where === owner) return done(i, null);
        }
      }
      place(i, name);
      if (CONTAINERS.has(t.tag)) {
        const read = this.container(frame, i);
        children.push(read.node);
        i = read.next;
        continue;
      }
      const read = this.leaf(frame, i, name);
      children.push(read.node);
      i = read.next;
    }
    if (frame.tag && !this.forgiving) throw new Refused();
    return done(i, null);
  }

  private container(frame: Frame, i: number): { node: CodeNode; next: number } {
    const t = this.tokens[i]!;
    if (t.tag === "Loop" && !(typeof t.attrs.each === "string" && t.attrs.each.trim())) {
      if (!this.forgiving) throw new Refused();
      this.say(i, "nesting", '<Loop> needs its list, like each="items".');
    }
    const node: CodeNode = {
      kind: "container",
      name: t.tag,
      from: t.from,
      to: t.to,
      openTo: t.to,
      closeFrom: null,
      attrs: t.attrs,
      children: [],
      pieces: [],
      tokens: [i, i],
    };
    if (t.selfClose) return { node, next: i + 1 };
    const read = this.children(
      { name: t.tag, tag: t.tag, where: this.whereIn(frame, i), up: frame },
      i + 1,
    );
    node.children = read.children;
    if (read.close !== null) {
      node.closeFrom = this.tokens[read.close]!.from;
      node.to = this.tokens[read.close]!.to;
      node.tokens[1] = read.close;
    } else {
      node.to = this.tokens[Math.max(i, read.next - 1)]!.to;
      node.tokens[1] = Math.max(i, read.next - 1);
    }
    return { node, next: read.next };
  }

  /** What an element may hold: a Condition and a Loop hold what their parent may. */
  private whereIn(frame: Frame, i: number): Where {
    const t = this.tokens[i]!;
    if (t.tag === "Section") return "section";
    if (t.tag === "Row") return "row";
    if (t.tag === "Column") return "column";
    if (t.tag === "Condition" && typeof t.attrs.if !== "string") {
      let next = i + 1;
      while (this.tokens[next]?.blank) next++;
      const first = this.tokens[next];
      if (first?.kind === "open" && first.tag === "Branch") return "branches";
    }
    if (frame.where !== "branches") return frame.where;
    let up = frame.up;
    while (up?.where === "branches") up = up.up;
    return up?.where ?? "top";
  }

  private leaf(frame: Frame, i: number, name: string): { node: CodeNode; next: number } {
    const { tokens } = this;
    const t = tokens[i]!;
    const node: CodeNode = {
      kind: "leaf",
      name,
      from: t.from,
      to: t.to,
      openTo: t.to,
      closeFrom: null,
      attrs: t.attrs,
      children: [],
      pieces: [],
      tokens: [i, i],
    };
    if (t.selfClose) return { node, next: i + 1 };
    const text = name === "Code" || name === "Markdown";
    const own = nextFrom(this.closes.get(t.tag), i);
    const end = this.forgiving
      ? this.leafEnd(frame, i, own, text)
      : { last: own, closed: own !== null };
    if (end.last === null) throw new Refused();
    const { last, closed } = end;
    node.to = tokens[last]!.to;
    node.tokens[1] = last;
    if (closed) node.closeFrom = tokens[last]!.from;
    if (text) for (let k = i + 1; k < last + (closed ? 0 : 1); k++) this.asText.add(k);
    return { node, next: last + 1 };
  }

  /** Where a Text, a Button… ends, and what is wrong with it. */
  private leafEnd(
    frame: Frame,
    i: number,
    own: number | null,
    text: boolean,
  ): { last: number; closed: boolean } {
    const { tokens } = this;
    const tag = tokens[i]!.tag;
    // What <Code> and <Markdown> hold is text, tags and all.
    const skip = text && own !== null;
    const open: string[] = [];
    let inner: number | null = null;
    let wrong: number | null = null;
    let stop: number | null = null;
    for (let k = i + 1; k < tokens.length; k++) {
      if (k === own) break;
      const t = tokens[k]!;
      if (t.kind === "text") continue;
      if (t.kind === "open") {
        if (t.tag === tag && COMPONENTS.has(tag)) {
          stop = k;
          break;
        }
        if (skip || !this.ours(t)) continue;
        inner ??= k;
        if (!t.selfClose) open.push(t.tag);
        continue;
      }
      if (skip) continue;
      const at = open.lastIndexOf(t.tag);
      if (at !== -1) {
        open.length = at;
        continue;
      }
      if (this.insideOf(frame, t.tag)) {
        stop = k;
        break;
      }
      if (/^[A-Z]/.test(t.tag)) wrong ??= k;
    }
    if (stop === null && own !== null) {
      if (inner !== null) this.say(inner, "nesting", cantGoInside(tokens[inner]!.tag, tag));
      else if (wrong !== null) this.nothingToClose(wrong);
      return { last: own, closed: true };
    }
    if (wrong !== null && (inner === null || wrong < inner)) {
      this.say(wrong, "stray", `</${tokens[wrong]!.tag}> should be </${tag}>.`);
      return { last: wrong, closed: true };
    }
    this.say(i, "unclosed", `<${tag}> is never closed.`);
    let next = Math.min(inner ?? tokens.length, stop ?? tokens.length);
    while (next - 1 > i && tokens[next - 1]!.blank) next--;
    return { last: next - 1, closed: false };
  }

  /** Where an element of raw HTML ends. */
  private rawElement(frame: Frame, i: number): { last: number; endless: boolean } {
    const { tokens } = this;
    const t = tokens[i]!;
    if (t.selfClose) return { last: i, endless: false };
    const tag = t.tag.toLowerCase();
    const end = tokens.length - 1;
    const closes = this.closesAnyCase.get(tag);
    const canClose = nextFrom(closes, i) !== null;
    // The parser reads an element nobody closes to the end of the code.
    if (!canClose && !this.forgiving) return { last: end, endless: true };
    let depth = 1;
    let inner: number | null = null;
    let stop: number | null = null;
    const open: string[] = [];
    for (let k = i + 1; k <= end; k++) {
      const n = tokens[k]!;
      if (n.kind === "text") continue;
      if (this.forgiving && this.ours(n)) {
        if (n.kind === "open") {
          inner ??= k;
          if (!canClose) break;
          if (!n.selfClose) open.push(n.tag);
        } else {
          const at = open.lastIndexOf(n.tag);
          if (at !== -1) open.length = at;
          else if (this.insideOf(frame, n.tag)) {
            stop = k;
            break;
          }
        }
      }
      if (n.tag.toLowerCase() !== tag) continue;
      if (n.kind === "open" && !n.selfClose) depth++;
      else if (n.kind === "close") depth--;
      if (depth > 0) continue;
      if (inner !== null)
        this.say(inner, "nesting", cantGoInside(tokens[inner]!.tag, t.tag)).within = t.from;
      return { last: k, endless: false };
    }
    if (!this.forgiving) return { last: end, endless: true };
    if (inner === null && stop === null && !frame.tag) return { last: end, endless: true };
    // It takes blocks with it, or the end of the block around it.
    if (!this.real(i)) {
      this.say(
        i,
        "bracket",
        t.tag.startsWith("!")
          ? `Everything after <${t.tag}> is kept as raw HTML. Remove it.`
          : "Write &lt; for this <.",
      );
      return { last: i, endless: false };
    }
    if (VOID_ELEMENTS.has(tag)) {
      this.say(i, "unclosed", `Close <${t.tag}> with a slash: <${t.tag} />.`);
      return { last: i, endless: false };
    }
    this.say(i, "unclosed", `<${t.tag}> is never closed.`);
    let next = Math.min(inner ?? end + 1, stop ?? end + 1);
    while (next - 1 > i && tokens[next - 1]!.blank) next--;
    return { last: next - 1, endless: false };
  }

  private nothingToClose(i: number): void {
    const { tag } = this.tokens[i]!;
    // Raw HTML's own closing tags are checked with the HTML around them.
    if (/^[A-Z]/.test(tag)) this.say(i, "stray", `</${tag}> has nothing to close.`);
  }
}

function push<K>(map: Map<K, number[]>, key: K, value: number): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** The first of the ascending `list` after `i`, or null. */
function nextFrom(list: number[] | undefined, i: number): number | null {
  if (!list) return null;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! > i) hi = mid;
    else lo = mid + 1;
  }
  return list[lo] ?? null;
}

/** Why `name` ("": raw HTML or words) can't go there, or null. */
function whyNot(where: Where, name: string): string | null {
  if (where === "row")
    return name === "Column" ? null : "Only a <Column> goes straight into a <Row>.";
  if (where === "branches")
    return name === "Branch" ? null : "In this <Condition>, everything goes into a <Branch>.";
  if (name === "Column") return "A <Column> only goes into a <Row>.";
  if (name === "Branch") return "A <Branch> only goes into a <Condition>.";
  if (name === "Row" && where !== "top")
    return `A <Row> can't go into a <${where === "section" ? "Section" : "Column"}>.`;
  if (name === "Section" && where === "column") return "A <Section> can't go into a <Column>.";
  return null;
}

/** Whether `name` may sit in a container of this kind of place. */
export const fits = (where: Where, name: string): boolean => whyNot(where, name) === null;

/** What a container holds, from the containers around it (outermost first). */
export function placeIn(path: readonly CodeNode[]): Where {
  for (let i = path.length - 1; i > 0; i--) {
    const node = path[i]!;
    if (node.name === "Section") return "section";
    if (node.name === "Row") return "row";
    if (node.name === "Column") return "column";
    if (node.name === "Condition" && i === path.length - 1 && node.children[0]?.name === "Branch")
      return "branches";
  }
  return "top";
}

function cantGoInside(inner: string, outer: string): string {
  const say = `<${inner}> can't go inside <${outer}>.`;
  return inner === "Link" && COMPONENTS.has(outer) ? `${say} Write <a href="…">.` : say;
}

/** The component someone meant by `tag`, or undefined. */
export function componentLike(tag: string): string | undefined {
  const same = COMPONENT_NAMES.find((n) => n.toLowerCase() === tag.toLowerCase());
  return same ?? closest(tag, [...COMPONENT_NAMES]);
}
