import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { dispatchHttpRequest } from "#src/server/__tests__/helpers/in-process-http";
import { getReadinessSnapshot, recordAssistantDaemonFailure, setReadinessSnapshot } from "#src/server/runtime/lifecycle/readiness-state";
import { registerReadyzRoute } from "../health.js";

test("readyz reports critical failures and daemon degradation together, then reflects recovery on the same app", async t => {
  const previous = getReadinessSnapshot();
  t.after(() => setReadinessSnapshot(previous));
  setReadinessSnapshot({ ok: false, modules: [
    { name: "healthy-core", owner: "private-core-owner", criticality: "critical", lifecycle: { status: "ready" } },
    { name: "database", owner: "private-db-owner", criticality: "critical", lifecycle: { status: "failed", reasonCode: "DB_UNAVAILABLE", remediationHint: "private database path" } },
    { name: "mail", owner: "private-mail-owner", criticality: "optional", lifecycle: { status: "failed", reasonCode: "MAIL_SECRET", remediationHint: "private mail path" } },
  ] });
  recordAssistantDaemonFailure({ reasonCode: "private daemon bind failure" });
  const app = express();
  registerReadyzRoute({ app });
  const failed = await dispatchHttpRequest({ app, method: "GET", url: "/readyz" });
  assert.equal(failed.status, 503);
  assert.deepEqual(JSON.parse(failed.body), {
    ready: false, failures: [{ name: "database", reasonCode: "DB_UNAVAILABLE" }], assistantDaemonKnownFailed: true,
  });

  setReadinessSnapshot({ ok: true, modules: [
    { name: "database", owner: "private-db-owner", criticality: "critical", lifecycle: { status: "ready" } },
  ] });
  const recovered = await dispatchHttpRequest({ app, method: "GET", url: "/readyz" });
  assert.equal(recovered.status, 200);
  assert.deepEqual(JSON.parse(recovered.body), { ready: true });
});
