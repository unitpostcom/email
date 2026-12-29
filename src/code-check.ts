// The basic mistakes in Code mode's text, in plain words and with their place:
// a tag never closed or closed wrongly, a quote or `{{` left open, a component
// we don't have. Advice for whoever types: the parser (codec.ts) alone decides
// whether the code is taken, and the template language whether it is saved.
// What it says about `{{ }}` and `{% %}` comes from the check a save runs
// (document-logic.ts), so the two can't disagree.
//
// The rule it is held to: silent on valid code (code-check.test.ts).

import { componentOf, resolveKnownTag } from "./codec";
import {
  COMPONENT_NAMES,
  componentLike,
  isRealTag,
  readAttrs,
  readBrokenCode,
  readCode,
  readTokens,
  VOID_ELEMENTS,
  type CodeNode,
  type CodeProblem,
  type CodeToken,
  type CodeTree,
} from "./code-tree";
import { checkDocumentLogic } from "./document-logic";
import { usesTemplateLogic } from "./fill";
import { LOGIC_AROUND_ITEMS } from "./nesting-errors";
import type { Block, ColumnBlock, EmailDocument } from "./schema";
import {
  compileTemplate,
  decodeTagEntities,
  hasTemplateSyntax,
  TemplateError,
} from "./template-language";
import { findClose, locator } from "./template-language/lexer";

export type CodeIssue = {
  /** What to mark in the code; both 0 when the place isn't known. */
  from: number;
  to: number;
  /** Counted from 1; null when the place isn't known. */
  line: number | null;
  message: string;
};

const MAX_ISSUES = 50;

/**
 * What is wrong with `code`. `read`: the document it parses to, or the
 * parser's own words when it doesn't.
 */
export function checkCode(
  code: string,
  read: { doc: EmailDocument } | { error: string },
): CodeIssue[] {
  const tokens = readTokens(code);
  const broken = brokenTag(code, tokens);
  let found: (CodeProblem & { opens?: number; like?: string })[];
  if (broken) {
    // Past a quote or a bracket left open the tags aren't what they look like,
    // so nothing else is said until it is closed.
    found = [broken];
  } else {
    const tree = readBrokenCode(code, tokens);
    found = [
      ...tree.problems,
      ...unknownComponents(tree),
      ...readAsOurs(tree),
      ...unbalancedHtml(tree),
      ...quotesInQuotes(tree),
      ...oneBrace(tree),
      ...betweenItems(tree),
      ...("error" in read ? wordsAsSettings(tree) : []),
      ...("doc" in read ? languageProblems(tree, read.doc) : openVariables(tree)),
    ];
  }
  const at = locator(code);
  const seen = new Set<string>();
  const cut = found.filter((p) => p.kind === "quote" && p !== broken);
  const unknown = new Set(found.filter((p) => p.kind === "unknown").map((p) => p.from));
  const misspelt = found.filter((p) => p.like);
  const issues = found
    .sort((a, b) => a.from - b.from || a.to - b.to)
    // A value cut short by a quote: its `{{` was closed, further on.
    .filter((p) => p.kind !== "variable" || !cut.some((q) => q.opens === p.from))
    // The text around such a link can't be read either, for that reason alone.
    .filter((p) => p.kind !== "language" || !cut.some((q) => p.from <= q.from && q.to <= p.to))
    // `<If><Text>…`: the unknown <If> is the mistake, not what sits in it.
    .filter((p) => p.within === undefined || !unknown.has(p.within))
    // `<Buton>…</Button>`: one name misspelt, not also a tag left open and a
    // closing tag too many.
    .filter((p) => p.kind !== "unclosed" || !unknown.has(p.from))
    .filter((p) => {
      if (p.kind !== "stray") return true;
      const opened = misspelt.findIndex(
        (q) => q.from < p.from && code.startsWith(`</${q.like}`, p.from),
      );
      if (opened !== -1) misspelt.splice(opened, 1);
      return opened === -1;
    })
    .filter((p) => {
      const key = `${p.from}:${p.message}`;
      return !seen.has(key) && seen.add(key);
    })
    .slice(0, MAX_ISSUES)
    .map(({ from, to, message }): CodeIssue => ({ from, to, line: at(from).line, message }));
  if ("error" in read && !found.some((p) => STOPS_THE_PARSER.has(p.kind) && !p.opens))
    issues.unshift({ from: 0, to: 0, line: null, message: read.error });
  return issues;
}

