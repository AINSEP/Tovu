import assert from "node:assert/strict";
import test from "node:test";
import analyze from "../tools/analyze-crawl.mjs";

test("welcomes verified citation traffic and flags unusually broad crawls by behavior", () => {
  const result = analyze.invoke({
    input: {
      crawlers: [
        { label: "citation", identity: "verified-citation", requests: 15, distinctPages: 10 },
        { label: "broad", identity: "verified-citation", requests: 125, distinctPages: 100 },
        { label: "repeat", identity: "other", requests: 1000, distinctPages: 100 },
      ],
    },
  });
  assert.deepEqual(result.evaluations.map(row => row.recommendation), [
    "welcome-verified-citation", "review-for-throttling", "observe",
  ], "review broad activity even when identity is verified, without flagging repeated reads");
});

test("honors thresholds selected for the site and refuses inconsistent counts", () => {
  const crawler = { label: "custom", identity: "other", requests: 40, distinctPages: 20 };
  const result = analyze.invoke({ input: { crawlers: [crawler], minimumDistinctPages: 20, minimumDistinctShare: 0.5 } });
  assert.equal(result.evaluations[0].possibleMassExport, true, "the specified thresholds apply");
  assert.throws(() => analyze.invoke({ input: { crawlers: [{ ...crawler, requests: 19 }] } }), /cannot exceed/, "every distinct page requires a request");
});
