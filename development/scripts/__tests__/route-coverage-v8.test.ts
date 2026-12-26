import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { loadCompletedRouteCoverage } from "../route-coverage-lib.js";
import { compactRouteCoverage, renderRouteCoverageUnion } from "../route-coverage-v8.mjs";

const ROUTE = "apps/website/src/server/routes/test-subject.ts";

function readRouteRecord(report: string): string[] {
  const contents = readFileSync(report, "utf8");
  const record = contents.split("end_of_record").find((section) => section.includes(`SF:${ROUTE}\n`));
  assert.ok(record, `expected ${ROUTE} in ${report}`);
  return record.match(/^(?:LF|LH|BRF|BRH|FNF|FNH):\d+$/gm) ?? [];
}

function recordCoverage(dir: string, files: string[], name: string, raw?: string): string[] {
  const report = path.join(dir, `${name}.info`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  if (raw) env.NODE_V8_COVERAGE = raw;
  execFileSync(process.execPath, [
    "--import", import.meta.resolve("tsx"), "--test", "--experimental-test-coverage",
    "--test-coverage-exclude=**/__no_route_coverage_gate_exclusions__/**",
    "--test-reporter=lcov", `--test-reporter-destination=${report}`, ...files,
  ], { cwd: dir, env, timeout: 10_000 });
  return readRouteRecord(report);
}

test("the union of compacted V8 profiles matches a single native run of both tiers", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "route-coverage-union-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.dirname(path.join(dir, ROUTE)), { recursive: true });
  writeFileSync(path.join(dir, ROUTE), `
export const first = { run(flag: boolean) {
  if (flag) return 1;
  return 2;
} };
export const second = { run(flag: boolean) {
  if (flag) return 3;
  return 4;
} };
export function shared(flag: boolean) {
  if (flag) return 5;
  return 6;
}
`);
  writeFileSync(path.join(dir, "unit.mjs"), `import { first, shared } from './${ROUTE}'; first.run(true); first.run(false); shared(true);`);
  writeFileSync(path.join(dir, "integration.mjs"), `import { second, shared } from './${ROUTE}'; second.run(true); second.run(false); shared(false);`);

  const unit = recordCoverage(dir, ["unit.mjs"], "unit", path.join(dir, "raw-unit"));
  const integration = recordCoverage(dir, ["integration.mjs"], "integration", path.join(dir, "raw-integration"));
  const together = recordCoverage(dir, ["unit.mjs", "integration.mjs"], "together");
  assert.equal(together.length, 6);
  assert.notDeepEqual(unit, together);
  assert.notDeepEqual(integration, together);

  const inputs = [path.join(dir, "unit"), path.join(dir, "integration")];
  await compactRouteCoverage({ input: path.join(dir, "raw-unit"), output: inputs[0], repoRoot: dir });
  await compactRouteCoverage({ input: path.join(dir, "raw-integration"), output: inputs[1], repoRoot: dir });
  const report = path.join(dir, "union.info");
  renderRouteCoverageUnion({ inputs, report, repoRoot: dir });
  assert.deepEqual(readRouteRecord(report), together);
});

test("compaction rejects a missing, empty, or irrelevant profile directory", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "route-coverage-profiles-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const args = { input: path.join(dir, "raw"), output: path.join(dir, "compact"), repoRoot: dir };
  await assert.rejects(compactRouteCoverage(args), /ENOENT/);
  mkdirSync(args.input);
  await assert.rejects(compactRouteCoverage(args), /No route V8 coverage/);
  writeFileSync(path.join(args.input, "coverage-1-1000000000000-0.json"), JSON.stringify({
    result: [{ url: "node:fs", functions: [] }],
  }));
  await assert.rejects(compactRouteCoverage(args), /No route V8 coverage/);
});

test("the floor rejects missing, empty and truncated tier LCOV", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "route-coverage-lcov-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lcovPath = path.join(dir, "lcov.integration.info");
  const read = () => loadCompletedRouteCoverage({ lcovPath });
  assert.throws(read, /ENOENT/);
  for (const contents of ["", "TN:\n", `TN:\nSF:${ROUTE}\nDA:1,1\nLF:1\nLH:1\n`]) {
    writeFileSync(lcovPath, contents);
    assert.throws(read, /empty or unfinished/);
  }
  writeFileSync(lcovPath, `TN:\nSF:${ROUTE}\nend_of_record\n`);
  assert.throws(read, /no measurable route coverage/);
  writeFileSync(lcovPath, `TN:\nSF:${ROUTE}\nDA:1,1\nLF:1\nLH:1\nend_of_record\n`);
  assert.equal(read().length, 1);
});
