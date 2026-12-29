import assert from "node:assert/strict";
import { test } from "node:test";

import { buildMarketingFooterFragment } from "./marketing-footer-branding";
import { renderToHtml, resolveVariablesWithContact } from "./render";
import { createBlock } from "./blocks";
import { EmailDocumentSchema, parseDocument, parseFragment } from "./schema";
import {
  buildTemplateData,
  flattenTemplateVariables,
  renderTemplateForSend,
  templateReadsClock,
  templateReadsContactCommerce,
  templateReadsContactTags,
} from "./template-send";
import { FILTERS } from "./template-language/filters";
import { renderToText } from "./text";
import { interpolate } from "./util";

// renderTemplateForSend is what every send path calls. For a v1 document it
// must be the exact sequence the paths ran before v2, so these compare it to
// that sequence byte for byte.

const footer = buildMarketingFooterFragment(
  { brandAccentColor: "#16a34a", brandTextColor: "#18181b", brandFooterBgColor: "#ffffff" },
  "tokens",
);

function v1Doc(category: "marketing" | "transactional") {
  return parseDocument({
    version: 1,
    category,
    from: "hi@acme.test",
    previewText: "For {{first_name}}",
    theme: {},
    variables: [{ name: "plan", source: "contact", contactField: "plan_name" }],
    blocks: [
      { type: "heading", id: "h", text: "Hi {{first_name}}, your {{plan}} plan" },
      { type: "text", id: "t", text: "Order {{order_id}} · {{order.total}} · {{ unknown }}" },
      { type: "button", id: "b", text: "Open", href: "https://acme.test/o/{{order_id}}" },
    ],
  });
}

for (const category of ["marketing", "transactional"] as const) {
  test(`v1 ${category}: renderTemplateForSend equals the calls the send paths made before v2`, () => {
    const doc = v1Doc(category);
    const provided = {
      company_name: "Acme",
      order_id: "A-1",
      "order.total": "5",
      unsubscribe_url: "https://u.test/x",
    };
    const contact = { first_name: "Ada", email: "ada@x.test", plan_name: "Pro" };
    const footerVars = {
      unsubscribe_url: "https://u.test/x",
      company_name: "Acme",
      company_address: "1 Main",
    };
    const htmlOpts = {
      marketingFooter: footer,
      showPoweredBy: true,
      footerVars,
      assetBaseUrl: "https://cdn.test",
    };
    const textOpts = { marketingFooter: footer, showPoweredBy: true, footerVars };
    const before = resolveVariablesWithContact(doc, provided, contact, { unknown: "?" }, [
      "Re {{order_id}}",
      "{{company_name}} Team",
    ]);
    const now = renderTemplateForSend({
      doc,
      subject: "Re {{order_id}}",
      fromName: "{{company_name}} Team",
      provided,
      contact,
      defaults: { unknown: "?" },
      html: htmlOpts,
      text: textOpts,
    });
    assert.deepEqual(now.missing, before.missing);
    assert.equal(now.outcome, before.missing.length ? "missing_data" : "rendered");
    assert.equal(now.html, renderToHtml(doc, before.values, htmlOpts));
    assert.equal(now.text, renderToText(doc, before.values, textOpts));
    assert.equal(now.subject, interpolate("Re {{order_id}}", before.values));
    assert.equal(now.fromName, "Acme Team");
  });
}

test("v1: a missing variable stops a send, and a preview renders it as written", () => {
  const doc = v1Doc("transactional");
  const send = renderTemplateForSend({ doc, subject: "x", provided: {}, html: {}, text: {} });
  assert.equal(send.outcome, "missing_data");
  assert.equal(send.html, undefined);
  assert.ok(send.missing.includes("order_id"));
  const preview = renderTemplateForSend({
    doc,
    subject: "x",
    provided: {},
    html: {},
    text: {},
    preview: true,
  });
  assert.equal(preview.outcome, "rendered");
  assert.match(preview.html!, /Order \{\{order_id\}\}/);
});

