// The filter registry. Each filter carries its own description, arguments,
// accepted input types and an example, so the editor's `|` menu, the linter,
// the data-schema inference, the docs, the MCP tool descriptions and Unit's
// prompt are all generated from this one list. Adding a filter is adding an
// entry here; nothing else changes.

import { escapeHtml } from "../util";
import { LIMITS } from "./limits";
import {
  SafeString,
  cleanNumber,
  equals,
  isBlank,
  isPlainObject,
  stringify,
  toNumber,
  typeName,
} from "./values";

export type ValueType = "any" | "text" | "number" | "boolean" | "date" | "list" | "object";

export type FilterGroup = "values" | "numbers" | "text" | "lists" | "dates" | "html";

export type FilterArgSpec = {
  name: string;
  type: ValueType;
  optional?: boolean;
  // Passed as `name: value` rather than by position.
  named?: boolean;
  description: string;
};

export type FilterContext = {
  locale: string;
  currency: string;
  timeZone: string;
  now: Date;
  output: "html" | "text";
  // Text output that the caller HTML-escapes as a whole afterwards (a Design
  // block's plain-text field): escaping a value here too would escape it twice.
  escapedAfter?: boolean;
  // Stop the render with this message (the interpreter adds the path and
  // location). type_error: the input has the wrong shape; filter_error: the
  // arguments are wrong; limit_exceeded: an argument is past a limit in LIMITS.
  fail(message: string, code?: "type_error" | "filter_error" | "limit_exceeded"): never;
  warn(message: string): void;
  // Stop with limit_exceeded when text this long would be over the output
  // limit. A filter that can multiply its input (replace, join) checks the
  // length before building it; every filter's result is checked after.
  fit(length: number): void;
  // Count `steps` more steps of work against the render's budget: a filter
  // that goes through a list counts what it does per item (the field-path
  // parts it walks, the comparisons it makes) as it goes, so the clock is
  // read inside a long call. The interpreter already counts the size of the
  // input, the arguments and the result. Throws limit_exceeded past the step
  // budget, render_timeout once the time is up.
  work(steps: number): void;
};

export type FilterSpec = {
  name: string;
  group: FilterGroup;
  summary: string;
  example: { template: string; data?: Record<string, unknown>; output: string };
  args: FilterArgSpec[];
  // What the input should be. Drives the linter and the data schema: a path
  // piped into `money` is inferred as a number.
  input: ValueType[];
  output: ValueType;
  // The filter turns a missing value into something printable, so a path that
  // goes through it is optional (`default`). Every other filter on a missing
  // value leaves the path required.
  handlesMissing?: boolean;
  // For a filter that handlesMissing: whether this input takes the fallback
  // (its first argument). A fallback is read only when it is used, so an
  // unused one never makes the send fail for missing data.
  usesFallback?(input: unknown, named: Record<string, unknown>): boolean;
  // Only meaningful in HTML (email bodies). SMS and plain text drop them.
  htmlOnly?: boolean;
  apply(
    input: unknown,
    args: unknown[],
    named: Record<string, unknown>,
    ctx: FilterContext,
  ): unknown;
};

// ---- helpers -------------------------------------------------------------------

function num(v: unknown, ctx: FilterContext, what = "This filter"): number {
  const n = toNumber(v);
  if (n === null) {
    ctx.fail(
      `${what} needs a number, but got ${typeName(v)}${typeof v === "string" ? ` ("${v.slice(0, 40)}")` : ""}.`,
      "type_error",
    );
  }
  return n;
}

function list(v: unknown, ctx: FilterContext, what: string): unknown[] {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) ctx.fail(`${what} needs a list, but got ${typeName(v)}.`, "type_error");
  return v;
}

function text(v: unknown): string {
  return stringify(v);
}

// A list filter's field path ("variant.size") as its parts, split once per
// call, never once per item. A path longer than a field name may be is a
// limit error naming the filter. Not text: no path, so every item reads as
// missing.
function fieldPath(key: unknown, ctx: FilterContext): string[] | null {
  if (typeof key !== "string") return null;
  if (key.length > LIMITS.maxFieldPathChars) {
    ctx.fail(
      `The field name is ${key.length} characters; it can be ${LIMITS.maxFieldPathChars} at most.`,
      "limit_exceeded",
    );
  }
  return key.split(".");
}

// An item's field at a path. Own properties only, as everywhere else in the
// language: `constructor` and `__proto__` never resolve. Each part walked is a
// step of work.
function prop(item: unknown, path: string[] | null, ctx: FilterContext): unknown {
  if (path === null || !isPlainObject(item)) return undefined;
  let cur: unknown = item;
  let walked = 0;
  for (const part of path) {
    if (!isPlainObject(cur) || !Object.prototype.hasOwnProperty.call(cur, part)) {
      cur = undefined;
      break;
    }
    // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop -- read-only, and only own properties of plain objects (checked above)
    cur = cur[part];
    walked++;
  }
  ctx.work(walked || 1);
  return cur;
}

function intArg(v: unknown, fallback: number, ctx: FilterContext, name: string): number {
  if (v === undefined) return fallback;
  const n = toNumber(v);
  if (n === null || !Number.isInteger(n)) ctx.fail(`"${name}" must be a whole number.`);
  return n;
}

