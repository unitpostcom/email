// The interpreter. It walks the tree against one message's data and nothing
// else: no code runs, no regex comes from data, nothing is fetched. Every loop,
// step and byte counts against LIMITS, shared by all the parts of one message
// (subject, HTML, text) through a RenderSession.

import { markTag, variableMarks, type VariableState } from "../annotate";
import { withoutRawFilter } from "../logic-scans";
import { escapeHtml } from "../util";
import {
  pathToString,
  type Expr,
  type FilterCall,
  type TemplateAst,
  type TemplateNode,
} from "./ast";
import { SkipSignal, TemplateError, type SourceLocation, type TemplateErrorCode } from "./errors";
import { FILTERS, warmIntl, type FilterContext } from "./filters";
import { LIMITS, type Limits } from "./limits";
import {
  SafeString,
  compare,
  contains,
  equals,
  isBlank,
  isEmpty,
  isPlainObject,
  isTruthy,
  stringify,
  toNumber,
  typeName,
} from "./values";

export type OutputMode = "html" | "text";

export type RenderOptions = {
  // For money, number and date formatting. Defaults: en-US, USD, UTC.
  locale?: string;
  currency?: string;
  timeZone?: string;
  // "now" and "today" in dates. Fixed in tests and previews.
  now?: Date;
  // A value the template prints but the data doesn't have: "empty" prints
  // nothing (and the send fails, it's in `missing`); "keep" prints the tag as
  // written, for previews.
  onMissing?: "empty" | "keep";
  limits?: Partial<Limits>;
  // Milliseconds, for the time budget. Injected in tests.
  clock?: () => number;
  // In-app previews only (annotate.ts, ADR-0275): text bound for HTML marks
  // each printed value (filled, fallback, missing) and each {% if %} /
  // {% for %} with sentinels that annotateHtml turns into the editor's chips
  // and tag pills. Nothing else changes: the same values, the same missing
  // list, the same budgets. A send never sets it (template-send.ts refuses it).
  annotate?: boolean;
};

export type MissingPath = { path: string; line?: number; column?: number };

type Signal = "break" | "continue" | undefined;

type Local = { value: unknown; origin: string };

// `blank` and `empty` are only meaningful in comparisons.
const BLANK = Symbol("blank");
const EMPTY = Symbol("empty");

const MAX_WARNINGS = 50;

// The render is bounded by work counted in steps, as Shopify's Liquid bounds
// one by its render score rather than by the clock alone: every node and
// expression is a step, and so is the work done with long text and long
// lists (a filter's input, arguments and result, a comparison, a loop's list,
// a field path, an item a list filter visits). The clock is read each time
// the count passes a multiple of CLOCK_EVERY_STEPS, so no stretch of work
// between two reads is long, and maxSteps stops a render without a clock.
const CLOCK_EVERY_STEPS = 256;
// Characters of text that count as one step.
const TEXT_CHARS_PER_STEP = 64;
// A path of more parts than this counts a step per part.
const PATH_PARTS_FREE = 8;

// The size of a value in steps: text by its length, a list by its items.
function units(v: unknown): number {
  if (typeof v === "string") return Math.floor(v.length / TEXT_CHARS_PER_STEP);
  if (v instanceof SafeString) return Math.floor(v.value.length / TEXT_CHARS_PER_STEP);
  if (Array.isArray(v)) return v.length;
  return 0;
}

// The printed size of a value in characters, counted up to just past `cap`:
// text by its length, a list or an object by everything in it. A list a
// template builds can hold the same long text many times over (`concat`,
// `batch`), so its item count, which is what units() charges, says nothing
// of its size (verifier on #1955). `seen` remembers lists and objects
// already weighed, so a list passed from filter to filter is walked once.
function weigh(v: unknown, cap: number, seen: WeakMap<object, number>): number {
  if (typeof v === "string") return v.length;
  if (v instanceof SafeString) return v.value.length;
  if (v === null || typeof v !== "object") return v === undefined ? 0 : 24;
  if (v instanceof Date) return 32;
  const known = seen.get(v);
  if (known !== undefined) return known;
  let total = 2;
  if (Array.isArray(v)) {
    for (const item of v) {
      total += 2 + weigh(item, cap, seen);
      if (total > cap) break;
    }
  } else {
    for (const key in v) {
      if (!hasOwn(v as Record<string, unknown>, key)) continue;
      total += 4 + key.length + weigh((v as Record<string, unknown>)[key], cap, seen);
      if (total > cap) break;
    }
  }
  seen.set(v, total);
  return total;
}

function textLength(v: unknown): number {
  return typeof v === "string" ? v.length : v instanceof SafeString ? v.value.length : 0;
}

const defaultClock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

// A loop bound that reads a path with no data.
const MISSING = Symbol("missing");