test("v1 with JSON values: objects and lists reach {{a.b}} as dotted keys", () => {
  assert.deepEqual(
    flattenTemplateVariables({
      s: "x",
      n: 2,
      b: true,
      z: null,
      order: { total: 9.5, items: [{ t: "A" }] },
    }),
    { s: "x", n: "2", b: "true", "order.total": "9.5", "order.items.0.t": "A" },
  );
  const doc = v1Doc("transactional");
  const r = renderTemplateForSend({
    doc,
    subject: "x",
    provided: { order_id: "1", unknown: "-", order: { total: 9.5 } },
    contact: { first_name: "Ada", plan_name: "Pro" },
    html: {},
    text: {},
  });
  assert.equal(r.outcome, "rendered", r.missing.join());
  assert.match(r.html!, /Order 1 · 9\.5 · -/);
});

test("v1 reads a list of plain values joined under its own name, as an automation sent it before M1", () => {
  // An automation's mapping now passes the list (a v2 loop needs one); a v1
  // template's {{tags}} prints what it printed when the mapping joined it.
  assert.deepEqual(flattenTemplateVariables({ tags: ["vip", "new"], none: [], n: [1, 2] }), {
    tags: "vip, new",
    "tags.0": "vip",
    "tags.1": "new",
    none: "",
    n: "1, 2",
    "n.0": "1",
    "n.1": "2",
  });
  const doc = EmailDocumentSchema.parse({
    blocks: [createBlock("text", { text: "Tags: {{tags}}" })],
  });
  const joined = renderTemplateForSend({
    doc,
    subject: "x",
    provided: { tags: "vip, new" },
    html: {},
    text: {},
  });
  const list = renderTemplateForSend({
    doc,
    subject: "x",
    provided: { tags: ["vip", "new"] },
    html: {},
    text: {},
  });
  assert.equal(list.outcome, "rendered", list.missing.join());
  assert.equal(list.html, joined.html);
  assert.equal(list.text, joined.text);
});

test("v2 data: send data can't set the recipient's contact.* unless the template declared it an input", () => {
  // Verifier on #1955: a caller's `contact` object (or a "contact.x" key)
  // overrode {{ contact.email }} on a native v2 template.
  const recipient = { first_name: "Ada", email: "ada@example.test" };
  const sent = { contact: { first_name: "Mallory", email: "m@x.test" }, "contact.plan": "Gold" };
  const native = buildTemplateData({ doc: { variables: [] }, provided: sent, contact: recipient });
  assert.equal(native["contact.first_name"], undefined);
  assert.equal(native["contact.email"], undefined);
  assert.equal(native["contact.plan"], undefined);
  assert.deepEqual(native.contact, { ...recipient, tags: [] });
  // A v1 upgrade declares {{contact.plan}} the caller's input: it keeps
  // reading the caller's value, nested or dotted.
  const upgraded = buildTemplateData({
    doc: { variables: [{ name: "contact.plan", source: "input", type: "string" } as never] },
    provided: { contact: { plan: "Caller", email: "m@x.test" } },
    contact: recipient,
  });
  assert.equal(upgraded["contact.plan"], "Caller");
  assert.equal(upgraded["contact.email"], undefined);
  const dotted = buildTemplateData({
    doc: { variables: [{ name: "contact.plan", source: "input", type: "string" } as never] },
    provided: { "contact.plan": "Flat" },
    contact: recipient,
  });
  assert.equal(dotted["contact.plan"], "Flat");
});

test("v2 data: a contact.* fallback fills the recipient's empty field, never their real one", () => {
  // Verifier on #1955: a campaign fallback keyed `contact.first_name` (the
  // path the missing-data report names) sat on the data as a dotted key,
  // which a path reads first, so every recipient got the fallback.
  const doc = { variables: [] };
  const defaults = { "contact.first_name": "Friend", plan: "free" };
  const ann = buildTemplateData({ doc, contact: { first_name: "Ann" }, defaults });
  assert.equal((ann.contact as Record<string, unknown>).first_name, "Ann");
  assert.equal(ann.first_name, "Ann");
  assert.equal(Object.hasOwn(ann, "contact.first_name"), false);
  const none = buildTemplateData({ doc, contact: { first_name: "" }, defaults });
  assert.equal((none.contact as Record<string, unknown>).first_name, "Friend");
  // The path it's keyed by only: a bare {{ first_name }} has its own fallback,
  // as in v1, where a `contact.x` default never filled `{{x}}`.
  assert.equal(none.first_name, undefined);
  assert.equal(none.plan, "free");
  // A contact.* input the v1 upgrade declared is the caller's: its fallback
  // stays a value of its own, under the caller's value.
  const declared = { variables: [{ name: "contact.plan", source: "input" as const }] };
  const up = buildTemplateData({
    doc: declared as never,
    contact: { plan: "pro" },
    defaults: { "contact.plan": "basic" },
  });
  assert.equal(up["contact.plan"], "basic");
  assert.equal((up.contact as Record<string, unknown>).plan, "pro");
});

