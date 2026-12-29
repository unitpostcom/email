// One unsubscribe footer in a marketing email, never two (ADR-0269, owner
// 2026-12-22): the author's own link, or ours. Checked on what a send renders,
// and that `templateGetsUnitpostFooter` says the same before it.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { parseTsxDocument } from "./codec";
import { convertTemplateDocument } from "./modes";
import { EmailDocumentSchema, type EmailDocument } from "./schema";
import { renderTemplateForSend } from "./template-send";
import {
  anyUnsubscribeLinkBlockId,
  templateGetsUnitpostFooter,
  type UnitpostFooterMode,
  unsubscribeHints,
  unsubscribeLinkIsConditional,
  unsubscribeLinkUnseen,
} from "./unsubscribe-link";

const URL = "https://app.unitpost.test/unsubscribe?token=abc.DEF_123";
// Our default footer's sentence (render.ts defaultFooterHtml).
const OURS = "You are receiving this email because you opted in.";
const LINK = '<a href="{{unsubscribe_url}}">Unsubscribe</a>';

type Category = "marketing" | "transactional";
const code = (html: string, mode?: UnitpostFooterMode, category: Category = "marketing") =>
  EmailDocumentSchema.parse({
    category,
    ...(mode ? { unitpostFooter: mode } : {}),
    language: "v2",
    blocks: [{ type: "html", id: "h1", html }],
  });
const design = (body: string, mode?: UnitpostFooterMode) =>
  parseTsxDocument(
    `<Email category="marketing"${mode ? ` unitpost-footer="${mode}"` : ""}>${body}</Email>`,
  ).doc;

/** What one recipient gets: their link's count and whether ours is there. */
function sent(doc: EmailDocument): { links: number; ours: boolean } {
  const r = renderTemplateForSend({
    doc,
    subject: "Hi",
    provided: { unsubscribe_url: URL },
    contact: { email: "a@b.test" },
    html: { footerVars: { unsubscribe_url: URL } },
    text: { footerVars: { unsubscribe_url: URL } },
  });
  assert.equal(r.outcome, "rendered", JSON.stringify(r.missing ?? r));
  const html = r.html!;
  return { links: html.split(`href="${URL}"`).length - 1, ours: html.includes(OURS) };
}

// Every way a body can hold the link, or not, under every stored setting.
describe("one unsubscribe link reaches the reader, never two, never none", () => {
  const MODES = [undefined, "auto", "always", "own"] as const;
  const own: Record<string, (mode?: UnitpostFooterMode) => EmailDocument> = {
    "Code HTML": (m) => code(`<p>Hi</p>${LINK}`, m),
    "Code HTML with a line break in the tag": (m) =>
      code('<p>Hi</p><a href="{{\n  unsubscribe_url\n}}">Unsubscribe</a>', m),
    "Code HTML with a tab in the tag": (m) =>
      code('<p>Hi</p><a href="{{\tunsubscribe_url | raw\t}}">Unsubscribe</a>', m),
    "a Link block": (m) =>
      design('<Text>Hi</Text><Link href="{{unsubscribe_url}}">Unsubscribe</Link>', m),
    "a raw tag in tsx": (m) => design(`<Text>Hi</Text><table><tr><td>${LINK}</td></tr></table>`, m),
    Markdown: (m) => design('<Markdown>{"[Unsubscribe]({{unsubscribe_url}})"}</Markdown>', m),
    "an image": (m) =>
      design(
        '<Image src="https://a.test/x.png" alt="Unsubscribe" href="{{unsubscribe_url}}" />',
        m,
      ),
    "a Design email converted to Code": (m) =>
      convertTemplateDocument(
        design('<Text>Hi</Text><Link href="{{unsubscribe_url}}">Unsubscribe</Link>', m),
        "code",
      ).doc,
  };
  const none: Record<string, (mode?: UnitpostFooterMode) => EmailDocument> = {
    "no link": (m) => code("<p>Hi</p>", m),
    "the token as text": (m) => code("<p>{{unsubscribe_url}}</p>", m),
    "inside another URL": (m) =>
      code('<a href="https://you.com/?u={{unsubscribe_url}}">Unsubscribe</a>', m),
    "in a comment": (m) => code(`<!-- ${LINK} -->`, m),
  };
  for (const mode of MODES) {
    for (const [name, make] of Object.entries(own))
      test(`${name}, ${mode ?? "no setting"}: theirs only`, () => {
        const doc = make(mode);
        assert.deepEqual(sent(doc), { links: 1, ours: false });
        assert.equal(templateGetsUnitpostFooter(doc), false);
      });
    for (const [name, make] of Object.entries(none))
      test(`${name}, ${mode ?? "no setting"}: ours only`, () => {
        const doc = make(mode);
        assert.deepEqual(sent(doc), { links: 1, ours: true });
        assert.equal(templateGetsUnitpostFooter(doc), true);
      });
  }

  test("a hidden link in HTML: ours is added, unless the sender vouched with `own`", () => {
    const html = '<p>Hi</p><a href="{{unsubscribe_url}}" style="opacity:0">Unsubscribe</a>';
    assert.equal(sent(code(html, "auto")).ours, true);
    assert.equal(sent(code(html, "own")).ours, false);
  });

  test("one that is certainly not there to see: ours, whatever the sender said", () => {
    const html = '<p>Hi</p><a href="{{unsubscribe_url}}" style="display:none">Unsubscribe</a>';
    for (const mode of ["auto", "own"] as const) assert.equal(sent(code(html, mode)).ours, true);
  });

  test("transactional: never ours", () => {
    const doc = code(`<p>Hi</p>${LINK}`, "auto", "transactional");
    assert.equal(templateGetsUnitpostFooter(doc), false);
  });
});