// Dates: ISO 8601 text, epoch seconds or milliseconds, "now" and "today".
export function toDate(v: unknown, ctx: Pick<FilterContext, "now">): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (v === "now" || v === "today") return new Date(ctx.now.getTime());
  const n = toNumber(v);
  if (n !== null) {
    // Below 1e11 is seconds (until the year 5138); above is milliseconds.
    // Past what a Date holds (±8.64e15 ms, a 17-digit id) it isn't a date.
    const d = new Date(Math.abs(n) < 1e11 ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === "string" && v.trim() !== "") {
    // A date with no zone ("2026-12-08" or "2026-12-08T10:00:00") is UTC, so a
    // render never depends on the server's own zone.
    const s = v.trim();
    const zoned = /([zZ]|[+-]\d{2}:?\d{2})$/.test(s);
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : zoned ? s : `${s}Z`;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/**
 * A calendar day rather than an instant (D-11, dates audit 2026-12-19): a
 * bare ISO day ("2026-09-26"), or a Date contact field's day as it is stored
 * ("2026-09-26T00:00:00.000Z": a Date field keeps a day at midnight UTC,
 * which wait-until reads the same way). A day has no zone, so it prints as
 * that day in every zone; in New York, midnight UTC would print the day
 * before. An instant, even one at midnight written another way ("…T00:00:00Z",
 * "+00:00"), keeps its zone.
 */
const CALENDAR_DAY_TEXT = /^\d{4}-\d{2}-\d{2}(?:T00:00:00\.000Z)?$/;
function isCalendarDay(v: unknown): boolean {
  return typeof v === "string" && CALENDAR_DAY_TEXT.test(v.trim());
}

const DATE_PRESETS: Record<string, Intl.DateTimeFormatOptions> = {
  short: { dateStyle: "short" },
  medium: { dateStyle: "medium" },
  long: { dateStyle: "long" },
  full: { dateStyle: "full" },
  datetime: { dateStyle: "medium", timeStyle: "short" },
  time: { timeStyle: "short" },
};

// Building an Intl.DateTimeFormat costs far more than using one, and a
// campaign formats the same few dates for every recipient: one per locale,
// time zone and options. Bounded in entries, cleared when full, and in bytes:
// a filter refuses a locale, currency or time zone over LIMITS.maxLocaleChars,
// so a key is under 300 characters and 500 of them stay small.
const FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const MAX_FORMATTERS = 500;

export function dateFormatter(
  locale: string,
  timeZone: string,
  opts: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale}\u0000${timeZone}\u0000${JSON.stringify(opts)}`;
  let formatter = FORMATTERS.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { ...opts, timeZone });
    if (FORMATTERS.size >= MAX_FORMATTERS) FORMATTERS.clear();
    FORMATTERS.set(key, formatter);
  }
  return formatter;
}

// The same for numbers and money.
const NUMBER_FORMATTERS = new Map<string, Intl.NumberFormat>();

export function numberFormatter(locale: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}\u0000${JSON.stringify(opts)}`;
  let formatter = NUMBER_FORMATTERS.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, opts);
    if (NUMBER_FORMATTERS.size >= MAX_FORMATTERS) NUMBER_FORMATTERS.clear();
    NUMBER_FORMATTERS.set(key, formatter);
  }
  return formatter;
}

// The first Intl formatter a process builds loads ICU data (tens of ms on a
// busy machine), which a render's 100 ms clock would count against the first
// template that happens to format a number or a date. A session calls this
// before its clock starts; only the first call does anything.
let intlWarm = false;
export function warmIntl(): void {
  if (intlWarm) return;
  intlWarm = true;
  try {
    numberFormatter("en-US", { style: "currency", currency: "USD" }).format(1);
    numberFormatter("en-US", {}).format(1);
    dateFormatter("en-US", "UTC", NUMERIC_PARTS).formatToParts(0);
    Intl.getCanonicalLocales("en-US");
  } catch {
    // A runtime without full ICU still renders; the warm-up is only a head start.
  }
}

// The strftime codes read the Gregorian calendar in Latin digits in every
// locale, as strftime does: the numbers are read back with Number(), which
// can't read the digits ar-EG or fa-IR write, and fa-IR counts months in the
// Persian calendar (verifier on #1955). Names (%B, %A) stay in the locale's
// language. The presets (short, long, …) are the locale's own.
const NUMERIC_PARTS: Intl.DateTimeFormatOptions = {
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
};
const MONTH_LONG: Intl.DateTimeFormatOptions = { calendar: "gregory", month: "long" };
const MONTH_SHORT: Intl.DateTimeFormatOptions = { calendar: "gregory", month: "short" };
const WEEKDAY_LONG: Intl.DateTimeFormatOptions = { weekday: "long" };
const WEEKDAY_SHORT: Intl.DateTimeFormatOptions = { weekday: "short" };
const ZONE_SHORT: Intl.DateTimeFormatOptions = { timeZoneName: "short" };
const CALENDAR_DAY: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
};

function formatDate(d: Date, format: string, locale: string, timeZone: string): string {
  const preset = Object.hasOwn(DATE_PRESETS, format) ? DATE_PRESETS[format] : undefined;
  if (preset) return dateFormatter(locale, timeZone, preset).format(d);
  // Each strftime code reads one set of parts, once per call however often
  // the format repeats it.
  const memo = new Map<Intl.DateTimeFormatOptions, Record<string, string>>();
  const parts = (opts: Intl.DateTimeFormatOptions) => {
    let hit = memo.get(opts);
    if (!hit) {
      hit = Object.fromEntries(
        dateFormatter(locale, timeZone, opts)
          .formatToParts(d)
          .map((p) => [p.type, p.value]),
      ) as Record<string, string>;
      memo.set(opts, hit);
    }
    return hit;
  };
  const n = parts(NUMERIC_PARTS);
  const pad = (s: string) => s.padStart(2, "0");
  const strip = (s: string) => String(Number(s));
  const hour24 = Number(n.hour) % 24;
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return format.replace(/%(-?)([A-Za-z%])/g, (m, dash: string, code: string) => {
    switch (code) {
      case "Y":
        return n.year;
      case "y":
        return n.year.slice(-2);
      case "m":
        return dash ? strip(n.month) : pad(n.month);
      case "d":
        return dash ? strip(n.day) : pad(n.day);
      case "e":
        return strip(n.day);
      case "B":
        return parts(MONTH_LONG).month;
      case "b":
        return parts(MONTH_SHORT).month;
      case "A":
        return parts(WEEKDAY_LONG).weekday;
      case "a":
        return parts(WEEKDAY_SHORT).weekday;
      case "H":
        return dash ? String(hour24) : pad(String(hour24));
      case "I":
        return dash ? String(hour12) : pad(String(hour12));
      case "l":
        return String(hour12);
      case "M":
        return pad(n.minute);
      case "S":
        return pad(n.second);
      case "p":
        return hour24 < 12 ? "AM" : "PM";
      case "Z":
        return parts(ZONE_SHORT).timeZoneName ?? timeZone;
      case "s":
        // Seconds since 1970 (strftime, and Liquid's date filter): date math
        // like `{{ a | date: "%s" | minus: b_seconds | divided_by: 86400 }}`.
        return String(Math.floor(d.getTime() / 1000));
      case "%":
        return "%";
      default:
        return m;
    }
  });
}

// How many times `find` occurs in `s`, as split counts them: left to right,
// not overlapping; an empty `find` falls between every two UTF-16 units.
function occurrences(s: string, find: string): number {
  if (!find) return Math.max(0, s.length - 1);
  let count = 0;
  for (let at = s.indexOf(find); at !== -1; at = s.indexOf(find, at + find.length)) count++;
  return count;
}