test("v2 data: a __proto__ key is a value of its own, never the data's prototype", () => {
  // Verifier on #1955: `data[k] = v` with "__proto__" set the prototype, so
  // the value was missing from own-key reads and the data size check.
  const provided = JSON.parse('{"__proto__": {"x": 1}, "toString": null, "a": 1}');
  const data = buildTemplateData({ doc: { variables: [] }, provided, contact: {} });
  assert.equal(Object.getPrototypeOf(data), Object.prototype);
  assert.ok(Object.hasOwn(data, "__proto__"));
  assert.equal((data as { x?: unknown }).x, undefined);
  // A null with nothing of its own under it stays null, whatever the name.
  assert.equal(Object.hasOwn(data, "toString") && data.toString, null);
  const flat = flattenTemplateVariables(JSON.parse('{"__proto__": "p", "a": "1"}'));
  assert.ok(Object.hasOwn(flat, "__proto__"));
  assert.equal(Object.getPrototypeOf(flat), Object.prototype);
});

test("v2 data: caller values win, then the contact (bare and under contact.), then fill-only defaults", () => {
  const data = buildTemplateData({
    doc: {
      variables: [
        { name: "plan", source: "contact", contactField: "plan_name", type: "string" } as never,
      ],
    },
    provided: { order: { id: 1 }, nickname: "caller", contact: "ignored" },
    contact: { first_name: "Ada", nickname: "contact", plan_name: "Pro", empty: "", gone: null },
    defaults: { first_name: "there", city: "Paris" },
  });
  assert.equal(data.first_name, "Ada");
  assert.equal(data.nickname, "caller");
  assert.equal(data.plan, "Pro");
  assert.equal(data.city, "Paris");
  assert.deepEqual(data.order, { id: 1 });
  assert.deepEqual(data.contact, {
    first_name: "Ada",
    nickname: "contact",
    plan_name: "Pro",
    tags: [],
  });
  assert.equal("empty" in data, false);
});

test("v2 data: contact.tags is the recipient's tag list, only under contact, and a grandfathered field keeps its value", () => {
  const doc = { variables: [] };
  const tagged = buildTemplateData({
    doc,
    contact: { first_name: "Ada" },
    contactTags: ["VIP", "Wholesale"],
  });
  assert.deepEqual((tagged.contact as Record<string, unknown>).tags, ["VIP", "Wholesale"]);
  // A bare {{ tags }} never becomes the list.
  assert.equal("tags" in tagged, false);
  // Not loaded (a preview, a stateless send): an empty list, never missing data.
  const none = buildTemplateData({ doc, contact: {} });
  assert.deepEqual((none.contact as Record<string, unknown>).tags, []);
  // A workspace with a custom field `tags` (before its conversion) keeps it, bare and under contact.
  const legacy = buildTemplateData({ doc, contact: { tags: "a,b" }, contactTags: ["VIP"] });
  assert.equal(legacy.tags, "a,b");
  assert.equal((legacy.contact as Record<string, unknown>).tags, "a,b");
});

