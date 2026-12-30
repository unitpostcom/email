// Links that open nothing in an inbox. A web page completes "acme.com/shop" or
// "/shop" against its own address; an email has none, so the reader's click
// does nothing. The writer hints, the publish note, the campaign check and the
// editor's issue list all read this one rule.

import { forEachBlockDeep } from "./logic-blocks";
import type { EmailDocument, InlineRun } from "./schema";

// What a new button and our layouts start with, and an address with nothing
// after its https://. `example.com.au` is somebody's own site.
const PLACEHOLDER_HREF =
  /^(#|https?:\/\/((www\.)?example\.(com|org|net)|([\w-]+\.)+example)(?![\w.-]).*|https?:\/\/)?$/i;
// "acme.com:8443/shop" is a host with a port, not a scheme called "acme.com".
const HAS_SCHEME = /^(?:[a-z][a-z0-9+-]*:|[a-z][a-z0-9+.-]*:(?!\d))/i;

/** Still the address a block or a layout starts with, or none at all. */
export function isPlaceholderHref(href: string): boolean {
  return PLACEHOLDER_HREF.test(href.trim());
}

/**
 * Opens nothing: a placeholder, or an address with no https:// ("acme.com",
 * "/shop", "60"). One that starts with a tag is the send's to fill, and
 * "#prices" is a place in the email itself.
 */
export function isDeadHref(href: string): boolean {
  const h = href.trim();
  if (isPlaceholderHref(h)) return true;
  return !HAS_SCHEME.test(h) && !/^(?:\{|#|\/\/)/.test(h);
}

export type DeadLink = { id: string; label: string; href: string };

/** Every link that opens nothing, in reading order. */
export function deadLinks(doc: EmailDocument): DeadLink[] {
  const found: DeadLink[] = [];
  const check = (id: string, label: string, href: string | undefined) => {
    if (href !== undefined && isDeadHref(href)) found.push({ id, label: label.trim(), href });
  };
  const runs = (id: string, content: InlineRun[] | undefined) => {
    for (const r of content ?? []) if (r.marks?.link) check(id, r.text, r.marks.link);
  };
  forEachBlockDeep(doc.blocks, (b) => {
    if (b.type === "button" || b.type === "link") check(b.id, b.text, b.href);
    // A picture never chosen isn't sent, nor is its link.
    else if (b.type === "image" && b.src.trim()) check(b.id, b.alt, b.href?.trim() || undefined);
    else if (b.type === "text" || b.type === "heading") runs(b.id, b.content);
    else if (b.type === "list") for (const item of b.items) runs(b.id, item.content);
  });
  return found;
}