/**
 * Why `code`, as it stands, takes blocks out of the email: a tag, quote or
 * comment still being typed makes one piece of HTML of everything after it, and
 * so does anything in front of <Email>. The parser takes such code; an editor
 * holds on to the last email that was whole instead. Null when nothing is lost.
 */
export function hidesBlocks(code: string): string | null {
  const tokens = readTokens(code);
  const broken = brokenTag(code, tokens);
  if (broken) return broken.message;
  const tree = readBrokenCode(code, tokens);
  const open = tree.problems.find((p) => p.kind === "unclosed");
  if (open) return open.message;
  if (tokens.some((t, i) => misplacedEmail(tree, t, i))) return EMAIL_FIRST;
  const takesBlocks = (node: CodeNode): CodeNode["pieces"][number] | null => {
    const piece = node.pieces.find(
      (p) => p.endless && node.kind === "raw" && OUR_TAG.test(code.slice(p.from + 1, p.to)),
    );
    if (piece) return piece;
    for (const child of node.children) {
      const found = takesBlocks(child);
      if (found) return found;
    }
    return null;
  };
  const taken = takesBlocks(tree.root);
  const tag = taken && /^<([A-Za-z][\w-]*)/.exec(code.slice(taken.from, taken.to))?.[1];
  return taken ? `<${tag}> is never closed.` : null;
}

const EMAIL_FIRST = "Put <Email> first, around everything else.";

/** An <Email> with something in front of it, which makes it plain HTML. */
const misplacedEmail = (tree: CodeTree, t: CodeToken, i: number) =>
  !tree.email && t.kind === "open" && t.tag === "Email" && !tree.asText.has(i);

const STOPS_THE_PARSER: ReadonlySet<CodeProblem["kind"]> = new Set([
  "bracket",
  "comment",
  "nesting",
  "quote",
  "setting",
  "stray",
  "unclosed",
]);

// ---- A tag that doesn't end where it seems to --------------------------------

/** The first tag, quote or comment left open, which hides what comes after it. */
function brokenTag(code: string, tokens: readonly CodeToken[]): CodeProblem | null {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === "text") {
      const found = t.blank ? null : brokenText(code, t);
      if (found) return found;
      continue;
    }
    const found = isRealTag(code, t) ? brokenAttributes(code, t) : looseBracket(code, t);
    if (found) return found;
    if (t.kind === "open" && !t.selfClose) i = endOfText(tokens, i) ?? i;
  }
  return null;
}

// The last closing tag of each name, as written and in lower case: thousands of
// <Code> left open don't each read to the end.
const lastCloses = new WeakMap<readonly CodeToken[], Map<string, number>>();
function lastClose(tokens: readonly CodeToken[], name: string): number {
  let last = lastCloses.get(tokens);
  if (!last) {
    last = new Map();
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t.kind === "close") last.set(t.tag, i).set(t.tag.toLowerCase(), i);
    }
    lastCloses.set(tokens, last);
  }
  return last.get(name) ?? -1;
}

/** The closing tag of an element whose content isn't tags (a code sample, CSS). */
function endOfText(tokens: readonly CodeToken[], i: number): number | null {
  const { tag } = tokens[i]!;
  const known = resolveKnownTag(tag);
  const lower = tag.toLowerCase();
  const text = known === "Code" || known === "Markdown";
  if (!text && lower !== "style" && lower !== "script") return null;
  if (lastClose(tokens, text ? tag : lower) < i) return null;
  for (let k = i + 1; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.kind === "close" && (text ? t.tag === tag : t.tag.toLowerCase() === lower)) return k;
  }
  return null;
}

function brokenText(code: string, t: CodeToken): CodeProblem | null {
  const words = code.slice(t.from, t.to);
  if (words.startsWith("<!--")) {
    return words.endsWith("-->") && words.length >= 7
      ? null
      : {
          kind: "comment",
          from: t.from,
          to: t.from + 4,
          message: "This comment never ends. Add -->.",
        };
  }
  // The end of the code, with a tag that has no `>`.
  const name = /^<\/?[A-Za-z][\w-]*/.exec(words)?.[0];
  return name ? noBracket(t.from, name) : null;
}

const noBracket = (from: number, name: string): CodeProblem => ({
  kind: "bracket",
  from,
  to: from + name.length,
  message: `${name} needs a > at its end.`,
});

const OUR_TAG = new RegExp(`</?(?:Email|${COMPONENT_NAMES.join("|")})\\b`);