test("templateReadsContactTags: a v2 template naming contact.tags, in the body or the subject", () => {
  const v2 = (text: string) =>
    ({ language: "v2", blocks: [{ type: "text", content: text }], variables: [] }) as never;
  assert.equal(
    templateReadsContactTags(v2("{% for t in contact.tags %}{{ t }}{% endfor %}")),
    true,
  );
  assert.equal(
    templateReadsContactTags(v2("Hi {{ first_name }}"), "Your {{ contact.tags | join }}"),
    true,
  );
  assert.equal(templateReadsContactTags(v2("Hi {{ first_name }}")), false);
  // Any text of the message: a From name can be the only one that reads them.
  const from = '{% if contact.tags contains "vip" %}VIP desk{% else %}Team{% endif %}';
  assert.equal(templateReadsContactTags(v2("Hi"), "Hello", from), true);
  assert.equal(templateReadsContactTags(v2("Hi"), null, undefined), false);
  // The bracket spelling reads the same value, however the text is held.
  for (const text of [
    '{% if contact["tags"] contains "vip" %}VIP{% endif %}',
    "{% if contact['tags'] contains 'vip' %}VIP{% endif %}",
    "{% if contact[&quot;tags&quot;] contains &quot;vip&quot; %}VIP{% endif %}",
  ]) {
    assert.equal(templateReadsContactTags(v2(text)), true, text);
    assert.equal(templateReadsContactTags(v2("Hi"), text), true, text);
  }
  assert.equal(templateReadsContactCommerce(v2('{{ contact["commerce"].orders_count }}')), true);
  assert.equal(templateReadsContactTags(v2('{{ contact["plan"] }}')), false);
});

test("v2 data: contact.commerce is the recipient's shopping totals, and a grandfathered field keeps its value", () => {
  const doc = { variables: [] };
  const commerce = { orders_count: 3, net_spent: 120.5, currency: "USD" };
  const data = buildTemplateData({
    doc,
    contact: { first_name: "Ada" },
    contactCommerce: commerce,
  });
  assert.deepEqual((data.contact as Record<string, unknown>).commerce, commerce);
  // Only under contact: a bare {{ commerce }} is never the block.
  assert.equal("commerce" in data, false);
  // Not loaded: no block (the send paths load it whenever the template reads it).
  const none = buildTemplateData({ doc, contact: {} });
  assert.equal("commerce" in (none.contact as Record<string, unknown>), false);
  // A custom field named `commerce` from before the name was reserved wins.
  const legacy = buildTemplateData({
    doc,
    contact: { commerce: "b2b" },
    contactCommerce: commerce,
  });
  assert.equal((legacy.contact as Record<string, unknown>).commerce, "b2b");
});

test("v2 send: contact.commerce renders, and a contact with no orders renders zeros, not missing data", () => {
  const doc = parseDocument({
    version: 1,
    category: "marketing",
    from: "",
    previewText: "",
    theme: {},
    variables: [],
    language: "v2",
    blocks: [
      {
        type: "text",
        id: "t",
        text: "{{ contact.commerce.orders_count }} orders, {{ contact.commerce.net_spent | money: contact.commerce.currency }}{% if contact.commerce.orders_count > 2 %} VIP{% endif %}",
      },
    ],
  });
  const render = (contactCommerce: Record<string, unknown>) =>
    renderTemplateForSend({
      doc,
      subject: "{{ contact.commerce.orders_count }} orders",
      provided: {},
      contact: { email: "ada@example.com" },
      contactCommerce,
      html: {},
      text: {},
    });
  const buyer = render({ orders_count: 3, net_spent: 120.5, currency: "EUR", last_order_at: null });
  assert.equal(buyer.outcome, "rendered");
  assert.equal(buyer.subject, "3 orders");
  assert.match(buyer.text ?? "", /3 orders, €120\.50 VIP/);
  const none = render({ orders_count: 0, net_spent: 0, currency: null, last_order_at: null });
  assert.equal(none.outcome, "rendered");
  assert.match(none.text ?? "", /0 orders, \$0\.00(?! VIP)/);
});

test("templateReadsContactCommerce: a v2 template naming contact.commerce, in the body or the subject", () => {
  const v2 = (text: string) =>
    ({ language: "v2", blocks: [{ type: "text", content: text }], variables: [] }) as never;
  assert.equal(templateReadsContactCommerce(v2("{{ contact.commerce.net_spent }}")), true);
  assert.equal(
    templateReadsContactCommerce(
      v2("Hi"),
      "{% if contact.commerce.orders_count > 0 %}Again{% endif %}",
    ),
    true,
  );
  assert.equal(templateReadsContactCommerce(v2("Hi {{ commerce_note }}")), false);
  const from = "{% if contact.commerce.net_spent > 100 %}VIP desk{% else %}Team{% endif %}";
  assert.equal(templateReadsContactCommerce(v2("Hi"), "Hello", from), true);
  assert.equal(templateReadsContactCommerce(v2("Hi"), "Hello", "Team"), false);
});