// strip_html, linear in the text. It removes what the regex
// /<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->|<[^>]*>/gi
// removes, in the same order, without its backtracking: that regex took
// seconds on "<" repeated or an unclosed "<!--". Each end marker is looked for
// once per stretch of text, and a marker that isn't there is remembered as
// absent, so the scan never goes back over text it has passed.
export function stripHtml(s: string): string {
  if (!s.includes("<")) return s;
  // ASCII case only, as the regex's `i` flag compares; same length as `s`.
  const lower = s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
  const seen = new Map<string, number>();
  const find = (marker: string, from: number): number => {
    const known = seen.get(marker);
    if (known !== undefined && (known === -1 || known >= from)) return known;
    const at = lower.indexOf(marker, from);
    seen.set(marker, at);
    return at;
  };
  let out = "";
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt === -1) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, lt);
    let end = -1;
    if (lower.startsWith("<script", lt)) {
      const at = find("</script>", lt + 7);
      if (at !== -1) end = at + 9;
    }
    if (end === -1 && lower.startsWith("<style", lt)) {
      const at = find("</style>", lt + 6);
      if (at !== -1) end = at + 8;
    }
    if (end === -1 && s.startsWith("<!--", lt)) {
      const at = find("-->", lt + 4);
      if (at !== -1) end = at + 3;
    }
    if (end === -1) {
      const at = find(">", lt + 1);
      if (at !== -1) end = at + 1;
    }
    if (end === -1) {
      out += "<";
      i = lt + 1;
    } else {
      i = end;
    }
  }
  return out;
}

// A locale, currency or time zone name is short. A longer one is refused
// before Intl reads it (a valid 90 KB private-use locale took 100 ms or more
// per call), which also keeps the formatter caches' keys small.
function checkNameLength(value: string, what: string, ctx: FilterContext): string {
  if (value.length > LIMITS.maxLocaleChars) {
    ctx.fail(
      `The ${what} is ${value.length} characters; it can be ${LIMITS.maxLocaleChars} at most.`,
      "limit_exceeded",
    );
  }
  return value;
}

// A locale named in the template (`locale: "de-DE"`), or a filter error that
// says so: Intl throws a bare RangeError for one it can't read.
function checkLocale(locale: string, ctx: FilterContext): string {
  checkNameLength(locale, "locale", ctx);
  try {
    Intl.getCanonicalLocales(locale);
  } catch {
    ctx.fail(`"${locale}" isn't a locale (use one like en-US or de-DE).`);
  }
  return locale;
}

// A time zone named in the template, else the render's (UTC: no workspace
// setting yet, DYNAMIC_TEMPLATES.md §11.1).
function checkTimeZone(timeZone: string, ctx: FilterContext): string {
  return checkNameLength(timeZone, "time zone", ctx);
}

function money(
  amount: number,
  args: unknown[],
  named: Record<string, unknown>,
  ctx: FilterContext,
): string {
  const currency = checkNameLength(
    String(named.currency ?? args[0] ?? ctx.currency),
    "currency",
    ctx,
  ).toUpperCase();
  const locale = checkLocale(String(named.locale ?? args[1] ?? ctx.locale), ctx);
  try {
    return numberFormatter(locale, { style: "currency", currency }).format(amount);
  } catch {
    ctx.fail(`"${currency}" isn't a currency code (use three letters, like EUR or USD).`);
  }
}

// ---- the registry ----------------------------------------------------------------