export class RenderSession {
  readonly missing: MissingPath[] = [];
  readonly warnings: string[] = [];
  // What Loop blocks with no `max` left out, also in `warnings` (loopCutNotes).
  readonly loopCuts: string[] = [];
  private readonly data: Record<string, unknown>;
  private readonly limits: Limits;
  private readonly clock: () => number;
  private readonly started: number;
  private readonly onMissing: "empty" | "keep";
  private readonly locale: string;
  private readonly currency: string;
  private readonly timeZone: string;
  private readonly now: Date;
  private readonly missingSeen = new Set<string>();
  private readonly weighed = new WeakMap<object, number>();
  // The longest top-level data key with a dot in it ({"order.id": …}): a
  // flat key is looked for only up to this length.
  private readonly flatKeyLength: number;
  // Every missing read, repeats included: `missing` lists a path once, so a
  // tag missing in the subject and again in the body still counts as missing
  // there (onMissing "keep" prints it as written both times).
  private missingReads = 0;
  private steps = 0;
  private iterations = 0;
  private loopDepth = 0;
  private scopes: Map<string, Local>[] = [];
  private output: OutputMode = "text";
  // The caller HTML-escapes this part's whole text afterwards (render's
  // `escapedAfter`): the `escape` filter then leaves it to the caller.
  private escapedAfter = false;
  private outChars = 0;
  // RenderOptions.annotate, and whether the part being rendered is marked
  // (render's `mark`: text bound for HTML only, never a link or a subject).
  private readonly annotate: boolean;
  private marking = false;
  // Where the part being rendered printed a value (render's `printed`).
  private printed: [number, number][] | undefined;
  // Each time a fallback (`default`) was used: a value printed after the
  // count moved is the fallback's, for its mark.
  private fallbacksUsed = 0;
  // What Loop and Condition blocks have rendered of each part (blockOutput).
  private blockChars = { html: 0, text: 0 };
  // work(), for helpers outside the class (equals reads nested lists).
  private readonly countWork = (n: number): void => this.work(n);

  constructor(data: unknown, options: RenderOptions = {}) {
    this.limits = { ...LIMITS, ...options.limits };
    this.clock = options.clock ?? defaultClock;
    // ICU's one-time load is the process's cost, not this template's.
    warmIntl();
    this.started = this.clock();
    this.onMissing = options.onMissing ?? "empty";
    this.annotate = options.annotate === true;
    this.locale = options.locale ?? "en-US";
    this.currency =
      data !== null &&
      typeof data === "object" &&
      typeof (data as { currency?: unknown }).currency === "string"
        ? (data as { currency: string }).currency
        : (options.currency ?? "USD");
    this.timeZone = options.timeZone ?? "UTC";
    this.now = options.now ?? new Date();
    if (data === undefined || data === null) data = {};
    if (!isPlainObject(data)) {
      throw new TemplateError(
        "type_error",
        `Template data must be an object of names and values, but got ${typeName(data)}.`,
      );
    }
    this.data = data;
    this.checkDataSize();
    let flat = 0;
    for (const key of Object.keys(data)) {
      if (key.length > flat && key.includes(".")) flat = key.length;
    }
    this.flatKeyLength = flat;
  }

  // Render one part of the message. Throws TemplateError or SkipSignal.
  // Inside repeat() the item stays in scope, so the blocks of a Loop block
  // render their text with the item.
  // `escapedAfter`: the caller escapes the whole text afterwards (a Design
  // block's plain-text field, fill.html), so `escape` must not escape it too.
  // `mark`: this part ends up as visible HTML (fill.html, fill.markup), so a
  // session with `annotate` marks what it prints (annotate.ts).
  // `printed`: filled with where each printed value starts and ends in the
  // result (html-block-cache.ts). Not with marks: they move every offset.
  render(
    ast: TemplateAst,
    output: OutputMode,
    opts: { escapedAfter?: boolean; mark?: boolean; printed?: [number, number][] } = {},
  ): string {
    this.output = output;
    this.escapedAfter = opts.escapedAfter ?? false;
    this.marking = this.annotate && opts.mark === true;
    this.printed = opts.printed;
    this.outChars = 0;
    const out: string[] = [];
    try {
      this.renderNodes(ast.nodes, out);
    } finally {
      this.escapedAfter = false;
      this.marking = false;
      this.printed = undefined;
    }
    return out.join("");
  }

  // A new part of the message (renderDocumentMessage: the HTML, then the
  // text). The same loops run once for each part, so the loop and step budgets
  // start again: a template gets the documented 2,000 iterations whether or
  // not it has a text part, and a check that renders only one part agrees
  // with the send (verifier on #1955). The clock, the missing list and the
  // warnings stay the whole message's.
  startPart(): void {
    this.steps = 0;
    this.iterations = 0;
  }

  // A Loop block: run `body` once per item of the list, with
  // the item under `as` and `forloop` in scope, under the same caps as a
  // {% for %} tag. False when the list is empty or missing.
  // A block with no `max` of its own shows LIMITS.defaultRepeatItems, and a
  // longer list is said: nobody chose to cut it.
  repeat(collection: Expr, as: string, max: number | undefined, body: () => void): boolean {
    const opts = { limit: max ?? LIMITS.defaultRepeatItems, chosen: max !== undefined };
    return this.iterate(collection, as, opts, { line: 1, column: 1 }, () => {
      body();
      return undefined;
    });
  }

