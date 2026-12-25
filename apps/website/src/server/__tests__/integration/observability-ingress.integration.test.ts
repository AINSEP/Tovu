import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createTracker } from "@jini-ai/observability/node";
import { createNoopObservabilityPort, type ErrorReport } from "@jini-ai/core/contracts/observability";
import { createApp, createRouteDeps } from "../../runtime/composition/app.js";
import { registerAdminBrowserTelemetryRoute } from "../../runtime/composition/modules/system-telemetry.js";
import { createTovuErrorReporter } from "../../runtime/composition/error-reporter.js";
import { registerAuthRoutes, requireAdminSession } from "../../inbound/admin-http/dev-auth.js";
import { parsePublicJsonBody } from "../../inbound/shared/json-body-parsers.js";
import { bootAuthenticated, loginAsBarePrincipal, startTestServer } from "../helpers/http-test-server.js";

const SELF_TEST_RESULT = { errorId: "ERR-1111-2222-3333-4444", saved: "pass", readBack: "pass", secretMasked: "pass", emailMasked: "pass" } as const;

test("the diagnostic POST denies the read-only operator without calling the diagnostic sender", async t => {
  const deps = createRouteDeps();
  const calls: string[] = [];
  deps.runSelfTest = async () => { calls.push("diagnostic"); return SELF_TEST_RESULT; };
  deps.authorize = async ({ permission }) => {
    calls.push(permission);
    return { allowed: permission === "system.read", reason: "read-only" };
  };
  const base = await startTestServer(createApp(deps), t);
  const cookie = await loginAsBarePrincipal(deps, base);
  const root = `${base}/api/admin/v1/workspaces/${deps.workspaceId}/system`;
  const status = await fetch(root + "/observability-status", { headers: { cookie } });
  assert.equal(status.status, 200);
  await status.text();
  calls.length = 0;
  const denied = await fetch(root + "/observability/self-test", { method: "POST", headers: { cookie, origin: base } });
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "not authorized to run the observability self-test", code: "FORBIDDEN" });
  assert.deepEqual(calls, ["system.write"]);
});

test("the authenticated telemetry ingress correlates a limiter failure and submits no event", async t => {
  const deps = createRouteDeps();
  const reports: ErrorReport[] = [], records: unknown[] = [], captures: unknown[] = [];
  const observability = { ...createNoopObservabilityPort({}), reportError: (report: ErrorReport) => { reports.push(report); } };
  const tracker = { ...createTracker({ observability }), capture: (input: unknown) => { captures.push(input); } };
  const reporter = createTovuErrorReporter({ clock: deps.clock, tracker, versions: { app: "test", jini: "test" },
    logger: { warn: () => {}, error: (...args: unknown[]) => { records.push(args); } } });
  const errors = { reporter, observability };
  const app = express();
  app.use(parsePublicJsonBody);
  registerAuthRoutes({ app, deps, errors });
  app.use("/api/admin", requireAdminSession(deps));
  registerAdminBrowserTelemetryRoute({ app, deps: { ...deps, tracker }, errors }, {
    limiter: { check: async () => { throw new Error("private-limiter-canary"); } },
  });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const answer = await fetch(baseUrl + "/api/admin/v1/telemetry", {
    method: "POST", headers: { cookie, origin: baseUrl, "content-type": "application/json" },
    body: JSON.stringify({ type: "pageview", route: "/admin" }),
  });
  assert.equal(answer.status, 500);
  const wire = await answer.text();
  const body = JSON.parse(wire);
  assert.equal(body.code, "INTERNAL_ERROR");
  assert.equal(body.details.failure.action, "Check the result before repeating this operation. Copy details and report this problem.");
  assert.equal(body.errorId, reports[0]?.context.attributes?.incidentId);
  assert.ok(JSON.stringify(records[0]).includes(body.errorId));
  assert.doesNotMatch(wire, /private-limiter-canary/);
  assert.equal(reports.length, 1);
  assert.equal(records.length, 1);
  assert.deepEqual(captures, []);
});