function looseBracket(code: string, t: CodeToken): CodeProblem | null {
  if (code[t.from + 1] === "!") return null;
  // `<3 you</Text>`: read as a tag, up to the end of the next one. In raw HTML
  // that changes nothing, as long as it is HTML it runs into.
  return OUR_TAG.test(code.slice(t.from + 1, t.to))
    ? { kind: "bracket", from: t.from, to: t.from + 1, message: "Write &lt; for this <." }
    : null;
}

function brokenAttributes(code: string, t: CodeToken): CodeProblem | null {
  const raw = code.slice(t.from, t.to);
  const ours = t.kind === "open" && componentOf(t) !== null;
  const name = /^<\/?[A-Za-z][\w-]*/.exec(raw)![0];
  let quote: { mark: string; at: number } | null = null;
  const openQuote = (at: number): CodeProblem => ({
    kind: "quote",
    from: t.from + at,
    to: t.from + at + 1,
    message: "This quote is never closed.",
  });
  for (let i = name.length; i < raw.length - 1; i++) {
    const ch = raw[i]!;
    // In HTML a `{{ … }}` is read whole, its quotes too. In our own tags a
    // value ends at the first quote (quotesInQuotes says so).
    if (!ours && ch === "{" && (raw[i + 1] === "{" || raw[i + 1] === "%")) {
      const close = findClose(raw, i + 2, raw[i + 1] === "{" ? "}}" : "%}");
      if (close !== -1) {
        i = close + 1;
        continue;
      }
    }
    if (!quote) {
      if (ch === "<") return noBracket(t.from, name);
      if (ch === '"' || ch === "'") quote = { mark: ch, at: i };
      continue;
    }
    if (ch !== quote.mark) continue;
    const value = raw.slice(quote.at + 1, i);
    const next = raw[i + 1]!;
    const opened = /[=:({[,]\s*$/.test(raw.slice(Math.max(0, quote.at - 8), quote.at));
    // `href="https://x.com>Buy</Button> <Text color="`: the value ran on into
    // the next tag, and what follows its last quote is no longer an attribute.
    if (/<\/?[A-Za-z]/.test(value) && (!opened || !/[\s/>})\],]/.test(next)))
      return openQuote(quote.at);
    // `href="https://x.com color="red"`.
    if (/\s[\w-]+=$/.test(value) && !/[\s/>})\],]/.test(next)) return openQuote(quote.at);
    quote = null;
  }
  return quote ? openQuote(quote.at) : null;
}

/** `href="{{ url | append: "?a=1" }}"` on one of ours: the value ends at the second quote. */
const FORMATTED = new Set(["Text", "Heading", "List"]);

