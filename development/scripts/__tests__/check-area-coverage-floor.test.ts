import assert from "node:assert/strict";
import test from "node:test";
import { evaluateArea, isMeasurableAreaFile } from "../check-area-coverage-floor.js";

test("area floors include dependency adapters with executable branches", () => {
  const prefix = "apps/website/src/server/inbound/public-http/routes/members/";
  const file = `${prefix}deps.ts`;
  assert.equal(isMeasurableAreaFile({ relPath: file, prefix }), true);
  const result = evaluateArea({ area: { prefix, line: 100, branch: 100, funcs: 100 }, all: [
    { file, lf: 4, lh: 1, brf: 2, brh: 1, fnf: 1, fnh: 0 },
  ] });
  assert.equal(result.count, 1);
  assert.equal(result.branch, 50);
  assert.ok(result.failures.length > 0, 'at least one area is below its floor');
});

test("area floors preserve type-only and test exclusions without exempting executable names", () => {
  const prefix = "apps/website/src/";
  const relPath = `${prefix}deps.ts`;
  assert.equal(isMeasurableAreaFile({ relPath, prefix }, { readSource: () => "export type Deps = {};" }), false);
  assert.equal(isMeasurableAreaFile({ relPath, prefix }, { readSource: () => "export const deps = {};" }), true);
  const readSource = () => { throw new Error("excluded paths must not be read"); };
  for (const file of ["elsewhere/deps.ts", `${prefix}__tests__/deps.ts`, `${prefix}__measurements__/deps.ts`, `${prefix}deps.test.ts`]) {
    assert.equal(isMeasurableAreaFile({ relPath: file, prefix }, { readSource }), false, file);
  }
});