const FILTER_LIST: FilterSpec[] = [
  // values
  {
    name: "default",
    group: "values",
    summary: "Use a fallback when the value is missing, empty or false. Makes the path optional.",
    example: { template: '{{ first_name | default: "there" }}', data: {}, output: "there" },
    args: [
      { name: "fallback", type: "any", description: "What to show instead." },
      {
        name: "allow_false",
        type: "boolean",
        optional: true,
        named: true,
        description: "Keep a false value instead of replacing it.",
      },
    ],
    input: ["any"],
    output: "any",
    handlesMissing: true,
    usesFallback: (v, named) => !(v === false && named.allow_false === true) && isBlank(v),
    apply: (v, args, named) =>
      v === false && named.allow_false === true ? v : isBlank(v) ? args[0] : v,
  },
  {
    name: "json",
    group: "values",
    summary: "Print a value as JSON (for debugging and data attributes).",
    example: { template: "{{ tags | json }}", data: { tags: ["a", "b"] }, output: '["a","b"]' },
    args: [],
    input: ["any"],
    output: "text",
    apply: (v) => JSON.stringify(v ?? null),
  },
  // numbers
  {
    name: "money",
    group: "numbers",
    summary: "Format an amount (19.90, not cents) as money in the currency and locale.",
    example: {
      template: '{{ total | money: "EUR" }}',
      data: { total: 1234.5 },
      output: "€1,234.50",
    },
    args: [
      {
        name: "currency",
        type: "text",
        optional: true,
        description: "ISO code, like EUR. Defaults to the data's `currency`, else USD.",
      },
      {
        name: "locale",
        type: "text",
        optional: true,
        named: true,
        description: "Like de-DE. Defaults to en-US.",
      },
    ],
    input: ["number"],
    output: "text",
    apply: (v, args, named, ctx) => {
      const n = num(v, ctx, "money");
      // A whole number from 1000 up may be cents. Text written with decimals
      // ("1000.00", as Shopify sends prices) says it isn't.
      const writtenWithDecimals = typeof v === "string" && v.includes(".");
      if (
        Number.isInteger(n) &&
        Math.abs(n) >= 1000 &&
        !writtenWithDecimals &&
        named.cents === undefined
      ) {
        ctx.warn(`money got ${n} with no decimals. If that's cents, use money_from_cents.`);
      }
      return money(n, args, named, ctx);
    },
  },
  {
    name: "money_from_cents",
    group: "numbers",
    summary: "Format an amount in cents (1990, as Stripe sends it) as money.",
    example: {
      template: '{{ amount | money_from_cents: "USD" }}',
      data: { amount: 1990 },
      output: "$19.90",
    },
    args: [
      { name: "currency", type: "text", optional: true, description: "ISO code, like USD." },
      { name: "locale", type: "text", optional: true, named: true, description: "Like en-GB." },
    ],
    input: ["number"],
    output: "text",
    apply: (v, args, named, ctx) => money(num(v, ctx, "money_from_cents") / 100, args, named, ctx),
  },
  {
    name: "number",
    group: "numbers",
    summary: "Format a number with the locale's separators, optionally with fixed decimals.",
    example: { template: "{{ points | number }}", data: { points: 12500 }, output: "12,500" },
    args: [
      {
        name: "decimals",
        type: "number",
        optional: true,
        description: "Exact number of decimals.",
      },
      { name: "locale", type: "text", optional: true, named: true, description: "Like fr-FR." },
    ],
    input: ["number"],
    output: "text",
    apply: (v, args, named, ctx) => {
      const n = num(v, ctx, "number");
      const d = args[0] === undefined ? undefined : intArg(args[0], 0, ctx, "decimals");
      if (d !== undefined && (d < 0 || d > 20))
        ctx.fail('"decimals" must be a whole number from 0 to 20.');
      const locale = checkLocale(String(named.locale ?? ctx.locale), ctx);
      return numberFormatter(
        locale,
        d === undefined ? {} : { minimumFractionDigits: d, maximumFractionDigits: d },
      ).format(n);
    },
  },
  ...arith("plus", "Add a number.", (a, b) => a + b, "{{ count | plus: 1 }}", { count: 2 }, "3"),
  ...arith(
    "minus",
    "Subtract a number.",
    (a, b) => a - b,
    "{{ stock | minus: 1 }}",
    { stock: 5 },
    "4",
  ),
  ...arith(
    "times",
    "Multiply by a number.",
    (a, b) => a * b,
    "{{ price | times: 2 }}",
    { price: 4.5 },
    "9",
  ),
  {
    name: "divided_by",
    group: "numbers",
    summary:
      "Divide by a number. Always a real division (7 / 2 = 3.5); add | floor for whole numbers.",
    example: { template: "{{ total | divided_by: 4 }}", data: { total: 10 }, output: "2.5" },
    args: [{ name: "divisor", type: "number", description: "The number to divide by." }],
    input: ["number"],
    output: "number",
    apply: (v, args, _n, ctx) => {
      const d = num(args[0], ctx, "divided_by's divisor");
      if (d === 0) ctx.fail("Can't divide by zero.");
      return cleanNumber(num(v, ctx, "divided_by") / d);
    },
  },
  {
    name: "modulo",
    group: "numbers",
    summary: "The remainder after dividing.",
    example: { template: "{{ forloop.index | modulo: 2 }}", output: "1" },
    args: [{ name: "divisor", type: "number", description: "The number to divide by." }],
    input: ["number"],
    output: "number",
    apply: (v, args, _n, ctx) => {
      const d = num(args[0], ctx, "modulo's divisor");
      if (d === 0) ctx.fail("Can't divide by zero.");
      return cleanNumber(num(v, ctx, "modulo") % d);
    },
  },
  {
    name: "round",
    group: "numbers",
    summary: "Round to a number of decimals (0 by default).",
    example: { template: "{{ rating | round: 1 }}", data: { rating: 4.36 }, output: "4.4" },
    args: [{ name: "decimals", type: "number", optional: true, description: "Decimals to keep." }],
    input: ["number"],
    output: "number",
    apply: (v, args, _n, ctx) => {
      const d = intArg(args[0], 0, ctx, "decimals");
      // As `number`: past 20 decimals 10 ** d stops being exact, and far
      // past it the result is Infinity or NaN (verifier on #1955).
      if (d < 0 || d > 20) ctx.fail('"decimals" must be a whole number from 0 to 20.');
      const f = 10 ** d;
      return cleanNumber(Math.round(num(v, ctx, "round") * f) / f);
    },
  },
  simpleNumber("ceil", "Round up to a whole number.", Math.ceil, "{{ 4.1 | ceil }}", "5"),
  simpleNumber("floor", "Round down to a whole number.", Math.floor, "{{ 4.9 | floor }}", "4"),
  simpleNumber("abs", "The number without its sign.", Math.abs, "{{ -3 | abs }}", "3"),
  {
    name: "at_least",
    group: "numbers",
    summary: "The larger of the value and a minimum.",
    example: { template: "{{ qty | at_least: 1 }}", data: { qty: 0 }, output: "1" },
    args: [{ name: "minimum", type: "number", description: "The smallest result." }],
    input: ["number"],
    output: "number",
    apply: (v, args, _n, ctx) =>
      Math.max(num(v, ctx, "at_least"), num(args[0], ctx, "at_least's minimum")),
  },
  {
    name: "at_most",
    group: "numbers",
    summary: "The smaller of the value and a maximum.",
    example: { template: "{{ qty | at_most: 10 }}", data: { qty: 25 }, output: "10" },
    args: [{ name: "maximum", type: "number", description: "The largest result." }],
    input: ["number"],
    output: "number",
    apply: (v, args, _n, ctx) =>
      Math.min(num(v, ctx, "at_most"), num(args[0], ctx, "at_most's maximum")),
  },
  {
    name: "pluralize",
    group: "text",
    summary: "The singular word for 1, the plural for anything else (the word only).",
    example: {
      template: '{{ count }} {{ count | pluralize: "item", "items" }}',
      data: { count: 3 },
      output: "3 items",
    },
    args: [
      { name: "singular", type: "text", description: "Word for exactly 1." },
      { name: "plural", type: "text", description: "Word for 0 or more than 1." },
    ],
    input: ["number", "list"],
    output: "text",
    apply: (v, args, _n, ctx) => {
      const n = Array.isArray(v) ? v.length : num(v, ctx, "pluralize");
      return n === 1 ? text(args[0]) : text(args[1]);
    },
  },
  // text
  simpleText(
    "upcase",
    "UPPER CASE.",
    (s) => s.toUpperCase(),
    "{{ code | upcase }}",
    { code: "save10" },
    "SAVE10",
  ),
  simpleText(
    "downcase",
    "lower case.",
    (s) => s.toLowerCase(),
    "{{ email | downcase }}",
    { email: "Ana@X.com" },
    "ana@x.com",
  ),
  simpleText(
    "capitalize",
    "First letter upper case, the rest unchanged.",
    (s) => s.charAt(0).toUpperCase() + s.slice(1),
    "{{ first_name | capitalize }}",
    { first_name: "ana" },
    "Ana",
  ),
  simpleText(
    "strip",
    "Remove spaces at both ends.",
    (s) => s.trim(),
    "{{ name | strip }}",
    { name: "  Ana " },
    "Ana",
  ),
  simpleText(
    "lstrip",
    "Remove spaces at the start.",
    (s) => s.replace(/^\s+/, ""),
    "{{ name | lstrip }}",
    { name: "  Ana" },
    "Ana",
  ),
  simpleText(
    "rstrip",
    "Remove spaces at the end.",
    (s) => s.trimEnd(),
    "{{ name | rstrip }}",
    { name: "Ana  " },
    "Ana",
  ),
  simpleText(
    "strip_html",
    "Remove HTML tags, keep the text.",
    (s) => stripHtml(s),
    "{{ description | strip_html }}",
    { description: "<b>New</b> in" },
    "New in",
  ),
  simpleText(
    "strip_newlines",
    "Remove line breaks.",
    (s) => s.replace(/\r?\n/g, ""),
    "{{ note | strip_newlines }}",
    { note: "a\nb" },
    "ab",
  ),
  simpleText(
    "url_encode",
    "Encode for use inside a URL.",
    (s) => encodeURIComponent(s),
    "{{ query | url_encode }}",
    { query: "a b&c" },
    "a%20b%26c",
  ),
  {
    name: "escape",
    group: "text",
    summary:
      "Escape HTML. Email output is already escaped, so this matters only in SMS and plain text.",
    example: { template: "{{ note | escape }}", data: { note: "<b>" }, output: "&lt;b&gt;" },
    args: [],
    input: ["text"],
    output: "text",
    apply: (v, _a, _n, ctx) =>
      ctx.output === "html" || ctx.escapedAfter ? text(v) : escapeHtml(text(v)),
  },
  {
    name: "truncate",
    group: "text",
    summary: "Cut text to a number of characters, ending with … (counted in).",
    example: {
      template: "{{ title | truncate: 12 }}",
      data: { title: "Merino wool sweater" },
      output: "Merino wool…",
    },
    args: [
      { name: "length", type: "number", description: "Maximum characters, including the ending." },
      {
        name: "ending",
        type: "text",
        optional: true,
        description: 'What marks the cut. Default "…".',
      },
    ],
    input: ["text"],
    output: "text",
    apply: (v, args, _n, ctx) => {
      const s = text(v);
      const max = intArg(args[0], 50, ctx, "length");
      const end = args[1] === undefined ? "…" : text(args[1]);
      // Characters, not UTF-16 units, read only as far as the cut.
      const keep = Math.max(0, max - Array.from(end).length);
      const head: string[] = [];
      let count = 0;
      for (const ch of s) {
        if (++count > max) return head.join("").trimEnd() + end;
        if (count <= keep) head.push(ch);
      }
      return s;
    },
  },
  {
    name: "truncatewords",
    group: "text",
    summary: "Keep the first N words, then …",
    example: {
      template: "{{ review | truncatewords: 3 }}",
      data: { review: "Fits well and warm" },
      output: "Fits well and…",
    },
    args: [
      { name: "words", type: "number", description: "Words to keep." },
      { name: "ending", type: "text", optional: true, description: 'Default "…".' },
    ],
    input: ["text"],
    output: "text",
    apply: (v, args, _n, ctx) => {
      const words = text(v).split(/\s+/).filter(Boolean);
      const max = intArg(args[0], 15, ctx, "words");
      return words.length <= max
        ? words.join(" ")
        : words.slice(0, max).join(" ") + (args[1] === undefined ? "…" : text(args[1]));
    },
  },
  textArg(
    "append",
    "Add text at the end.",
    (s, a) => s + a,
    '{{ name | append: "!" }}',
    { name: "Ana" },
    "Ana!",
  ),
  textArg(
    "prepend",
    "Add text at the start.",
    (s, a) => a + s,
    '{{ code | prepend: "#" }}',
    { code: "1001" },
    "#1001",
  ),
  textArg(
    "remove",
    "Remove every occurrence.",
    (s, a) => s.split(a).join(""),
    '{{ sku | remove: "-" }}',
    { sku: "A-1-2" },
    "A12",
  ),
  textArg(
    "remove_first",
    "Remove the first occurrence.",
    (s, a) => s.replace(a, ""),
    '{{ sku | remove_first: "-" }}',
    { sku: "A-1-2" },
    "A1-2",
  ),
  {
    name: "replace",
    group: "text",
    summary: "Replace every occurrence of one text with another.",
    example: {
      template: '{{ title | replace: "_", " " }}',
      data: { title: "red_shirt" },
      output: "red shirt",
    },
    args: [
      { name: "find", type: "text", description: "Text to find." },
      { name: "with", type: "text", description: "Replacement." },
    ],
    input: ["text"],
    output: "text",
    apply: (v, args, _n, ctx) => {
      const s = text(v);
      const find = text(args[0]);
      const by = text(args[1]);
      if (by.length > find.length)
        ctx.fit(s.length + occurrences(s, find) * (by.length - find.length));
      return s.split(find).join(by);
    },
  },
  {
    name: "replace_first",
    group: "text",
    summary: "Replace the first occurrence.",
    example: {
      template: '{{ title | replace_first: "-", " " }}',
      data: { title: "a-b-c" },
      output: "a b-c",
    },
    args: [
      { name: "find", type: "text", description: "Text to find." },
      { name: "with", type: "text", description: "Replacement." },
    ],
    input: ["text"],
    output: "text",
    // The replacement is literal ("$$" stays "$$"), as in Liquid: a function
    // replacer, so String.replace never reads $-patterns in it.
    apply: (v, args) => {
      const by = text(args[1]);
      return text(v).replace(text(args[0]), () => by);
    },
  },
  {
    name: "split",
    group: "text",
    summary: "Split text into a list.",
    example: { template: '{{ tags | split: "," | size }}', data: { tags: "a,b,c" }, output: "3" },
    args: [{ name: "separator", type: "text", description: "Where to split." }],
    input: ["text"],
    output: "list",
    apply: (v, args) => (v === null || v === undefined ? [] : text(v).split(text(args[0]))),
  },
  {
    name: "newline_to_br",
    group: "html",
    summary: "Turn line breaks into <br> in email HTML.",
    example: {
      template: "{{ address | newline_to_br }}",
      data: { address: "1 Main St\nOslo" },
      output: "1 Main St<br />Oslo",
    },
    args: [],
    input: ["text"],
    output: "text",
    htmlOnly: true,
    apply: (v, _a, _n, ctx) =>
      ctx.output === "html"
        ? new SafeString(escapeHtml(text(v)).replace(/\r?\n/g, "<br />"))
        : text(v),
  },
  {
    name: "raw",
    group: "html",
    summary: "Print without escaping. Only inside an HTML block, with data you control.",
    example: {
      template: "{{ snippet | raw }}",
      data: { snippet: "<b>Hi</b>" },
      output: "<b>Hi</b>",
    },
    args: [],
    input: ["text"],
    output: "text",
    htmlOnly: true,
    apply: (v) => new SafeString(text(v)),
  },
  // lists (size, first, last and slice also work on text)
  {
    name: "size",
    group: "lists",
    summary: "How many items in a list, or characters in text.",
    example: {
      template: "{{ order.items | size }}",
      data: { order: { items: [1, 2, 3] } },
      output: "3",
    },
    args: [],
    input: ["list", "text", "object"],
    output: "number",
    apply: (v) =>
      Array.isArray(v)
        ? v.length
        : isPlainObject(v)
          ? Object.keys(v).length
          : v === null || v === undefined
            ? 0
            : Array.from(text(v)).length,
  },
  {
    name: "first",
    group: "lists",
    summary: "The first item of a list (or character of text).",
    example: { template: "{{ items | first }}", data: { items: ["a", "b"] }, output: "a" },
    args: [],
    input: ["list", "text"],
    output: "any",
    apply: (v) => {
      if (Array.isArray(v)) return v[0];
      if (typeof v !== "string") return undefined;
      const cp = v.codePointAt(0);
      return cp === undefined ? undefined : String.fromCodePoint(cp);
    },
  },
  {
    name: "last",
    group: "lists",
    summary: "The last item of a list (or character of text).",
    example: { template: "{{ items | last }}", data: { items: ["a", "b"] }, output: "b" },
    args: [],
    input: ["list", "text"],
    output: "any",
    apply: (v) =>
      Array.isArray(v) ? v[v.length - 1] : typeof v === "string" ? Array.from(v).pop() : undefined,
  },
  {
    name: "slice",
    group: "lists",
    summary: "Part of a list or text: from a start (negative counts from the end), for a length.",
    example: {
      template: "{{ items | slice: 0, 2 | join }}",
      data: { items: ["a", "b", "c"] },
      output: "a, b",
    },
    args: [
      { name: "start", type: "number", description: "First position, from 0." },
      { name: "length", type: "number", optional: true, description: "How many. Default 1." },
    ],
    input: ["list", "text"],
    output: "any",
    apply: (v, args, _n, ctx) => {
      const start = intArg(args[0], 0, ctx, "start");
      const len = intArg(args[1], 1, ctx, "length");
      const arr = Array.isArray(v) ? v : Array.from(text(v));
      const from = start < 0 ? Math.max(0, arr.length + start) : start;
      const out = arr.slice(from, from + Math.max(0, len));
      return Array.isArray(v) ? out : out.join("");
    },
  },
  {
    name: "join",
    group: "lists",
    summary: 'Join a list into text. Default separator ", ".',
    example: {
      template: '{{ sizes | join: " / " }}',
      data: { sizes: ["S", "M"] },
      output: "S / M",
    },
    args: [{ name: "separator", type: "text", optional: true, description: 'Default ", ".' }],
    input: ["list"],
    output: "text",
    apply: (v, args, _n, ctx) => {
      const items = list(v, ctx, "join").map(text);
      const separator = args[0] === undefined ? ", " : text(args[0]);
      let length = Math.max(0, items.length - 1) * separator.length;
      for (const item of items) length += item.length;
      ctx.fit(length);
      return items.join(separator);
    },
  },
  {
    name: "where",
    group: "lists",
    summary: "Keep the items whose field equals a value (or is present, with no value).",
    example: {
      template: '{{ items | where: "status", "shipped" | size }}',
      data: { items: [{ status: "shipped" }, { status: "pending" }] },
      output: "1",
    },
    args: [
      { name: "field", type: "text", description: "The item field, like status or variant.size." },
      {
        name: "value",
        type: "any",
        optional: true,
        description: "Keep items where the field equals this.",
      },
    ],
    input: ["list"],
    output: "list",
    apply: (v, args, _n, ctx) => {
      const items = list(v, ctx, "where");
      const path = fieldPath(args[0], ctx);
      return items.filter((item) => {
        const f = prop(item, path, ctx);
        return args.length < 2 ? !isBlank(f) : equals(f, args[1], ctx.work);
      });
    },
  },
  {
    name: "reject",
    group: "lists",
    summary:
      "The opposite of where: drop the items whose field equals a value (or is present, with no value).",
    example: {
      template: '{{ items | reject: "status", "sold_out" | size }}',
      data: { items: [{ status: "sold_out" }, { status: "active" }, { status: "active" }] },
      output: "2",
    },
    args: [
      { name: "field", type: "text", description: "The item field, like status or variant.size." },
      {
        name: "value",
        type: "any",
        optional: true,
        description: "Drop items where the field equals this.",
      },
    ],
    input: ["list"],
    output: "list",
    apply: (v, args, _n, ctx) => {
      const items = list(v, ctx, "reject");
      const path = fieldPath(args[0], ctx);
      return items.filter((item) => {
        const f = prop(item, path, ctx);
        return args.length < 2 ? isBlank(f) : !equals(f, args[1], ctx.work);
      });
    },
  },
  {
    name: "has",
    group: "lists",
    summary:
      "true when any item's field equals a value (or is present, with no value). For conditions.",
    example: {
      template: '{% if items | has: "gift_card", true %}Gift card inside{% endif %}',
      data: { items: [{ gift_card: false }, { gift_card: true }] },
      output: "Gift card inside",
    },
    args: [
      { name: "field", type: "text", description: "The item field." },
      { name: "value", type: "any", optional: true, description: "The value to look for." },
    ],
    input: ["list"],
    output: "boolean",
    apply: (v, args, _n, ctx) => {
      const items = list(v, ctx, "has");
      const path = fieldPath(args[0], ctx);
      return items.some((item) => {
        const f = prop(item, path, ctx);
        return args.length < 2 ? !isBlank(f) : equals(f, args[1], ctx.work);
      });
    },
  },
  {
    name: "batch",
    group: "lists",
    summary:
      "Split a list into groups of a size, for rows of a grid: loop over the groups, then their items.",
    example: {
      template: '{% for row in products | batch: 2 %}[{{ row | map: "title" | join }}]{% endfor %}',
      data: { products: [{ title: "Cap" }, { title: "Tee" }, { title: "Mug" }] },
      output: "[Cap, Tee][Mug]",
    },
    args: [{ name: "size", type: "number", description: "Items per group, 1 to 100." }],
    input: ["list"],
    output: "list",
    apply: (v, args, _n, ctx) => {
      const size = intArg(args[0], 0, ctx, "size");
      if (size < 1 || size > 100) ctx.fail('"size" must be a whole number from 1 to 100.');
      const items = list(v, ctx, "batch");
      const out: unknown[][] = [];
      for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
      return out;
    },
  },
  {
    name: "map",
    group: "lists",
    summary: "A list of one field from every item.",
    example: {
      template: '{{ items | map: "title" | join }}',
      data: { items: [{ title: "Cap" }, { title: "Tee" }] },
      output: "Cap, Tee",
    },
    args: [{ name: "field", type: "text", description: "The item field." }],
    input: ["list"],
    output: "list",
    apply: (v, args, _n, ctx) => {
      const items = list(v, ctx, "map");
      const path = fieldPath(args[0], ctx);
      return items.map((item) => prop(item, path, ctx));
    },
  },
  {
    name: "sum",
    group: "lists",
    summary: "Add up a list of numbers, or one field of every item. Never joins text.",
    example: {
      template: '{{ items | sum: "quantity" }}',
      data: { items: [{ quantity: 2 }, { quantity: 1 }] },
      output: "3",
    },
    args: [
      { name: "field", type: "text", optional: true, description: "The item field to add up." },
    ],
    input: ["list"],
    output: "number",
    apply: (v, args, _n, ctx) => {
      const items = list(v, ctx, "sum");
      const path = args[0] === undefined ? undefined : fieldPath(args[0], ctx);
      return cleanNumber(
        items.reduce<number>((acc, item) => {
          const x = path === undefined ? item : prop(item, path, ctx);
          if (x === null || x === undefined) return acc;
          return acc + num(x, ctx, "sum");
        }, 0),
      );
    },
  },
  {
    name: "sort",
    group: "lists",
    summary:
      "Sort a list, or a list of items by a field. Numbers sort as numbers; empty values go last.",
    example: {
      template: '{{ items | sort: "price" | map: "title" | join }}',
      data: {
        items: [
          { title: "B", price: 9 },
          { title: "A", price: 5 },
        ],
      },
      output: "A, B",
    },
    args: [
      { name: "field", type: "text", optional: true, description: "The item field to sort by." },
    ],
    input: ["list"],
    output: "list",
    apply: (v, args, _n, ctx) => sortList(list(v, ctx, "sort"), args[0], false, ctx),
  },
  {
    name: "sort_natural",
    group: "lists",
    summary: "Like sort, ignoring upper and lower case.",
    example: {
      template: "{{ names | sort_natural | join }}",
      data: { names: ["bo", "Al"] },
      output: "Al, bo",
    },
    args: [
      { name: "field", type: "text", optional: true, description: "The item field to sort by." },
    ],
    input: ["list"],
    output: "list",
    apply: (v, args, _n, ctx) => sortList(list(v, ctx, "sort_natural"), args[0], true, ctx),
  },
  {
    name: "reverse",
    group: "lists",
    summary: "The list in reverse order.",
    example: {
      template: "{{ items | reverse | join }}",
      data: { items: [1, 2, 3] },
      output: "3, 2, 1",
    },
    args: [],
    input: ["list"],
    output: "list",
    apply: (v, _a, _n, ctx) => [...list(v, ctx, "reverse")].reverse(),
  },
  {
    name: "uniq",
    group: "lists",
    summary: "The list without repeats.",
    example: {
      template: "{{ tags | uniq | join }}",
      data: { tags: ["a", "a", "b"] },
      output: "a, b",
    },
    args: [],
    input: ["list"],
    output: "list",
    apply: (v, _a, _n, ctx) => uniqList(list(v, ctx, "uniq"), ctx),
  },
  {
    name: "compact",
    group: "lists",
    summary: "The list without empty items (or items whose field is empty).",
    example: {
      template: "{{ items | compact | size }}",
      data: { items: [1, null, 2] },
      output: "2",
    },
    args: [
      {
        name: "field",
        type: "text",
        optional: true,
        description: "Drop items whose field is empty.",
      },
    ],
    input: ["list"],
    output: "list",
    apply: (v, args, _n, ctx) => {
      const items = list(v, ctx, "compact");
      if (args[0] === undefined) return items.filter((item) => item !== null && item !== undefined);
      const path = fieldPath(args[0], ctx);
      return items.filter((item) => !isBlank(prop(item, path, ctx)));
    },
  },
  {
    name: "concat",
    group: "lists",
    summary: "Join two lists.",
    example: { template: "{{ a | concat: b | join }}", data: { a: [1], b: [2] }, output: "1, 2" },
    args: [{ name: "list", type: "list", description: "The list to add." }],
    input: ["list"],
    output: "list",
    apply: (v, args, _n, ctx) => [
      ...list(v, ctx, "concat"),
      ...list(args[0], ctx, "concat's argument"),
    ],
  },
  // dates
  {
    name: "date",
    group: "dates",
    summary:
      'Format a date: a style (short, medium, long, full, datetime, time) or strftime codes like "%b %-d, %Y". In UTC unless a time zone is named. A day with no time (2026-09-26, or a Date field\'s value) prints as that day in every zone.',
    example: {
      template: '{{ order.created_at | date: "%b %-d, %Y" }}',
      data: { order: { created_at: "2026-12-08T10:00:00Z" } },
      output: "Dec 8, 2026",
    },
    args: [
      {
        name: "format",
        type: "text",
        optional: true,
        description: 'A style or strftime codes. Default "medium".',
      },
      {
        name: "timezone",
        type: "text",
        optional: true,
        named: true,
        description: "IANA zone, like Europe/Berlin.",
      },
      {
        name: "locale",
        type: "text",
        optional: true,
        named: true,
        description: "Like de-DE, for month and day names.",
      },
    ],
    input: ["date", "text", "number"],
    output: "text",
    apply: (v, args, named, ctx) => {
      const d = toDate(v, ctx);
      if (!d) {
        return ctx.fail(
          `date needs a date (like 2026-12-08T10:00:00Z or epoch seconds), but got ${typeName(v)}${typeof v === "string" ? ` ("${v.slice(0, 40)}")` : ""}.`,
          "type_error",
        );
      }
      const timeZone = checkTimeZone(String(named.timezone ?? ctx.timeZone), ctx);
      try {
        dateFormatter("en-US", timeZone, {});
      } catch {
        ctx.fail(`"${timeZone}" isn't a time zone (use a name like Europe/Berlin).`);
      }
      const locale = checkLocale(String(named.locale ?? ctx.locale), ctx);
      const format = args[0] === undefined ? "medium" : text(args[0]);
      if (format.length > LIMITS.maxDateFormatChars) {
        ctx.fail(
          `The format is ${format.length} characters; it can be ${LIMITS.maxDateFormatChars} at most.`,
        );
      }
      // A day is the same day everywhere: the zone is still checked, not used.
      return formatDate(d, format, locale, isCalendarDay(v) ? "UTC" : timeZone);
    },
  },
  {
    name: "days_until",
    group: "dates",
    summary:
      "Calendar days from today to a date, in UTC. 0 on the day, negative once it has passed.",
    example: {
      template: "Ships in {{ ships_at | days_until }} days",
      data: { ships_at: "2026-12-18" },
      output: "Ships in 10 days",
    },
    args: [
      {
        name: "timezone",
        type: "text",
        optional: true,
        named: true,
        description: "IANA zone, like Europe/Berlin.",
      },
    ],
    input: ["date", "text", "number"],
    output: "number",
    apply: (v, _a, named, ctx) => calendarDaysFromToday(v, named, ctx, "days_until"),
  },
  {
    name: "days_since",
    group: "dates",
    summary:
      "Calendar days from a date to today, in UTC. 0 on the day, negative for a future date.",
    example: {
      template: "Last order {{ last_order_at | days_since }} days ago",
      data: { last_order_at: "2026-11-08T18:30:00Z" },
      output: "Last order 30 days ago",
    },
    args: [
      {
        name: "timezone",
        type: "text",
        optional: true,
        named: true,
        description: "IANA zone, like Europe/Berlin.",
      },
    ],
    input: ["date", "text", "number"],
    output: "number",
    apply: (v, _a, named, ctx) => -calendarDaysFromToday(v, named, ctx, "days_since") || 0,
  },
];

