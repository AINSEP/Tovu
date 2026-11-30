import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { COMMIT, TOKEN, commitObservationFixture, type CommitCase } from "./commit-observation.fixture.js";

/** Characterization: returned orchestration failures do not become failed executor results. */
const failures = { "route-failure": "EXPORT_FAILED", "asset-failure": "EXPORT_FAILED", "export-throw": "EXPORT_FAILED",
  "provider-refusal": "DIVERGED_BRANCH", "provider-throw": "PROVIDER_ERROR" } as const;
const cases: readonly Exclude<CommitCase, "registry-throw">[] = ["ready", "route-failure", "asset-failure", "export-throw", "provider-refusal", "provider-throw"];

function assertFailureMessage({ mode, message }: { mode: keyof typeof failures; message: string | undefined }, _optional = {}) {
  const messages = {
    "route-failure": "refused to commit: 1 route(s) failed to export (first: '/private-route-canary' — renderer returned 500)",
    "asset-failure": "refused to commit: 1 asset(s) failed to export (first: '/private-asset-canary.css' — asset returned 404)",
    "export-throw": "export failed before committing could start: export fixture unavailable",
    "provider-throw": "the source control provider failed while committing",
  };
  if (mode === "provider-refusal") assert.match(message ?? "", /^branch changed; /);
  else assert.equal(message, messages[mode]);
}

function assertNoPrivateDimensions({ h }: { h: Awaited<ReturnType<typeof commitObservationFixture>> }, _optional = {}) {
  assert.doesNotMatch(JSON.stringify({ operations: h.observed.operations, outbound: h.observed.outbound }),
    /private-|fixture_fake_token_never_real|commitMessage|authorization/i);
}

for (const mode of cases) {
  test(`source-control ${mode} preserves its outcome, cleanup and existing tool report interaction`, { timeout: 5_000 }, async t => {
    const h = await commitObservationFixture({ t, mode });
    const result = await h.call();
    assert.equal(result.status, "completed", JSON.stringify(result));
    const output = result.output as { committed: boolean; cancelled?: boolean; code?: string; message?: string; commitSha?: string };
    assert.equal(output.committed, mode === "ready");
    if (mode !== "ready") {
      assert.equal(output.cancelled, false);
      assert.equal(output.code, failures[mode]);
      assert.ok(output.message);
      assertFailureMessage({ mode, message: output.message });
    } else assert.equal(output.commitSha, "fixture-sha");
    const reachesProvider = mode === "ready" || mode.startsWith("provider-");
    assert.deepEqual(h.effects, reachesProvider ? ["export", "commit", "transport"] : ["export"]);
    assert.deepEqual(h.scopes, ["tool.call"]);
    assert.equal(h.destinations.length, 1);
    assert.equal(existsSync(h.destinations[0]!), false);
    assert.deepEqual(h.observed.operations, [{ input: { name: "tool.call", attributes: { "tool.id": COMMIT, "agent.run.id": "commit-fixture", "user.id": "owner" } },
      ends: [{ outcome: "completed", failed: false }] }]);
    assert.deepEqual(h.observed.outbound, reachesProvider ? [{ method: "POST", host: "git.example.test", parent: "tool.call",
      ends: [{ statusCode: mode === "provider-refusal" ? 409 : 200 }] }] : []);
    assert.deepEqual(h.logs, []);
    assert.deepEqual(h.observed.reports, []);
    assert.equal(h.warnings.length, Number(mode === "provider-throw"));
    assert.ok(!JSON.stringify({ output, warnings: h.warnings }).includes(TOKEN));
    assertNoPrivateDimensions({ h });
  });
}

test("source-control dry run exports once without repository transport or an incident", { timeout: 5_000 }, async t => {
  const h = await commitObservationFixture({ t });
  const result = await h.call({}, { dryRun: true });
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal((result.output as { committed: boolean }).committed, false);
  assert.deepEqual(h.effects, ["export"]);
  assert.equal(h.destinations.length, 1);
  assert.equal(existsSync(h.destinations[0]!), false);
  assert.deepEqual(h.observed.outbound, []);
  assert.deepEqual(h.observed.reports, []);
  assert.deepEqual(h.logs, []);
  assert.equal(h.observed.operations.length, 1);
  assertNoPrivateDimensions({ h });
});

