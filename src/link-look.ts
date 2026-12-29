// What a reader sees of a link in HTML, as far as it can be told without a
// browser (unsubscribe-link.ts: is the email's own unsubscribe link there to
// see?). Two things the markup alone doesn't say:
//
//   - the email's own `<style>` rules, for selectors that name an element
//     (`.hide`, `a.quiet`, `#opt-out`) and what it is in (`.footer a`,
//     `td > a`), in the order CSS applies them;
//   - the colour behind the words, from the backgrounds around them.
//
// Not a CSS engine. What it can't work out (`[attr]`, `a + b`, a picture or a
// gradient behind the text) is "can't tell", and a link we can't judge counts
// as seen: the email keeps its one footer. Unless such a rule would hide it:
// then ours stays, since an email with no way out is worse than one with two
// (review of #2244). Linear in the HTML and the styles.

import { contrastRatio, parseColor, seeThrough } from "./color";
import { stripDelimited } from "./linear-scans";

/** The colour behind an element, or null when it can't be told. */
export type Backdrop = string | null;

/** Under this contrast nobody reads the words: #ececec on white is 1.18. */
const UNSEEN_CONTRAST = 1.2;

const solid = (color: string | undefined | null): string | null => {
  if (!color) return null;
  const c = color.trim().toLowerCase();
  // Half see-through: what's behind it decides too.
  if (seeThrough(c)) return null;
  return parseColor(c) ? c : null;
};

/** Words in this colour can't be read on this backdrop. False when either can't be told. */
export function blendsIn(color: string | undefined | null, backdrop: Backdrop): boolean {
  const ratio = contrastRatio(solid(color), backdrop);
  return ratio !== null && ratio < UNSEEN_CONTRAST;
}

/** The backdrop inside an element: its own background, else the one around it. */
export function backdropWithin(
  css: ReadonlyMap<string, string>,
  around: Backdrop,
  attr?: string,
): Backdrop {
  const image = css.get("background-image");
  if (image !== undefined && image !== "none") return null;
  let color = attr?.trim().toLowerCase();
  // The later of the two is what shows.
  for (const [prop, value] of css)
    if (prop === "background-color" || prop === "background") color = value;
  if (!color || color === "transparent" || color === "none" || color === "inherit") return around;
  return solid(color);
}

// ------------------------------------------------------------- <style> --

type Names = { tag: string; id: string; classes: string[] };
type Rule = Names & {
  /** What the element must be in, nearest first; `direct`: with nothing between. */
  within: (Names & { direct: boolean })[];
  weight: number;
  order: number;
  /** The selector asks for more than names: it may not apply. */
  unsure: boolean;
  decls: [prop: string, value: string, important: boolean][];
};
export type Sheet = {
  byKey: Map<string, Rule[]>;
  checks: number;
  /** A rule we can't place counts as one that holds. */
  every: boolean;
};

// The declarations that hide an element or colour its words.
const PROPS = new Set([
  "display",
  "visibility",
  "opacity",
  "text-indent",
  "position",
  "left",
  "top",
  "right",
  "bottom",
  "transform",
  "filter",
  "pointer-events",
  "overflow",
  "overflow-x",
  "overflow-y",
  "height",
  "max-height",
  "width",
  "max-width",
  "margin",
  "margin-left",
  "margin-top",
  "clip",
  "clip-path",
  "font",
  "font-size",
  "color",
  "-webkit-text-fill-color",
  "background",
  "background-color",
  "background-image",
]);
// Work one email may ask for: past it the rules are left out, and links count.
const MAX_CHECKS = 100_000;
const UNKNOWN = "?";

function declarations(css: string): Rule["decls"] {
  // The last of each is the one that applies.
  const out = new Map<string, Rule["decls"][number]>();
  for (const d of css.toLowerCase().replace(/\s+/g, "").split(";")) {
    const c = d.indexOf(":");
    const prop = d.slice(0, Math.max(c, 0));
    if (!PROPS.has(prop)) continue;
    const important = d.endsWith("!important");
    out.delete(`${prop}${important}`);
    out.set(`${prop}${important}`, [prop, d.slice(c + 1, important ? -10 : undefined), important]);
  }
  return [...out.values()];
}