function quotesInQuotes(tree: CodeTree): (CodeProblem & { opens: number })[] {
  const { code, tokens } = tree;
  const out: (CodeProblem & { opens: number })[] = [];
  // A link in a text is read like a setting. In raw HTML the tag is filled in
  // first, so its quotes are fine.
  let text: string | null = null;
  const ours = tokens.filter((t, i) => {
    if (t.kind === "close" && t.tag === text) text = null;
    if (t.kind !== "open" || tree.asText.has(i)) return false;
    const known = componentOf(t);
    if (known) {
      if (FORMATTED.has(known) && !t.selfClose) text ??= t.tag;
      return true;
    }
    return text !== null && t.tag.toLowerCase() === "a";
  });
  for (const t of tree.email ? [tree.email.open, ...ours] : ours) {
    for (const attr of readAttrs(code, t) ?? []) {
      if (!attr.value) continue;
      const value = code.slice(...attr.value);
      const open = Math.max(value.lastIndexOf("{{"), value.lastIndexOf("{%"));
      if (open === -1 || findClose(value, open + 2, value[open + 1] === "{" ? "}}" : "%}") !== -1)
        continue;
      const mark = code[attr.value[1]];
      // Where a text is due: `| default:`, `==`, `contains`.
      if (!/(?:[:,([=<>]|\bcontains)\s*$/.test(value)) continue;
      if (!code.slice(attr.value[1], t.to).includes(value[open + 1] === "{" ? "}}" : "%}"))
        continue;
      out.push({
        kind: "quote",
        opens: attr.value[0] + open,
        from: attr.value[1],
        to: attr.value[1] + 1,
        message: `${attr.name} ends at this quote. Inside ${mark}…${mark}, use ${mark === '"' ? "single" : "double"} quotes.`,
      });
    }
  }
  return out;
}

// ---- Tags we don't have --------------------------------------------------------

const IF_WORDS = /^(?:If|Else|ElseIf|ElsIf|Elif|Otherwise|When|Unless|Switch|Case|Show)$/i;
const LOOP_WORDS = /^(?:For|ForEach|Each|Repeat|Map)$/i;

function unknownComponents(tree: CodeTree): (CodeProblem & { like?: string })[] {
  const { code, tokens } = tree;
  const out: (CodeProblem & { like?: string })[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind !== "open" || tree.asText.has(i)) continue;
    const say = (message: string, like?: string) =>
      out.push({ kind: "unknown", from: t.from, to: t.from + 1 + t.tag.length, message, like });
    if (misplacedEmail(tree, t, i)) {
      say(EMAIL_FIRST, "Email");
    } else if (/^(?:loop|condition|branch)$/.test(t.tag)) {
      const name = componentLike(t.tag)!;
      say(`Write <${name}> with a capital ${name[0]}.`);
    } else if (/^[A-Z][A-Za-z0-9]*$/.test(t.tag) && isRealTag(code, t)) {
      if (resolveKnownTag(t.tag) || HTML_ELEMENTS.has(t.tag.toLowerCase())) continue;
      const like = componentLike(t.tag);
      const instead = IF_WORDS.test(t.tag)
        ? ' Use <Condition if="…">.'
        : LOOP_WORDS.test(t.tag)
          ? ' Use <Loop each="…">.'
          : like
            ? ` Did you mean <${like}>?`
            : "";
      say(`There's no <${t.tag}> component.${instead}`, like ?? undefined);
    }
    if (!t.selfClose) i = endOfText(tokens, i) ?? i;
  }
  return out;
}

// `<button>`, `<code>` and `<link />` are HTML's names, and the parser makes our
// blocks of them: the button's own style is lost, and the link says "Link text".
// A `<link>` that loads a file is HTML (isHeadLink).
function readAsOurs(tree: CodeTree): CodeProblem[] {
  const out: CodeProblem[] = [];
  const visit = (node: CodeNode) => {
    const { tag, from, selfClose } = tree.tokens[node.tokens[0]]!;
    const ours = node.kind === "leaf" && tag !== node.name && HTML_ELEMENTS.has(tag.toLowerCase());
    if (ours && (selfClose || node.closeFrom !== null))
      out.push({
        kind: "unknown",
        from,
        to: from + 1 + tag.length,
        message: `<${tag}> becomes our <${node.name}>. To keep it as HTML, put it in a <div>.`,
      });
    node.children.forEach(visit);
  };
  tree.root.children.forEach(visit);
  return out;
}

// What stands between the tags, written as a setting: the parser refuses it.
const BETWEEN_THE_TAGS: Record<string, { setting: string; instead: string }> = {
  List: { setting: "items", instead: "Put each item in <li>…</li>, between <List> and </List>." },
  Text: { setting: "content", instead: "Put the text between <Text> and </Text>." },
  Heading: { setting: "content", instead: "Put the text between <Heading> and </Heading>." },
};

function wordsAsSettings(tree: CodeTree): CodeProblem[] {
  const out: CodeProblem[] = [];
  const visit = (node: CodeNode) => {
    const known = node.kind === "leaf" ? BETWEEN_THE_TAGS[node.name] : undefined;
    const attrs = known ? readAttrs(tree.code, tree.tokens[node.tokens[0]]!) : null;
    const at = attrs?.find((a) => a.name === known!.setting);
    if (at)
      out.push({
        kind: "setting",
        from: at.from,
        to: at.from + at.name.length,
        message: known!.instead,
      });
    node.children.forEach(visit);
  };
  visit(tree.root);
  return out;
}

/** What stands in a <List> outside its items: the parser leaves it out, or refuses a tag. */
function betweenItems(tree: CodeTree): CodeProblem[] {
  const { code, tokens } = tree;
  const out: CodeProblem[] = [];
  const list = (first: number, last: number) => {
    let open: string | null = null;
    for (let i = first + 1; i < last; i++) {
      const t = tokens[i]!;
      if (t.kind === "open" && !t.selfClose && !VOID_ELEMENTS.has(t.tag)) open ??= t.tag;
      else if (t.kind === "close" && t.tag === open) open = null;
      if (t.kind !== "text" || t.blank || open || code.startsWith("<!--", t.from)) continue;
      const words = code.slice(t.from, t.to);
      const tag = /\{%[\s\S]*?%\}/.exec(words);
      const text = tag ? tag[0] : words.trim();
      const from = t.from + words.indexOf(text);
      out.push({
        // The parser stops at a tag, and only leaves words out.
        kind: tag ? "nesting" : "unknown",
        from,
        to: from + text.length,
        message: tag ? LOGIC_AROUND_ITEMS : "Put this in <li>…</li>.",
      });
      if (tag) return;
    }
  };
  const visit = (node: CodeNode) => {
    if (node.kind === "leaf" && node.name === "List" && node.closeFrom !== null)
      list(...node.tokens);
    node.children.forEach(visit);
  };
  tree.root.children.forEach(visit);
  return out;
}

// ---- HTML ------------------------------------------------------------------------

const HTML_ELEMENTS: ReadonlySet<string> = new Set(
  (
    "a abbr acronym address applet area article aside audio b base basefont bdi bdo big " +
    "blockquote body br button canvas caption center cite code col colgroup data datalist dd del " +
    "details dfn dialog dir div dl dt em embed fieldset figcaption figure font footer form frame " +
    "frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend " +
    "li link main map mark marquee menu meta meter nav nobr noframes noscript object ol optgroup " +
    "option output p param picture pre progress q rp rt ruby s samp script search section select " +
    "slot small source span strike strong style sub summary sup svg table tbody td template " +
    "textarea tfoot th thead time title tr track tt u ul var video wbr"
  ).split(" "),
);

// HTML closes these by itself, so leaving out the closing tag is fine.
const CLOSES_ITSELF: ReadonlySet<string> = new Set(
  "body caption colgroup dd dt head html li optgroup option p rp rt tbody td tfoot th thead tr".split(
    " ",
  ),
);

const LIQUID_BRANCH =
  /\{%-?\s*(if|unless|case|elsif|else|when|endif|endunless|endcase)\b(?:[^%]|%(?!\}))*%\}/g;

