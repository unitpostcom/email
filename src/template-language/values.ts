// How template values behave: truthiness, blank/empty, comparison, number
// coercion and printing. One place, so the interpreter, the filters and
// Condition blocks agree.

// A value that must not be HTML-escaped again (the `raw` filter, in HTML output).
export class SafeString {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    !(v instanceof SafeString) &&
    !(v instanceof Date)
  );
}

// Liquid truthiness: only false and nil are falsy. Matches Shopify, so an empty
// string or 0 still counts as present; templates test emptiness with `blank`.
export function isTruthy(v: unknown): boolean {
  return v !== false && v !== null && v !== undefined;
}

// `blank`: nil, false, "", whitespace-only text, [] and {}.
export function isBlank(v: unknown): boolean {
  if (v === null || v === undefined || v === false) return true;
  if (v instanceof SafeString) return v.value.trim() === "";
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (isPlainObject(v)) return Object.keys(v).length === 0;
  return false;
}

// `empty`: "", [] and {} (not nil, not whitespace).
export function isEmpty(v: unknown): boolean {
  if (typeof v === "string") return v === "";
  if (v instanceof SafeString) return v.value === "";
  if (Array.isArray(v)) return v.length === 0;
  if (isPlainObject(v)) return Object.keys(v).length === 0;
  return false;
}

// Text that is exactly a number. Linear: the digits before and after the dot
// can only split one way (`\d+\.?\d*` backtracked through every split, seconds
// on 40,000 digits and an "x"). The same texts match.
const NUMERIC_TEXT = /^[-+]?(\d+(\.\d*)?|\.\d+)(e[-+]?\d+)?$/i;

// A number from a number, or from text that is exactly a number ("19.90",
// " 3 ", "1e3"). Anything else is null; callers decide whether that's an error.
export function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" || v instanceof SafeString) {
    const s = String(v).trim();
    if (s === "" || !NUMERIC_TEXT.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

// Hide float noise from arithmetic (0.1 + 0.2 prints 0.3), keep real precision.
export function cleanNumber(n: number): number {
  return Number.isInteger(n) ? n : Number(n.toPrecision(12));
}

export function typeName(v: unknown): string {
  if (v === null || v === undefined) return "empty";
  if (Array.isArray(v)) return "a list";
  if (v instanceof SafeString) return "text";
  if (isPlainObject(v)) return "an object";
  if (typeof v === "string") return "text";
  if (typeof v === "number") return "a number";
  if (typeof v === "boolean") return "true/false";
  return typeof v;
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
export function isCalendarDay(v: unknown): boolean {
  return typeof v === "string" && CALENDAR_DAY_TEXT.test(v.trim());
}

// A Date contact field holds its day as "2026-07-09T00:00:00.000Z", and a
// condition names it as "2026-07-09": the same day, so they compare as days.
// As text they never matched ("is", "is on or before"), and "is after" held on
// the day itself, while a preview with plain sample dates showed the opposite.
function asDays(a: unknown, b: unknown): [string, string] | null {
  // Long text isn't a day, and isn't trimmed to find out.
  if (typeof a !== "string" || typeof b !== "string" || a.length > 40 || b.length > 40) return null;
  if (!isCalendarDay(a) || !isCalendarDay(b)) return null;
  return [a.trim().slice(0, 10), b.trim().slice(0, 10)];
}

// `work`, when given (a render's step count), is told what the comparison
// reads before it reads it: each element of two lists of one length, and the
// text a number is read from. Lists of lists cost what they compare, not their
// top-level length (review round 3, N2: `x contains y` over lists of 15,000
// numbers ran 560 ms on a handful of counted steps).
export function equals(a: unknown, b: unknown, work?: (steps: number) => void): boolean {
  if (a instanceof SafeString) a = a.value;
  if (b instanceof SafeString) b = b.value;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (typeof a === "number" || typeof b === "number") {
    if (work) work(textSteps(a) + textSteps(b));
    const x = toNumber(a);
    const y = toNumber(b);
    if (x !== null && y !== null) return x === y;
  }
  // A Yes/No field reached templates as the text "true" / "false" until
  // 2026-12-22, and `vip == "true"` was the documented way to test one.
  if (typeof a === "boolean" && typeof b === "string") return String(a) === b;
  if (typeof b === "boolean" && typeof a === "string") return String(b) === a;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    if (work) work(a.length);
    for (let i = 0; i < a.length; i++) if (!equals(a[i], b[i], work)) return false;
    return true;
  }
  const days = asDays(a, b);
  return days ? days[0] === days[1] : a === b;
}

// Text is read 64 characters to a step (evaluate.ts TEXT_CHARS_PER_STEP).
function textSteps(v: unknown): number {
  return typeof v === "string" ? v.length >> 6 : 0;
}

// < > <= >= : numbers (or numeric text) compare as numbers, ISO dates and other
// text compare as text. A missing side is never greater or smaller.
export function compare(a: unknown, b: unknown): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  const x = toNumber(a);
  const y = toNumber(b);
  if (x !== null && y !== null) return x - y;
  if (
    (typeof a === "string" || a instanceof SafeString) &&
    (typeof b === "string" || b instanceof SafeString)
  ) {
    const [s, t] = asDays(a, b) ?? [String(a), String(b)];
    return s < t ? -1 : s > t ? 1 : 0;
  }
  return null;
}

export function contains(
  haystack: unknown,
  needle: unknown,
  work?: (steps: number) => void,
): boolean {
  if (haystack === null || haystack === undefined) return false;
  if (Array.isArray(haystack)) return haystack.some((v) => equals(v, needle, work));
  if (typeof haystack === "string" || haystack instanceof SafeString) {
    return needle !== null && needle !== undefined && String(haystack).includes(String(needle));
  }
  if (isPlainObject(haystack))
    return typeof needle === "string" && Object.prototype.hasOwnProperty.call(haystack, needle);
  return false;
}

// How a value prints in output. Objects are refused by the interpreter before
// this is reached (a template printing a whole object is a mistake to report).
// A number prints exactly as the data has it (as v1 prints it); the
// arithmetic filters tidy their own results (0.1 | plus: 0.2 is 0.3).
export function stringify(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof SafeString) return v.value;
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString();
  if (Array.isArray(v)) return v.map(stringify).join(", ");
  return "";
}