  // What a Loop or a Condition block's child rendered, `chars` more of the
  // email's `part` (logic-blocks.ts expandLogic). Inside a Loop it is work (a
  // step, and a step per 64 characters, static blocks too), and the part is
  // held to maxOutputBytes as it is built, not once the page is: Liquid's
  // render_length_limit checks output while it renders the same way (review
  // round 3, N1: a Loop of 20,000 plain Text blocks built 375 MB of HTML in
  // 4.8 s before the page's size check). Outside a Loop the output is the
  // document's own size, and the page's check after rendering covers it.
  blockOutput(part: "html" | "text", chars: number): void {
    if (this.loopDepth === 0) return;
    this.work(1 + Math.floor(chars / TEXT_CHARS_PER_STEP));
    const total = (this.blockChars[part] += chars);
    if (total > this.limits.maxOutputBytes) {
      throw new TemplateError(
        "limit_exceeded",
        `This email's Loop blocks render more than ${kb(this.limits.maxOutputBytes)} of ${part === "html" ? "HTML" : "text"}, over the limit. Show fewer items.`,
      );
    }
  }

  // The characters blockOutput has counted for `part`, so a block inside
  // another one is counted once.
  blockOutputTotal(part: "html" | "text"): number {
    return this.blockChars[part];
  }

  // Evaluate one condition (a Condition block's branch, compiled to an Expr).
  test(cond: Expr): boolean {
    return truthy(this.evalExpr(cond, false));
  }

  warn(message: string): void {
    if (this.warnings.length < MAX_WARNINGS && !this.warnings.includes(message))
      this.warnings.push(message);
  }

  // ---- data -------------------------------------------------------------------

  // Lists and objects count toward the limit; text and numbers at the top
  // level don't (each has its own cap at the API, and a v1 template took any
  // number of them: a template that gets logic keeps working). The contact is
  // the system's and bounded by its fields.
  private checkDataSize(): void {
    let json: string;
    try {
      // fromEntries defines each key, so data keyed `__proto__` is counted
      // too (an assignment would set the prototype and skip it).
      const counted = Object.fromEntries(
        Object.entries(this.data).filter(
          ([k, v]) => k !== "contact" && v !== null && typeof v === "object",
        ),
      );
      json = JSON.stringify(counted);
    } catch {
      throw new TemplateError(
        "type_error",
        "The template data can't be read as JSON (it refers to itself).",
      );
    }
    const bytes = new TextEncoder().encode(json).length;
    if (bytes > this.limits.maxDataBytes) {
      throw new TemplateError(
        "limit_exceeded",
        `The data for this message is ${kb(bytes)}; the limit is ${kb(this.limits.maxDataBytes)}. Send only what the template uses.`,
      );
    }
  }

  // ---- budget -----------------------------------------------------------------

  // One step: a node or an expression. The hot path of work(1).
  private tick(): void {
    this.steps++;
    if (this.steps > this.limits.maxSteps) this.tooMuchWork();
    if ((this.steps & (CLOCK_EVERY_STEPS - 1)) === 0) this.checkClock();
  }

  // `n` more steps of work (see CLOCK_EVERY_STEPS). The clock is read when the
  // count passes a multiple of CLOCK_EVERY_STEPS, however far it jumps.
  private work(n: number): void {
    if (!(n > 0)) return;
    const before = this.steps;
    this.steps += n;
    if (this.steps > this.limits.maxSteps) this.tooMuchWork();
    if (Math.floor(before / CLOCK_EVERY_STEPS) !== Math.floor(this.steps / CLOCK_EVERY_STEPS)) {
      this.checkClock();
    }
  }

  private tooMuchWork(): never {
    throw new TemplateError(
      "limit_exceeded",
      "This template does too much work for one message. Reduce loops, filters or the size of the lists they go through.",
    );
  }

  private checkClock(): void {
    if (this.clock() - this.started > this.limits.maxRenderMs) {
      throw new TemplateError(
        "render_timeout",
        `Rendering took longer than ${this.limits.maxRenderMs} ms. Reduce loops over large lists.`,
      );
    }
  }

  private emit(out: string[], piece: string): void {
    this.outChars += piece.length;
    if (this.outChars > this.limits.maxOutputBytes) {
      throw new TemplateError(
        "limit_exceeded",
        `The rendered content is over ${kb(this.limits.maxOutputBytes)}. Show fewer items.`,
      );
    }
    out.push(piece);
  }

  // ---- nodes ------------------------------------------------------------------

  private renderNodes(nodes: TemplateNode[], out: string[]): Signal {
    for (const node of nodes) {
      this.tick();
      const signal = this.renderNode(node, out);
      if (signal) return signal;
    }
    return undefined;
  }

