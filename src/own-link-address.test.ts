// The postal-address nudge (owner 2026-12-19): when the email's own
// unsubscribe link keeps our footer (which carries the address) off, and the
// email doesn't show the workspace's address, the editor toasts once and the
// API adds `own_link_no_address` to its warnings. Never a refusal.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { parseTsxDocument } from "./codec";
import {
  documentHasPostalAddress,
  OWN_LINK_NO_ADDRESS,
  OWN_LINK_NO_ADDRESS_WARNING,
  postalAddressKeys,
  rawOwnLinkNoAddress,
  templateOwnLinkNoAddress,
  textHasPostalAddress,
  unsubscribeHints,
} from "./unsubscribe-link";

const ADDRESS = "2055 Limestone Road STE 200-C, Wilmington, DE 19808";
const MULTILINE = "Acme Studio\n12 Harbour Street\nLondon E1 6AN";
const LINK = '<Link href="{{unsubscribe_url}}">Unsubscribe</Link>';

const tpl = (body: string, mode: "auto" | "always" | "own" = "auto", category = "marketing") =>
  parseTsxDocument(`<Email category="${category}" unitpost-footer="${mode}">${body}</Email>`).doc;

describe("postal address matching", () => {
  test("keys: the whole address and its street line, folded", () => {
    assert.deepEqual(postalAddressKeys(ADDRESS), [
      "2055 limestone road ste 200-c, wilmington, de 19808",
      "2055 limestone road ste 200-c",
    ]);
    assert.deepEqual(postalAddressKeys(MULTILINE), [
      "acme studio 12 harbour street london e1 6an",
      "12 harbour street",
    ]);
    assert.deepEqual(postalAddressKeys("  "), []);
    assert.deepEqual(postalAddressKeys(null), []);
    // A street part too short to stand alone never matches by itself.
    assert.deepEqual(postalAddressKeys("PO 1, Springfield"), ["po 1, springfield"]);
  });

  test("case and whitespace don't matter; the street line is enough", () => {
    assert.ok(textHasPostalAddress("Find us at 2055  LIMESTONE road\nSTE 200-C.", ADDRESS));
    assert.ok(textHasPostalAddress(ADDRESS.toUpperCase(), ADDRESS));
    assert.ok(!textHasPostalAddress("Wilmington, DE 19808", ADDRESS));
    assert.ok(!textHasPostalAddress("anything", ""));
    assert.ok(!textHasPostalAddress("", ADDRESS));
  });

  test("a document: visible text, HTML blocks, or {{company_address}}", () => {
    assert.ok(
      documentHasPostalAddress(tpl(`<Text>2055 Limestone Road STE 200-C</Text>${LINK}`), ADDRESS),
    );
    assert.ok(documentHasPostalAddress(tpl(`<Text>{{ company_address }}</Text>${LINK}`), null));
    assert.ok(
      documentHasPostalAddress(
        tpl(`<Html>{"<p>2055 Limestone Road<br>STE 200-C</p>"}</Html>${LINK}`),
        ADDRESS,
      ),
    );
    assert.ok(!documentHasPostalAddress(tpl(`<Text>Hello</Text>${LINK}`), ADDRESS));
  });
});

describe("templateOwnLinkNoAddress", () => {
  test("auto + visible Unsubscribe link, no address → nudge", () => {
    assert.ok(templateOwnLinkNoAddress(tpl(`<Text>Hi</Text>${LINK}`), ADDRESS));
  });
  test("own + link, no address → nudge; no workspace address set → nudge", () => {
    assert.ok(templateOwnLinkNoAddress(tpl(`<Text>Hi</Text>${LINK}`, "own"), ADDRESS));
    assert.ok(templateOwnLinkNoAddress(tpl(`<Text>Hi</Text>${LINK}`, "own"), null));
  });
  test("the address in the email, or its token → no nudge", () => {
    assert.ok(
      !templateOwnLinkNoAddress(tpl(`<Text>2055 limestone road ste 200-c</Text>${LINK}`), ADDRESS),
    );
    assert.ok(
      !templateOwnLinkNoAddress(tpl(`<Text>{{company_address}}</Text>${LINK}`, "own"), ADDRESS),
    );
  });
  test("our footer added (auto without a link, always) or transactional → no nudge", () => {
    assert.ok(!templateOwnLinkNoAddress(tpl("<Text>Hi</Text>"), ADDRESS));
    assert.ok(!templateOwnLinkNoAddress(tpl(`<Text>Hi</Text>${LINK}`, "always"), ADDRESS));
    assert.ok(!templateOwnLinkNoAddress(tpl("<Text>Hi</Text>", "auto", "transactional"), ADDRESS));
  });
  test("the editor's no-postal-address hint reads the street line too", () => {
    const d = tpl(`<Text>2055 Limestone Road STE 200-C</Text>${LINK}`);
    const rules = unsubscribeHints(d, { companyAddress: ADDRESS }).map((h) => h.rule);
    assert.ok(!rules.includes("no-postal-address"));
  });
});

describe("rawOwnLinkNoAddress", () => {
  const own = '<p>Hi</p><a href="{{unsubscribe_url}}">Unsubscribe</a>';
  test("own + link, no address → nudge", () => {
    assert.ok(rawOwnLinkNoAddress(own, "own", ADDRESS));
  });
  test("the address in the HTML (tags between lines) → no nudge", () => {
    assert.ok(
      !rawOwnLinkNoAddress(`${own}<p>2055 Limestone Road<br/>STE 200-C</p>`, "own", ADDRESS),
    );
  });
  test("in a comment, <style> or <script> only → still a nudge", () => {
    assert.ok(rawOwnLinkNoAddress(`${own}<!-- 2055 Limestone Road STE 200-C -->`, "own", ADDRESS));
    assert.ok(
      rawOwnLinkNoAddress(`${own}<script>"2055 Limestone Road STE 200-C"</script>`, "own", ADDRESS),
    );
  });
  test("{{company_address}} isn't filled in raw HTML → still a nudge", () => {
    assert.ok(rawOwnLinkNoAddress(`${own}<p>{{company_address}}</p>`, "own", ADDRESS));
  });
  test("our footer added (auto, always, or own without a link) → no nudge", () => {
    assert.ok(!rawOwnLinkNoAddress(own, "auto", ADDRESS));
    assert.ok(!rawOwnLinkNoAddress(own, undefined, ADDRESS));
    assert.ok(!rawOwnLinkNoAddress(own, "always", ADDRESS));
    assert.ok(!rawOwnLinkNoAddress("<p>Hi</p>", "own", ADDRESS));
    assert.ok(!rawOwnLinkNoAddress(undefined, "own", ADDRESS));
  });
});

describe("the words", () => {
  test("a stable code, one plain sentence pair, ASCII for the header", () => {
    assert.equal(OWN_LINK_NO_ADDRESS.code, "own_link_no_address");
    assert.equal(
      OWN_LINK_NO_ADDRESS_WARNING,
      "own_link_no_address: Your own unsubscribe link replaces our unsubscribe footer, which carries your postal address. Add your address to the email so it stays compliant.",
    );
    assert.match(OWN_LINK_NO_ADDRESS_WARNING, /^[\x20-\x7e]+$/);
    assert.ok(!OWN_LINK_NO_ADDRESS.message.includes("!"));
  });
});
