import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { pct } from "@jini-ai/devops/checks/coverage";
import {
  hasRuntimeCoverageSource,
  isIntegrationTestFile,
  isMeasurableRouteFile,
  loadCompletedRouteCoverage,
  loadLcov,
  loadRouteCoverage,
  mergeRouteTiers,
  requireCompletedRouteTaps,
} from "../route-coverage-lib.js";

/**
 * @file Direct coverage for `isIntegrationTestFile` and `isMeasurableRouteFile` — the canonical
 * unit/integration test-tier classifier and route-file predicate behind
 * `check-route-coverage-floor.ts` / `check-route-coverage-diff.ts` (see `route-coverage-lib.ts`'s
 * own doc comments for the conventions each encodes).
 */

test("isIntegrationTestFile: true for a file ending .integration.test.ts, regardless of directory", () => {
  assert.equal(
    isIntegrationTestFile("src/server/foo/__tests__/boot-lifecycle-real-deps.integration.test.ts"),
    true
  );
  assert.equal(
    isIntegrationTestFile("src/server/routes/admin/plugins/__tests__/integration/plugins-http.integration.test.ts"),
    true
  );
});

test("isIntegrationTestFile: true for a file under a __tests__/integration/ directory even without the filename suffix", () => {
  assert.equal(isIntegrationTestFile("src/server/__tests__/integration/some-suite.test.ts"), true);
});

test("isIntegrationTestFile: false for a plain unit test file", () => {
  assert.equal(isIntegrationTestFile("src/server/routes/site/__tests__/products.route.test.ts"), false);
});

test("isIntegrationTestFile: false for a file merely containing 'integration' in its name without the exact suffix", () => {
  assert.equal(isIntegrationTestFile("src/server/routes/admin/integrations/__tests__/create.test.ts"), false);
});

test("isIntegrationTestFile: normalizes backslash path separators before matching", () => {
  assert.equal(
    isIntegrationTestFile("src\\server\\__tests__\\integration\\some-suite.test.ts"),
    true
  );
});

/**
 * 2026-09-03: `apps/website/src/server/inbound/public-http/routes/**` (24 real route files — site
 * rendering, forms, members, oauth) was never added to `isMeasurableRouteFile`'s recognized prefix
 * list, so both route-coverage gates silently measured zero of them. This case must FAIL against the
 * pre-fix predicate (two `startsWith` prefixes only) and pass once `MEASURABLE_ROUTE_PREFIXES` gains
 * the third entry.
 */
test("isMeasurableRouteFile: true for a real public-http route file (regression for the 2026-09-03 unmeasured-prefix gap)", () => {
  assert.equal(isMeasurableRouteFile({ relPath: "apps/website/src/server/inbound/public-http/routes/site/pages.ts" }), true);
});

test("coverage includes executable dependency adapters despite their deps.ts basename", () => {
  for (const file of [
    "apps/website/src/server/inbound/admin-http/routes/users/deps.ts",
    "apps/website/src/server/inbound/admin-http/routes/newsletter/deps.ts",
    "apps/website/src/server/inbound/public-http/routes/members/deps.ts",
  ]) {
    assert.equal(isMeasurableRouteFile({ relPath: file }), true, file);
  }
});