  private renderNode(node: TemplateNode, out: string[]): Signal {
    switch (node.type) {
      case "text":
        this.emit(out, node.value);
        return undefined;
      case "output":
        this.renderOutput(node, out);
        return undefined;
      case "if": {
        const end = node.branches[0]?.negate ? "{% endunless %}" : "{% endif %}";
        for (const [i, branch] of node.branches.entries()) {
          let hit = truthy(this.evalExpr(branch.cond, false));
          if (branch.negate) hit = !hit;
          if (hit) return this.renderMarkedBody(branch.body, out, node.tags?.[i], end);
        }
        if (node.otherwise)
          return this.renderMarkedBody(
            node.otherwise,
            out,
            node.tags?.[node.branches.length] ?? "{% else %}",
            end,
          );
        if (this.marking)
          out.push(markTag({ written: node.tags?.[0] ?? "{% if %}", state: "skipped" }));
        return undefined;
      }
      case "case": {
        const subject = this.evalExpr(node.subject, false);
        for (const [i, when] of node.whens.entries()) {
          if (when.values.some((v) => this.compare("==", subject, this.evalExpr(v, false)))) {
            return this.renderMarkedBody(when.body, out, node.tags?.[i + 1], "{% endcase %}");
          }
        }
        if (node.otherwise)
          return this.renderMarkedBody(
            node.otherwise,
            out,
            node.tags?.[node.whens.length + 1] ?? "{% else %}",
            "{% endcase %}",
          );
        if (this.marking)
          out.push(markTag({ written: node.tags?.[0] ?? "{% case %}", state: "skipped" }));
        return undefined;
      }
      case "for":
        return this.renderFor(node, out);
      case "break":
        return "break";
      case "continue":
        return "continue";
      case "skip":
        throw new SkipSignal(stringify(plain(this.evalExpr(node.reason, false))).trim());
    }
  }

  // The branch of an {% if %} or {% case %} that holds, between its tag and
  // the closing one when the part is marked (annotate.ts).
  private renderMarkedBody(
    body: TemplateNode[],
    out: string[],
    tag: string | undefined,
    end: string,
  ): Signal {
    if (!this.marking) return this.renderNodes(body, out);
    out.push(markTag({ written: tag ?? end.replace("end", ""), state: "taken" }));
    const signal = this.renderNodes(body, out);
    out.push(markTag({ written: end, state: "end" }));
    return signal;
  }

  // A printed value or a kept tag, between its marks when the part is marked.
  // The marks aren't output: they count toward no limit, so a preview stops
  // where the send would.
  private emitValue(
    out: string[],
    printed: string,
    node: Extract<TemplateNode, { type: "output" }>,
    state: VariableState,
  ): void {
    if (!this.marking) {
      const start = this.outChars;
      this.emit(out, printed);
      this.printed?.push([start, this.outChars]);
      return;
    }
    const input = node.expr.kind === "filtered" ? node.expr.input : node.expr;
    const marks = variableMarks({
      path: input.kind === "path" ? pathToString(input.segments) : undefined,
      state,
      written: node.written ?? `{{ ${node.source} }}`,
    });
    out.push(marks.open);
    this.emit(out, printed);
    out.push(marks.close);
  }

  private renderOutput(node: Extract<TemplateNode, { type: "output" }>, out: string[]): void {
    const before = this.missingReads;
    const fallbacksBefore = this.fallbacksUsed;
    let value = this.evalExpr(node.expr, true);
    // A null printed as is counts as missing, the same as leaving the value
    // out (v1 does the same, so a template keeps its behaviour when it gets
    // logic). `default` fills it; number and date filters print nothing for it.
    // (Through `raw` alone it's caught where the filters run, evalExpr.)
    if (value === null && node.expr.kind === "path") {
      this.recordMissing(this.describe(node.expr) ?? node.source, node.expr.loc);
      value = undefined;
    }
    if (value === undefined) {
      if (this.onMissing === "keep" && this.missingReads > before)
        this.emitValue(out, keptAsWritten(node), node, "missing");
      return;
    }
    const state: VariableState = this.fallbacksUsed > fallbacksBefore ? "fallback" : "filled";
    if (value === BLANK || value === EMPTY) return;
    this.work(units(value));
    // Too big to print, refused before it is turned into text and escaped
    // (a long text sent as data, a list built to be huge): emit() would
    // refuse it only after building it.
    if (weigh(value, this.limits.maxOutputBytes, this.weighed) > this.limits.maxOutputBytes) {
      throw new TemplateError(
        "limit_exceeded",
        `The rendered content is over ${kb(this.limits.maxOutputBytes)}. Show fewer items.`,
      );
    }
    if (value instanceof SafeString) {
      this.emitValue(out, value.value, node, state);
      return;
    }
    if (isPlainObject(value)) {
      const where = this.describe(node.expr) ?? "This value";
      const fields = Object.keys(value).slice(0, 3);
      throw new TemplateError(
        "type_error",
        `${where} is an object, so it can't be printed as is.${
          fields.length ? ` Print one of its fields, like {{ ${where}.${fields[0]} }}.` : ""
        }`,
        { path: this.describe(node.expr), location: node.loc },
      );
    }
    if (Array.isArray(value) && value.some((v) => isPlainObject(v) || Array.isArray(v))) {
      const where = this.describe(node.expr) ?? "This value";
      throw new TemplateError(
        "type_error",
        `${where} is a list of objects. Repeat over it, or pick one field with | map: "field" | join.`,
        { path: this.describe(node.expr), location: node.loc },
      );
    }
    const text = stringify(value);
    this.emitValue(out, this.output === "html" ? escapeHtml(text) : text, node, state);
  }

