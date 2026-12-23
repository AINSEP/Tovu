import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { MediaValidationError } from "@jini-ai/cms/media";
import { registerAdminMediaOriginalRoute } from "../original.js";
import { registerAdminMediaReplaceRoute } from "#src/server/runtime/composition/modules/media";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";

test("the mounted original route names the requested media ID in its 404", async () => {
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerAdminMediaOriginalRoute({ app, errors: createRouteIncidentReporter().errors, deps: {
    workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }), mediaRepo: { findById: async () => null, findBySlug: async () => null },
  } as never });
  const response = await dispatchJsonRequest(app, "GET", "/api/admin/v1/workspaces/ws/media/cover-87/original");
  assert.deepEqual(response, { status: 404, body: { error: { code: "NOT_FOUND", message: "media 'cover-87' was not found" } } });
});

test("the mounted replace route exposes an actionable validation refusal without an incident", async () => {
  const { reporter, records, reports } = recordingComposedReporter();
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerAdminMediaReplaceRoute({ app, errors: { ...createRouteIncidentReporter().errors, reporter }, deps: {
    workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }),
    mediaRepo: { findById: async () => ({ id: "asset", status: "active", kind: "image", source: {} }), replaceFileIfVersion: () => {}, saveRenditionIfSource: () => {} },
    clock: { nowMs: () => 0 },
    assetBlobRepo: { findByHash: async () => { throw new MediaValidationError({ message: "Crop width exceeds the original." }); } },
  } as never });
  const response = await dispatchJsonRequest(app, "POST", "/api/admin/v1/workspaces/ws/media/asset/replace", {
    filename: "replacement.png", contentType: "image/png",
    dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  });
  assert.deepEqual(response, { status: 400, body: { error: "Crop width exceeds the original." } });
  assert.deepEqual(records, []);
  assert.deepEqual(reports, []);
});
