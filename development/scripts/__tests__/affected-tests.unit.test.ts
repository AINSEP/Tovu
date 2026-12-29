import assert from "node:assert/strict";
import { globSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { buildPlan, partitionBranchTests, planChanges, rootGlobs } from "../affected-tests.js";

const feature = "apps/website/src/features/foo";
const source = feature + "/model.ts";
const local = feature + "/__tests__/nearby.test.ts";
const remote = "apps/website/src/server/__tests__/route.test.ts";
const admin = "apps/admin/src/features/foo/__tests__/View.test.tsx";
const other = "apps/website/src/features/bar/__tests__/unrelated.test.ts";
const files: Record<string, string> = {
  [source]: "export const value = 1;",
  [local]: "",
  [other]: "",
  [feature + "/index.ts"]: 'export * from "./model.js";',
  [remote]: 'import "#src/features/foo/index";',
  [admin]: 'import "@/features/foo/View";',
  "apps/admin/src/features/foo/View.tsx": 'import "@tovu/foo";',
  "apps/admin/tsconfig.json": JSON.stringify({
    compilerOptions: { paths: { "@tovu/foo": ["../website/src/features/foo/index.ts"] } },
  }),
};

function plan(changed: string[], tree = files) {
  return buildPlan(changed, Object.keys(tree), (file) => tree[file]!);
}

test("feature changes include nearby and transitive consumers across root and admin aliases", () => {
  const result = plan([source]);
  assert.equal(result.full, false);
  assert.deepEqual(result.root, [local, remote]);
  assert.deepEqual(result.admin, [admin]);
  assert.deepEqual(result.rootShards, ["1/1"]);
  assert.equal(result.desktop, false);
  assert.equal(result.journeys, true);
});

test("a changed admin test runs alone and a site-chat test runs once through root", () => {
  assert.deepEqual(plan([admin]).admin, [admin]);
  assert.deepEqual(plan([admin]).rootShards, []);
  const chat = "apps/site-chat/src/__tests__/chat with spaces.test.ts";
  const result = plan([chat], { [chat]: "" });
  assert.deepEqual(result.root, [chat]);
  assert.deepEqual(result.adminShards, []);
  assert.equal(result.journeys, false);
});

test("unresolved sources, deleted files and shared inputs force every suite even in a mixed diff", () => {
  for (const file of [
    "package-lock.json", "apps/admin/package-lock.json", "apps/site-chat/package.json",
    "packages/sdk/src/index.ts", "packages/contracts/src/index.ts", "tsconfig.json",
    "development/test-support/composed-bundle-env.ts", "apps/admin/src/__tests__/setup.ts",
    "apps/admin/vitest.config.ts", "development/playwright.journeys.config.ts",
    "apps/website/src/platform/db/sqlite.ts", "unknown/path.ts", feature + "/missing.ts",
  ]) {
    const result = plan([admin, file], { ...files, [file]: "" });
    assert.equal(result.full, true, file);
    assert.deepEqual(result.rootShards, Array.from({ length: 32 }, (_, i) => `${i + 1}/32`));
    assert.deepEqual(result.adminShards, Array.from({ length: 8 }, (_, i) => `${i + 1}/8`));
    assert.equal(result.desktop && result.journeys, true);
  }
  assert.equal(plan([feature + "/deleted.test.ts"]).full, true);
  assert.equal(planChanges("").full, true);
});

test("the coverage reporting cap never drops importing tests from CI", () => {
  const tree = { ...files };
  for (let i = 0; i < 251; i++) tree[feature + "/more/" + i + ".test.ts"] = 'import "../model.js";';
  const result = plan([source], tree);
  assert.equal(result.root.length, 253);
  assert.deepEqual(result.rootShards, Array.from({ length: 6 }, (_, i) => `${i + 1}/6`));
});

test("documentation alone needs no suites and desktop retains both loader passes", () => {
  const doc = plan(["development/plans/feature.md"]);
  assert.deepEqual(doc.rootShards, []);
  assert.deepEqual(doc.adminShards, []);
  assert.equal(doc.desktop || doc.journeys || doc.full, false);
  const desktop = "apps/desktop/src/renderer/page.test.tsx";
  const result = plan([desktop], { [desktop]: "" });
  assert.equal(result.desktop, true);
  assert.equal(result.full, false);
  assert.deepEqual(result.rootShards, []);
});

test("larger affected admin plans shard without dropping test files", () => {
  const tree = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`apps/admin/src/test-${i}.test.ts`, ""]));
  const result = plan(Object.keys(tree), tree);
  assert.equal(result.admin.length, 130);
  assert.deepEqual(result.adminShards, ["1/3", "2/3", "3/3"]);
});

test("branch CI sends server tests to coverage and keeps the remaining root selection", () => {
  const mixed = partitionBranchTests(plan([source]));
  assert.equal(mixed.routeCoverage, true);
  assert.deepEqual(mixed.root, [local]);
  assert.deepEqual(mixed.rootShards, ["1/1"]);
  assert.deepEqual(mixed.admin, [admin]);

  const routeOnly = partitionBranchTests(plan([remote]));
  assert.equal(routeOnly.routeCoverage, true);
  assert.deepEqual(routeOnly.rootShards, []);

  assert.equal(partitionBranchTests(plan([admin])).routeCoverage, false);
  const gateTest = "development/scripts/check-route-coverage.test.ts";
  const gateChange = partitionBranchTests(plan([gateTest], { [gateTest]: "" }));
  assert.equal(gateChange.routeCoverage, true);
  assert.deepEqual(gateChange.root, [gateTest]);
  const full = partitionBranchTests(planChanges(""));
  assert.equal(full.routeCoverage, true);
  assert.equal(full.rootShards.length, 32);
  assert.equal(full.compiledCli, true);
  assert.equal(mixed.compiledCli, false);
  const cliTest = "apps/website/src/cli/__tests__/integration/serve.test.ts";
  assert.equal(partitionBranchTests(plan([cliTest], { [cliTest]: "" })).compiledCli, true);
});

test("the root suite runs the browserless journey helper tests and the eval tests", () => {
  const written = globSync(["development/e2e/__tests__/*.test.{ts,mjs}", "development/evals/**/*.test.ts"]);
  assert.ok(written.length > 10, `the globs should find the journey helper and eval tests, found ${written.length}`);
  assert.deepEqual(written.filter((file) => !rootGlobs.some((glob) => path.posix.matchesGlob(file, glob))), []);
});

test("a source change selects the journey helper test that imports it", () => {
  const helper = "development/e2e/__tests__/model.unit.test.ts";
  const result = plan([source], { ...files, [helper]: `import "../../../${feature}/model.js";` });
  assert.ok(result.root.includes(helper), `${helper} should be selected, got: ${result.root.join(", ")}`);
});