test("v2 send: missing data, skip and errors come back as outcomes with paths", () => {
  const doc = parseDocument({
    version: 1,
    category: "transactional",
    from: "",
    previewText: "",
    theme: {},
    variables: [],
    language: "v2",
    blocks: [
      {
        type: "text",
        id: "t",
        text: "Hi {{ contact.first_name | default: 'there' }}, order {{ order.id }}",
      },
      {
        type: "loop",
        id: "i",
        each: "order.items",
        children: [{ type: "text", id: "it", text: "{{ item.title }}" }],
      },
    ],
  });
  const missing = renderTemplateForSend({
    doc,
    subject: "Order {{ order.id }}",
    provided: {},
    html: {},
    text: {},
  });
  assert.equal(missing.outcome, "missing_data");
  assert.deepEqual(missing.missing, ["order.id", "order.items"]);
  const preview = renderTemplateForSend({
    doc,
    subject: "Order {{ order.id }}",
    provided: {},
    html: {},
    text: {},
    preview: true,
  });
  assert.equal(preview.outcome, "rendered");
  assert.equal(preview.subject, "Order {{ order.id }}");
  const ok = renderTemplateForSend({
    doc,
    subject: "Order {{ order.id }}",
    fromName: "{{ store | default: 'Shop' }} orders",
    provided: { order: { id: 7, items: [{ title: "Mug" }] } },
    contact: { first_name: "Ada" },
    html: {},
    text: {},
  });
  assert.equal(ok.outcome, "rendered");
  assert.equal(ok.subject, "Order 7");
  assert.equal(ok.fromName, "Shop orders");
  assert.match(ok.html!, /Hi Ada, order 7/);
  assert.match(ok.text!, /Mug/);
  const checked = renderTemplateForSend({
    doc,
    subject: "x",
    provided: { order: { id: 1, items: [] } },
    html: {},
    text: {},
    checkOnly: true,
  });
  assert.equal(checked.outcome, "rendered");
  assert.equal(checked.text, undefined);
});

test("v2 check: renders the text part as the send does, so they agree on the loop budget", () => {
  const doc = parseDocument({
    version: 1,
    category: "transactional",
    from: "",
    previewText: "",
    theme: {},
    variables: [],
    language: "v2",
    blocks: [
      {
        type: "loop",
        id: "l",
        each: "items",
        children: [{ type: "text", id: "t", text: "[{{ item }}]" }],
      },
    ],
  });
  const limits = { maxIterations: 4 };
  for (const [items, outcome] of [
    [[1, 2, 3], "rendered"],
    [[1, 2, 3, 4, 5], "render_error"],
  ] as const) {
    const input = { doc, subject: "x", provided: { items }, html: {}, text: {}, logic: { limits } };
    const check = renderTemplateForSend({ ...input, checkOnly: true });
    const send = renderTemplateForSend(input);
    assert.equal(check.outcome, outcome);
    assert.equal(send.outcome, outcome);
    assert.equal(check.html, undefined);
    assert.equal(check.text, undefined);
  }
});

test("a contact field whose key has dots never takes a path the send's data reaches", () => {
  const doc = parseDocument({
    language: "v2",
    blocks: [{ type: "text", id: "t", text: "Total {{ order.total }} for {{ contact.email }}" }],
  });
  const out = renderTemplateForSend({
    doc,
    subject: "x",
    provided: { order: { total: "99.00" } },
    contact: {
      email: "ana@example.com",
      "order.total": "0.00 (from contact field)",
      "contact.email": "spoof@example.com",
    },
    html: {},
    text: {},
  });
  assert.equal(out.outcome, "rendered");
  assert.match(out.text ?? "", /Total 99\.00 for ana@example\.com/);
  // With no send data under it, the dotted field still fills its own name.
  const own = renderTemplateForSend({
    doc: parseDocument({
      language: "v2",
      blocks: [{ type: "text", id: "t", text: "At {{ company.name }}" }],
    }),
    subject: "x",
    contact: { "company.name": "Alder" },
    html: {},
    text: {},
    preview: true,
  });
  assert.match(own.text ?? "", /At Alder/);
});

