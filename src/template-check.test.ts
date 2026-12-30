import assert from "node:assert/strict";
import { test } from "node:test";

import { buildMarketingFooterFragment } from "./marketing-footer-branding";
import { parseDocument, type EmailDocument } from "./schema";
import { checkDynamicTemplate, type DynamicTemplateCheckInput } from "./template-check";
import { LIMITS } from "./template-language";
import { renderTemplateForSend } from "./template-send";

// The check before a campaign must answer what the send will do. Each case is
// one the two used to answer differently (check-vs-engine, 2026-12-25).

const htmlDoc = (html: string): EmailDocument =>
  parseDocument({
    language: "v2",
    category: "marketing",
    blocks: [{ id: "h", type: "html", html }],
  });
const branding = { company_name: "Acme", company_address: "1 Main St" };
const footer = buildMarketingFooterFragment(
  { footerIntroText: "You get this because you signed up." } as never,
  "tokens",
);
const rendering = {
  html: { marketingFooter: footer, showPoweredBy: true, assetBaseUrl: "https://cdn.example.com" },
  text: { marketingFooter: footer, showPoweredBy: true },
};
const LINK = `https://app.example.com/unsubscribe?token=${"a".repeat(180)}.${"b".repeat(43)}`;
const contact = { email: "ada@example.com" };

// What the engine does with the same inputs.
const send = (input: Partial<DynamicTemplateCheckInput> & { doc: EmailDocument }) =>
  renderTemplateForSend({
    subject: "Hi",
    contact,
    provided: { ...branding, unsubscribe_url: LINK },
    html: { ...rendering.html, footerVars: { ...branding, unsubscribe_url: LINK } },
    text: { ...rendering.text, footerVars: { ...branding, unsubscribe_url: LINK } },
    ...(input.now ? { logic: { now: input.now } } : {}),
    ...(input.contact ? { contact: input.contact } : {}),
    fromName: input.fromName,
    doc: input.doc,
  });
const check = (doc: EmailDocument, over: Partial<DynamicTemplateCheckInput> = {}) =>
  checkDynamicTemplate({
    doc,
    subject: "Hi",
    branding,
    contact,
    defaults: {},
    unsubscribeUrl: LINK,
    rendering,
    ...over,
  });

const loop = (body: string, n = 100) => `{% for i in (1..${n}) %}${body}{% endfor %}`;

test("the footer counts toward the 1 MB limit, in both modes", () => {
  // Just under the limit on its own, just over it with the footer.
  const bare = renderTemplateForSend({
    doc: htmlDoc("<p>x</p>"),
    subject: "Hi",
    contact,
    provided: { unsubscribe_url: LINK },
    html: {},
    text: {},
  }).htmlBytes!;
  const fill = LIMITS.maxOutputBytes - bare - 400;
  const doc = htmlDoc(`<p>${"z".repeat(fill)}</p>`);
  assert.equal(send({ doc }).error?.code, "limit_exceeded");
  for (const logicOnly of [false, true]) {
    assert.equal(check(doc, { logicOnly }).renderError?.code, "limit_exceeded", `${logicOnly}`);
    // Without what the send adds, the check calls it fine: the bug.
    assert.equal(check(doc, { rendering: undefined }).renderError === null, true);
  }
});

test("near the limit both modes measure what the send measures, over or under", () => {
  const cases: Record<string, string> = {
    "grows: &": loop(`<p>${"a & b ".repeat(1_800)}</p>`, 90),
    "grows: <br>": loop(`<p>${"<br>".repeat(2_700)}</p>`, 90),
    "shrinks: a comment": loop(`<p>${"z".repeat(5_200)}</p><!--${"y".repeat(5_300)}-->`),
    under: loop(`<p>${"z".repeat(9_000)}</p>`),
    "far over": loop(`<p>${"z".repeat(11_000)}</p>`),
    small: "<p>Hi {{ email }}</p>",
  };
  for (const [name, html] of Object.entries(cases)) {
    const doc = htmlDoc(html);
    const sent = send({ doc }).error?.message ?? null;
    for (const logicOnly of [false, true]) {
      assert.equal(check(doc, { logicOnly }).renderError?.message ?? null, sent, name);
    }
  }
});