function namesIn(selector: string): Names {
  const out: Names = { tag: "", id: "", classes: [] };
  for (const name of selector.match(/[.#]?[\w-]+/g) ?? []) {
    if (name[0] === ".") out.classes.push(name.slice(1));
    else if (name[0] === "#") out.id = name.slice(1);
    else out.tag = name.toLowerCase();
  }
  return out;
}

// Rules that don't hold for the email as it opens: a link pointed at or
// pressed, a part of an element, and one app only (Outlook's dark mode,
// `[owa]`, Gmail's `u + .body`).
const NOT_AT_REST =
  /:(?:hover|active|focus|visited|:|before|after|first-l)|\[(?:data-ogs[bc]|owa|x-apple-data-detectors)\b|^u\s*\+/i;

// `@media` that holds on every screen: `all`, `screen`, or a width no phone is under.
const ANY_SCREEN =
  /^@media\s+(?:only\s+)?(?:(?:all|screen)(?:\s*,\s*(?:all|screen|print))*|(?:(?:all|screen)\s+and\s*)?\(\s*min-(?:device-)?width\s*:\s*(?:[0-2]?\d{1,2}|3[01]\d|320)px\s*\))$/i;

// How strongly a selector holds: ids, then classes, `:hover` and `[attr]`, then tags.
function weightOf(selector: string): number {
  let weight = 0;
  for (const name of selector.match(/[.#:[]?[\w-]+/g) ?? [])
    weight += name[0] === "#" ? 10_000 : /[.:[]/.test(name[0]!) ? 100 : 1;
  return weight;
}

/** The `<style>` rules of an email, or null when it has none that matter. `media`: whatever could touch our own footer, so those for some screens and those we can't place count too. */
export function readSheet(html: string, media = false): Sheet | null {
  if (!/<style/i.test(html)) return null;
  const visible = stripDelimited(html, "<!--", "-->");
  const lower = visible.toLowerCase();
  const byKey = new Map<string, Rule[]>();
  let order = 0;
  for (let at = lower.indexOf("<style"); at >= 0; at = lower.indexOf("<style", at)) {
    const open = lower.indexOf(">", at);
    if (open < 0) break;
    const close = lower.indexOf("</style", open);
    const css = stripDelimited(visible.slice(open + 1, close < 0 ? undefined : close), "/*", "*/");
    at = close < 0 ? lower.length : close;
    let i = 0;
    while (i < css.length) {
      const brace = css.indexOf("{", i);
      if (brace < 0) break;
      // `@import …;` before a rule isn't part of its selector.
      const before = css.slice(i, brace);
      const head = before
        .slice(Math.max(before.lastIndexOf(";"), before.lastIndexOf("}")) + 1)
        .trim();
      let end = css.indexOf("}", brace);
      if (end < 0) end = css.length;
      if (ANY_SCREEN.test(head) || (media && /^@(?:media|supports)/i.test(head))) {
        i = brace + 1;
        continue;
      }
      if (head.startsWith("@")) {
        // Its rules apply on some screens only: past its closing brace.
        let depth = 1;
        let k = brace + 1;
        for (; k < css.length && depth > 0; k++) {
          if (css[k] === "{") depth++;
          else if (css[k] === "}") depth--;
        }
        i = k;
        continue;
      }
      i = end + 1;
      const decls = declarations(css.slice(brace + 1, end));
      if (decls.length === 0) continue;
      const selectors = head.split(",").map((x) => x.trim());
      // A blank one makes the whole list invalid: no app applies it.
      if (selectors.includes("")) continue;
      for (const whole of selectors) {
        if (NOT_AT_REST.test(whole)) continue;
        // Far more rules than an email has: read none of them.
        if (order >= MAX_CHECKS) return null;
        // What an attribute must be isn't read.
        const names = whole.replace(/\[[^\][]*\]?/g, "[]");
        const unsure = /[:[+~]/.test(names);
        const steps = names.replace(/[>+~]/g, " $& ").split(/\s+/);
        const own = namesIn(steps.pop()!.split(/[:[]/, 1)[0]!);
        const within: Rule["within"] = [];
        for (let k = steps.length - 1, direct = false; !unsure && k >= 0; k--) {
          if (steps[k] === ">") direct = true;
          else {
            within.push({ ...namesIn(steps[k]!), direct });
            direct = false;
          }
        }
        const rule: Rule = { ...own, within, weight: 0, order: order++, unsure, decls };
        rule.weight = weightOf(whole);
        const key = rule.id
          ? `#${rule.id}`
          : rule.classes[0]
            ? `.${rule.classes[0]}`
            : rule.tag || "*";
        const list = byKey.get(key);
        if (list) list.push(rule);
        else byKey.set(key, [rule]);
      }
    }
  }
  return byKey.size ? { byKey, checks: 0, every: media } : null;
}

/** An element of the email; its id and classes are read once they are asked for. */
export type Element = {
  name: string;
  attrs: ReadonlyMap<string, string>;
  id?: string;
  classes?: ReadonlySet<string>;
};

const idOf = (e: Element) => (e.id ??= e.attrs.get("id")?.trim() ?? "");
const classesOf = (e: Element) =>
  (e.classes ??= new Set((e.attrs.get("class") ?? "").split(/\s+/).filter(Boolean)));

const isNamed = (e: Element, by: Names): boolean =>
  (!by.tag || by.tag === e.name) &&
  (!by.id || by.id === idOf(e)) &&
  by.classes.every((c) => classesOf(e).has(c));

// What an app or our own layout puts around HTML that doesn't say so itself.
const AROUND_IT = new Set(["html", "body", "table", "tbody", "tr", "td", "div"]);

/** Is an element under the first `depth` of `open` in what the rule names? Null when it can't be told. */
function isWithin(
  rule: Rule,
  open: readonly Element[],
  depth: number,
  sheet: Sheet,
): boolean | null {
  // How many of the rule's steps are met so far, every way they can be.
  let met = [0];
  for (let i = depth - 1; i >= 0 && met.length > 0 && sheet.checks <= MAX_CHECKS; i--) {
    sheet.checks += met.length;
    const next = new Set<number>();
    for (const n of met) {
      const step = rule.within[n]!;
      if (isNamed(open[i]!, step)) {
        if (n + 1 === rule.within.length) return true;
        next.add(n + 1);
      }
      if (!step.direct) next.add(n);
    }
    met = [...next];
  }
  const maybe = (s: Names) => AROUND_IT.has(s.tag) && !s.id && s.classes.length === 0;
  return met.some((n) => rule.within.slice(n).every(maybe)) ? null : false;
}

/** Does this hide an element, or its words, by itself? */
const hides = (prop: string, value: string | undefined): boolean =>
  (prop === "font-size" && /^0(?:\.0*)?(?![.\d])/.test(value ?? "")) ||
  (prop === "color" && value === "transparent") ||
  (prop === "display" && value === "none") ||
  (prop === "visibility" && (value === "hidden" || value === "collapse")) ||
  (prop === "opacity" && Number.parseFloat(value ?? "") < 0.1);

/**
 * What the email's own rules and the element's `style` come to together; the
 * element is under the first `depth` of `open`, and `strong` names the inline
 * declarations with `!important`, which nothing beats. A declaration from a rule we
 * can't be sure about reads as unknown, unless it hides the element.
 */
export function styleOf(
  sheet: Sheet | null,
  element: Element,
  { inline, strong }: { inline: Map<string, string>; strong: ReadonlySet<string> },
  open: readonly Element[],
  depth: number,
): Map<string, string> {
  if (!sheet || sheet.checks > MAX_CHECKS) return inline;
  const id = idOf(element);
  const keys = ["*", element.name, ...(id ? [`#${id}`] : [])];
  for (const c of classesOf(element)) keys.push(`.${c}`);
  const matched: { rule: Rule; unsure: boolean }[] = [];
  for (const key of keys) {
    for (const rule of sheet.byKey.get(key) ?? []) {
      sheet.checks++;
      if (!isNamed(element, rule)) continue;
      const inside = rule.within.length === 0 || isWithin(rule, open, depth, sheet);
      if (inside === false) continue;
      sheet.checks += rule.decls.length;
      if (sheet.checks > MAX_CHECKS) return inline;
      matched.push({ rule, unsure: rule.unsure || inside === null });
    }
  }
  if (matched.length === 0) return inline;
  matched.sort((a, b) => a.rule.weight - b.rule.weight || a.rule.order - b.rule.order);
  const out = new Map<string, string>();
  const put = (prop: string, value: string) => {
    // Last in the map, as it is last to apply (backdropWithin).
    out.delete(prop);
    out.set(prop, value);
  };
  for (const important of [false, true]) {
    for (const { rule, unsure } of matched)
      for (const [prop, value, imp] of rule.decls) {
        if (imp !== important) continue;
        if (!unsure || sheet.every || hides(prop, value)) put(prop, value);
        else if (!hides(prop, out.get(prop))) put(prop, UNKNOWN);
      }
    for (const [prop, value] of inline) if (!important || strong.has(prop)) put(prop, value);
  }
  return out;
}
