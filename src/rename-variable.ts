// Renaming a variable everywhere a template reads it: `{{ plan }}` and
// `{{ contact.plan }}` become `{{ tier }}` and `{{ contact.tier }}` when a
// custom field's key changes (Contacts → Custom fields → Rename key, or
// `POST /v1/contact-fields/{id}/rename` with `rewrite_references`).
//
// Each source is rewritten in place, token by token: only a path's first
// name changes (or the name after `contact.`), so filters, fallbacks,
// spacing, whitespace control and everything around a tag stay byte for
// byte. A name a loop declares (`{% for plan in … %}`, a Loop block's `as`)
// would shadow the field inside it, so such a source is left alone and the
// caller is told (`blocked`): renaming there needs a person to decide.
//
// The rewrite reads tags the way the lexer does (findClose skips quoted
// strings; {% raw %} and {% comment %} bodies are never read) and, in an HTML
// block, takes `&quot;` and friends as the quotes the renderer decodes them
// to. Callers check the result with documentReadsVariable before saving.

import { isLogicBlock } from "./logic-blocks";
import type { Block, ColumnChild, EmailDocument, InlineRun, SectionChild } from "./schema";
import { blockBodyEnd, findClose } from "./template-language/lexer";
import { usesTemplateLogic } from "./fill";

// Which forms of the name a rename changes. `bare`: `{{ from }}`, off where
// that name is not the field (a value the send's own data fills).
// `contact`: `{{ contact.from }}`. Both on by default.
export type RenameForms = { bare?: boolean; contact?: boolean };

// Words the language reads as a value or an operator, never as a name
// (expression.ts): a field keyed `empty` is read only as `contact.empty`.
const NOT_A_NAME = new Set([
  "true",
  "false",
  "nil",
  "null",
  "blank",
  "empty",
  "and",
  "or",
  "not",
  "contains",
]);

export type RenameResult = {
  source: string;
  // How many references changed.
  changed: number;
  // Set when the source declares the old name itself (a loop item), so it
  // was left as written.
  blocked?: "shadowed";
};

type Tok = { t: "ident" | "punct" | "other"; v: string; start: number; end: number };

const QUOTE_ENTITIES = ["&quot;", "&#34;", "&#x22;", "&apos;", "&#39;", "&#x27;"];