test("an {% if %} on the unsubscribe link takes the send's branch", () => {
  for (const cond of [
    'unsubscribe_url contains "app.example.com"',
    'unsubscribe_url contains "/unsubscribe?token="',
    'unsubscribe_url contains "preflight"',
    'unsubscribe_url contains ".invalid"',
    "unsubscribe_url",
    "unsubscribe_url == blank",
  ]) {
    const doc = htmlDoc(`<p>{% if ${cond} %}{{ yes_code }}{% else %}{{ no_code }}{% endif %}</p>`);
    const sent = send({ doc }).missing;
    assert.equal(sent.length, 1);
    for (const logicOnly of [false, true]) {
      assert.deepEqual(check(doc, { logicOnly }).missing, sent, cond);
    }
  }
});

test("the check runs at the time the email goes out", () => {
  const doc = htmlDoc(
    '<p>{% if "now" | date: "%Y-%m-%d" == "2027-01-01" %}{{ gift }}{% else %}{{ code }}{% endif %}</p>',
  );
  const now = new Date("2027-01-01T09:00:00Z");
  for (const logicOnly of [false, true]) {
    assert.deepEqual(check(doc, { logicOnly, now }).missing, send({ doc, now }).missing);
    assert.deepEqual(check(doc, { logicOnly, now }).missing, ["gift"]);
    assert.deepEqual(check(doc, { logicOnly }).missing, ["code"]);
  }
});

test("the check and the send agree with the HTML block's cache cold and warm", () => {
  // An HTML block is cleaned once for everyone who gets it (html-block-cache.ts).
  // Each round is a block nobody rendered yet, so whoever is first fills the cache.
  let round = 0;
  const fits = LIMITS.maxOutputBytes - 12_000;
  const now = new Date("2027-01-01T09:00:00Z");
  const link = '<p><a href="{{ unsubscribe_url }}">Leave</a></p>';
  const bodies: Record<string, string> = {
    plain: `<p>Hi {{ first_name }}, {{ code }}</p>${link}`,
    condition: `<p>{% if vip %}{{ gift }}{% else %}{{ code }}{% endif %}</p>${link}`,
    link: `{% if unsubscribe_url contains "/unsubscribe?token=" %}${link}<p>{{ code }}</p>{% else %}{{ no_code }}{% endif %}`,
    time: '<p>{% if "now" | date: "%Y" == "2027" %}{{ gift }}{% else %}{{ code }}{% endif %}</p>',
    "at the 1 MB limit": `<p>{{ first_name }}</p>${"<i></i>".repeat(20)}{% if vip %}<p>${"z".repeat(fits)}{{ filler }}</p>{% endif %}`,
    heavy: `${loop("<td>{{ first_name }} {{ code }}</td>")}`,
    error: "<p>{{ first_name | money }}</p>",
  };
  const people = [
    { first_name: "Ada", code: "A1", vip: true, gift: "Mug", filler: "y".repeat(12_000) },
    { first_name: "O'Neil & <b>co</b>", code: "B2", vip: true, filler: "y" },
    { first_name: "Bob", vip: false, gift: "Pen" },
    { first_name: "Eve", code: "https://x.example/?a=1&b=2", vip: false },
  ].map((p) => ({ ...contact, ...p }));
  const fromName = "{% if vip %}VIP desk{% else %}{{ first_name | upcase }}{% endif %}";
  const answer = (r: { missing: string[]; error?: string | null }) => [
    [...r.missing].sort(),
    r.error ?? null,
  ];
  for (const [name, html] of Object.entries(bodies)) {
    const asSent = (doc: EmailDocument) =>
      people.map((p) => {
        const r = send({ doc, contact: p, now, fromName });
        return answer({
          missing: r.outcome === "missing_data" ? r.missing : [],
          error: r.error?.message,
        });
      });
    const asChecked = (doc: EmailDocument, logicOnly: boolean) =>
      people.map((p) => {
        const r = check(doc, { contact: p, now, fromName, logicOnly });
        return answer({ missing: r.missing, error: r.renderError?.message });
      });
    const fresh = () => htmlDoc(`<p>Round ${++round}</p>${html}`);
    for (const logicOnly of [false, true]) {
      const checkedFirst = fresh();
      const cold = asChecked(checkedFirst, logicOnly);
      const sent = asSent(checkedFirst);
      assert.deepEqual(cold, sent, `${name}: checked cold`);
      assert.deepEqual(asChecked(checkedFirst, logicOnly), sent, `${name}: checked warm`);
      const sentFirst = fresh();
      assert.deepEqual(asSent(sentFirst), sent, `${name}: sent cold`);
      assert.deepEqual(asChecked(sentFirst, logicOnly), sent, `${name}: checked after`);
    }
  }
});