describe("templateGetsUnitpostFooter", () => {
  test("a draft on own with no link yet gets ours, as its send does", () => {
    const draft = code("<p>Hi</p>", "own");
    assert.equal(templateGetsUnitpostFooter(draft), true);
    assert.equal(sent(draft).ours, true);
  });
});

// What the editor's footer strip reads (2026-12-22).
describe("the author's own link, as the strip reads it", () => {
  const V2 = 'language="v2"';
  const doc = (body: string, mode: UnitpostFooterMode = "auto") =>
    parseTsxDocument(`<Email category="marketing" ${V2} unitpost-footer="${mode}">${body}</Email>`)
      .doc;
  const OWN = '<Link id="own" href="{{unsubscribe_url}}">Unsubscribe</Link>';
  const hidden = [
    '<Link href="{{unsubscribe_url}}" className="hidden">Unsubscribe</Link>',
    '<Link href="{{unsubscribe_url}}" text=" " />',
    `<Section className="hidden">${OWN}</Section>`,
  ];

  test("a hidden or empty link: said so, and ours stays", () => {
    for (const body of hidden) {
      const d = doc(`<Text>Hi</Text>${body}`);
      assert.ok(unsubscribeLinkUnseen(d), body);
      assert.ok(sent(d).ours, body);
      assert.deepEqual(
        unsubscribeHints(d, { companyAddress: "12 Mill Lane, Leeds LS1 4AB" }).map((h) => h.rule),
        ["unsubscribe-link-hidden"],
        body,
      );
    }
    assert.ok(!unsubscribeLinkUnseen(doc(OWN)));
    assert.ok(!unsubscribeLinkUnseen(doc("<Text>Hi</Text>")));
  });

  test("a link inside an If: some readers get ours, unless every branch has one", () => {
    const some = doc(`<Condition><Branch if='contact.plan == "vip"'>${OWN}</Branch></Condition>`);
    assert.ok(unsubscribeLinkIsConditional(some));
    const every = doc(
      `<Condition><Branch if='contact.plan == "vip"'>${OWN}</Branch><Branch>${OWN}</Branch></Condition>`,
    );
    assert.ok(!unsubscribeLinkIsConditional(every));
    assert.ok(!unsubscribeLinkIsConditional(doc(OWN)));
    assert.ok(
      !unsubscribeLinkIsConditional(
        doc(`<Condition><Branch if='contact.plan == "vip"'>${OWN}</Branch></Condition>${OWN}`),
      ),
    );
  });

  test("Show link finds it wherever it is: a link, HTML, Markdown, an image", () => {
    const at = (blocks: object[]) =>
      anyUnsubscribeLinkBlockId(EmailDocumentSchema.parse({ category: "marketing", blocks }));
    const text = { type: "text", id: "t", text: "Hi" };
    assert.equal(at([text, { type: "html", id: "h", html: LINK }]), "h");
    assert.equal(
      at([text, { type: "markdown", id: "m", markdown: "[Bye]({{unsubscribe_url}})" }]),
      "m",
    );
    assert.equal(
      at([
        text,
        { type: "image", id: "i", src: "https://x.test/a.png", href: "{{unsubscribe_url}}" },
      ]),
      "i",
    );
    // A link readers see wins over a hidden one; none at all is null.
    assert.equal(
      at([
        { type: "html", id: "h", html: `<div style="display:none">${LINK}</div>` },
        { type: "link", id: "l", text: "Unsubscribe", href: "{{unsubscribe_url}}" },
      ]),
      "l",
    );
    assert.equal(at([text]), null);
  });
});