// The tokens of one expression, with where each starts and ends. Anything it
// doesn't know is skipped, never an error: the parser reports those, and a
// rename only needs the names.
function lexWithPositions(src: string, entities: boolean): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const end = src.indexOf(ch, i + 1);
      const stop = end === -1 ? src.length : end + 1;
      out.push({ t: "other", v: src.slice(i, stop), start: i, end: stop });
      i = stop;
      continue;
    }
    if (entities && ch === "&") {
      const entity = QUOTE_ENTITIES.find((e) => src.startsWith(e, i));
      if (entity) {
        const end = src.indexOf(entity, i + entity.length);
        const stop = end === -1 ? src.length : end + entity.length;
        out.push({ t: "other", v: src.slice(i, stop), start: i, end: stop });
        i = stop;
        continue;
      }
    }
    const num = /^\d+(?:\.\d+)?/.exec(src.slice(i, i + 32));
    if (num) {
      out.push({ t: "other", v: num[0], start: i, end: i + num[0].length });
      i += num[0].length;
      continue;
    }
    const ident = /^[A-Za-z_][\w-]*\??/.exec(src.slice(i, i + 256));
    if (ident) {
      out.push({ t: "ident", v: ident[0], start: i, end: i + ident[0].length });
      i += ident[0].length;
      continue;
    }
    if (src.startsWith("..", i)) {
      // A range's `..` (`(1..n)`): the name after it starts a path.
      out.push({ t: "punct", v: "..", start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (".[]()|:,".includes(ch)) {
      out.push({ t: "punct", v: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    i++;
  }
  return out;
}

// The positions of the names to change in one expression: `from` where a
// path starts with it, and `from` right after a path-starting `contact.`.
function referencePositions(toks: Tok[], from: string, forms: RenameForms = {}): Tok[] {
  const bare = forms.bare !== false && !NOT_A_NAME.has(from);
  const viaContact = forms.contact !== false;
  const hits: Tok[] = [];
  const isRoot = (k: number) => {
    const prev = toks[k - 1];
    const next = toks[k + 1];
    if (prev?.t === "punct" && (prev.v === "." || prev.v === "|")) return false; // a key or a filter
    if (next?.t === "punct" && next.v === ":") return false; // a named argument (limit:)
    return true;
  };
  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k];
    if (tok.t !== "ident" || tok.v !== from) continue;
    if (isRoot(k)) {
      if (bare) hits.push(tok);
      continue;
    }
    if (!viaContact) continue;
    const dot = toks[k - 1];
    const contact = toks[k - 2];
    if (
      dot?.t === "punct" &&
      dot.v === "." &&
      contact?.t === "ident" &&
      contact.v === "contact" &&
      isRoot(k - 2)
    ) {
      hits.push(tok);
    }
  }
  return hits;
}

function replaceAt(src: string, hits: Tok[], to: string): string {
  let out = "";
  let last = 0;
  for (const h of hits) {
    out += src.slice(last, h.start) + to;
    last = h.end;
  }
  return out + src.slice(last);
}

/**
 * A bare expression (a Loop block's list, a Condition branch's test) with
 * `from` renamed to `to`.
 */
export function renameVariableInExpression(
  source: string,
  from: string,
  to: string,
  forms: RenameForms = {},
): RenameResult {
  const hits = referencePositions(lexWithPositions(source, false), from, forms);
  return hits.length
    ? { source: replaceAt(source, hits, to), changed: hits.length }
    : { source, changed: 0 };
}

// The tags whose arguments read data. `for` declares a name first.
const EXPRESSION_TAGS = new Set(["if", "unless", "elsif", "case", "when", "for", "skip"]);

/**
 * A template source (text, a subject, a link, an HTML block) with every
 * `{{ from… }}` / `{{ contact.from… }}` reference renamed. `legacy` (a
 * document saved before template logic): only `{{name}}` outputs are tags
 * there, so `{% … %}` text is left as written. `entities`: an HTML block,
 * where a tag's quotes may be written `&quot;`.
 */
export function renameVariableInSource(
  source: string,
  from: string,
  to: string,
  options: { legacy?: boolean; entities?: boolean } & RenameForms = {},
): RenameResult {
  if (!source.includes("{{") && !source.includes("{%")) return { source, changed: 0 };
  const entities = options.entities === true;
  const forms: RenameForms = { bare: options.bare, contact: options.contact };
  let out = "";
  let last = 0;
  let changed = 0;
  let pos = 0;
  while (pos < source.length) {
    const nextOut = source.indexOf("{{", pos);
    const nextTag = options.legacy ? -1 : source.indexOf("{%", pos);
    const next = nextOut === -1 ? nextTag : nextTag === -1 ? nextOut : Math.min(nextOut, nextTag);
    if (next === -1) break;
    const isOutput = next === nextOut;
    let innerStart = next + 2;
    if (source[innerStart] === "-") innerStart += 1;
    const end = findClose(source, innerStart, isOutput ? "}}" : "%}");
    if (end === -1) break; // never closed: the rest is text
    const innerEnd = source[end - 1] === "-" && end - 1 >= innerStart ? end - 1 : end;
    pos = end + 2;
    let exprStart = innerStart;
    const exprEnd = innerEnd;
    let tagForms = forms;
    if (!isOutput) {
      const inner = source.slice(innerStart, innerEnd);
      const m = /^(\s*)(#|[A-Za-z_]+)(\s*)/.exec(inner);
      if (!m) continue;
      const name = m[2];
      const body = blockBodyEnd(name, source, pos);
      if (body !== undefined) {
        if (body === -1) break;
        pos = body;
        continue;
      }
      if (!EXPRESSION_TAGS.has(name)) continue;
      exprStart = innerStart + m[0].length;
      if (name === "for") {
        const decl = /^([A-Za-z_][\w-]*)(\s+in\b)?/.exec(source.slice(exprStart, exprEnd));
        // Its item shadows the name (or `contact`) for the rest of the text.
        if (
          (decl?.[1] === from && forms.bare !== false) ||
          (decl?.[1] === "contact" && forms.contact !== false)
        ) {
          return { source, changed: 0, blocked: "shadowed" };
        }
        if (decl) exprStart += decl[0].length;
        // `reversed` there is the loop's own word.
        if (from === "reversed") tagForms = { ...forms, bare: false };
      }
    } else if (options.legacy && !/^\s*[\w.]+\s*$/.test(source.slice(innerStart, innerEnd))) {
      continue; // legacy reads only {{name}} / {{dotted.name}}
    }
    const expr = source.slice(exprStart, exprEnd);
    const hits = referencePositions(lexWithPositions(expr, entities), from, tagForms);
    if (!hits.length) continue;
    out += source.slice(last, exprStart) + replaceAt(expr, hits, to);
    last = exprEnd;
    changed += hits.length;
  }
  if (!changed) return { source, changed: 0 };
  return { source: out + source.slice(last), changed };
}

export type DocumentRenameResult = {
  doc: EmailDocument;
  changed: number;
  // Where the old name is declared by the document itself (a loop item), so
  // nothing in the document was changed.
  blocked?: "shadowed";
};

function renameName(name: string, from: string, to: string): string {
  if (name === from) return to;
  if (name.startsWith(`${from}.`)) return to + name.slice(from.length);
  if (name === `contact.${from}`) return `contact.${to}`;
  if (name.startsWith(`contact.${from}.`)) return `contact.${to}${name.slice(8 + from.length)}`;
  return name;
}

// Whether a name may move: `contact.…` names with the `contact` form, the
// rest with the bare one.
function nameMoves(name: string, forms: Required<RenameForms>): boolean {
  return name.startsWith("contact.") ? forms.contact : forms.bare;
}

/**
 * Which forms of `from` read the contact field `from` in this document, so
 * which a rename changes. A name the document declares as the send's own
 * input (`source: "input"`) is never the field (buildTemplateData skips the
 * contact for it), nor is one declared to read another field. `bare: false`
 * (or `contact: false`) leaves every such name as written: in a template a
 * send's own data can fill, that name isn't only the field's.
 *
 * A legacy (v1) document reads the contact only through a declaration with
 * `source: "contact"` (resolveVariablesWithContact): an undeclared
 * `{{ from }}` or `{{ contact.from }}` there comes from the send's data or a
 * campaign fallback, never the field. `{{ contact.from }}` reads it only when
 * declared with `contactField: from` (v1 reads `contactField ?? name`).
 */
export function documentRenameForms(
  doc: EmailDocument,
  from: string,
  options: { bare?: boolean; contact?: boolean } = {},
): Required<RenameForms> {
  const declared = (name: string) => doc.variables.find((v) => v.name === name);
  const bareDecl = declared(from);
  const contactDecl = declared(`contact.${from}`);
  const legacy = !usesTemplateLogic(doc);
  const readsField = (decl: (typeof doc.variables)[number] | undefined, fallback?: string) =>
    decl?.source === "contact" && (decl.contactField ?? fallback) === from;
  const bareIsField = legacy ? readsField(bareDecl, from) : !bareDecl || readsField(bareDecl, from);
  const contactIsField = legacy
    ? readsField(contactDecl)
    : !contactDecl || readsField(contactDecl, from);
  return {
    bare: options.bare !== false && bareIsField,
    contact: options.contact !== false && contactIsField,
  };
}

/**
 * The document with every reference to the variable `from` (and to
 * `contact.from`) renamed to `to`: its text, links, images, HTML, Markdown and
 * code, preview text, Loop lists and Condition tests, the variable runs of a
 * Simple email, its declared variables and its sample data, in the forms
 * documentRenameForms allows. A declaration that reads the field under a
 * name that stays (`{{ plan }}` with `bare: false`) is pointed at the new key
 * instead. A document that declares `from` (or `contact`) as a loop item is
 * returned unchanged with `blocked`.
 */
export function renameDocumentVariable(
  doc: EmailDocument,
  from: string,
  to: string,
  options: { bare?: boolean; contact?: boolean } = {},
): DocumentRenameResult {
  const legacy = !usesTemplateLogic(doc);
  const forms = documentRenameForms(doc, from, options);
  let changed = 0;
  let blocked = false;
  const src = (s: string | undefined, entities = false): string | undefined => {
    if (s === undefined || blocked) return s;
    const r = renameVariableInSource(s, from, to, { legacy, entities, ...forms });
    if (r.blocked) blocked = true;
    changed += r.changed;
    return r.source;
  };
  const expr = (s: string): string => {
    const r = renameVariableInExpression(s, from, to, forms);
    changed += r.changed;
    return r.source;
  };
  const runs = (list: InlineRun[]): InlineRun[] =>
    list.map((run) => {
      const next: InlineRun = { ...run, text: src(run.text) ?? run.text };
      if (run.marks?.link !== undefined) next.marks = { ...run.marks, link: src(run.marks.link) };
      if (run.variable !== undefined && nameMoves(run.variable, forms)) {
        const renamed = renameName(run.variable, from, to);
        if (renamed !== run.variable) {
          next.variable = renamed;
          // The run's text is counted above when it holds the tag itself.
          if (next.text === run.text) changed += 1;
        }
      }
      return next;
    });

  const block = <B extends Block | SectionChild | ColumnChild>(b: B): B => {
    if (blocked) return b;
    if (isLogicBlock(b)) {
      if (b.type === "loop") {
        const as = b.as || "item";
        if ((as === from && forms.bare) || (as === "contact" && forms.contact)) {
          blocked = true;
          return b;
        }
        return { ...b, each: expr(b.each), children: b.children.map(block) } as B;
      }
      return {
        ...b,
        branches: b.branches.map((br) => ({
          ...br,
          ...(br.if !== undefined ? { if: expr(br.if) } : {}),
          children: br.children.map(block),
        })),
      } as B;
    }
    switch (b.type) {
      case "section":
        return {
          ...b,
          ...(b.backgroundImage
            ? { backgroundImage: { ...b.backgroundImage, src: src(b.backgroundImage.src) } }
            : {}),
          children: b.children.map(block),
        } as B;
      case "row":
        return {
          ...b,
          columns: b.columns.map((col) => ({ ...col, children: col.children.map(block) })),
        } as B;
      case "text":
      case "heading":
        return {
          ...b,
          text: src(b.text),
          ...(b.content ? { content: runs(b.content) } : {}),
        } as B;
      case "list":
        return {
          ...b,
          items: b.items.map((item) => ({
            ...item,
            text: src(item.text),
            ...(item.content ? { content: runs(item.content) } : {}),
          })),
        } as B;
      case "button":
      case "link":
        return { ...b, text: src(b.text), href: src(b.href) } as B;
      case "image":
        return { ...b, src: src(b.src), alt: src(b.alt), href: src(b.href) } as B;
      case "markdown":
        return { ...b, markdown: src(b.markdown) } as B;
      case "code":
        return { ...b, code: src(b.code) } as B;
      case "html":
        return { ...b, html: src(b.html, true) } as B;
      default:
        return b;
    }
  };

  const blocks = doc.blocks.map(block);
  const previewText = src(doc.previewText);
  if (blocked) return { doc, changed: 0, blocked: "shadowed" };

  const variables = doc.variables.map((v) => {
    // The send's own input is never the field, whatever its name.
    if (v.source !== "contact") return v;
    const name = nameMoves(v.name, forms) ? renameName(v.name, from, to) : v.name;
    let contactField = v.contactField === from ? to : v.contactField;
    // It reads the field under a name that stays: it reads the new key now.
    // (A legacy `contact.from` with no contactField reads `contact.from`
    // itself, never the field: documentRenameForms.)
    if (
      v.contactField === undefined &&
      name === v.name &&
      (v.name === from || (v.name === `contact.${from}` && !legacy))
    ) {
      contactField = to;
    }
    if (name === v.name && contactField === v.contactField) return v;
    changed += 1;
    return { ...v, name, ...(contactField !== undefined ? { contactField } : {}) };
  });

  let sampleData = doc.sampleData;
  if (sampleData && typeof sampleData === "object") {
    const moved: Record<string, unknown> = { ...sampleData };
    if (forms.bare && Object.hasOwn(moved, from) && !Object.hasOwn(moved, to)) {
      moved[to] = moved[from];
      delete moved[from];
    }
    const contact = moved.contact;
    if (forms.contact && contact && typeof contact === "object" && !Array.isArray(contact)) {
      const c = { ...(contact as Record<string, unknown>) };
      if (Object.hasOwn(c, from) && !Object.hasOwn(c, to)) {
        c[to] = c[from];
        delete c[from];
        moved.contact = c;
      }
    }
    sampleData = moved as typeof sampleData;
  }

  if (!changed) return { doc, changed: 0 };
  return {
    doc: { ...doc, blocks, previewText: previewText ?? doc.previewText, variables, sampleData },
    changed,
  };
}
