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
// Built-in variable names (who fills them) and the chip icon rule.
export * from "./variables/registry";
export * from "./variables/tokens";
// The React render()'s fallback-footer flag, for parity tests (F7-3).
export { LINKED_FALLBACK_FOOTER_ONLY } from "./render-flags";
export * from "./ops";
export * from "./tiptap";
export * from "./diagnostics";
export { designRemovals } from "./design-diff";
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
export { LOOP_ITEM_SPACING } from "./template-language/guide";
// The template language's limits, for the pages that state them (/templates).
export { LIMITS as TEMPLATE_LANGUAGE_LIMITS } from "./template-language/limits";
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
