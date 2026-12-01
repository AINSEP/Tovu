import { dispatchMountedAdminError } from "#src/server/__tests__/helpers/mounted-admin-error";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { registerAdminAssistantGetSettingsRoute } from "#src/server/runtime/composition/modules/assistant-settings";
import { registerAdminPageListRoute } from "#src/server/runtime/composition/modules/pages";
import { registerAdminPageUpdateRoute } from "#src/server/runtime/composition/modules/pages";
import { registerAdminMediaListRoute } from "../../routes/media/list.js";
import { registerAdminPostUpdateRoute } from "#src/server/runtime/composition/modules/posts";
import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";

const ranked = [
  { register: ({ app, deps, errors }: { app: express.Express; deps: never; errors: RouteErrorPorts }, _options: Record<string, never> = {}) => registerAdminAssistantGetSettingsRoute({ errors, app, deps }), method: "GET", path: "assistant/settings", step: "assistant.settings.load", message: "Assistant settings could not be loaded." },
  { register: registerAdminPageListRoute, method: "GET", path: "pages", step: "pages.list", message: "Pages could not be loaded." },
  { register: registerAdminPageUpdateRoute, method: "PUT", path: "pages/p1", step: "pages.save", message: "The page could not be saved." },
  { register: ({ app, deps, errors }: { app: express.Express; deps: never; errors: RouteErrorPorts }, _options: Record<string, never> = {}) => registerAdminMediaListRoute({ errors, app, deps }), method: "GET", path: "media", step: "media.list", message: "The media library could not be loaded." },
  { register: registerAdminPostUpdateRoute, method: "PUT", path: "posts/p1", step: "posts.save", message: "The post could not be saved." },
];

for (const row of ranked) {
  test(`${row.step}: unexpected failure names the operation with safe copyable evidence`, async t => {
    const recorded = recordingComposedReporter();
    const errors = { ...createRouteIncidentReporter().errors, reporter: recorded.reporter };
    const fail = async () => { throw new Error("CANARY_BACKEND password=CANARY_SECRET"); };
    const app = express();
    app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
    row.register({ app, errors, deps: { workspaceId: "ws", authorize: fail, assistantSettingsReady: Promise.resolve(),
      clock: { nowIso: () => "2026-11-04T12:00:00Z", nowMs: () => 0 }, idGen: { newId: () => "id" },
      postRepo: { findById: fail, findBySlug: fail },
    } as never });
    const response = await dispatchJsonRequest(app, row.method, `/api/admin/v1/workspaces/ws/${row.path}`, {});
    assert.equal(response.status, 500);
    const body = response.body as any;
    assert.match(body.errorId, /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
    assert.equal(body.error, `${row.message} (error ${body.errorId})`);
    assert.equal(body.details.failure.errorId, body.errorId);
    assert.match(body.details.failure.copyText, new RegExp(body.errorId));
    assert.equal(body.details.failure.cause, "The error ID identifies the server report.");
    assert.equal(JSON.stringify(body).includes("CANARY_"), false);
    assert.match(JSON.stringify(recorded.records), /CANARY_BACKEND/);
  });
}

for (const surface of ["settings", "media", "import", "installation"] as const) {
  test(`${surface}: the mounted fallback keeps the approved copy, error ID and private cause`, async () => {
    const recorded = recordingComposedReporter();
    const response = await dispatchMountedAdminError({ surface, error: new Error("private backend") }, { reporter: recorded.reporter });
    const messages = { settings: "The settings request could not finish.", media: "The media upload or change could not finish.",
      import: "The content import could not finish. Check import history for content already applied before trying again. Copy details and report this problem.",
      installation: "The agent plugin operation could not be completed. Check the result before repeating this operation. Copy details and report this problem." };
    const body = response.body;
    assert.equal(response.status, 500);
    assert.match(body.errorId, /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/);
    assert.equal(body.error, `${messages[surface]} (error ${body.errorId})`);
    assert.equal(body.details.failure.errorId, body.errorId);
    assert.match(body.details.failure.copyText, new RegExp(body.errorId));
    assert.equal(body.details.failure.cause, "The error ID identifies the server report.");
    assert.equal(JSON.stringify(body).includes("private backend"), false);
    assert.deepEqual(Object.keys(body.details), ["failure"]);
    assert.equal(recorded.records.length, 1);
    assert.equal(recorded.reports.length, 1);
    assert.match(JSON.stringify(recorded.records), /private backend/);
  });
}
