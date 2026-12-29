// The email font for a brand's own font (docs/product/CUSTOM_FONTS.md).
//
// A brand's site is set in any font there is; an email can load the ones in
// WEB_FONTS. `emailFontFor` answers "which font do this brand's emails use?":
// the same font when we have it, else the nearest one we have for a font we
// know, else an email-safe font of the same style. The Brand Kit keeps the
// site's own name beside it, so nobody is told their brand font is Inter.

import { FONT_STACKS } from "./schema";
import {
  brandFontStack,
  findWebFont,
  fontFamilyName,
  fontLabel,
  WEB_FONTS,
  webFontStack,
  type WebFontCategory,
} from "./web-fonts";

/** Letters and digits only: "Plus Jakarta Sans", "plus-jakarta-sans" and "PlusJakartaSans" are one font. */
const key = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// Our font, then the fonts it stands in for: the ones brands use most, matched
// by build (geometric, grotesque, humanist, old-style, didone…), not by fame.
const NEAREST: Record<string, string> = {
  Inter:
    "Söhne|Sohne|Soehne|Graphik|Helvetica Now|Helvetica Now Display|Helvetica Now Text|Neue Haas Grotesk|Neue Haas Unica|Neue Haas Grotesk Display Pro|Neue Montreal|PP Neue Montreal|Suisse Intl|Suisse Int'l|Aktiv Grotesk|Akkurat|Untitled Sans|ABC Diatype|Diatype|ABC Favorit|Haas Grot|Haas Grot Disp|Haas Grot Text|SF Pro|SF Pro Display|SF Pro Text|San Francisco|Geist|Geist Sans|GT America|Mona Sans|IBM Plex Sans|Public Sans|Instrument Sans|Hanken Grotesk|Onest|Be Vietnam Pro|Roobert|Inter Tight|Inter Display|General Sans|Switzer|Unica77|Acumin Pro|Universal Sans|Basier Circle|Basier Square|Schibsted Grotesk|Funnel Sans|Uber Move|Uber Move Text|Airbnb Cereal|Airbnb Cereal App|Airbnb Cereal VF|Atlas Grotesk|Die Grotesk|Saans|Clarkson|Aspekta|Neue Haas Grotesk Text|Monument Grotesk|ABC Monument Grotesk|Riforma|Scto Grotesk|Basis Grotesque|Universal Sans Text",
  Figtree:
    "Circular|Circular Std|CircularXX|Circular XX|LL Circular|Lineto Circular|Avenir|Avenir Next|Avenir Next World|Albert Sans|Cera Pro|Cera|TT Norms|TT Norms Pro|TT Commons|Red Hat Text|Red Hat Display|Wix Madefor Display|Wix Madefor Text",
  Montserrat:
    "Proxima Nova|Gotham|Gotham SSm|Metropolis|Mont|Proxima Soft|Gotham Rounded|Nexa|Montserrat Alternates",
  Poppins:
    "Gilroy|Euclid Circular A|Euclid Circular B|Euclid|Sofia Pro|Sofia Sans|Filson Pro|Visby CF|Axiforma|Gordita|Campton|Museo Sans Rounded",
  Outfit:
    "Futura|Futura PT|Futura Now|GT Walsheim|GT Walsheim Pro|Urbanist|Lexend|Lexend Deca|Jost|Josefin Sans|League Spartan|Brandon Grotesque|Century Gothic|Glacial Indifference|Readex Pro|Product Sans|Google Sans|Google Sans Text|Google Sans Display|Google Sans Flex",
  "Plus Jakarta Sans": "Satoshi|Uncut Sans|Instrument Sans Condensed",
  "DM Sans": "DM Sans Display|Geograph|Matter|Aeonik|Aeonik Pro|Moderat|Gellix",
  Manrope: "Sora|Gantari|Golos Text|Gilmer",
  "Space Grotesk":
    "Clash Grotesk|Clash Display|Cabinet Grotesk|Syne|Bricolage Grotesque|Familjen Grotesk|Darker Grotesque|Unbounded|Chakra Petch|Neue Machina",
  "Work Sans":
    "Archivo|Franklin Gothic|ITC Franklin Gothic|Libre Franklin|Benton Sans|News Gothic|Founders Grotesk|National|National 2|Karelia|Epilogue|Chivo|Sharp Grotesk|Sharp Sans|Degular|Degular Display",
  "Open Sans":
    "Source Sans Pro|Source Sans 3|Source Sans|Noto Sans|Myriad|Myriad Pro|Frutiger|Segoe UI Variable|PT Sans|Fira Sans|Ubuntu|Cabin|Hind|Assistant|Mukta|Oxygen|Droid Sans|FF Meta|Whitney|Whitney SSm|Ideal Sans|Cantarell|Exo 2",
  Lato: "Carlito|Brandon Text|FF Mark|Titillium Web|Catamaran",
  Nunito:
    "Nunito Sans|Mulish|Quicksand|Varela Round|Comfortaa|Baloo 2|Fredoka|M PLUS Rounded 1c|Arial Rounded MT Bold|SF Pro Rounded|Omnes|VAG Rounded|Museo Sans|Dosis",
  Rubik: "GT Eesti|Heebo|Varela|Signika|Asap",
  Barlow: "DIN|DIN Next|DIN 2014|DIN Pro|FF DIN|D-DIN|DINPro|Bahnschrift|Saira|Rajdhani|Exo",
  Oswald:
    "Barlow Condensed|Barlow Semi Condensed|Roboto Condensed|Knockout|Trade Gothic Condensed|Fjalla One|Pathway Gothic One|Archivo Narrow|Pragmatica Condensed|Sofia Sans Condensed|Teko|Big Shoulders Display|Antonio",
  "Bebas Neue": "Anton|League Gothic|Druk|Druk Wide|Druk Condensed|Impact|Alfa Slab One",
  Roboto: "Roboto Flex|Google Sans Code Text|Heebo UI|Yantramanav",
  Raleway: "Tenor Sans|Marcellus|Julius Sans One",
  Karla: "Apercu|Apercu Pro|Maison Neue|Spline Sans|Atkinson Hyperlegible",
  "Playfair Display":
    "Didot|Bodoni|Bodoni Moda|Bauer Bodoni|Canela|Canela Deck|Canela Text|Chronicle Display|Noe Display|GT Super|GT Super Display|Ogg|Abril Fatface|Prata|Saol Display|Domaine Display|Gloock|Playfair",
  "DM Serif Display":
    "DM Serif Text|Instrument Serif|Recoleta|Cooper|Cooper Light|Fraunces|Young Serif|Tiempos Headline|Ivy Presto|IvyPresto Display|IvyPresto Headline|Reckless|Reckless Neue|Copernicus|Gazpacho|Souvenir|Means|Cooper BT",
  "EB Garamond":
    "Garamond|Adobe Garamond Pro|Garamond Premier Pro|Cormorant|Cormorant Garamond|Cormorant Infant|Crimson Text|Crimson Pro|Sabon|Sabon Next|Bembo|Caslon|Adobe Caslon Pro|Libre Caslon Text|Libre Caslon Display|Cardo|Spectral|Hoefler Text|ITC Garamond|Apple Garamond",
  "Libre Baskerville": "Baskerville|Baskervville|Mrs Eaves|Baskerville URW",
  Merriweather:
    "Noto Serif|PT Serif|Tiempos Text|Charter|Droid Serif|Roboto Serif|IBM Plex Serif|Source Serif 4|Source Serif Pro|Roboto Slab|Zilla Slab|Bitter|Arvo|Sentinel|Museo Slab|Rooney",
  Lora: "Freight Text|Freight Text Pro|Freight Display|Freight Display Pro|Newsreader|Lyon Text|Lyon Display|Utopia|Literata|Kepler|Minion Pro|Miller Text|Signifier|Gelasio|Alegreya|Vollkorn",
  "JetBrains Mono":
    "SF Mono|Fira Code|Fira Mono|Geist Mono|IBM Plex Mono|Roboto Mono|Berkeley Mono|Söhne Mono|DM Mono|GT America Mono|Inconsolata|Cascadia Code|ABC Diatype Mono|Suisse Intl Mono|Ubuntu Mono|Commit Mono",
  "Space Mono": "Courier Prime|Overpass Mono|Syne Mono|Anonymous Pro",
  "Dancing Script":
    "Pacifico|Great Vibes|Sacramento|Allura|Parisienne|Satisfy|Lobster|Kaushan Script|Snell Roundhand|Alex Brush|Cookie",
  Caveat:
    "Shadows Into Light|Kalam|Patrick Hand|Indie Flower|Permanent Marker|Gochi Hand|Amatic SC|Reenie Beanie|Homemade Apple|Nanum Pen Script|Covered By Your Grace|Architects Daughter",
};