// Whole calendar days from today to a date, each read as a day in the zone:
// 23:30 tonight is still today, 00:10 tomorrow is 1 day away. A date that is
// a day (isCalendarDay) is that day, never shifted into the zone.
function calendarDaysFromToday(
  v: unknown,
  named: Record<string, unknown>,
  ctx: FilterContext,
  name: string,
): number {
  const d = toDate(v, ctx);
  if (!d) {
    return ctx.fail(
      `${name} needs a date (like 2026-12-08T10:00:00Z or epoch seconds), but got ${typeName(v)}${typeof v === "string" ? ` ("${v.slice(0, 40)}")` : ""}.`,
      "type_error",
    );
  }
  const timeZone = checkTimeZone(String(named.timezone ?? ctx.timeZone), ctx);
  let format: Intl.DateTimeFormat;
  try {
    format = dateFormatter("en-CA", timeZone, CALENDAR_DAY);
  } catch {
    return ctx.fail(`"${timeZone}" isn't a time zone (use a name like Europe/Berlin).`);
  }
  const dayNumber = (date: Date) => {
    const p = Object.fromEntries(format.formatToParts(date).map((x) => [x.type, x.value]));
    return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / 86_400_000;
  };
  // A calendar day is that day in every zone (isCalendarDay); today is the zone's.
  const target = isCalendarDay(v) ? Math.floor(d.getTime() / 86_400_000) : dayNumber(d);
  return target - dayNumber(ctx.now);
}

