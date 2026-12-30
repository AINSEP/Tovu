import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";

import { startTestServer } from "../../../../../__tests__/helpers/http-test-server.js";
import { processBuildCommit } from "#src/server/runtime/composition/build-release";
import { getReadinessSnapshot, recordAssistantDaemonFailure, setReadinessSnapshot } from "#src/server/runtime/lifecycle/readiness-state";
import { registerReadyzRoute } from "../health.js";

test("readiness names the build from an explicit product root, else this process's own identity", async (t) => {
  const productRoot = mkdtempSync(path.join(tmpdir(), "ready-identity-"));
  t.after(() => rmSync(productRoot, { recursive: true, force: true }));
  const commit = "1234abcd".repeat(5);
  writeFileSync(path.join(productRoot, "runtime-manifest.json"), JSON.stringify({ tovuSha: commit }));

  for (const [options, expected] of [[{ productRoot }, commit], [{}, processBuildCommit({}) ?? null]] as const) {
    const app = express();
    registerReadyzRoute({ app }, options);
    const response = await fetch(`${await startTestServer(app, t)}/readyz`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Build-Commit"), expected);
    assert.deepEqual(await response.json(), { ready: true });
  }
});

test("a refused readiness answer carries the same build identity and names only the critical failure", async (t) => {
  const before = getReadinessSnapshot();
  t.after(() => setReadinessSnapshot(before));
  const app = express();
  let readable = false;
  registerReadyzRoute({ app }, { databaseReadable: async () => readable });
  const url = `${await startTestServer(app, t)}/readyz`;
  const commit = processBuildCommit({}) ?? null;

  setReadinessSnapshot({ ok: true, modules: [] });
  const unreadable = await fetch(url);
  assert.equal(unreadable.status, 503);
  assert.equal(unreadable.headers.get("X-Build-Commit"), commit);
  assert.deepEqual(await unreadable.json(), { ready: false, failures: [{ name: "database", reasonCode: "database_unreadable" }] });

  readable = true;
  setReadinessSnapshot({ ok: false, modules: [
    { name: "content", owner: "content", criticality: "critical", lifecycle: { status: "failed", reasonCode: "content_failed", remediationHint: "private" } },
    { name: "extra", owner: "extra", criticality: "optional", lifecycle: { status: "failed", reasonCode: "extra_failed", remediationHint: "private" } },
  ] });
  const failed = await fetch(url);
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { ready: false, failures: [{ name: "content", reasonCode: "content_failed" }] });

  // A crashed assistant daemon is optional: it is flagged without turning a ready site away.
  setReadinessSnapshot({ ok: true, modules: [] });
  recordAssistantDaemonFailure({ reasonCode: "daemon_exited" });
  const degraded = await fetch(url);
  assert.equal(degraded.status, 200);
  assert.deepEqual(await degraded.json(), { ready: true, assistantDaemonKnownFailed: true });
});
