// Written by scripts/web-fonts.mts. Do not edit by hand.
//
// family, style, the start of its files' names in
// apps/web/public/email-assets/fonts/, and the weights there is a file for
// (`inter-v21-400.woff2`; Latin, Cyrillic, Greek and Vietnamese in one file).
export const WEB_FONT_FILES: readonly (readonly [
  family: string,
  category: "sans" | "serif" | "script" | "mono",
  files: string,
  weights: readonly number[],
])[] = [
  ["Barlow", "sans", "barlow-v13", [400, 500, 600, 700]],
  ["Bebas Neue", "sans", "bebasneue-v16", [400]],
  ["DM Sans", "sans", "dmsans-v17", [400, 500, 600, 700]],
  ["Figtree", "sans", "figtree-v9", [400, 500, 600, 700]],
  ["Host Grotesk", "sans", "hostgrotesk-v5", [400, 500, 600, 700]],
  ["Inter", "sans", "inter-v21", [400, 500, 600, 700]],
  ["Karla", "sans", "karla-v33", [400, 500, 600, 700]],
  ["Lato", "sans", "lato-v25", [400, 700]],
  ["Manrope", "sans", "manrope-v23", [400, 500, 600, 700]],
  ["Montserrat", "sans", "montserrat-v31", [400, 500, 600, 700]],
  ["Nunito", "sans", "nunito-v32", [400, 500, 600, 700]],
  ["Open Sans", "sans", "opensans-v44", [400, 500, 600, 700]],
  ["Oswald", "sans", "oswald-v57", [400, 500, 600, 700]],
  ["Outfit", "sans", "outfit-v15", [400, 500, 600, 700]],
  ["Plus Jakarta Sans", "sans", "plusjakartasans-v12", [400, 500, 600, 700]],
  ["Poppins", "sans", "poppins-v24", [400, 500, 600, 700]],
  ["Raleway", "sans", "raleway-v37", [400, 500, 600, 700]],
  ["Roboto", "sans", "roboto-v51", [400, 500, 600, 700]],
  ["Rubik", "sans", "rubik-v31", [400, 500, 600, 700]],
  ["Space Grotesk", "sans", "spacegrotesk-v22", [400, 500, 600, 700]],
  ["Work Sans", "sans", "worksans-v24", [400, 500, 600, 700]],
  ["DM Serif Display", "serif", "dmserifdisplay-v17", [400]],
  ["EB Garamond", "serif", "ebgaramond-v33", [400, 500, 600, 700]],
  ["Libre Baskerville", "serif", "librebaskerville-v24", [400, 500, 600, 700]],
  ["Lora", "serif", "lora-v37", [400, 500, 600, 700]],
  ["Merriweather", "serif", "merriweather-v33", [400, 500, 600, 700]],
  ["Playfair Display", "serif", "playfairdisplay-v40", [400, 500, 600, 700]],
  ["Caveat", "script", "caveat-v23", [400, 500, 600, 700]],
  ["Dancing Script", "script", "dancingscript-v29", [400, 500, 600, 700]],
  ["JetBrains Mono", "mono", "jetbrainsmono-v24", [400, 500, 600, 700]],
  ["Source Code Pro", "mono", "sourcecodepro-v32", [400, 500, 600, 700]],
  ["Space Mono", "mono", "spacemono-v17", [400, 700]],
];
