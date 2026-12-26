/**
 * `src/server/routes/**` coverage FLOOR gate — job 1 of 2 from the 2026-08-16 route-coverage-gates
 * task (see ADS-memory/reports/2026-08-16-server-routes-coverage-complexity-audit.md for the audit
 * that triggered this, and .../2026-08-16-route-coverage-gates.md for exactly how these thresholds
 * were chosen). Job 2 is `check-route-coverage-diff.ts` — read that file's header for why the floor
 * alone is not enough.
 *
 * Verifies both tiers' LCOV and TAP, then asks Node to render one LCOV report from both tiers' raw
 * V8 profiles. Node combines the ranges before producing LCOV IDs. This script fails if aggregate
 * line/branch/function coverage across every measurable route file drops below the floor.
 * See `route-coverage-lib.ts`'s header for the Node test-file-name collision workaround.
 *
 * The original thresholds used the 2026-08-16 measured baseline — line 92.15%, branch 73.86%,
 * funcs 97.52% (corrected for the Node bug above; see the report for the raw LCOV sums). The
 * current thresholds are declared below. The aggregate floor can absorb one badly-tested new file (e.g.
 * `admin/newsletter/update-campaign.ts` sits at 42.9% branch today while this aggregate reads
 * 73.86%) — `check-route-coverage-diff.ts` is the gate that catches that shape of regression.
 *
 * Usage: npm run check:route-coverage-floor after running both `npm run test:cov:server:unit` and
 * `npm run test:cov:server:integration` to completion. The suite runs produce the inputs under
 * `development/coverage/` even when they report test failures. The gate itself only replays coverage.
 * Exit codes: 0 = at/above floor on all three axes. 1 = below floor or coverage inputs are invalid.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { evaluateFloor } from "@jini-ai/devops/checks/coverage";
import { readCompletedTap } from "./check-test-baseline.js";
import { LCOV_INTEGRATION_PATH, LCOV_UNIT_PATH, loadCompletedRouteCoverage, REPO_ROOT } from "./route-coverage-lib.js";
import { renderRouteCoverageUnion } from "./route-coverage-v8.mjs";

const FLOOR = { line: 99, branch: 68, funcs: 93 };
const COVERAGE_DIR = path.dirname(LCOV_UNIT_PATH);
const TIERS = [
  { name: "unit", lcovPath: LCOV_UNIT_PATH },
  { name: "integration", lcovPath: LCOV_INTEGRATION_PATH },
];

function loadCoverageUnion() {
  const tierFiles = TIERS.flatMap(({ name, lcovPath }) => {
    readCompletedTap({ tapPath: path.join(COVERAGE_DIR, `test-results.${name}.tap`) });
    return loadCompletedRouteCoverage({ lcovPath }).map(({ file }) => file);
  });
  const temp = mkdtempSync(path.join(tmpdir(), "route-coverage-"));
  try {
    const report = path.join(temp, "lcov.info");
    const inputs = TIERS.map(({ name }) => path.join(COVERAGE_DIR, `v8.${name}`));
    renderRouteCoverageUnion({ inputs, report, repoRoot: REPO_ROOT });
    // Zero measurable files could otherwise look like 100% under the 0-found convention.
    const files = loadCompletedRouteCoverage({ lcovPath: report });
    const measured = new Set(files.map(({ file }) => file));
    const missing = [...new Set(tierFiles)].filter((file) => !measured.has(file));
    if (missing.length > 0) throw new Error(`V8 coverage union is missing routes measured by a tier:\n${missing.join("\n")}`);
    return files;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function main(): void {
  const files = loadCoverageUnion();
  const { line, branch, funcs, failures } = evaluateFloor({ files, floors: FLOOR });

  console.log(`check:route-coverage-floor — ${files.length} measurable src/server/routes/** files`);
  console.log(`  line:   ${line.toFixed(2)}% (floor ${FLOOR.line}%)`);
  console.log(`  branch: ${branch.toFixed(2)}% (floor ${FLOOR.branch}%)`);
  console.log(`  funcs:  ${funcs.toFixed(2)}% (floor ${FLOOR.funcs}%)`);

  if (failures.length > 0) {
    console.error(`check:route-coverage-floor — FAIL:`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log(`check:route-coverage-floor — OK`);
}

try {
  main();
} catch (error) {
  console.error(`check:route-coverage-floor — FAIL: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
