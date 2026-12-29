import assert from "node:assert/strict";
import { it } from "node:test";
import { parseDocument, buildMarketingFooterFragment, renderDocumentMessage } from "./index";

// A preview's marks sit inside the link's address ({{unsubscribe_url}}), so the
// footer rule must read the body without them. A send has none.
for (const unitpostFooter of ["own", "auto"] as const) {
  for (const annotate of [false, true]) {
    it(`an HTML block's own unsubscribe link keeps our footer out (${unitpostFooter}, highlights ${annotate})`, () => {
      const doc = parseDocument({
        version: 1,
        language: "v2",
        category: "marketing",
        unitpostFooter,
        blocks: [
          {
            id: "a",
            type: "html",
            html: '<p>Hi {{ first_name }}</p><p><a href="{{unsubscribe_url}}">Leave this list</a></p>',
          },
        ],
        sampleData: { first_name: "Alex" },
      });
      let added: boolean | undefined;
      const out = renderDocumentMessage({
        doc,
        data: { company_name: "Acme", company_address: "1 Main St", first_name: "Alex" },
        html: {
          marketingFooter: buildMarketingFooterFragment({}, "tokens"),
          onUnitpostFooter: (x: boolean) => {
            added = x;
          },
        },
        text: false,
        logic: { onMissing: "keep" },
        annotate,
      });
      assert.equal(added, false);
      assert.equal((out.html ?? "").match(/href="[^"]*unsubscribe_url/g)?.length, 1);
    });
  }
}