test("loadRouteCoverage retains counters for an executable deps.ts adapter", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "route-deps-coverage-"));
  const fixture = path.join(dir, "lcov.info");
  const file = "apps/website/src/server/inbound/public-http/routes/members/deps.ts";
  try {
    writeFileSync(fixture, [`SF:${file}`, "LF:12", "LH:9", "BRF:8", "BRH:3", "FNF:4", "FNH:2", "end_of_record"].join("\n"));
    assert.deepEqual(loadRouteCoverage({ lcovPath: fixture }), [{ file, lf: 12, lh: 9, brf: 8, brh: 3, fnf: 4, fnh: 2 }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isMeasurableRouteFile: existing behavior preserved — an admin-http route still matches", () => {
  assert.equal(
    isMeasurableRouteFile({ relPath: "apps/website/src/server/inbound/admin-http/routes/newsletter/list-campaigns.ts" }),
    true
  );
});

test("isMeasurableRouteFile: existing behavior preserved — a co-located __tests__/ path never matches", () => {
  assert.equal(
    isMeasurableRouteFile({ relPath: "apps/website/src/server/inbound/public-http/routes/site/__tests__/helpers.ts" }),
    false
  );
});

test("isMeasurableRouteFile: existing behavior preserved — a type-only types.ts basename never matches", () => {
  assert.equal(isMeasurableRouteFile({ relPath: "apps/website/src/server/routes/types.ts" }), false);
});

test("isMeasurableRouteFile: excludes test suffixes outside __tests__", () => {
  for (const suffix of ["test", "spec"]) {
    assert.equal(isMeasurableRouteFile({ relPath: `apps/website/src/server/routes/pages.${suffix}.ts` }), false);
  }
});

test("isMeasurableRouteFile: legacy prefix, type-only basenames and sibling prefixes", () => {
  assert.equal(isMeasurableRouteFile({ relPath: "apps/website/src/server/routes/pages.ts" }), true);
  for (const base of ["deps.ts", "execution-deps.ts"]) {
    assert.equal(isMeasurableRouteFile({ relPath: `apps/website/src/server/routes/${base}` }, { readSource: () => "export type Deps = { siteId: string };" }), false);
  }
  assert.equal(isMeasurableRouteFile({ relPath: "apps/website/src/server/routes-legacy/pages.ts" }), false);
});

test("the real credentials-deps.ts is excluded while it only declares types", () => {
  const relPath = "apps/website/src/server/routes/route-deps/credentials-deps.ts";
  assert.equal(isMeasurableRouteFile({ relPath }), false);
});

test("convention filenames keep runtime imports, factories and side effects in coverage", () => {
  for (const basename of ["deps.ts", "execution-deps.ts", "types.ts", "credentials-deps.ts"]) {
    const file = `apps/website/src/server/routes/${basename}`;
    for (const text of ["import 'runtime';", "export const deps = () => ({ siteId: 'site' });", "console.log('boot');"]) {
      assert.equal(isMeasurableRouteFile({ relPath: file }, { readSource: () => text }), true, `${basename}: ${text}`);
    }
    assert.equal(isMeasurableRouteFile({ relPath: file }, {
      readSource: () => "import type { Site } from 'site'; export interface Deps { site: Site }",
    }), false, basename);
  }
});

test("coverage source reads fail closed and ordinary files need no convention check", () => {
  const failure = new Error("source unavailable");
  const readSource = () => { throw failure; };
  assert.throws(() => hasRuntimeCoverageSource({ file: "deps.ts" }, { readSource }), error => error === failure);
  assert.equal(hasRuntimeCoverageSource({ file: "pages.ts" }, { readSource }), true);
});

test("loadLcov normalizes records and counters; loadRouteCoverage filters source rows", () => {
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), "route-coverage-"));
  const fixture = path.join(dir, "lcov.info");
  try {
    writeFileSync(fixture, [
      "TN:fixture",
      `SF:  ${path.join(repoRoot, "apps/website/src/server/routes/pages.ts")}  `,
      "LF:12", "LH:9", "BRF:8", "BRH:3", "FNF:4", "FNH:2", "end_of_record",
      "SF:apps/admin/src/example.ts", "LF:7", "LH:5", "FNF:2", "FNH:1", "end_of_record",
      "SF:apps/website/src/server/routes/__tests__/helpers.ts", "LF:1", "LH:1", "end_of_record",
    ].join("\n"));
    const route = { file: "apps/website/src/server/routes/pages.ts", lf: 12, lh: 9, brf: 8, brh: 3, fnf: 4, fnh: 2 };
    assert.deepEqual(loadLcov(fixture), [
      route,
      { file: "apps/admin/src/example.ts", lf: 7, lh: 5, brf: 0, brh: 0, fnf: 2, fnh: 1 },
      { file: "apps/website/src/server/routes/__tests__/helpers.ts", lf: 1, lh: 1, brf: 0, brh: 0, fnf: 0, fnh: 0 },
    ]);
    assert.deepEqual(loadRouteCoverage({ lcovPath: fixture }), [route]);
    assert.equal(pct({ hit: 3, found: 8 }), 37.5);
    assert.equal(pct({ hit: 0, found: 0 }), 100);
    const missing = path.join(dir, "missing.info");
    assert.throws(() => loadLcov(missing), {
      message: `${missing} does not exist. Run \`npm run test:cov\` first — these gates only parse its output, they do not run tests themselves.`,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isIntegrationTestFile: a repo-relative path that starts at __tests__/integration/ is integration (shared classifier)", () => {
  assert.equal(isIntegrationTestFile("__tests__/integration/boot.test.ts"), true);
});

const MERGE_ROUTE = "apps/website/src/server/inbound/public-http/routes/merge-subject.ts";

function record(body: string[], file = MERGE_ROUTE): string {
  return ["TN:", `SF:${file}`, ...body, "end_of_record", ""].join("\n");
}

test("mergeRouteTiers: unions lines and takes branch and function figures from the better run", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "route-coverage-merge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const load = (name: string, contents: string) => {
    const lcovPath = path.join(dir, `${name}.info`);
    writeFileSync(lcovPath, contents);
    return loadCompletedRouteCoverage({ lcovPath });
  };
  // Each run executes a line the other missed, and lists a different number of branches/functions.
  const unit = load("unit", record(["FNF:4", "FNH:1", "BRF:2", "BRH:2", "DA:1,3", "DA:2,0", "DA:3,0", "LF:3", "LH:1"]));
  const integration = load(
    "integration",
    record(["FNF:2", "FNH:2", "BRF:6", "BRH:3", "DA:1,0", "DA:2,5", "DA:3,0", "LF:3", "LH:1"]) +
      record(["FNF:1", "FNH:1", "BRF:1", "BRH:1", "DA:1,1", "LF:1", "LH:1"], MERGE_ROUTE.replace("subject", "only"))
  );

  const [both, only] = mergeRouteTiers({ tiers: [unit, integration] }).map(({ entries: _entries, ...row }) => row);
  assert.deepEqual(both, { file: MERGE_ROUTE, lf: 3, lh: 2, brf: 2, brh: 2, fnf: 2, fnh: 2 });
  assert.equal(only!.lh, 1);
});

