import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createTracker } from "@jini-ai/diagnostics/observability/node";
import { applyRequestTracking } from "../observability-middleware.js";
import { registerAdminPostTemplatePreviewRoute } from "../../admin-http/routes/posts/template-preview.js";
import { dispatchHttpRequest, dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { registerAdminAnalyticsRecentHitsRoute } from "../../admin-http/routes/analytics/recent-hits.js";
import { registerAdminFormsPullSubmissionsRoute } from "#src/server/runtime/composition/modules/forms-admin";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";

function appWithPrincipal() {
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; res.locals.requestId = "request-123"; next(); });
  return app;
}

test("GET and POST preview failures each return the only recorded incident ID in plain text", async () => {
  const app = appWithPrincipal();
  const incidents = createRouteIncidentReporter();
  const tracker = createTracker({ observability: createNoopObservabilityPort({}) });
  applyRequestTracking({ app, deps: { tracker, reporter: incidents.reporter } });
  registerAdminPostTemplatePreviewRoute({ app, errors: incidents.errors, deps: {
    workspaceId: "ws", authorize: async () => { throw new Error("PRIVATE_AUTH"); },
  } as never });
  for (const method of ["GET", "POST"]) {
    const before = incidents.entries.length;
    const response = await dispatchHttpRequest({ app, method, url: "/api/admin/v1/workspaces/ws/posts/post/template-preview" });
    assert.equal(response.status, 500);
    assert.match(String(response.headers["content-type"]), /^text\/plain/);
    assert.doesNotMatch(response.body, /PRIVATE_AUTH/);
    assert.equal(incidents.entries.length, before + 1);
    const { errorId } = incidents.entries[before]?.meta as { errorId: string };
    assert.ok(response.body.includes(errorId));
  }
});

test("analytics retains its canonical error and the shared incident reference", async t => {
  const recorded = recordingComposedReporter();
  const routeErrors = { ...createRouteIncidentReporter().errors, reporter: recorded.reporter };
  t.mock.method(console, "error", () => {});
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

test("forms pull gives its formatter the concrete explanation and correlated reference", async () => {
  const incidents = createRouteIncidentReporter();
  const app = appWithPrincipal();
  app.locals.failureReporter = incidents.reporter;
  registerAdminFormsPullSubmissionsRoute({ app, deps: { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }),
    formSubmissionsPull: { pull: async () => { throw new Error("PRIVATE_PULL password=SECRET_CANARY"); } } } as never, errors: incidents.errors });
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
  assert.equal(incidents.entries.length, 1);
  assert.equal((incidents.entries[0]?.meta as { errorId: string }).errorId, body.errorId);
  for (const canary of ["PRIVATE_PULL", "SECRET_CANARY"]) assert.equal(JSON.stringify(body).includes(canary), false);
});
