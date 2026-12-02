import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

test("architecture baseline edges name existing source files", () => {
  const baseline: { crossFeatureEdges: string[] } = JSON.parse(readFileSync(
    path.join(REPO_ROOT, "development/scripts/check-architecture.baseline.json"), "utf8",
  ));

  // An obsolete allowance could silently authorize a new edge if a deleted path is reused.
  for (const edge of baseline.crossFeatureEdges) {
    const endpoints = edge.split(" -> ");
    assert.equal(endpoints.length, 2, `Invalid baseline edge: ${edge}`);
    for (const endpoint of endpoints) {
      assert.ok(statSync(path.join(REPO_ROOT, endpoint), { throwIfNoEntry: false })?.isFile(),
        `Remove the obsolete architecture baseline edge: ${edge}`);
    }
  }
});
