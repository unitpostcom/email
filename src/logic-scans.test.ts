import { test } from "node:test";
import assert from "node:assert/strict";

import { readForHead, readTagLine, withoutRawFilter } from "./logic-scans";
import { textToSimpleDocument } from "./simple-text";
import { renderTemplate } from "./template-language";
import { cpuNow } from "./testing/cpu-now";

// The regexes these readers replace (REDOS_SWEEP.md): each answer must stay
// the same, and a long run of spaces must stop costing quadratic time.
const TAG_OPEN_RE = /^\{%-?\s*(for|if|unless)\s+([\s\S]+?)\s*-?%\}$/;
const TAG_ELSIF_RE = /^\{%-?\s*elsif\s+([\s\S]+?)\s*-?%\}$/;
const FOR_HEAD_RE = /^([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([\s\S]+?)(?:\s+limit:\s*(\d+))?$/;
const RAW_RE = /\s*\|\s*raw(\s*)\}\}$/;

// Deterministic: the same strings on every run.
function words(seed: number, alphabet: string[], max: number, count: number): string[] {
  let s = seed;
  const next = () => (s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    let w = "";
    const n = Math.floor(next() * (max + 1));
    for (let j = 0; j < n; j++) w += alphabet[Math.floor(next() * alphabet.length)];
    out.push(w);
  }
  return out;
}

test("readTagLine answers as the tag-line regexes did", () => {
  const alphabet = [
    " ",
    "  ",
    "\t",
    "\n",
    "-",
    "if",
    "for",
    "unless",
    "elsif",
    "a",
    "x.y",
    "%",
    "}",
    "{",
  ];
  const bodies = [
    ...words(1, alphabet, 6, 30_000),
    " if x ",
    "-if x-",
    "if  ",
    "if ",
    "for item in items limit: 3",
    "- unless  a == b  -",
    "elsif   ",
    "iff x",
  ];
  for (const body of bodies) {
    const tag = `{%${body}%}`;
    const open = TAG_OPEN_RE.exec(tag);
    assert.deepEqual(
      readTagLine(tag, ["for", "if", "unless"]),
      open ? { keyword: open[1], head: open[2] } : null,
      tag,
    );
    const elsif = TAG_ELSIF_RE.exec(tag);
    assert.equal(readTagLine(tag, ["elsif"])?.head ?? null, elsif ? elsif[1] : null, tag);
  }
});

test("readForHead answers as the {% for %} head regex did", () => {
  const alphabet = [
    " ",
    "  ",
    "\t",
    "in",
    "limit:",
    "limit",
    ":",
    "1",
    "23",
    "a",
    "x",
    "_",
    "9",
    "-",
    ".",
  ];
  const heads = [
    ...words(2, alphabet, 8, 30_000),
    "item in items",
    "item in items limit: 4",
    "item in items limit:4",
    "item in order.items  limit:  12",
    "item in limit: 4",
    "item in  ",
    "item in ",
    "item initems",
    "1item in items",
  ];
  for (const head of heads) {
    const m = FOR_HEAD_RE.exec(head);
    assert.deepEqual(readForHead(head), m ? [m[1], m[2], m[3]] : null, head);
  }
});

test("withoutRawFilter answers as the raw-filter regex did", () => {
  const alphabet = [" ", "  ", "\t", "|", "raw", "x", "}}", "}", "{{", "r", "aw"];
  const tags = [
    ...words(3, alphabet, 6, 30_000),
    "{{ rows | raw }}",
    "{{rows|raw}}",
    "{{ rows | raw  }}",
    "{{ rows |raw}}",
    "{{ rows | rawx }}",
    "{{ rows | money }}",
    "raw}}",
  ];
  for (const tag of tags) assert.equal(withoutRawFilter(tag), tag.replace(RAW_RE, "$1}}"), tag);
});

test("a long run of spaces reads in linear time", () => {
  const spaces = " ".repeat(200_000);
  const started = cpuNow();
  assert.equal(readTagLine(`{% if a${spaces}b %}`, ["for", "if", "unless"])?.head, `a${spaces}b`);
  assert.equal(readTagLine(`{% elsif a${spaces}b %}`, ["elsif"])?.head, `a${spaces}b`);
  assert.deepEqual(readForHead(`x in a${spaces}b`), ["x", `a${spaces}b`, undefined]);
  assert.equal(withoutRawFilter(`{{${spaces}x | raw }}`), `{{${spaces}x }}`);
  // The regexes took about 25 s at this length.
  assert.ok(cpuNow() - started < 1000, "took too long");
});

test("a Simple tag line with a long run of spaces parses as written", () => {
  // Simple text holds 20,000 characters at most; a condition 1,000.
  const spaces = " ".repeat(4_000);
  const doc = textToSimpleDocument(
    `{% for item in items${spaces}limit: 3 %}\n{{ item }}\n{% endfor %}\n{%${spaces}if a${spaces}%}\nx\n{% endif %}`,
    { logic: true },
  );
  assert.deepEqual(
    doc.blocks.map((b) =>
      b.type === "loop"
        ? `loop ${b.each} ${b.max}`
        : b.type === "condition"
          ? `if ${b.branches[0]!.if}`
          : b.type,
    ),
    ["loop items 3", "if a"],
  );
});

test("a missing raw tag with a long run of spaces previews quickly", () => {
  const spaces = " ".repeat(200_000);
  const started = cpuNow();
  const r = renderTemplate(`[{{${spaces}rows | raw }}]`, {}, { onMissing: "keep" });
  assert.ok(cpuNow() - started < 2000, "took too long");
  assert.equal(r.output, `[{{${spaces}rows }}]`);
});