test("send data that only starts a dotted contact field's path, or holds null there, leaves the field filling it (verifier on #2025)", () => {
  const body = "Total {{order.total}}";
  const contact = { email: "ana@example.com", "order.total": "12.50" };
  for (const provided of [
    { "order.total": null },
    { order: "x" },
    { order: { number: "1042" } },
    { order: { total: null } },
  ] as Record<string, unknown>[]) {
    const v2 = renderTemplateForSend({
      doc: parseDocument({ language: "v2", blocks: [{ type: "text", id: "t", text: body }] }),
      subject: "x",
      provided,
      contact,
      html: {},
      text: {},
    });
    assert.equal(v2.outcome, "rendered", JSON.stringify(provided));
    assert.match(v2.text ?? "", /Total 12\.50/, JSON.stringify(provided));
  }
  // A template upgraded from v1 declares a name it read from send data as an
  // input, and an input never reads the contact (v1 refused it too): this
  // rule doesn't reach upgraded templates.
  const upgraded = renderTemplateForSend({
    doc: parseDocument({
      language: "v2",
      variables: [{ name: "order.total", source: "input" }],
      blocks: [{ type: "text", id: "t", text: body }],
    }),
    subject: "x",
    provided: { "order.total": null },
    contact,
    html: {},
    text: {},
  });
  assert.equal(upgraded.outcome, "missing_data");
  // A value at the path still wins, flat or nested.
  for (const provided of [{ "order.total": "99.00" }, { order: { total: "99.00" } }]) {
    const out = renderTemplateForSend({
      doc: parseDocument({ language: "v2", blocks: [{ type: "text", id: "t", text: body }] }),
      subject: "x",
      provided,
      contact,
      html: {},
      text: {},
    });
    assert.match(out.text ?? "", /Total 99\.00/, JSON.stringify(provided));
  }
});

test("a dotted campaign fallback or declared contact variable never beats the send's own value at that path (verifier on #2025)", () => {
  const body = "Total {{order.total}}";
  const render = (doc: unknown, provided: Record<string, unknown>) =>
    renderTemplateForSend({
      doc: parseDocument(doc),
      subject: "x",
      provided,
      contact: { email: "ana@example.com", total_field: "7.00" },
      defaults: { "order.total": "0.00" },
      html: {},
      text: {},
    });
  const blocks = [{ type: "text", id: "t", text: body }];
  const declared = [{ name: "order.total", source: "contact", contactField: "total_field" }];
  // Nested send data (logic only): the send's value wins over both.
  for (const variables of [[], declared]) {
    const out = render({ language: "v2", variables, blocks }, { order: { total: "99.00" } });
    assert.match(out.text ?? "", /Total 99\.00/, JSON.stringify(variables));
  }
  // Flat send data, which v1 could carry: the send's value wins in both languages.
  for (const lang of [{}, { language: "v2" }]) {
    for (const variables of [[], declared]) {
      const out = render({ ...lang, variables, blocks }, { "order.total": "99.00" });
      assert.match(out.text ?? "", /Total 99\.00/, `${JSON.stringify(lang)} ${variables.length}`);
    }
  }
  // No value from the send (or null): the declared contact field, else the fallback, as before.
  for (const provided of [{}, { "order.total": null }, { order: { total: null } }]) {
    const fromContact = render({ language: "v2", variables: declared, blocks }, provided);
    assert.match(fromContact.text ?? "", /Total 7\.00/, JSON.stringify(provided));
    const fromFallback = render({ language: "v2", variables: [], blocks }, provided);
    assert.match(fromFallback.text ?? "", /Total 0\.00/, JSON.stringify(provided));
  }
});

test("whether the send's data gives a value at a dotted contact field's path is read as the evaluator reads it (verifier on #2025)", () => {
  const render = (key: string, provided: Record<string, unknown>, contactValue = "C") =>
    renderTemplateForSend({
      doc: parseDocument({
        language: "v2",
        blocks: [{ type: "text", id: "t", text: `X {{${key}}}` }],
      }),
      subject: "x",
      provided,
      contact: { email: "ana@example.com", [key]: contactValue },
      html: {},
      text: {},
    });
  // A list's `length` isn't a value the evaluator reads: the contact field fills.
  assert.match(render("items.length", { items: ["a", "b"] }).text ?? "", /X C/);
  // A dotted key below the top level isn't read as one path: the contact field fills.
  assert.match(render("order.a.b", { order: { "a.b": "S" } }).text ?? "", /X C/);
  // A list's own element is a value: the send's wins.
  assert.match(render("items.0", { items: ["S"] }).text ?? "", /X S/);
  // The longest flat key decides, as in the evaluator: null there gives nothing.
  assert.match(
    render("order.total", { order: { total: "S" }, "order.total": null }).text ?? "",
    /X C/,
  );
  // Flat text, all v1 could send: as before, the send's value at the exact key wins,
  // and text that only starts the path leaves the contact field (v1 filled it).
  assert.match(render("order.total", { "order.total": "S" }).text ?? "", /X S/);
  assert.match(render("order.size", { order: "abc" }).text ?? "", /X C/);
});

