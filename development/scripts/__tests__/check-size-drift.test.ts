import assert from "node:assert/strict";
import test from "node:test";
import { partitionExceptions } from "../check-size-drift.js";
import type { Violation } from "../check-src-complexity-drift.js";

const longFunction = {
  rule: "max-lines-per-function",
  file: "apps/admin/src/example.hooks.ts",
  line: 1,
  value: 81,
} as const;

test("size gate warns for React functions and retains errors for helpers and file size", () => {
  const hook = { ...longFunction, function: "useScreen#1" };
  const component = { ...longFunction, file: "apps/admin/src/example.tsx", function: "Screen#1" };
  const helper = { ...longFunction, function: "useScreen#1.prepareInput#1" };
  const callback = { ...component, function: "Screen#1.<anonymous>#1" };
  const constructor = { ...longFunction, function: "Database#1" };
  const ordinaryUse = { ...longFunction, file: "apps/website/src/worker.ts", function: "useBuffer#1" };
  const file: Violation = { ...component, rule: "max-lines", function: "<file>", value: 501 };

  const result = partitionExceptions({ violations: [hook, component, helper, callback, constructor, ordinaryUse, file] });

  assert.deepEqual(result.warnings, [hook, component]);
  assert.deepEqual(result.debt, [helper, callback, constructor, ordinaryUse, file]);
  assert.deepEqual(result.accepted, []);
});

test("nested callbacks keep their size limit even with hook-like names", () => {
  const nested = { ...longFunction, function: "useScreen#1.useBuffer#1" };
  const result = partitionExceptions({ violations: [nested] });
  assert.deepEqual(result.debt, [nested]);
  assert.deepEqual(result.warnings, []);
});