  private renderFor(node: Extract<TemplateNode, { type: "for" }>, out: string[]): Signal {
    // Marked: the {% for %} pill says how many times the body ran, so its
    // place is kept and it is written once the loop has run.
    const marking = this.marking;
    const at = out.length;
    if (marking) out.push("");
    let count = 0;
    const ran = this.iterate(
      node.collection,
      node.item,
      { offset: node.offset, limit: node.limit, reversed: node.reversed },
      node.loc,
      () => {
        count++;
        return this.renderNodes(node.body, out);
      },
    );
    const written = node.tags?.[0] ?? "{% for %}";
    if (!ran && node.otherwise) {
      if (marking) {
        out[at] = markTag({ written, state: "skipped", count: 0 });
        out.push(markTag({ written: node.tags?.[1] ?? "{% else %}", state: "taken" }));
      }
      const signal = this.renderNodes(node.otherwise, out);
      if (marking) out.push(markTag({ written: "{% endfor %}", state: "end" }));
      return signal;
    }
    if (marking) {
      out[at] = markTag({ written, state: ran ? "taken" : "skipped", count });
      out.push(markTag({ written: "{% endfor %}", state: "end" }));
    }
    return undefined;
  }

  // One loop, for a {% for %} tag or a repeated block. False when there was
  // nothing to repeat.
  private iterate(
    collection: Expr,
    item: string,
    opts: { offset?: Expr; limit?: Expr | number; reversed?: boolean; chosen?: boolean },
    loc: SourceLocation,
    each: () => Signal,
  ): boolean {
    const where = this.describe(collection) ?? "The list";
    const raw = this.evalExpr(collection, true);
    if (raw !== undefined && raw !== null && !Array.isArray(raw)) {
      throw new TemplateError(
        "type_error",
        `${where} is ${typeName(raw)}, but this loop needs a list.${
          isPlainObject(raw) ? " Loop over a list inside it, or print its fields." : ""
        }`,
        { path: this.describe(collection), location: loc },
      );
    }
    // The whole list is read (empty items, offset) before the caps cut it.
    this.work(units(raw));
    let entries = (raw ?? []).map((value, index) => ({ value, index }));
    const nulls = entries.filter((e) => e.value === null || e.value === undefined).length;
    if (nulls) {
      this.warn(`${where} has ${nulls} empty item${nulls === 1 ? "" : "s"}, skipped.`);
      entries = entries.filter((e) => e.value !== null && e.value !== undefined);
    }
    const offset = opts.offset ? this.loopNumber(opts.offset, "offset", loc) : 0;
    const limit =
      opts.limit === undefined
        ? undefined
        : typeof opts.limit === "number"
          ? opts.limit
          : this.loopNumber(opts.limit, "limit", loc);
    // A limit: or offset: with no data is missing (recorded), and the loop
    // repeats nothing, as a range with a missing bound does.
    if (offset === MISSING || limit === MISSING) return false;
    if (opts.chosen === false && limit !== undefined && entries.length > limit) {
      const note = `${where} has ${entries.length} items, and this Loop shows the first ${limit}. Set Show at most (max) to show more.`;
      this.warn(note);
      if (!this.loopCuts.includes(note)) this.loopCuts.push(note);
    }
    entries = entries.slice(offset, limit === undefined ? undefined : offset + limit);
    if (opts.reversed) entries.reverse();
    if (entries.length > this.limits.maxItemsPerLoop) {
      this.warn(
        `${where} has ${entries.length} items; showing the first ${this.limits.maxItemsPerLoop}. Add limit: to choose how many.`,
      );
      entries = entries.slice(0, this.limits.maxItemsPerLoop);
    }
    if (entries.length === 0) return false;

    if (this.loopDepth >= this.limits.maxLoopNesting) {
      throw new TemplateError(
        "limit_exceeded",
        `Loops can go ${this.limits.maxLoopNesting} levels deep.`,
        {
          location: loc,
        },
      );
    }
    const parent = this.lookup("forloop")?.value ?? null;
    const length = entries.length;
    const isRange = collection.kind === "range";
    this.loopDepth++;
    try {
      for (let i = 0; i < length; i++) {
        // A pass is a step, whatever its body does.
        this.tick();
        this.iterations++;
        if (this.iterations > this.limits.maxIterations) {
          throw new TemplateError(
            "limit_exceeded",
            `Loops in this message ran more than ${this.limits.maxIterations} times (while repeating ${where}). Show fewer items with limit:.`,
            { path: this.describe(collection), location: loc },
          );
        }
        const entry = entries[i];
        const scope = new Map<string, Local>([
          [item, { value: entry.value, origin: isRange ? item : `${where}[${entry.index}]` }],
          [
            "forloop",
            {
              value: {
                index: i + 1,
                index0: i,
                rindex: length - i,
                rindex0: length - i - 1,
                first: i === 0,
                last: i === length - 1,
                length,
                parentloop: parent,
              },
              origin: "forloop",
            },
          ],
        ]);
        this.scopes.push(scope);
        let signal: Signal;
        try {
          signal = each();
        } finally {
          this.scopes.pop();
        }
        if (signal === "break") break;
      }
    } finally {
      this.loopDepth--;
    }
    return true;
  }

