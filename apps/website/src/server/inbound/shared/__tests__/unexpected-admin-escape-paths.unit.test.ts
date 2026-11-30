import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { registerAdminAnalyticsRecentHitsRoute } from "../../admin-http/routes/analytics/recent-hits.js";
import { registerAdminFormsPullSubmissionsRoute } from "#src/server/runtime/composition/modules/forms-admin";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

function appWithPrincipal() {
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; res.locals.requestId = "request-123"; next(); });
  return app;
}

test("analytics retains its canonical error and the shared incident reference", async t => {
  const recorded = recordingComposedReporter();
  const routeErrors = { ...createRouteIncidentReporter().errors, reporter: recorded.reporter };
  const logged = t.mock.method(console, "error", () => {});
  const app = appWithPrincipal();
  registerAdminAnalyticsRecentHitsRoute({ errors: routeErrors, app, deps: { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }),
    analyticsSink: { list: async () => { throw new Error("PRIVATE_SINK password=SECRET_CANARY"); } } as never } });
  const response = await dispatchJsonRequest(app, "GET", "/api/admin/v1/workspaces/ws/analytics/recent-hits");
  assert.equal(response.status, 500);
  const body = response.body as any;
  assert.equal(body.error.code, "INTERNAL_ERROR");
  assert.equal(body.error.requestId, "request-123");
  assert.match(body.error.message, /analytics/i);
  const failure = body.error.details.failure;
  assert.equal(body.error.details.errorId, failure.errorId);
  assert.match(body.error.message, new RegExp(failure.errorId));
  assert.equal(failure.cause, "The error ID identifies the server report.");
  assert.equal(recorded.records.length, 1);
  assert.equal((recorded.records[0]?.[1] as { meta: { errorId: string } }).meta.errorId, failure.errorId);
  for (const canary of ["PRIVATE_SINK", "SECRET_CANARY"]) assert.equal(JSON.stringify(body).includes(canary), false);
});

test("forms pull gives its formatter the concrete explanation and correlated reference", async t => {
  const logged = t.mock.method(console, "error", () => {});
  // As `createApp` does, the one site reporter is both the mount's route errors and the request's
  // `failureReporter`, which the pull's own failure answer records through.
  const recorded = recordingComposedReporter();
  const app = appWithPrincipal();
  app.use((_req, res, next) => { res.locals.failureReporter = recorded.reporter; next(); });
  registerAdminFormsPullSubmissionsRoute({ app, deps: { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }),
    formSubmissionsPull: { pull: async () => { throw new Error("PRIVATE_PULL password=SECRET_CANARY"); } } } as never,
  errors: { ...createRouteIncidentReporter().errors, reporter: recorded.reporter } });
  const response = await dispatchJsonRequest(app, "POST", "/api/admin/v1/workspaces/ws/forms/submissions/pull");
  assert.equal(response.status, 500);
  const body = response.body as any;
  assert.equal(body.code, "INTERNAL_ERROR");
  assert.equal(body.details.failure.message, "Form submission retrieval stopped before any published host was read.");
  assert.equal(body.details.failure.errorId, body.errorId);
  assert.match(body.errorId, /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/, "forms pull returns a standard correlated incident ID");
  assert.equal(body.details.failure.step, "forms.submissions.pull");
  assert.equal(body.details.failure.cause, "The error ID identifies the server report.");
  assert.equal(body.error, `${body.details.failure.message} ${body.details.failure.action} (error ${body.errorId})`);
  assert.equal(logged.mock.callCount(), 0, "no legacy console line");
  assert.equal(recorded.records.length, 1);
  assert.equal((recorded.records[0]?.[1] as { meta: { errorId: string } }).meta.errorId, body.errorId);
  for (const canary of ["PRIVATE_PULL", "SECRET_CANARY"]) assert.equal(JSON.stringify(body).includes(canary), false);
  assert.equal(JSON.stringify(recorded.records).includes("SECRET_CANARY"), false, "the record is redacted");
});