/** The tags of raw HTML and of formatted text: opened and never closed, or the other way round. */
function unbalancedHtml(tree: CodeTree): CodeProblem[] {
  const out: CodeProblem[] = [];
  const quoted = tagsInQuotes(tree);
  const visit = (node: CodeNode) => {
    const [first, last] = node.tokens;
    if (node.kind === "raw") balance(tree, first, last, CLOSES_ITSELF, quoted, out);
    // An item with no </li> runs into the next one.
    else if (node.name === "List")
      balance(tree, first + 1, inside(tree, node), NOTHING, quoted, out);
    else if (node.name === "Text" || node.name === "Heading")
      balance(tree, first + 1, inside(tree, node), CLOSES_ITSELF, quoted, out);
    node.children.forEach(visit);
  };
  visit(tree.root);
  return out;
}

const NOTHING: ReadonlySet<string> = new Set();

/** The tags in a text of the template language: `{{ note | default: "<b>None</b>" }}`. */
function tagsInQuotes(tree: CodeTree): ReadonlySet<number> {
  const { code, tokens } = tree;
  const out = new Set<number>();
  let unclosed = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind !== "text" || t.blank) continue;
    // In this text only: from the start of the code each time, a long email took seconds.
    const text = code.slice(t.from, t.to);
    const last = Math.max(text.lastIndexOf("{{"), text.lastIndexOf("{%"));
    if (last === -1) continue;
    const at = t.from + last;
    const close = findClose(code, at + 2, code[at + 1] === "{" ? "}}" : "%}");
    // Each search that finds nothing read to the end: with this many, the first
    // ones are what gets named.
    if (close === -1 && ++unclosed === 100) break;
    if (close === -1 || close < t.to) continue;
    let quote = "";
    let from = at + 2;
    while (i + 1 < tokens.length && tokens[i + 1]!.from < close) {
      const next = tokens[++i]!;
      for (const ch of code.slice(from, next.from))
        if (quote ? ch === quote : ch === '"' || ch === "'") quote = quote ? "" : ch;
      from = next.from;
      if (quote && next.kind !== "text") out.add(i);
    }
  }
  return out;
}
const inside = (tree: CodeTree, node: CodeNode) =>
  node.closeFrom === null ? node.tokens[1] : node.tokens[1] - 1;

/**
 * The tokens from `first` to `last`, with the tags a loose `<` ran into:
 * `{% if total < 5 %}…</div>` is one token to the parser and keeps its text,
 * so the `</div>` in it still counts. `at`: each one's own token in the code.
 */