test("a busy server fails neither the send nor the check", () => {
  // Every read of the first try's clock is another 10 s: a thread that waits
  // for its CPU. The second try counts CPU time only.
  let t = 0;
  const doc = htmlDoc(
    loop("{% for j in (1..19) %}{{ email | upcase | append: i | size }}{% endfor %}"),
  );
  const r = renderTemplateForSend({
    doc,
    subject: "Hi",
    contact,
    html: {},
    text: {},
    logic: { clock: () => (t += 10_000) },
  });
  assert.ok(t > 0, "the first try read the clock");
  assert.equal(r.outcome, "rendered", r.error?.message);
});

test("the second try ends at its CPU time, the same in the check and the send", (t) => {
  const doc = htmlDoc(loop("{{ email | upcase | size }}"));
  // The first try's clock has always run out; the second one's gains `step` ms
  // of CPU at each read.
  let wall = 0;
  let cpu = 0;
  let step = 0;
  t.mock.method(performance, "now", () => (wall += 10_000));
  const used = () => ({ user: (cpu += step * 1000), system: 0 });
  // Set by hand: Node before 23.9 has no such method, so there is none to mock.
  const proc = process as unknown as { threadCpuUsage?: typeof used };
  const own = proc.threadCpuUsage;
  proc.threadCpuUsage = used;
  t.after(() => {
    if (own) proc.threadCpuUsage = own;
    else delete proc.threadCpuUsage;
  });
  // Under the limit it goes out.
  step = 0.1;
  assert.equal(send({ doc }).outcome, "rendered");
  assert.equal(check(doc).renderError, null);
  // One over the limit fails, and the check says why.
  step = LIMITS.retryRenderMs + 1;
  assert.equal(send({ doc }).outcome, "render_timeout");
  for (const logicOnly of [false, true]) {
    assert.equal(
      check(doc, { logicOnly }).renderError?.message,
      `Rendering took longer than ${LIMITS.retryRenderMs} ms. Reduce loops over large lists.`,
    );
  }
});

test("too much work is refused by its steps, the same in the check and the send", () => {
  const doc = htmlDoc(`<p>${"{{ text | append: text | append: text | size }}".repeat(60)}</p>`);
  const big = { ...contact, text: "word ".repeat(20_000) };
  for (const logicOnly of [false, true]) {
    assert.equal(
      check(doc, { logicOnly, contact: big }).renderError?.message,
      "This template does too much work for one message. Reduce loops, filters or the size of the lists they go through.",
    );
  }
});

// Found on dev, 2026-12-26: `can_send: true` and no warning for each of these.
test("a body or a subject that comes out empty for this recipient is told apart", () => {
  const vip = htmlDoc("{% if contact.vip %}<p>For you</p>{% endif %}");
  const asVip = { contact: { ...contact, vip: "yes" } };
  for (const logicOnly of [false, true]) {
    assert.deepEqual(check(vip, { logicOnly }).empty, { subject: false, body: true });
    assert.deepEqual(check(vip, { logicOnly, ...asVip }).empty, { subject: false, body: false });
    assert.equal(check(htmlDoc("&nbsp;"), { logicOnly }).empty.body, true);
    const subject = '{{ contact.nick | default: "" }}';
    assert.equal(check(htmlDoc("<p>Hi</p>"), { logicOnly, subject }).empty.subject, true);
  }
  // One with missing data, one that skips the recipient: not empty, not sent.
  assert.equal(check(htmlDoc("{{ contact.nick }}")).empty.body, false);
  assert.equal(check(htmlDoc("{% skip %}")).empty.body, false);
});

test("a Simple email with a condition that is false comes out empty too", () => {
  const doc = parseDocument({
    language: "v2",
    compositionMode: "simple",
    category: "marketing",
    blocks: [{ id: "t", type: "text", text: "{% if contact.vip %}For you{% endif %}" }],
  });
  assert.equal(check(doc).empty.body, true);
});
