// The postal-address nudge (owner 2026-12-19): when the email's own
// unsubscribe link keeps our footer (which carries the address) off, and the
// email doesn't show the workspace's address, the editor toasts once and the
// API adds `own_link_no_address` to its warnings. Never a refusal.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { parseTsxDocument } from "./codec";
import {
  documentHasPostalAddress,
  looksLikePostalAddress,
  OWN_LINK_NO_ADDRESS,
  OWN_LINK_NO_ADDRESS_WARNING,
  postalAddressKeys,
  rawOwnLinkNoAddress,
  templateOwnLinkNoAddress,
  textHasPostalAddress,
  unsubscribeHints,
} from "./unsubscribe-link";
import { cpuNow } from "./testing/cpu-now";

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

// 2026-12-22: a customer's own footer had her address in it, but none was saved
// in Settings yet, and the editor told her to add one.
describe("an address written by hand counts, saved in Settings or not", () => {
  const written = [
    "Harbor Goods, Inc. · 1840 Harbor Street #3017, Santa Rosa, CA 95401",
    "2055 Limestone Road STE 200-C, Wilmington, DE 19808",
    "PO Box 1234, Austin, TX 78701",
    "P.O. Box 88, Wellington 6140, New Zealand",
    "221B Baker Street, London NW1 6XE",
    "12 Harbour Street\nLondon E1 6AN",
    "290 Bremner Blvd, Toronto, ON M5V 3L9",
    "Hauptstraße 5, 10115 Berlin",
    "Keizersgracht 126, 1015 CW Amsterdam",
    "12 rue de Rivoli, 75004 Paris",
    "Via Roma 10, 00184 Roma",
    "Calle Mayor 4, 28013 Madrid",
    "Jalan Sunset Road 8, Kuta 80361, Bali",
    "1 Martin Place, Sydney NSW 2000",
    // Streets no word list holds, told by their shape.
    "8 The Green, Suite A, Dover, DE 19901",
    "50 Hudson Yards, New York, NY 10001",
    "Schönhauser Allee 36, 10435 Berlin",
    "Kärntner Straße 38, 1010 Wien",
    "Drottninggatan 71, 111 36 Stockholm",
    "Karl Johans gate 22, 0026 Oslo",
    "Mannerheimintie 12, 00100 Helsinki",
    "ul. Marszałkowska 10, 00-590 Warszawa",
    "Václavské náměstí 1, 110 00 Praha",
    "Andrássy út 60, 1062 Budapest",
    "İstiklal Caddesi 45, 34433 İstanbul",
    "Av. Paulista, 1578, São Paulo - SP, 01310-200",
    "Paseo de la Reforma 222, 06600 Ciudad de México",
    "1-1 Chiyoda, Chiyoda-ku, Tokyo 100-8111",
    "〒150-0002 東京都渋谷区渋谷2-21-1",
    "北京市朝阳区建国路88号 100022",
    // No postcodes there.
    "Flat 14B, 88 Queen's Road Central, Hong Kong",
    "Sheikh Zayed Road, PO Box 9440, Dubai",
    "1600 AMPHITHEATRE PARKWAY, MOUNTAIN VIEW, CA 94043",
  ];
  for (const a of written)
    test(a.replace(/\n/g, " / "), () => assert.ok(looksLikePostalAddress(`Bye!\n${a}\n© 2026`)));

  const not = [
    "Hello, see you on Market Street",
    "© 2026 Harbor Goods, Inc. All rights reserved.",
    "Take 20% off your order #95401 today",
    "Call 415 555 0100 to talk to us",
    "Join 5,000 people on the road to 2026",
    "Wilmington, DE 19808",
    "Order 10115 ships in 3 days. Pay $4500 now",
    "We walked 5 miles down the road to 10000 orders",
    "4 square meals a day, 20000 recipes",
    "Ship to 30 countries via 5 carriers for 1000 USD",
    "Top 10 Kettles. 12000 Sold!",
    "Friday 24 December. 10115 Kettles sold!",
    "See you in Berlin, 12 March 2027 at 18:00",
    "Only 12 Left! Use code 48213",
    "iPhone 16 Pro case, SKU 48213",
    "5 Reasons Runners Love Us. 40,000 pairs sold.",
    "Join Maria and 12000 others on Thursday 8 January",
    "",
  ];
  for (const a of not)
    test(`not one: ${a || "(empty)"}`, () =>
      assert.ok(!looksLikePostalAddress(a && `Bye!\n${a}\n© 2026 Acme`)));

  test("an email written without capitals still counts", () => {
    assert.ok(looksLikePostalAddress("77 massachusetts ave, cambridge, ma 02139"));
    assert.ok(looksLikePostalAddress("hauptstraße 5, 10115 berlin"));
  });

  test("the editor and the API stay quiet with no address saved", () => {
    const own = tpl(
      `<Html>{"<a href='{{unsubscribe_url}}'>Unsubscribe</a><p>1840 Harbor Street #3017,<br>Santa Rosa, CA&nbsp;95401</p>"}</Html>`,
      "own",
    );
    assert.deepEqual(unsubscribeHints(own, { companyAddress: null }), []);
    assert.ok(!templateOwnLinkNoAddress(own, null));
    assert.ok(
      !rawOwnLinkNoAddress(
        '<a href="{{unsubscribe_url}}">Unsubscribe</a><p>PO Box 12, Austin, TX 78701</p>',
        "own",
        null,
      ),
    );
  });

  test("a large, hostile text stays fast", () => {
    const t0 = cpuNow();
    looksLikePostalAddress("12 a b c d ".repeat(20_000));
    looksLikePostalAddress("1".repeat(200_000));
    looksLikePostalAddress("rue a a a a a ".repeat(15_000));
    looksLikePostalAddress("Aa 1 ".repeat(40_000));
    looksLikePostalAddress("1 Aa ".repeat(40_000));
    looksLikePostalAddress("路".repeat(200_000));
    assert.ok(cpuNow() - t0 < 2_000);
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
  test("our footer added (no link of its own) or transactional → no nudge", () => {
    assert.ok(!templateOwnLinkNoAddress(tpl("<Text>Hi</Text>"), ADDRESS));
    assert.ok(!templateOwnLinkNoAddress(tpl("<Text>Hi</Text>", "always"), ADDRESS));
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
  test("its own link, no address → nudge, under every setting", () => {
    for (const mode of [undefined, "auto", "always", "own"] as const)
      assert.ok(rawOwnLinkNoAddress(own, mode, ADDRESS), mode);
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
  test("our footer added (no link of its own) → no nudge", () => {
    for (const mode of [undefined, "auto", "always", "own"] as const)
      assert.ok(!rawOwnLinkNoAddress("<p>Hi</p>", mode, ADDRESS), mode);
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