  // A loop's limit: or offset:. MISSING when it reads a path with no data
  // (recorded as missing, not a type error; verifier on #1955).
  private loopNumber(e: Expr, name: string, loc: SourceLocation): number | typeof MISSING {
    const value = plain(this.evalExpr(e, true));
    if (value === undefined) return MISSING;
    const n = this.number(value);
    if (n === null || !Number.isInteger(n) || n < 0) {
      throw new TemplateError(
        "type_error",
        `A loop's ${name}: must be a whole number, 0 or more.`,
        { location: loc },
      );
    }
    return n;
  }

  // ---- expressions --------------------------------------------------------------

  // `report`: a value that resolves to nothing is recorded as missing. True for
  // what's printed and what's looped over; false inside conditions, where
  // missing simply reads as nil.
  private evalExpr(e: Expr, report: boolean): unknown {
    this.tick();
    switch (e.kind) {
      case "literal":
        return e.value;
      case "blank":
        return BLANK;
      case "empty":
        return EMPTY;
      case "path":
        return this.resolve(e, report).value;
      case "range": {
        const fromValue = plain(this.evalExpr(e.from, report));
        const toValue = plain(this.evalExpr(e.to, report));
        // A bound with no data is missing (recorded when reported), not a
        // range error: `(1..count)` with no count asks for count, and a loop
        // over it repeats nothing (verifier on #1955).
        if (fromValue === undefined || toValue === undefined) return undefined;
        const from = this.number(fromValue);
        const to = this.number(toValue);
        if (from === null || to === null) {
          throw new TemplateError(
            "type_error",
            "A range like (1..5) needs whole numbers at both ends.",
          );
        }
        const a = Math.trunc(from);
        const b = Math.trunc(to);
        // Past 2^53, n + 1 === n: a loop by value never ended and filled
        // memory until the process died (verifier on #1955). Bounds are safe
        // integers, and the loop runs by count.
        if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) {
          throw new TemplateError(
            "type_error",
            "A range like (1..5) needs whole numbers at both ends, no bigger than 9007199254740991.",
          );
        }
        const count = b - a + 1;
        if (count > this.limits.maxIterations) {
          throw new TemplateError(
            "limit_exceeded",
            `A range can have at most ${this.limits.maxIterations} numbers.`,
          );
        }
        const list: number[] = [];
        for (let i = 0; i < count; i++) list.push(a + i);
        this.work(list.length);
        return list;
      }
      case "not":
        return !truthy(this.evalExpr(e.expr, false));
      case "binary": {
        if (e.op === "and")
          return truthy(this.evalExpr(e.left, false)) && truthy(this.evalExpr(e.right, false));
        if (e.op === "or")
          return truthy(this.evalExpr(e.left, false)) || truthy(this.evalExpr(e.right, false));
        const left = this.evalExpr(e.left, false);
        return this.compare(e.op, left, this.evalExpr(e.right, false));
      }
      case "filtered": {
        // A chain with a filter that handles absence (`default`) makes its
        // input optional: the template says what to show instead.
        const handled = e.filters.some((f) => FILTERS.get(f.name)?.handlesMissing);
        let value = this.evalExpr(e.input, report && !handled);
        // `{{ x | raw }}` printing a null: missing, as `{{ x }}` is.
        if (
          value === null &&
          report &&
          e.input.kind === "path" &&
          e.filters.every((f) => f.name === "raw")
        ) {
          this.recordMissing(this.describe(e.input) ?? "This value", e.input.loc);
          return undefined;
        }
        for (const [i, call] of e.filters.entries()) {
          const spec = FILTERS.get(call.name);
          // A missing value is already recorded; only a fallback can fill it,
          // so the filters before one don't run (and can't mask it with a
          // type error). An explicit null prints nothing through number and
          // date formatting rather than failing the send.
          if (value === undefined && !spec?.handlesMissing) continue;
          if (value === null && (spec?.group === "numbers" || spec?.group === "dates")) continue;
          // A fallback a later `default` covers is never missing itself:
          // `{{ nick | default: first_name | default: "there" }}`.
          const covered = e.filters.slice(i + 1).some((f) => FILTERS.get(f.name)?.handlesMissing);
          value = this.applyFilter(value, call, report, e.input, report && !covered);
        }
        return value;
      }
    }
  }

  private applyFilter(
    input: unknown,
    call: FilterCall,
    report: boolean,
    source: Expr,
    // Whether a missing fallback (`default`) or argument is recorded: not
    // when a later `default` in the chain covers it.
    fallbackReport = report,
  ): unknown {
    const spec = FILTERS.get(call.name);
    if (!spec)
      throw new TemplateError("syntax_error", `There's no filter called "${call.name}".`, {
        location: call.loc,
      });
    let named: Record<string, unknown> = {};
    let args: unknown[];
    if (spec.handlesMissing) {
      // A fallback is read only when it is used (verifier on #1955): with
      // `{{ first_name | default: nickname }}` and a first_name, a missing
      // nickname is no reason to stop the send.
      named = Object.fromEntries(
        Object.entries(call.named).map(([k, v]) => [k, plain(this.evalExpr(v, false))]),
      );
      const used = spec.usesFallback ? spec.usesFallback(plain(input), named) : true;
      if (used) this.fallbacksUsed++;
      args = call.args.map((a) => plain(this.evalExpr(a, used && fallbackReport)));
    } else {
      // An argument with no data is missing, like the value the filter reads,
      // and the filter doesn't run on it, so a type error can't hide it
      // (`{{ item.price | times: item.quantity }}` with no quantity asks for
      // it; verifier on #1955). A later `default` covers it, as it covers
      // the value (fallbackReport). An argument is a literal, a path, a range,
      // blank or empty, so undefined is always a path with no data.
      args = call.args.map((a) => plain(this.evalExpr(a, fallbackReport)));
      named = Object.fromEntries(
        Object.entries(call.named).map(([k, v]) => [k, plain(this.evalExpr(v, fallbackReport))]),
      );
      if (args.includes(undefined) || Object.values(named).includes(undefined)) return undefined;
    }
    // The path the filter reads, for messages only: worked out when one is needed.
    let described: { path: string | undefined } | undefined;
    const where = () => (described ??= { path: this.describe(source) });
    const prefix = () => {
      const { path } = where();
      return path ? `${path} | ${call.name}: ` : `${call.name}: `;
    };
    const maxText = this.limits.maxOutputBytes;
    const tooLong = (): never => {
      throw new TemplateError(
        "limit_exceeded",
        `${prefix()}the text would be over ${kb(maxText)}. Use shorter text or fewer items.`,
        { path: where().path, location: call.loc },
      );
    };
    const ctx: FilterContext = {
      locale: this.locale,
      currency: this.currency,
      timeZone: this.timeZone,
      now: this.now,
      output: this.output,
      escapedAfter: this.escapedAfter,
      fail: (message, code: TemplateErrorCode = "filter_error") => {
        throw new TemplateError(code, `${prefix()}${message}`, {
          path: where().path,
          location: call.loc,
        });
      },
      warn: (message) => {
        const { path } = where();
        this.warn(path ? `${path}: ${message}` : message);
      },
      fit: (length) => {
        if (length > maxText) tooLong();
      },
      work: (n) => this.work(n),
    };
    // A filter call is a step, and its work is counted too (see
    // CLOCK_EVERY_STEPS): the size of its input and arguments before it runs,
    // what it counts as it goes (ctx.work: the items it visits, the field-path
    // parts it walks, the comparisons it makes), and the size of its result.
    // A small call adds nothing past its step, so a GC pause in an ordinary
    // template doesn't turn into a render_timeout it never earned.
    this.tick();
    let size = units(input);
    for (const a of args) size += units(a);
    for (const k in named) size += units(named[k]);
    this.work(size);
    // Nor does one take text longer than that (a long text sent as data):
    // `truncate` and `slice` would split it whole before keeping a little.
    let longest = textLength(input);
    for (const a of args) longest = Math.max(longest, textLength(a));
    for (const k in named) longest = Math.max(longest, textLength(named[k]));
    if (longest > maxText) tooLong();
    const result = spec.apply(plain(input), args, named, ctx);
    // No filter returns text longer than a whole rendered part may be, so a
    // chain of growing filters stops at the first one past it.
    const length =
      typeof result === "string"
        ? result.length
        : result instanceof SafeString
          ? result.value.length
          : 0;
    if (length > maxText) tooLong();
    // A list or an object is held to the same size by what it holds, not its
    // item count: 490 `concat` calls make a list of one 99 KB text that
    // prints as 48 MB (verifier on #1955).
    if (
      result !== null &&
      typeof result === "object" &&
      !(result instanceof SafeString) &&
      weigh(result, maxText, this.weighed) > maxText
    ) {
      tooLong();
    }
    this.work(units(result));
    return result;
  }

  private lookup(name: string): Local | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const hit = this.scopes[i].get(name);
      if (hit) return hit;
    }
    return undefined;
  }

  private resolve(
    e: Extract<Expr, { kind: "path" }>,
    report: boolean,
  ): { value: unknown; display: string } {
    const segs = e.segments;
    if (segs.length > PATH_PARTS_FREE) this.work(segs.length);
    const root = (segs[0] as { key: string }).key;
    let value: unknown;
    let display: string;
    let i = 1;
    const local = this.lookup(root);
    if (local) {
      value = local.value;
      display = local.origin;
    } else {
      // A flat key with dots ({"order.id": "1001"}, as variables were sent
      // before v2) wins over the nested path, so old payloads keep working.
      // No key is longer than the data's longest, so the search stops there.
      // A written index counts as a part of the key too: `{{ items.0.title }}`
      // reads {"items.0.title": "…"}, as v1 does.
      let flat = -1;
      let flatKey = "";
      let key = root;
      for (let j = 1; j < segs.length; j++) {
        const s = segs[j];
        if ("key" in s) key += `.${s.key}`;
        else if (
          s.index.kind === "literal" &&
          typeof s.index.value === "number" &&
          Number.isInteger(s.index.value) &&
          s.index.value >= 0
        )
          key += `.${s.index.value}`;
        else break;
        if (key.length > this.flatKeyLength) break;
        if (hasOwn(this.data, key)) {
          flat = j;
          flatKey = key;
        }
      }
      if (flat > 0) {
        value = this.data[flatKey];
        display = pathToString(segs.slice(0, flat + 1));
        i = flat + 1;
      } else {
        value = hasOwn(this.data, root) ? this.data[root] : undefined;
        display = root;
      }
    }
    for (; i < segs.length; i++) {
      const seg = segs[i];
      if ("key" in seg) {
        display += /^[A-Za-z_][\w-]*$/.test(seg.key) ? `.${seg.key}` : `["${seg.key}"]`;
        // Text's size, first and last read it character by character.
        if (typeof value === "string" || value instanceof SafeString) this.work(units(value));
        value = value === undefined ? undefined : member(value, seg.key);
      } else {
        const idx = plain(this.evalExpr(seg.index, false));
        const n = this.number(idx);
        if (n !== null && Number.isInteger(n)) {
          display += `[${n}]`;
          // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop -- a read of an array element by an integer index; nothing is written
          if (Array.isArray(value)) value = value[n < 0 ? value.length + n : n];
          else value = value === undefined ? undefined : member(value, String(n));
        } else if (typeof idx === "string") {
          display += `["${idx}"]`;
          value = value === undefined ? undefined : member(value, idx);
        } else {
          display += "[]";
          value = undefined;
        }
      }
    }
    if (value === undefined && report) this.recordMissing(display, e.loc);
    return { value, display };
  }

  private recordMissing(path: string, loc: SourceLocation): void {
    this.missingReads++;
    if (this.missingSeen.has(path)) return;
    this.missingSeen.add(path);
    this.missing.push({ path, line: loc.line, column: loc.column });
  }

  // A number from a value; numeric text is read character by character.
  private number(v: unknown): number | null {
    this.work(units(v));
    return toNumber(v);
  }

  // A comparison reads both sides: text by its length (a number in text,
  // `blank`), a list item by item (`contains`, `==`).
  private compare(op: string, left: unknown, right: unknown): boolean {
    this.work(units(left) + units(right));
    return compareOp(op, left, right, this.countWork);
  }

  // The data path an expression reads, for messages: "order.items[2].price".
  private describe(e: Expr): string | undefined {
    if (e.kind === "path") return this.resolve(e, false).display;
    if (e.kind === "filtered") return this.describe(e.input);
    if (e.kind === "range") return "the range";
    return undefined;
  }
}