function htmlTokens(
  tree: CodeTree,
  first: number,
  last: number,
): { tokens: CodeToken[]; at: number[] } {
  const { code } = tree;
  const tokens: CodeToken[] = [];
  const at: number[] = [];
  const add = (list: readonly CodeToken[], own: number | null, depth = 0) =>
    list.forEach((t, i) => {
      const place = own ?? first + i;
      const plain = t.kind === "text" || isRealTag(code, t) || code[t.from + 1] === "!";
      // `<<<<…`: enough is enough.
      if (plain || depth > 20) {
        tokens.push(t);
        at.push(place);
        return;
      }
      const from = t.from + 1;
      const inner = readTokens(code.slice(from, t.to));
      add(
        inner.map((x) => ({ ...x, from: x.from + from, to: x.to + from })),
        place,
        depth + 1,
      );
    });
  add(tree.tokens.slice(first, last + 1), null);
  return { tokens, at };
}

type OpenTag = { tag: string; written: string; token: number };

function balance(
  tree: CodeTree,
  first: number,
  last: number,
  closesItself: ReadonlySet<string>,
  quoted: ReadonlySet<number>,
  out: CodeProblem[],
): void {
  const { code } = tree;
  const { tokens, at: place } = htmlTokens(tree, first, last);
  let open: OpenTag[] = [];
  // `{% if a %}<div class="a">{% else %}<div class="b">{% endif %}…</div>`:
  // one of the two is sent, so each branch starts from what was open before it.
  const branches: OpenTag[][] = [];
  // Closed out of order and named once already.
  const named = new Map<string, number>();
  const unclosed = (t: OpenTag, before?: string) => {
    const token = tokens[t.token]!;
    if (tree.named.has(place[t.token]!)) return;
    if (before !== undefined) named.set(t.tag, (named.get(t.tag) ?? 0) + 1);
    out.push({
      kind: "unclosed",
      from: token.from,
      to: token.from + 1 + token.tag.length,
      message: `<${t.written}> is never closed.`,
    });
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === "text") {
      if (t.blank) continue;
      const words = code.slice(t.from, t.to);
      if (words.startsWith("<!--") || !words.includes("{%")) continue;
      for (const m of words.matchAll(LIQUID_BRANCH)) {
        if (m[1] === "if" || m[1] === "unless" || m[1] === "case") branches.push([...open]);
        else if (m[1]!.startsWith("end")) branches.pop();
        else if (branches.length) open = [...branches.at(-1)!];
      }
      continue;
    }
    if (!isRealTag(code, t) || quoted.has(place[i]!)) continue;
    const tag = t.tag.toLowerCase();
    if (VOID_ELEMENTS.has(tag)) continue;
    if (t.kind === "open") {
      if (t.selfClose) continue;
      const end = endOfText(tokens, i);
      if (end !== null) {
        i = end;
        continue;
      }
      // A new <li> or <p> ends the one before it.
      if (closesItself.has(tag) && open.at(-1)?.tag === tag) open.pop();
      open.push({ tag, written: t.tag, token: i });
      continue;
    }
    const at = open.map((o) => o.tag).lastIndexOf(tag);
    if (at === -1) {
      const times = named.get(tag) ?? 0;
      if (times > 0) named.set(tag, times - 1);
      else if (!CLOSES_ITSELF.has(tag) && !tree.named.has(place[i]!))
        out.push({
          kind: "stray",
          from: t.from,
          to: t.to,
          message: `</${t.tag}> has nothing to close.`,
        });
      continue;
    }
    for (const o of open.splice(at).slice(1)) if (!closesItself.has(o.tag)) unclosed(o, tag);
  }
  for (const o of open) if (!closesItself.has(o.tag)) unclosed(o);
}

// ---- {{ }} and {% %} ---------------------------------------------------------------

const neverClosed = (from: number, open: string): CodeProblem => ({
  kind: "variable",
  from,
  to: from + 2,
  message: `${open} is never closed. Add ${open === "{{" ? "}}" : "%}"}.`,
});

/** Where a setting's value stands. Written twice, the last one counts. */
const settingAt = (code: string, tag: Parameters<typeof readAttrs>[1], name: string) =>
  readAttrs(code, tag)
    ?.filter((a) => a.name === name)
    .at(-1)?.value ?? null;

const previewText = ({ code, email }: CodeTree): [number, number] | null =>
  email && settingAt(code, email.open, "preview-text");

/** The stretches of the code a `{{` is read in: words, and what stands in quotes in a tag. */
function* readStretches(tree: CodeTree): Generator<[number, number]> {
  const { code, tokens } = tree;
  const preview = previewText(tree);
  if (preview) yield preview;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === "text") {
      if (!t.blank && !code.startsWith("<!--", t.from)) yield [t.from, t.to];
      continue;
    }
    if (t.kind === "close" || !isRealTag(code, t)) continue;
    if (componentOf(t) === null) yield [t.from, t.to];
    else for (const a of readAttrs(code, t) ?? []) if (a.value) yield a.value;
    // Code shown to a reader, and CSS, hold braces of their own.
    if (!t.selfClose && componentOf(t) !== "Markdown") i = endOfText(tokens, i) ?? i;
  }
}

