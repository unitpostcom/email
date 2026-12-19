import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { interpolate, interpolateMarkup, renderText } from "./util";

// ===========================================================================
// Variable interpolation — render-at-send token substitution (EMAIL_SENDING §2).
//
// `interpolate` is the low-level {{token}} substitution the renderer runs over
// authored text. The QA doc's "resolution precedence" + "missing var" rules are
// enforced a layer up (the send path builds the variables map and decides
// fail-vs-fallback); here we lock the substitution primitive itself: provided
// values win, whitespace inside braces is tolerated, and an UNKNOWN token is
// left verbatim (never silently blanked) so a missing value is visible.
// ===========================================================================

test("substitutes a known token with its provided value", () => {
  assert.equal(interpolate("Hi {{first_name}}", { first_name: "Marie" }), "Hi Marie");
});

test("tolerates whitespace inside the braces", () => {
  assert.equal(interpolate("Hi {{ first_name }}", { first_name: "Marie" }), "Hi Marie");
});

test("leaves an unknown token verbatim (visible, not blank)", () => {
  assert.equal(interpolate("Hi {{first_name}}", {}), "Hi {{first_name}}");
});

test("a provided value overrides — input wins over an empty map default", () => {
  // The map is the resolved set (provided > contact > fallback computed upstream);
  // whatever lands here is what renders.
  assert.equal(interpolate("{{cta}}", { cta: "Buy now" }), "Buy now");
});

test("substitutes multiple distinct tokens in one pass", () => {
  assert.equal(
    interpolate("{{greeting}} {{first_name}}!", {
      greeting: "Hello",
      first_name: "Marie",
    }),
    "Hello Marie!",
  );
});

test("dotted token keys resolve (e.g. nested-style names)", () => {
  assert.equal(interpolate("{{user.name}}", { "user.name": "Ada" }), "Ada");
});

test("renderText interpolates THEN escapes — no HTML injection via a value", () => {
  // Order matters: a value containing markup must be escaped, so a variable can
  // never smuggle live HTML into the rendered output.
  const out = renderText("Hi {{name}}", { name: "<script>alert(1)</script>" });
  assert.equal(out.includes("<script>"), false);
  assert.equal(out.includes("&lt;script&gt;"), true);
});

// Link-safety audit 2026-12-15 (A5): a legacy HTML block's variable inside an
// attribute value is escaped for it; elsewhere it goes in as before.
describe("interpolateMarkup", () => {
  const v = {
    link: "https://shop.example/women's-sale?q=men's&copy_id=2",
    quoted: 'https://a.com/a?y="q"',
    pre: "https://a.com/?a=1&amp;b=2",
    html: "<b>Bold & 'quoted'</b>",
  };

  test("single quotes and a would-be entity stay part of the link", () => {
    assert.equal(
      interpolateMarkup("<a href='{{link}}'>x</a>", v),
      "<a href='https://shop.example/women&#39;s-sale?q=men&#39;s&amp;copy_id=2'>x</a>",
    );
    assert.equal(
      interpolateMarkup('<a href="{{quoted}}">x</a>', v),
      '<a href="https://a.com/a?y=&quot;q&quot;">x</a>',
    );
  });

  test("a value escaped by hand, text, CSS and unknown tokens are as before", () => {
    for (const t of [
      '<a href="{{pre}}">x</a>',
      "<p>{{html}}</p>",
      "<style>a{background:url({{link}})}</style>",
      '{{missing}} <a href="{{missing}}">',
    ]) {
      assert.equal(interpolateMarkup(t, v), interpolate(t, v), t);
    }
  });

  test("a VML button inside an Outlook block is escaped like any attribute", () => {
    assert.equal(
      interpolateMarkup('<!--[if mso]><v:roundrect href="{{quoted}}"><![endif]-->', v),
      '<!--[if mso]><v:roundrect href="https://a.com/a?y=&quot;q&quot;"><![endif]-->',
    );
  });
});
