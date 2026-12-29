// Our copies of the Google Fonts an email can load: the files in
// apps/web/public/email-assets/fonts/, their licences, and the list the
// renderer reads (src/web-fonts.data.ts). Add a family below and run it:
//
//   npm run web-fonts --workspace=@unitpost/email
//   npm run web-font-names --workspace=@unitpost/email   (its name, drawn, for the pickers)
//
// A family already in that list keeps the files it has, so adding one never
// changes the emails that use another. To take a newer version of one, delete
// its line there first.
//
// The files are ours to serve (ADR-0300): a reader's mail app that gets a font
// from Google gives Google the reader's IP address.
//
// Google serves today's browsers one file per alphabet, picked by
// `unicode-range` (seven rules per weight). A browser that has woff2 but not
// `unicode-range` gets one file per weight with every alphabet in it, which is
// what we take: one short rule per weight in the email, and Cyrillic, Greek or
// Polish letters come out in the same font as the rest. Letters of any other
// alphabet (Hebrew, Arabic, Hindi) come out in the fallback.
//
// **Add families, never take one away**, and never change or delete a file:
// sent emails and saved templates name them for good. A file's name holds
// Google's version, so a newer one is a new file beside the old. web-fonts.sha256
// lists every file we ever served, and a test holds the folder to it.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { WEB_FONT_FILES } from "../src/web-fonts.data";

// A short list: the families people use most in email, a few per style. Each
// is under the SIL Open Font License, which lets us serve it.
const FAMILIES: Record<string, string[]> = {
  sans: [
    "Barlow",
    "Bebas Neue",
    "DM Sans",
    "Figtree",
    "Host Grotesk",
    "Inter",
    "Karla",
    "Lato",
    "Manrope",
    "Montserrat",
    "Nunito",
    "Open Sans",
    "Oswald",
    "Outfit",
    "Plus Jakarta Sans",
    "Poppins",
    "Raleway",
    "Roboto",
    "Rubik",
    "Space Grotesk",
    "Work Sans",
  ],
  serif: [
    "DM Serif Display",
    "EB Garamond",
    "Libre Baskerville",
    "Lora",
    "Merriweather",
    "Playfair Display",
  ],
  script: ["Caveat", "Dancing Script"],
  mono: ["JetBrains Mono", "Source Code Pro", "Space Mono"],
};
const WEIGHTS = [400, 500, 600, 700];
// A file that is already here keeps the alphabets it has: another set needs
// another file name.
const SUBSETS = "latin,latin-ext,cyrillic,cyrillic-ext,greek,greek-ext,vietnamese";
const NO_UNICODE_RANGE = "Mozilla/5.0 (Windows NT 6.1; rv:40.0) Gecko/20100101 Firefox/40.0";
const FILE = /^https:\/\/fonts\.gstatic\.com\/s\/([a-z0-9]+)\/(v\d+)\/[\w-]+\.woff2$/;
const SUMS = new URL("./web-fonts.sha256", import.meta.url);
const DIR = fileURLToPath(new URL("../../../apps/web/public/email-assets/fonts/", import.meta.url));

async function get(url: string, headers?: Record<string, string>): Promise<Buffer> {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const licenceOf = async (slug: string) =>
  (await get(`https://raw.githubusercontent.com/google/fonts/main/ofl/${slug}/OFL.txt`))
    .toString()
    .replaceAll("\r\n", "\n");

type Font = { family: string; category: string; files: string; weights: number[]; licence: string };

async function take(family: string, category: string): Promise<Font> {
  const known = WEB_FONT_FILES.find(([name]) => name === family);
  if (known) {
    const [, , files, weights] = known;
    const licence = await licenceOf(files.replace(/-v\d+$/, ""));
    return { family, category, files, weights: [...weights], licence };
  }
  const css = (
    await get(
      `https://fonts.googleapis.com/css?family=${encodeURIComponent(family)}:${WEIGHTS.join(",")}&subset=${SUBSETS}`,
      { "user-agent": NO_UNICODE_RANGE },
    )
  ).toString();
  if (css.includes("unicode-range")) throw new Error(`${family}: one file per alphabet`);
  const files = [
    ...css.matchAll(
      /font-weight: (\d+);\s*(?:font-stretch: [^;]+;\s*)?src: url\(([^)]+)\) format\('woff2'\)/g,
    ),
  ].map(([, weight, url]) => ({ weight: Number(weight), url: url!, m: FILE.exec(url!) }));
  if (files[0]?.weight !== 400) throw new Error(`${family}: no regular weight in\n${css}`);
  if (files.some((f) => !f.m)) throw new Error(`${family}: unexpected file in\n${css}`);
  const [, slug, version] = files[0]!.m!;
  const name = `${slug}-${version}`;
  for (const { weight, url } of files) {
    const to = `${DIR}${name}-${weight}.woff2`;
    if (existsSync(to)) continue;
    const bytes = await get(url);
    if (bytes.toString("latin1", 0, 4) !== "wOF2") throw new Error(`${url} is not a woff2 file`);
    writeFileSync(to, bytes);
  }
  return {
    family,
    category,
    files: name,
    weights: files.map((f) => f.weight),
    licence: await licenceOf(slug!),
  };
}