test("a workspace footer fills from the values v1 gave it once its template has logic (independent review on #2025)", () => {
  const footer = parseFragment({
    blocks: [
      { type: "text", id: "f1", text: "Sent to {{first_name}} because you opted in." },
      { type: "link", id: "f2", text: "Unsubscribe", href: "{{unsubscribe_url}}" },
    ],
  });
  const v1 = EmailDocumentSchema.parse({
    category: "marketing",
    blocks: [createBlock("text", { text: "Hi {{first_name}}, our sale is on." })],
  });
  const provided = { company_name: "Acme", unsubscribe_url: "https://u.example/x" };
  const send = (doc: typeof v1) =>
    renderTemplateForSend({
      doc,
      subject: "Sale",
      provided,
      contact: { first_name: "Ana", email: "ana@example.com" },
      html: { marketingFooter: footer, footerVars: provided },
      text: { marketingFooter: footer, footerVars: provided },
    });
  const before = send(v1);
  const after = send({ ...v1, language: "v2" });
  assert.match(before.html ?? "", /Sent to Ana because/);
  assert.match(after.html ?? "", /Sent to Ana because/);
  assert.match(after.text ?? "", /Sent to Ana because/);
});

test("a message whose render passes the clock gets one more try with more time (independent review on #2025)", () => {
  const doc = parseDocument({
    language: "v2",
    blocks: [{ type: "text", id: "t", text: "{% for i in items %}{{ i }} {% endfor %}" }],
  });
  // A clock that jumps on its first reads, as a pause outside the render
  // (garbage collection, a throttled CPU) makes it.
  let reads = 0;
  const clock = () => (++reads <= 3 ? reads * 200 : 1000);
  const out = renderTemplateForSend({
    doc,
    subject: "x",
    provided: { items: Array.from({ length: 100 }, (_, i) => `item-${i}-${"x".repeat(60)}`) },
    html: {},
    text: {},
    logic: { clock },
  });
  assert.equal(out.outcome, "rendered");
  assert.match(out.text ?? "", /item-99/);
});

test("templateReadsClock: every way a template reads the time it renders at", () => {
  const v2 = (text: string) =>
    parseDocument({ language: "v2", blocks: [{ type: "text", id: "t", text }] });
  for (const text of [
    '{{ "now" | date: "%Y" }}',
    "{{ 'today' | date }}",
    "{% if 'now' | date: '%d' == '01' %}First of the month{% endif %}",
    // As custom HTML and the editor's own text may hold the quote.
    "{{ &quot;now&quot; | date }}",
    "{{ &#39;today&#39; | date }}",
    "{{ ends_at | days_until }}",
    "{% if last_order_at | days_since > 30 %}We miss you{% endif %}",
  ])
    assert.equal(templateReadsClock(v2(text)), true, text);
  for (const text of ["Shop now", "Today only: {{ first_name }}", "{{ ends_at | date }}"])
    assert.equal(templateReadsClock(v2(text)), false, text);
  assert.equal(templateReadsClock(v2("Hi"), '{{ "now" | date }}'), true, "the subject");
  // An old template fills names only, so it reads no clock.
  const old = parseDocument({ blocks: [{ type: "text", id: "t", text: '{{ "now" | date }}' }] });
  assert.equal(templateReadsClock(old), false);
});

test("templateReadsClock knows every filter whose answer changes with the day", () => {
  for (const [name, { example }] of FILTERS) {
    const doc = parseDocument({
      language: "v2",
      blocks: [{ type: "text", id: "t", text: example.template }],
    });
    const at = (now: string) =>
      renderTemplateForSend({
        doc,
        subject: "x",
        provided: example.data ?? {},
        html: {},
        text: {},
        logic: { now: new Date(now) },
      }).text;
    if (at("2026-12-08T12:00:00Z") !== at("2027-03-01T12:00:00Z"))
      assert.equal(templateReadsClock(doc), true, name);
  }
});

