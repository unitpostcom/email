// @unitpost/email — PUBLIC entry point (the surface published to npm).
//
// This is the curated, documented API we support for external consumers: the
// document model + schema, the cross-client HTML renderer, the component
// catalog, the constrained-TSX codec, ready-made samples, and the HTML
// sanitizer. React authoring lives on `@unitpost/email/react` so this entry
// stays React-free. It is deliberately a NARROWER surface than the workspace-internal
// entry (`./internal`) — editor-only machinery (the TipTap bridge, the
// tree-op helpers, and the editor diagnostics) is intentionally NOT exported
// here, so we don't ship (and have to support forever) internal tooling.
//
// Everything re-exported below is stable public API. If you're wiring the
// in-repo template editor, import from `@unitpost/email/internal` instead.

// Document model, schema, defaults, tokens, categories, common enums/types.
export * from "./schema";

// Cross-client HTML renderer + variable resolution (the same code path the
// send engine uses).
export * from "./render";
export * from "./text";

// The unsubscribe-link rule (ADR-0269): the footer setting and the decision
// the send makes. Only these are public; the scanners, editor hints and
// wording behind them are internal.
export {
  UNITPOST_FOOTER_MODES,
  type UnitpostFooterMode,
  addsUnitpostFooter,
  documentAddsUnitpostFooter,
  documentHasUnsubscribeLink,
  documentLinksToUnsubscribeUrl,
  effectiveUnitpostFooter,
  hasUnsubscribeLink,
  isUnsubscribeToken,
  unitpostFooterProblem,
} from "./unsubscribe-link";
export * from "./simple";

// Marketing footer derived from workspace branding (editor preview + send
// path share this so link/text/band colors never drift).
export * from "./marketing-footer-branding";

// Constrained-TSX codec: parseTsx / printTsx and their error type, plus the
// <Email> document element's attributes.
export {
  htmlToBlocks,
  parseTsx,
  parseTsxDocument,
  printFragmentTsx,
  printTsx,
  TsxParseError,
  type HtmlImportResult,
} from "./codec";
export * from "./document-attrs";

// The three template editors (simple / design / code) and conversions between
// them.
export * from "./modes";

// Component catalog (metadata + snippets) that documents/tools render from.
export * from "./catalog";

// Ready-to-use sample documents.
export * from "./samples";

// Pre-built section layouts (header/hero/content/columns/CTA/footer bands)
// composed purely from the block primitives above.
export * from "./layouts";

// The email design guide as data (rules, per-type recipes with brand-themed
// starter emails), the themed bands and palette it builds from, our hosted
// icons/placeholders, and the design lint that checks its measurable rules.
export * from "./design-guide";
// EMAIL_DESIGN.md generator (moved out of design-guide.ts in 0.6.0; same export).
export * from "./design-guide-doc";
export {
  BAND_GUTTER,
  NEUTRAL_PALETTE,
  brandPalette,
  type BandBrand,
  type BrandPalette,
} from "./bands";
export * as emailBands from "./bands";
export * from "./color";
export * from "./dark-mode";
export * from "./email-assets";
export * from "./design-lint";

// HTML sanitizer for customer-authored HTML blocks.
export * from "./sanitize";

// Block constructors + empty/parse helpers (createBlock, emptyDocument,
// safeParseDocument, …).
export * from "./blocks";

// Low-level style helpers (FONT_STACKS, inlineStyle, …) and Tailwind → inline
// compilation used by the renderer; useful to advanced consumers.
export * from "./util";
export * from "./tw-compile";

// Web fonts: the Google Fonts an email can load and the stack that loads one.
export {
  WEB_FONTS,
  WEB_FONT_FILES_BASE,
  brandFontStack,
  canonicalFontStack,
  documentFontNotes,
  documentFontStacks,
  findWebFont,
  fontNotLoadedNote,
  fontFamilyName,
  ownFontStack,
  parseWebFontStack,
  unloadedFontName,
  webFontFaceCss,
  webFontStack,
  fontLabel,
  webFontsIn,
  withCanonicalFonts,
  withFallbackFonts,
  type WebFont,
  type WebFontCategory,
} from "./web-fonts";

// Hosted-asset URL helpers for library images referenced by documents.
export * from "./library-image-refs";
export * from "./library-image-url";

// Template language v2 (docs/product/DYNAMIC_TEMPLATES.md): loops, conditions
// and filters in subjects, bodies and SMS; whole-document rendering and
// checking. The language's own API is also under `templateLanguage`.
export * from "./fill";
export * from "./dynamic";
export * as templateLanguage from "./template-language";
export {
  renderTemplate,
  validateTemplate,
  compileTemplate,
  compileExpression,
  hasTemplateSyntax,
  inferDataSchema,
  templateLanguageGuide,
  builtInValueLines,
  CUSTOM_FIELD_RULE,
  TemplateError,
  SkipSignal,
  RenderSession,
  LIMITS as TEMPLATE_LIMITS,
  FILTERS as TEMPLATE_FILTERS,
  TAGS as TEMPLATE_TAGS,
  CONDITION_SYNTAX as TEMPLATE_CONDITION_SYNTAX,
  CONDITION_OPERATORS,
  TEMPLATE_CONDITION_OPERATORS,
  conditionOperatorsFor,
  conditionOperatorLabel,
  conditionRowsToExpression,
  expressionToConditionRows,
  fieldsComparedWithNil,
  isConditionField,
  isConditionRowGroup,
  type ConditionKindOf,
  type ConditionRow,
  type ConditionRowGroup,
  type ConditionOperatorSpec,
  type ConditionValueKind,
  type TemplateConditionOperator,
  type RenderOutcome,
  type RenderResult as TemplateRenderResult,
  type RenderOptions as TemplateRenderOptions,
  type DataSchema,
  type DataPath,
  type DataType,
  type JsonSchema,
  type MissingPath,
  type TemplateErrorJSON,
  type TemplateErrorCode,
  type FilterSpec,
  type TagSpec,
  type GuideFormat,
} from "./template-language";
export {
  TEMPLATE_DATA_NAMESPACES,
  buildTemplateData,
  flattenTemplateVariables,
  type TemplateSendRender,
  renderTemplateForSend,
  templateReadsContactTags,
  templateReadsContactCommerce,
  templateReadsClock,
} from "./template-send";
export * from "./template-check";
export {
  withRequestTexts,
  unrunTagNote,
  type MessageTemplate,
  type RequestTexts,
} from "./request-texts";
export {
  upgradeToLogic,
  isLogicUpgraded,
  readV1Content,
  hasNewLogic,
  hasLogicBlocks,
} from "./upgrade";
export type { LogicUpgrade, LogicUpgradeProblem } from "./upgrade";
// Condition and Loop blocks: walking them, and what a canvas shows of them for some data.
export {
  isLogicBlock,
  logicChildren,
  forEachBlockDeep,
  flattenLogic,
  mapLogicChildren,
} from "./logic-blocks";
export { loopCutNotes, previewLogic, type LogicPreview } from "./logic-preview";
// Logic that is saved but can't do what it says, and the list of such habits.
export { documentLogicMistakes } from "./logic-mistakes";
export { inlineTagNote, printedTagNote, printedTags, type PrintedTag } from "./printed-tags";
export { LOGIC_MISTAKES, type FoundMistake, type LogicMistake } from "./template-language/mistakes";