// Sort by each item's key (the item, or its field). Each key and its number
// are read once per item, not once per comparison, and each comparison is a
// step of work. The comparisons are the ones the sort always made, on the same
// values in the same order, so the result is the same.
function sortList(
  items: unknown[],
  field: unknown,
  natural: boolean,
  ctx: FilterContext,
): unknown[] {
  const path = field === undefined ? undefined : fieldPath(field, ctx);
  const keyed = items.map((item) => {
    const key = path === undefined ? item : prop(item, path, ctx);
    const empty = key === null || key === undefined;
    return {
      item,
      empty,
      n: empty ? null : toNumber(key),
      s: empty ? "" : natural ? text(key).toLowerCase() : text(key),
    };
  });
  keyed.sort((a, b) => {
    ctx.work(1);
    if (a.empty || b.empty) return a.empty === b.empty ? 0 : a.empty ? 1 : -1;
    if (a.n !== null && b.n !== null) return a.n - b.n;
    return a.s < b.s ? -1 : a.s > b.s ? 1 : 0;
  });
  return keyed.map((k) => k.item);
}

// uniq: the list without an item equal (equals) to one before it. A number
// equals numeric text of the same value (2 and "2", " 2 "), text equals the
// same text, null equals undefined, a list equals a list of equal items, and
// anything else only itself. Text and numbers are looked up in sets; only
// lists are compared one by one, each comparison counted as work, so a list
// of many lists runs out of steps instead of time.
function uniqList(items: unknown[], ctx: FilterContext): unknown[] {
  const out: unknown[] = [];
  // What the kept items are, for the lookups. A repeat is left out of these
  // too: equality across types isn't transitive (2 equals "2" and "2.0", which
  // don't equal each other), so only a kept item may make a later one a repeat.
  const texts = new Set<string>();
  const textNumbers = new Set<number>();
  const numbers = new Set<number>();
  const same = new Set<unknown>();
  const lists: unknown[][] = [];
  let nullish = false;
  for (const item of items) {
    const value = item instanceof SafeString ? item.value : item;
    if (value === null || value === undefined) {
      if (nullish) continue;
      nullish = true;
    } else if (typeof value === "string") {
      const n = toNumber(value);
      if (texts.has(value) || (n !== null && numbers.has(n))) continue;
      texts.add(value);
      if (n !== null) textNumbers.add(n);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      if (numbers.has(value) || textNumbers.has(value)) continue;
      numbers.add(value);
    } else if (Array.isArray(value)) {
      // A comparison is a step, and equals counts what it reads (nested
      // lists by their elements).
      const repeat = lists.some((o) => {
        ctx.work(1);
        return equals(o, value, ctx.work);
      });
      if (repeat) continue;
      lists.push(value);
    } else if (!(typeof value === "number" && Number.isNaN(value))) {
      // true/false, Infinity, an object: equal only to itself. NaN never is.
      if (same.has(value)) continue;
      same.add(value);
    }
    out.push(item);
  }
  return out;
}

