import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openLocalFailureRecords } from "#src/server/runtime/composition/local-failure-records";
import { childProcessCoverageEnv } from "#src/contracts/core/__tests__/helpers/child-process-coverage-env";
import { cliLaunchArgs } from "../helpers/cli-launch-args.js";

const errorId = "ERR-1A2B-3C4D-5E6F-7A8B";

function lookup({ t }: { t: TestContext }) {
  const dir = mkdtempSync(join(tmpdir(), "tovu-failure-lookup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Keep worker coverage outside the data directory so an unknown lookup must still leave it empty.
  const workerCoverage = mkdtempSync(join(tmpdir(), "tovu-failure-coverage-"));
  t.after(() => rmSync(workerCoverage, { recursive: true, force: true }));
  return { dir, run: () => spawnSync(process.execPath, [...cliLaunchArgs(), "failure-record", dir, errorId], {
    encoding: "utf8",
    env: childProcessCoverageEnv(workerCoverage, { onlyWhenParentCollects: true }),
  }) };
}

test("the owner can find a masked local failure by the displayed reference", async t => {
  const { dir, run } = lookup({ t });
  const secret = "opaque-fixture-credential";
  const record = openLocalFailureRecords({ dataDir: dir, enabled: true, env: {} }, { secrets: [secret] });
  assert.ok(record, "the fixture could open its failure record");
  const error = Object.assign(new Error(`Could not read site with ${secret}`), { code: "SITE_READ_FAILED" });
  await record.port.reportError({ error, context: { incidentId: errorId, operation: "site.read" } });
  await record.close();

  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const found = JSON.parse(result.stdout);
  assert.equal(found.outcome, "found");
  assert.equal(found.row.errorId, errorId);
  assert.equal(found.row.operation, "site.read");
  assert.equal(found.row.code, "SITE_READ_FAILED");
  assert.ok(found.row.at > 0, "the lookup includes the recorded time");
  assert.match(found.row.message, /Could not read site/);
  assert.doesNotMatch(result.stdout, /opaque-fixture-credential|"stack"|"attributes"/);
});

test("lookup reports an unknown reference without creating a record", t => {
  const { dir, run } = lookup({ t });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { outcome: "unknown", row: null });
  assert.deepEqual(readdirSync(dir), []);
});