// ---- A contact's Yes/No field (prod E2E 2026-12-22, FV-02) ----

const yesNo = (source: string, vip?: boolean, extra: Record<string, unknown> = {}) => {
  const out = renderTemplateForSend({
    doc: parseDocument({ language: "v2", blocks: [{ type: "text", id: "t", text: "x" }] }),
    subject: source,
    contact: vip === undefined ? {} : { vip },
    ...extra,
  });
  return out.outcome === "rendered" ? out.subject : `${out.outcome}: ${out.missing.join(",")}`;
};

test("a No is false in a condition, however the condition is written", () => {
  for (const condition of [
    "vip",
    "contact.vip",
    // What the editor's condition builder writes.
    "vip == true",
    // The form our docs gave while the value was text.
    'vip == "true"',
    "vip != false",
    'vip != "false"',
  ]) {
    const source = `{% if ${condition} %}yes{% else %}no{% endif %}`;
    assert.equal(yesNo(source, true), "yes", condition);
    assert.equal(yesNo(source, false), "no", condition);
  }
  assert.equal(yesNo("{% unless vip %}no{% endunless %}", false), "no");
  assert.equal(
    yesNo('{% case vip %}{% when "true" %}yes{% when "false" %}no{% endcase %}', false),
    "no",
  );
});

test("a No is a value: it prints, and it isn't missing or replaced by a fallback", () => {
  assert.equal(yesNo("{{ vip }}", false), "false");
  assert.equal(yesNo("{{ vip }}", true), "true");
  assert.equal(yesNo("{{ vip }}"), "missing_data: vip");
  assert.equal(yesNo("{{ vip }}", false, { defaults: { vip: "unknown" } }), "false");
  assert.equal(yesNo("{{ vip }}", undefined, { defaults: { vip: "unknown" } }), "unknown");
});

test("a template from before logic prints a Yes/No field as it did", () => {
  const doc = parseDocument({
    blocks: [{ type: "text", id: "t", text: "VIP: {{vip}}" }],
    variables: [{ name: "vip", source: "contact" }],
  });
  const out = renderTemplateForSend({
    doc,
    subject: "{{vip}}",
    contact: { vip: false },
    html: {},
    text: {},
  });
  assert.equal(out.outcome, "rendered");
  assert.equal(out.subject, "false");
  assert.match(out.html ?? "", /VIP: false/);
});

test("true and false only equal their own text", () => {
  const same = (a: unknown, b: string) =>
    yesNo(`{% if a == ${b} %}yes{% else %}no{% endif %}`, undefined, { provided: { a } });
  assert.deepEqual(
    [same(true, '"true"'), same("true", "true"), same("false", "false")],
    ["yes", "yes", "yes"],
  );
  assert.deepEqual(
    [same(true, '"True"'), same(true, '"yes"'), same(true, "1"), same(false, '""')],
    ["no", "no", "no", "no"],
  );
});

// The guides say `{{ external_id }}` for emails, texts and links alike (ct-external-id).
test("your own id for the person fills an email's text, link and subject, in both spellings", () => {
  const render = (contact: Record<string, string>) =>
    renderTemplateForSend({
      doc: parseDocument({
        version: 1,
        language: "v2",
        category: "transactional",
        from: "hi@acme.test",
        theme: {},
        variables: [],
        blocks: [
          { type: "text", id: "t", text: "Account {{ external_id }}" },
          {
            type: "button",
            id: "b",
            text: "Open",
            href: "https://acme.test/u/{{ contact.external_id }}",
          },
        ],
      }),
      subject: "For {{ external_id }}",
      contact,
      html: {},
      text: {},
    });
  const known = render({ external_id: "user_1" });
  assert.equal(known.outcome, "rendered");
  assert.equal(known.subject, "For user_1");
  assert.match(known.html ?? "", /Account user_1/);
  assert.match(known.html ?? "", /https:\/\/acme\.test\/u\/user_1/);
  const unknown = render({ first_name: "Ann" });
  assert.equal(unknown.outcome, "missing_data", "never sent as an empty value");
});