test("a source-control registry exception reaches the existing tool reporter once with its error ID", { timeout: 5_000 }, async t => {
  const h = await commitObservationFixture({ t, mode: "registry-throw" });
  const result = await h.call();
  assert.equal(result.status, "failed", JSON.stringify(result));
  assert.deepEqual(h.effects, []);
  assert.deepEqual(h.observed.outbound, []);
  assert.equal(h.logs.length, 1);
  assert.equal(h.observed.reports.length, 1);
  const report = h.observed.reports[0]!;
  assert.equal(report.context.operation, "tool.call");
  const errorId = report.context.attributes?.incidentId;
  assert.equal(typeof errorId, "string");
  assert.ok(result.error?.includes(String(errorId)));
  assert.ok(JSON.stringify(h.logs).includes(String(errorId)));
  // Tool diagnostics retain ordinary prose; secret values must leave neither boundary.
  assert.equal(result.error, `Error ${errorId}: private-registry-canary tovu_ak_0123456789ab.[REDACTED:tovu_api_key]`);
  assert.ok(!JSON.stringify({ error: result.error, logs: h.logs, message: report.error.message, stack: report.error.stack }).includes(TOKEN));
  assert.deepEqual(h.observed.operations[0]!.ends, [{ outcome: "failed", failed: true, attributes: { "tool.error_kind": "internal" } }]);
  assertNoPrivateDimensions({ h });
});

for (const mode of ["ready", "registry-throw"] as const) {
  test(`disabled source-control telemetry retains ${mode} and its incident ownership`, { timeout: 5_000 }, async t => {
    const h = await commitObservationFixture({ t, mode }, { disabled: true });
    const result = await h.call();
    assert.equal(result.status, mode === "ready" ? "completed" : "failed");
    assert.deepEqual(h.effects, mode === "ready" ? ["export", "commit", "transport"] : []);
    if (mode === "ready") assert.equal((result.output as { committed: boolean }).committed, true);
    else assert.ok(result.error?.includes("ERR-"));
    assert.equal(h.logs.length, Number(mode === "registry-throw"));
    assert.deepEqual(h.observed.operations, []);
    assert.deepEqual(h.observed.outbound, []);
    assert.deepEqual(h.observed.reports, []);
  });
}

for (const broken of ["start", "end"] as const) {
  for (const mode of ["ready", "registry-throw"] as const) {
    test(`source-control operation ${broken} failure preserves ${mode} without replaying work`, { timeout: 5_000 }, async t => {
      const h = await commitObservationFixture({ t, mode }, { broken });
      const result = await h.call();
      assert.equal(result.status, mode === "ready" ? "completed" : "failed", JSON.stringify(result));
      assert.deepEqual(h.effects, mode === "ready" ? ["export", "commit", "transport"] : []);
      assert.equal(h.observed.operations.length, 1);
      assert.equal(h.observed.operations[0]!.ends.length, Number(broken === "end"));
      assert.equal(h.logs.length, Number(mode === "registry-throw"));
      assert.equal(h.observed.reports.length, Number(mode === "registry-throw"));
      if (mode === "ready") assert.equal((result.output as { committed: boolean }).committed, true);
      else {
        const errorId = h.observed.reports[0]!.context.attributes?.incidentId;
        assert.equal(typeof errorId, "string");
        assert.ok(result.error?.includes(String(errorId)));
      }
      assertNoPrivateDimensions({ h });
    });
  }
}

test("two source-control compositions retain their own operations, transports and reports", { timeout: 5_000 }, async t => {
  const a = await commitObservationFixture({ t }), b = await commitObservationFixture({ t, mode: "registry-throw" });
  assert.equal((await a.call()).status, "completed");
  assert.equal(b.observed.operations.length, 0);
  assert.equal(b.observed.outbound.length, 0);
  assert.equal((await b.call()).status, "failed");
  assert.equal(a.observed.operations.length, 1);
  assert.equal(b.observed.operations.length, 1);
  assert.equal(a.observed.outbound.length, 1);
  assert.equal(a.observed.reports.length, 0);
  assert.equal(b.observed.reports.length, 1);
});