test("loadCompletedRouteCoverage: rejects a missing, empty or unfinished report", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "route-coverage-lcov-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lcovPath = path.join(dir, "lcov.integration.info");
  const read = () => loadCompletedRouteCoverage({ lcovPath });
  assert.throws(read, /ENOENT/);
  for (const contents of ["", "TN:\n", `TN:\nSF:${MERGE_ROUTE}\nDA:1,1\nLF:1\nLH:1\n`]) {
    writeFileSync(lcovPath, contents);
    assert.throws(read, /empty or unfinished/);
  }
  writeFileSync(lcovPath, record([]));
  assert.throws(read, /no measurable route coverage/);
  writeFileSync(lcovPath, record(["DA:1,1", "LF:1", "LH:1"]));
  assert.equal(read().length, 1);
});

test("the route floor requires a completed TAP report from every expected shard", t => {
  const directory = mkdtempSync(path.join(tmpdir(), "route-floor-tap-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tier = { directory, tier: "unit" };
  const options = { shardCount: "2" };
  const complete = "# tests 1\n# duration_ms 2\n";
  for (const i of [1, 2]) {
    const folder = path.join(directory, "shards", `route-coverage-unit-${i}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "test-results.unit.tap"), i === 1 ? complete : "TAP version 13\n");
  }
  assert.throws(() => requireCompletedRouteTaps(tier, options), /empty or unfinished/);
  const second = path.join(directory, "shards", "route-coverage-unit-2", "test-results.unit.tap");
  writeFileSync(second, complete);
  assert.doesNotThrow(() => requireCompletedRouteTaps(tier, options));
  rmSync(second);
  assert.throws(() => requireCompletedRouteTaps(tier, options), /ENOENT/);
});
