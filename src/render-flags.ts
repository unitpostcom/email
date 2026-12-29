// Render flags the package's own entry points pass to renderToHtml. Not
// exported from any entry: a symbol key keeps them off the public options.

/**
 * The library's React `render()` (F7-3): the built-in fallback footer only
 * with a recipient's real unsubscribe link. render() has none to fill, so
 * its output carries no footer of ours, and a raw-HTML marketing send of it
 * gets the workspace's footer instead of a second, address-less one. Every
 * other caller (template reads, previews, sends) is unchanged.
 */
export const LINKED_FALLBACK_FOOTER_ONLY = Symbol("unitpost.linkedFallbackFooterOnly");

/**
 * A marketing email as it read before 2026-12-22, when our footer could stand
 * under the email's own unsubscribe link. Only for recognising a template read
 * from before then (the API's withoutSentBackRead); no send passes it.
 */
export const WITH_OUR_FOOTER_TOO = Symbol("unitpost.withOurFooterToo");
