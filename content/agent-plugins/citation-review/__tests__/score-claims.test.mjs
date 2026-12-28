import assert from "node:assert/strict";
import test from "node:test";
import scoreClaims from "../tools/score-claims.mjs";

test("scores only the reviewed claims and retains all evidence classifications", () => {
  const result = scoreClaims.invoke({
    input: { reviewScope: "excerpt", claims: ["supported", "supported", "partial", "unverified", "missing"] },
  });
  assert.deepEqual(result, {
    reviewScope: "excerpt",
    score: 50,
    counts: { supported: 2, partial: 1, unverified: 1, missing: 1 },
    totalClaims: 5,
  }, "only supported and partially supported claims earn points");
});

test("rounds scores and distinguishes no claims from zero evidence", () => {
  const score = (claims) => scoreClaims.invoke({ input: { reviewScope: "page", claims } }).score;
  assert.equal(score(["supported", "missing", "missing"]), 33, "33.33 rounds to 33");
  assert.equal(score(["missing"]), 0, "an unsupported claim scores zero");
  assert.equal(score([]), null, "no claims means the score cannot be calculated");
});