/** Each of our fonts with the fonts it stands in for (tests). */
export const nearestFontNames = (): [ours: string, names: string[]][] =>
  Object.entries(NEAREST).map(([ours, names]) => [ours, names.split("|")]);

const OURS = new Map(WEB_FONTS.map((f) => [key(f.family), f.family]));
const NEAREST_OF = new Map(
  Object.entries(NEAREST).flatMap(([ours, names]) =>
    names.split("|").map((name) => [key(name), ours] as const),
  ),
);

const SAFE_OF_STYLE: Record<WebFontCategory, string> = Object.fromEntries(
  (
    [
      ["sans", "Arial"],
      ["serif", "Georgia"],
      ["mono", "Courier New"],
      ["script", "Georgia"],
    ] as const
  ).map(([style, label]) => [style, FONT_STACKS.find((f) => f.label === label)!.value]),
) as Record<WebFontCategory, string>;

/** Our web font a name means, however it is written ("plus-jakarta-sans"); undefined for any other. */
export function webFontNamed(name: string): string | undefined {
  return findWebFont(name)?.family ?? OURS.get(key(name));
}

// Classic families, whatever cut or foundry the name goes on to say:
// "AvenirNextLTW02", "ITC Garamond Condensed", "Headspace Apercu".
const STEMS: readonly (readonly [stem: RegExp, ours: string])[] = [
  [/avenir|circular|ttcommons|ttnorms/, "Figtree"],
  [/proxima|gotham/, "Montserrat"],
  [/futura|walsheim/, "Outfit"],
  [/garamond|caslon/, "EB Garamond"],
  [/baskerville/, "Libre Baskerville"],
  [/bodoni|didot|canela/, "Playfair Display"],
  [/franklin|tradegothic|degular|interstate/, "Work Sans"],
  [/apercu|maisonneue/, "Karla"],
  [/s(?:ö|o|oe)hne|helvetica|graphik|lausanne|grotes[kq]|grotesque/, "Inter"],
];