mkdirSync(DIR, { recursive: true });
const wanted = Object.entries(FAMILIES).flatMap(([category, families]) =>
  families.map((family) => ({ family, category })),
);
const fonts: Font[] = [];
for (let i = 0; i < wanted.length; i += 6)
  fonts.push(...(await Promise.all(wanted.slice(i, i + 6).map((f) => take(f.family, f.category)))));

writeFileSync(
  new URL("../src/web-fonts.data.ts", import.meta.url),
  `// Written by scripts/web-fonts.mts. Do not edit by hand.
//
// family, style, the start of its files' names in
// apps/web/public/email-assets/fonts/, and the weights there is a file for
// (\`inter-v21-400.woff2\`; Latin, Cyrillic, Greek and Vietnamese in one file).
export const WEB_FONT_FILES: readonly (readonly [
  family: string,
  category: "sans" | "serif" | "script" | "mono",
  files: string,
  weights: readonly number[],
])[] = [
${fonts.map((f) => `  ${JSON.stringify([f.family, f.category, f.files, f.weights])},`).join("\n")}
];
`,
);

// The licence asks for each font's copyright notice and its own text to go with
// the files. The text is the same for all of them.
const TEXT_AT = "-----------------------------------------------------------";
const texts = new Set(
  fonts.map((f) => f.licence.slice(f.licence.indexOf(TEXT_AT)).replace(/\s+/g, " ").trim()),
);
if (texts.size !== 1) throw new Error(`${texts.size} different licence texts`);
const notice = (f: Font) =>
  f.licence
    .slice(0, f.licence.indexOf("This Font Software is licensed"))
    .replace(/\s+/g, " ")
    .trim();
const licence = fonts[0]!.licence;
writeFileSync(
  `${DIR}LICENSE.md`,
  `# Fonts for emails

Google Fonts, served at https://www.unitpost.com/email-assets/fonts/ for the
emails that use them (\`packages/email/src/web-fonts.ts\`). The files are as
Google serves them, unchanged. Written by \`packages/email/scripts/web-fonts.mts\`.

**These addresses are permanent.** Sent emails load them for good: add files,
never rename, change or delete one (ADR-0105, ADR-0300).

${fonts.map((f) => `- **${f.family}**: ${notice(f)}`).join("\n")}

Each is licensed under the SIL Open Font License, Version 1.1:

\`\`\`
${licence.slice(licence.indexOf(TEXT_AT)).trim()}
\`\`\`
`,
);
const sums = readdirSync(DIR)
  .filter((file) => file.endsWith(".woff2"))
  .sort()
  .map(
    (file) =>
      `${createHash("sha256")
        .update(readFileSync(`${DIR}${file}`))
        .digest("hex")}  ${file}`,
  );
const listed = existsSync(SUMS) ? readFileSync(SUMS, "utf8").split("\n").filter(Boolean) : [];
const lost = listed.filter((line) => !sums.includes(line));
if (lost.length) throw new Error(`gone or changed, and emails load them:\n${lost.join("\n")}`);
writeFileSync(SUMS, `${sums.join("\n")}\n`);
console.log(`${fonts.length} families, ${sums.length} files`);
