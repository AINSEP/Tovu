import { assertIncidentDiagnostics, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { ImportHistoryUnavailable } from "@jini-ai/devops/backup/site/import-index/errors";
import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import { portFake } from "#src/server/__tests__/helpers/port-fake";
import type { RouteDeps } from "#src/server/routes/types";
import { registerAdminSiteImportRoutes } from "#src/server/runtime/composition/http-app/mount-admin-system";

test("non-ZIP import failures name the parser's actual limit and cause", async () => {
  let failure: unknown;
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerAdminSiteImportRoutes({ errors: createRouteIncidentReporter().errors, app, deps: portFake<RouteDeps>({
    workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "fixture" }),
    siteImportBackend: { listPage: async () => { throw failure; } },
  }) });
  // Inject parser-shaped faults through the backend to exercise the registered failure boundary.
  const cases = [
    { type: "entity.too.large", limit: 8192, status: 413, message: "the request is over the 8 KiB limit for this step." },
    { type: "entity.too.large", limit: 512, status: 413, message: "the request is over the 512 B limit for this step." },
    { type: "encoding.unsupported", status: 400, message: "send an uncompressed request body." },
    { type: "entity.parse.failed", status: 400, message: "the request body could not be parsed." },
    { type: "request.aborted", status: 400, message: "the request ended before the complete body arrived." },
    { type: "request.size.invalid", status: 400, message: "the body size does not match the Content-Length header." },
  ];
  for (const fault of cases) {
    failure = Object.assign(new Error("private parser diagnostic"), { type: fault.type, limit: fault.limit });
    const response = await dispatchJsonRequest(app, "GET", "/api/admin/v1/workspaces/ws/site-imports");
    assert.equal(response.status, fault.status);
    assert.deepEqual(response.body, {
      code: fault.status === 413 ? "LIMIT_EXCEEDED" : "IMPORT_FAILED",
      message: `Import history failed: ${fault.message}`,
    });
  }
});


for (const [code, status, message] of [
  ["IMPORT_PAYLOADS_UNMOVABLE", 503, "Imports are paused because the app could not move its import files. Check that the app can write to its data folder, then try again."],
  ["INSUFFICIENT_STORAGE", 507, "There is not enough free disk space to record the import. Free up space and try again."],
] as const) test(`import history ${status} preserves safe copy and correlates the incident`, async t => {
  const incidents = createRouteIncidentReporter();
  const routeErrors = incidents.errors;
  const tracked: unknown[] = [];
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  const error = new ImportHistoryUnavailable({ code, status, message }, { cause: new Error("PRIVATE_HISTORY_PATH password=CANARY") });
  registerAdminSiteImportRoutes({ errors: routeErrors, app, deps: portFake<RouteDeps>({ workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }), tracker: { error: (...args: unknown[]) => tracked.push(args) }, siteImportBackend: { listPage: async () => { throw error; } } }) });
  const response = await dispatchJsonRequest(app, "GET", "/api/admin/v1/workspaces/ws/site-imports");
  const body = response.body as { code: string; message: string; errorId: string };
  assert.equal(response.status, status);
  assert.equal(body.code, code);
  assert.equal(typeof body.errorId, "string");
  assert.equal(body.message, `${message} (error ${body.errorId})`);
  assert.equal(JSON.stringify(body).includes("PRIVATE_HISTORY_PATH"), false);
  assert.equal(JSON.stringify(body).includes("CANARY"), false);
  assert.equal(incidents.entries.length, 1);
  const meta = incidents.entries[0]!.meta as { errorId: string; diagnostic: string };
  assert.equal(meta.errorId, body.errorId);
  assert.match(meta.diagnostic, /^ImportHistoryUnavailable: /);
  assert.equal(meta.diagnostic.includes("PRIVATE_HISTORY_PATH"), false);
  assert.equal(JSON.stringify(incidents.entries).includes("CANARY"), false);
  assert.equal(incidents.reports.length, 1);
  assert.equal(tracked.length, 0);
});

function failingListApp(failure: unknown) {
  const incidents = createRouteIncidentReporter();
  const app = express();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; next(); });
  registerAdminSiteImportRoutes({ errors: incidents.errors, app, deps: portFake<RouteDeps>({
    workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "fixture" }), tracker: { error: () => undefined },
    siteImportBackend: { listPage: async () => { throw failure; } },
  }) });
  return { app, incidents };
}

test("an unclassified import history failure answers the step's generic incident copy, never its cause", async () => {
  const { app, incidents } = failingListApp(new Error("PRIVATE_LIST_PATH"));
  const response = await dispatchJsonRequest(app, "GET", "/api/admin/v1/workspaces/ws/site-imports");
  const body = response.body as { code: string; message: string; errorId: string };
  assert.equal(response.status, 500);
  assert.equal(body.code, "IMPORT_FAILED");
  assert.equal(body.message, `Import history failed. No existing site was changed. (error ${body.errorId})`);
  assert.equal(JSON.stringify(body).includes("PRIVATE_LIST_PATH"), false);
  assert.equal(incidents.entries.length, 1);
});

test("an import history refusal with a status other than 503/507 is not written verbatim", async () => {
  const { app } = failingListApp(new ImportHistoryUnavailable({ code: "IMPORT_HISTORY_MISSING", status: 409, message: "Import history is missing." }));
  const response = await dispatchJsonRequest(app, "GET", "/api/admin/v1/workspaces/ws/site-imports");
  const body = response.body as { code: string; message: string; errorId: string };
  assert.equal(response.status, 500);
  assert.equal(body.code, "IMPORT_HISTORY_MISSING");
  assert.equal(body.message, `Import history is missing. (error ${body.errorId})`);
});

test("a busy SQLite history read is mapped to the busy history copy with a 503", async () => {
  const { app } = failingListApp(Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }));
  const response = await dispatchJsonRequest(app, "GET", "/api/admin/v1/workspaces/ws/site-imports");
  const body = response.body as { code: string; message: string; errorId: string };
  assert.equal(response.status, 503);
  assert.equal(body.code, "IMPORT_HISTORY_BUSY");
  assert.equal(body.message, `Import history is busy. Try again in a moment. (error ${body.errorId})`);
});

test("a JSON body sent to the ZIP upload is refused as invalid input", async t => {
  // A real socket: the upload lane arms an idle timeout on it before parsing.
  const { app } = failingListApp(new Error("unused"));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/admin/v1/workspaces/ws/site-imports/uploads`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "/tmp/site.zip" }) });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: "INVALID_INPUT", message: "ZIP upload failed: Upload raw application/zip bytes, not a filesystem path or base64 JSON." });
  // A compressed ZIP body is a parser rejection, answered with the parser's own cause.
  const compressed = await fetch(`http://127.0.0.1:${port}/api/admin/v1/workspaces/ws/site-imports/uploads`, {
    method: "POST", headers: { "content-type": "application/zip", "content-encoding": "gzip" }, body: new Uint8Array([1, 2, 3]) });
  assert.equal(compressed.status, 400);
  assert.deepEqual(await compressed.json(), { code: "IMPORT_FAILED", message: "ZIP upload failed: send an uncompressed request body." });
});
