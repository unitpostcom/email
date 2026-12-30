// @unitpost/email — INTERNAL entry point (workspace-only: platform-app editor
// + mailing engine). This is the FULL surface: the curated public API (see
// `./public`) PLUS editor-only machinery we don't publish to npm — the TipTap
// bridge, document tree-op helpers, and editor diagnostics.
//
// External npm consumers import `@unitpost/email`, which resolves to `./public`
// (built to dist/). In-repo apps import the same package name — workspace
// `exports["."]` and tsconfig paths point at THIS file, so they get the full
// surface without switching to the npm tarball or the `/internal` subpath.

// Everything in the published public surface.
export * from "./public";

// Editor-only machinery — intentionally NOT part of the public npm surface.
// The unsubscribe-link rule's internals: scanners, editor hints, wording.
export * from "./unsubscribe-link";
export { textWithOurUnsubscribeTag } from "./unsubscribe-tags";
export { withOurTags } from "./printed-tags";
// Built-in variable names (who fills them) and the chip icon rule.
export * from "./variables/registry";
export * from "./variables/tokens";
// The React render()'s fallback-footer flag, for parity tests (F7-3).
export { LINKED_FALLBACK_FOOTER_ONLY } from "./render-flags";
// A template read from before one footer, for the API's read-back check.
export { WITH_OUR_FOOTER_TOO } from "./render-flags";
export { BRAND_FONT_RULE, WEB_FONTS_FACT, webFontFile } from "./web-fonts";
// The email font for a brand's own font (Brand Kit, brand import).
export { emailFontFor, emailFontRefusal, webFontNamed, type EmailFontMatch } from "./brand-fonts";
// What a new template, a gallery copy, a layout and a button start with.
export { NEUTRAL_INK } from "./bands";
export {
  brandCopy,
  brandLayout,
  brandTheme,
  newButtonLook,
  withBrandLook,
  type EmailBrand,
} from "./brand-look";
export * from "./ops";
export * from "./tiptap";
export * from "./diagnostics";
// Code mode's text, with places: what is wrong in it (never the parser's say).
export { blockEnd, checkCode, hidesBlocks, type CodeIssue } from "./code-check";
export { formatCode } from "./code-format";
export { insertCode, sameSpot, variableSpot, type VariableSpot } from "./code-places";
export { designRemovals } from "./design-diff";
// Whether a parser would hold too many of this HTML's tags open (nesting.ts).
export { nestsTooDeep } from "./nesting";
export {
  applyDesignEdits,
  designChange,
  DesignEditError,
  editableSource,
  MAX_DESIGN_EDITS,
  keptWordStylesNote,
  mergeIntoStored,
  withoutWordStyles,
  type DesignChange,
  type DesignEdit,
} from "./design-edits";
// The proof the template-logic backfill checks before it writes.
export {
  proveLogicUpgrade,
  upgradeProbeValue,
  UPGRADE_PROBE_CONTACT,
  type LogicUpgradeProof,
  type UpgradeProbe,
  type UpgradeSample,
} from "./upgrade-proof";
// The one sentence on spacing a Loop's items, for Unit, MCP and parity tests.
export {
  FIELD_TYPE_RULE,
  LOOP_ITEM_SPACING,
  LOOP_SEE_ALL,
  PRICE_TEXT_RULE,
} from "./template-language/guide";
// Conditions that don't fit the type of the contact field they read.
export {
  comparisonText,
  fieldTypeProblems,
  type Comparison,
  type FieldType,
  type FieldTypeProblem,
} from "./template-language/field-types";
// The template language's limits, for the pages that state them (/templates).
export {
  LIMITS as TEMPLATE_LANGUAGE_LIMITS,
  TEMPLATE_RENDER_LIMIT_FACT,
} from "./template-language/limits";
// What an error thrown while rendering means for the message, for a message
// that is not an email (packages/db/src/push-render.ts).
export { failure as templateFailure } from "./template-language";
export {
  renderSimpleHtml,
  renderSimpleRuns,
  simpleQuote,
  wrapSimplePreview,
  isSimpleFragment,
  simpleImageSrc,
  simpleImageWidth,
  SIMPLE_ALLOWED_TAGS,
  SIMPLE_IMAGE_ATTRS,
  SIMPLE_IMAGE_STYLE,
  type SimpleRenderOptions,
} from "./render-simple";
export { appendPoweredBy, poweredByHtml } from "./render";
export { htmlBlockSurfaces } from "./html-surface";
export {
  detectHtmlLayoutWidth,
  detectHtmlBackground,
  isWholeEmailHtml,
  isImportedWholeEmail,
  importedHtmlThemeOverrides,
  fitImportedHtml,
  widenThemeToFit,
  MAX_IMPORTED_WIDTH,
} from "./html-import";
export {
  textToSimpleDocument,
  parseSimpleText,
  parseSimpleInline,
  printSimpleText,
  simpleDocumentText,
  SIMPLE_TEXT_GUIDE,
  type SimpleTextOptions,
  type SimpleTextResult,
} from "./simple-text";
export { SIMPLE_EMAIL_MAX_CHARS } from "./simple";
export {
  hasPoweredByMark,
  hasPoweredByText,
  appendPoweredByText,
  POWERED_BY_SENTINEL,
  POWERED_BY_TEXT,
} from "./render";

// "For your store" samples (M3): the data-bound library variants a workspace
// with a connected store sees. Internal only, like the editor machinery above.
export {
  STORE_SAMPLE_TEMPLATES,
  STORE_SAMPLE_FULFILLED_ORDER,
  STORE_SAMPLE_ORDER,
  STORE_SAMPLE_CHECKOUT,
  STORE_SAMPLE_BRAND,
  STORE_BRAND_NAME_MAX,
  getStoreSampleTemplate,
  storeBrandText,
  withStoreBrand,
  type StoreSampleTemplate,
} from "./samples-store";
// The product photos the samples use, for a picture of an email with other
// products in it (the site's Shopify page).
export { stockSquare } from "./sample-kit";

// In-app preview marks (annotate.ts, ADR-0275): values, {% if %} / {% for %}
// tags and Condition / Loop blocks drawn as the editor draws them. Never on a
// send (template-send.ts refuses `annotate`).
export {
  annotateHtml,
  stripAnnotations,
  hasAnnotations,
  withPreviewAnnotationStyles,
  declaredContactField,
  PREVIEW_ANNOTATION_CSS,
  ANNOTATION_CLASSES,
  ANNOTATION_SENTINELS,
  type AnnotateOptions,
  type LogicMark,
  type VariableState,
} from "./annotate";

// The editor's Preview and thumbnails: a send of the sample data, in-app only.
export { renderTemplatePreview } from "./template-preview";

// A raw-HTML send as its recipient got it, for the pages that show one.
export {
  rawSendAsSent,
  workspaceMarketingFooter,
  type FooterWorkspace,
  type RawSendAsSent,
} from "./raw-send";

// Renaming a variable everywhere a template reads it (a custom field's key
// change with `rewrite_references`).
export {
  documentRenameForms,
  renameDocumentVariable,
  renameVariableInExpression,
  renameVariableInSource,
  type DocumentRenameResult,
  type RenameForms,
  type RenameResult,
} from "./rename-variable";