/** `{{ first_name` with no `}}`, where the language itself doesn't say so. */
function openVariables(tree: CodeTree): CodeProblem[] {
  const out: CodeProblem[] = [];
  for (const [from, to] of readStretches(tree)) {
    const words = tree.code.slice(from, to);
    for (let at = words.indexOf("{{"); at !== -1; at = words.indexOf("{{", at + 2)) {
      const name = /^\{\{\{?\s*[A-Za-z_][\w.]*/.exec(words.slice(at, at + 200));
      if (!name) continue;
      const rest = words.slice(at + name[0].length);
      const end = rest.search(/[{}<\n]/);
      if (end === -1 || !rest.startsWith("}}", end)) out.push(neverClosed(from + at, "{{"));
    }
  }
  return out;
}

/** `{ first_name }}`: one brace short. */
function oneBrace(tree: CodeTree): CodeProblem[] {
  const out: CodeProblem[] = [];
  for (const [from, to] of readStretches(tree)) {
    const words = tree.code.slice(from, to);
    for (const m of words.matchAll(/(?<![{\w$])\{\s*([A-Za-z_][\w.]*)\s*\}\}(?!\})/g))
      out.push({
        kind: "variable",
        from: from + m.index,
        to: from + m.index + m[0].length,
        message: `Write two braces: {{ ${m[1]} }}.`,
      });
  }
  return out;
}

type AnyBlock = Block | ColumnBlock;

function blocksInOrder(blocks: readonly AnyBlock[], out: AnyBlock[] = []): AnyBlock[] {
  for (const b of blocks) {
    out.push(b);
    if (b.type === "section" || b.type === "column" || b.type === "loop")
      blocksInOrder(b.children as AnyBlock[], out);
    else if (b.type === "row") blocksInOrder(b.columns, out);
    else if (b.type === "condition")
      for (const branch of b.branches) blocksInOrder(branch.children as AnyBlock[], out);
  }
  return out;
}

function nodesInOrder(nodes: readonly CodeNode[], out: CodeNode[] = []): CodeNode[] {
  for (const n of nodes) {
    // A <Branch> is part of its Condition, not a block.
    if (n.name !== "Branch") out.push(n);
    nodesInOrder(n.children, out);
  }
  return out;
}

/** Each block's place in the code it was read from, by id; null when the two don't match. */
export function blockPlaces(tree: CodeTree, doc: EmailDocument): Map<string, CodeNode> | null {
  const blocks = blocksInOrder(doc.blocks);
  const nodes = nodesInOrder(tree.root.children);
  if (blocks.length !== nodes.length) return null;
  const out = new Map<string, CodeNode>();
  for (let i = 0; i < blocks.length; i++) {
    const name = nodes[i]!.kind === "raw" ? "html" : nodes[i]!.name.toLowerCase();
    if (blocks[i]!.type !== name) return null;
    out.set(blocks[i]!.id, nodes[i]!);
  }
  return out;
}

/** Where the block `id` of `doc` ends in `code`, the code it was read from; null when it isn't there. */
export function blockEnd(code: string, doc: EmailDocument, id: string): number | null {
  const tree = readCode(code);
  return (tree && blockPlaces(tree, doc)?.get(id)?.to) ?? null;
}

/** What a save would refuse in the tags, each with its place. */
function languageProblems(broken: CodeTree, doc: EmailDocument): CodeProblem[] {
  if (!usesTemplateLogic(doc)) return openVariables(broken);
  const { code } = broken;
  if (!hasTemplateSyntax(code) && !/<(?:Loop|Condition)\b/.test(code)) return [];
  const tree = readCode(code);
  if (!tree) return [];
  const preview = previewText(tree);
  // A preview text set outside the code has its own field, and its own message.
  const { problems } = checkDocumentLogic(preview ? doc : { ...doc, previewText: "" });
  const places = problems.length > 0 ? blockPlaces(tree, doc) : null;
  return problems.flatMap((p): CodeProblem[] => {
    const node = p.blockId ? places?.get(p.blockId) : undefined;
    const range = node ? rangeOf(tree, node, p.field) : p.field === "previewText" ? preview : null;
    if (!node && !range) return [];
    const at = placeOf(code, node, range, p.field);
    if (at.open) return [neverClosed(at.from, at.open)];
    return [{ kind: "language", from: at.from, to: at.to, message: inCodeWords(p.error.message) }];
  });
}

function inCodeWords(message: string): string {
  // It is closed (see placeOf), and its pieces aren't: an HTML tag in its quotes.
  if (/^"\{[{%]" is never closed/.test(message))
    return "Formatting (bold, a link, a color) cuts this tag in two. Give the whole tag one formatting.";
  return message.replace(
    / Each block \(in a Simple email, each line\) is read on its own:.*$/,
    " Both tags go in the same block.",
  );
}

/** Where in its block a problem is. `open`: the `{{` or `{%` there is never closed. */
function placeOf(
  code: string,
  node: CodeNode | undefined,
  range: [number, number] | null,
  field: string,
): { from: number; to: number; open?: string } {
  const from = node?.from ?? range![0];
  const fallback = { from, to: from + 1 + (node?.name.length ?? 0) };
  if (!range) return fallback;
  if (/^(?:each|as|branches\[\d+\]\.if)$/.test(field)) return { from: range[0], to: range[1] };
  const source = code.slice(...range);
  const at = firstError(source);
  if (at === null) return field === "html" ? fallback : { from: range[0], to: range[1] };
  const closer = source[at + 1] === "{" ? "}}" : "%}";
  const close = findClose(source, at + 2, closer);
  // What stands in quotes is a value: `{{ note | default: "<b>None</b>" }}`.
  const inner = close === -1 ? "" : source.slice(at + 2, close).replace(/"[^"]*"|'[^']*'/g, "");
  const start = range[0] + at;
  if (close === -1 || inner.includes("{{") || inner.includes("{%") || /<\/?[A-Za-z]/.test(inner))
    return { from: start, to: start + 2, open: source.slice(at, at + 2) };
  return { from: start, to: range[0] + close + 2 };
}

/** Where the first tag that doesn't parse starts in `source`, or null. */
function firstError(source: string): number | null {
  const read = decodeTagEntities(source);
  try {
    compileTemplate(read);
    return null;
  } catch (err) {
    if (!(err instanceof TemplateError) || !err.location) return null;
    let from = 0;
    for (let line = 1; line < err.location.line; line++) from = read.indexOf("\n", from) + 1;
    const end = from + err.location.column - 1;
    // The same tag in the text as written: decoding moves columns, not tags.
    const tags = [...read.slice(0, end + 2).matchAll(/\{\{|\{%/g)].length;
    return [...source.matchAll(/\{\{|\{%/g)][tags - 1]?.index ?? null;
  }
}

function rangeOf(tree: CodeTree, node: CodeNode, field: string): [number, number] | null {
  const { code, tokens } = tree;
  const attr = (of: CodeNode, name: string) => settingAt(code, tokens[of.tokens[0]]!, name);
  const branch = /^branches\[(\d+)\]\.if$/.exec(field);
  if (branch) return attr(node, "if") ?? attr(node.children[Number(branch[1])] ?? node, "if");
  if (field === "html") return [node.from, node.to];
  if (field === "backgroundImage") {
    const value = readAttrs(code, tokens[node.tokens[0]]!)
      ?.filter((a) => a.name === "background-image")
      .at(-1);
    // The address in `={{ src: "…" }}`: those braces are the code's, not a tag's.
    const src =
      value && /(?<![\w-])src\s*:\s*("[^"]*"|'[^']*')/.exec(code.slice(value.from, value.to));
    if (!src) return null;
    const to = value.from + src.index + src[0].length - 1;
    return [to - src[1]!.length + 2, to];
  }
  if (["href", "src", "alt", "each", "as"].includes(field)) return attr(node, field);
  if (node.closeFrom === null) return null;
  const item = /^items\[(\d+)\]/.exec(field);
  if (!item) return [node.openTo, node.closeFrom];
  let from = node.openTo;
  for (let i = 0; ; i++) {
    const li = tokens.findIndex(
      (t) => t.from >= from && t.kind === "open" && t.tag.toLowerCase() === "li",
    );
    if (li === -1 || tokens[li]!.from >= node.closeFrom) return [node.openTo, node.closeFrom];
    const close = tokens.findIndex(
      (t, k) => k > li && t.kind === "close" && t.tag.toLowerCase() === "li",
    );
    const to = close === -1 ? node.closeFrom : tokens[close]!.from;
    if (i === Number(item[1])) return [tokens[li]!.to, to];
    from = to;
  }
}