/** A brand's own cut of one of ours ("Shopify Inter"), or a classic's. */
function withinName(name: string): string | undefined {
  // Ours first: "Host Grotesk Variable" is Host Grotesk, not any grotesque.
  const words = ` ${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const ours = WEB_FONTS.find((f) => words.includes(` ${f.family.toLowerCase()} `));
  return ours?.family ?? STEMS.find(([re]) => re.test(key(name)))?.[1];
}

export type EmailFontMatch = {
  /** The font stack emails use. */
  stack: string;
  /** Whether that is the brand's own font, not a stand-in. */
  exact: boolean;
};

/**
 * The font a brand's emails use for `name`, the font of its site. `style` is
 * what the site's own CSS says to fall back to (`serif`, `monospace`…), used
 * for a font we don't know. Null when neither says anything: a guess about a
 * brand is worse than "not set".
 */
export function emailFontFor(name: string, style?: WebFontCategory | null): EmailFontMatch | null {
  const web = webFontNamed(name);
  if (web) return { stack: webFontStack(web), exact: true };
  const safe = brandFontStack(name);
  if (safe) return { stack: safe, exact: true };
  const nearest = NEAREST_OF.get(key(name)) ?? withinName(name);
  if (nearest) return { stack: webFontStack(nearest), exact: false };
  return style ? { stack: SAFE_OF_STYLE[style], exact: false } : null;
}

/**
 * Why `font` (a name or a stack) can't be a brand's email font, with the
 * closest one that can; null when an email loads it.
 */
export function emailFontRefusal(font: string): string | null {
  if (brandFontStack(font)) return null;
  const name = fontFamilyName(font);
  const nearest = name ? emailFontFor(name) : null;
  return `Email can't load ${name || "that font"}. ${
    nearest
      ? `${fontLabel(nearest.stack)} is the closest that works.`
      : "Use a Google Font from our list or an email-safe one."
  }`;
}