function arith(
  name: string,
  summary: string,
  op: (a: number, b: number) => number,
  template: string,
  data: Record<string, unknown>,
  output: string,
): FilterSpec[] {
  return [
    {
      name,
      group: "numbers",
      summary,
      example: { template, data, output },
      args: [{ name: "number", type: "number", description: "The other number." }],
      input: ["number"],
      output: "number",
      apply: (v, args, _n, ctx) =>
        cleanNumber(op(num(v, ctx, name), num(args[0], ctx, `${name}'s argument`))),
    },
  ];
}

function simpleNumber(
  name: string,
  summary: string,
  fn: (n: number) => number,
  template: string,
  output: string,
): FilterSpec {
  return {
    name,
    group: "numbers",
    summary,
    example: { template, output },
    args: [],
    input: ["number"],
    output: "number",
    apply: (v, _a, _n, ctx) => fn(num(v, ctx, name)),
  };
}

function simpleText(
  name: string,
  summary: string,
  fn: (s: string) => string,
  template: string,
  data: Record<string, unknown>,
  output: string,
): FilterSpec {
  return {
    name,
    group: "text",
    summary,
    example: { template, data, output },
    args: [],
    input: ["text"],
    output: "text",
    apply: (v) => fn(text(v)),
  };
}

function textArg(
  name: string,
  summary: string,
  fn: (s: string, a: string) => string,
  template: string,
  data: Record<string, unknown>,
  output: string,
): FilterSpec {
  return {
    name,
    group: "text",
    summary,
    example: { template, data, output },
    args: [{ name: "text", type: "text", description: "The text." }],
    input: ["text"],
    output: "text",
    apply: (v, args) => fn(text(v), text(args[0])),
  };
}

export const FILTERS: ReadonlyMap<string, FilterSpec> = new Map(
  FILTER_LIST.map((f) => [f.name, f]),
);

export function filterNames(): string[] {
  return [...FILTERS.keys()];
}