// ---- helpers ------------------------------------------------------------------

// What a preview shows for a tag whose value is missing: the tag as written.
// `{{rows | raw}}` (how an HTML block's {{rows}} reads once its template has
// logic, upgrade.ts) shows as {{rows}}, as it did before.
function keptAsWritten(node: Extract<TemplateNode, { type: "output" }>): string {
  const written = node.written ?? `{{ ${node.source} }}`;
  const e = node.expr;
  if (
    e.kind === "filtered" &&
    e.input.kind === "path" &&
    e.filters.length === 1 &&
    e.filters[0]!.name === "raw" &&
    e.filters[0]!.args.length === 0
  ) {
    return withoutRawFilter(written);
  }
  return written;
}

function hasOwn(o: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key);
}

// A field of a value. Own properties only: `constructor`, `__proto__` and
// friends never resolve. Lists and text also answer size, first and last.
function member(value: unknown, key: string): unknown {
  if (isPlainObject(value)) return hasOwn(value, key) ? value[key] : undefined;
  if (Array.isArray(value)) {
    if (key === "size") return value.length;
    if (key === "first") return value[0];
    if (key === "last") return value[value.length - 1];
    return undefined;
  }
  if (typeof value === "string" || value instanceof SafeString) {
    const chars = Array.from(String(value));
    if (key === "size") return chars.length;
    if (key === "first") return chars[0];
    if (key === "last") return chars[chars.length - 1];
  }
  return undefined;
}

function plain(v: unknown): unknown {
  return v === BLANK || v === EMPTY ? "" : v;
}

function truthy(v: unknown): boolean {
  return v !== BLANK && v !== EMPTY && isTruthy(v);
}

function compareOp(
  op: string,
  left: unknown,
  right: unknown,
  work: (steps: number) => void,
): boolean {
  if (left === BLANK || right === BLANK || left === EMPTY || right === EMPTY) {
    const value = left === BLANK || left === EMPTY ? right : left;
    const test = left === BLANK || right === BLANK ? isBlank : isEmpty;
    if (op === "==") return test(value);
    if (op === "!=") return !test(value);
    return false;
  }
  switch (op) {
    case "==":
      return equals(left, right, work);
    case "!=":
      return !equals(left, right, work);
    case "contains":
      return contains(left, right, work);
    default: {
      const c = compare(left, right);
      if (c === null) return false;
      if (op === "<") return c < 0;
      if (op === ">") return c > 0;
      if (op === "<=") return c <= 0;
      return c >= 0;
    }
  }
}

function kb(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB`
    : `${Math.ceil(bytes / 1024)} KB`;
}
