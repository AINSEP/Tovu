import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createNoopTracker } from "@jini-ai/diagnostics/observability";
import { type SiteImportBackend } from "@jini-ai/devops/backup/site/import-backend";
import { applyLocalAdmission } from "../local-admission.js";
import { registerAdminSiteImportRoutes } from "#src/server/runtime/composition/http-app/mount-admin-system";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";

/**
 * @file Local admission refuses non-JSON bodies on admin writes, except on the routes that read
 * their own body. An upload route missing from that list fails with 415 before it is ever reached.
 */

// Ownership state is the port's input; the admission check under test is the real one.
const openAccess = { owned: () => true, mode: () => "open" as const, hasCookie: () => false };

function admittingApp() {
  const app = express();
  applyLocalAdmission({ app, localAccess: openAccess });
  return app;
}

const workspace = "/api/admin/v1/workspaces/ws";

test("every route that reads its own body is admitted with a non-JSON content type", async t => {
  const app = admittingApp();
  app.use((_req, res) => { res.sendStatus(204); });
  const base = await startTestServer(app, t);
  const routes: ReadonlyArray<readonly [string, string, string]> = [
    ["POST", "/api/attachments", "application/octet-stream"],
    ["POST", `${workspace}/posts/p1/template-preview`, "application/x-www-form-urlencoded"],
    ["POST", `${workspace}/site-imports/uploads`, "application/zip"],
    ["POST", `${workspace}/site-imports/i1/owner`, "application/x-www-form-urlencoded"],
    ["POST", `${workspace}/plugins/install/zip`, "application/zip"],
    ["POST", `${workspace}/plugins/install/zip/preview`, "application/zip"],
    ["POST", `${workspace}/agent-plugins/install/zip`, "application/zip"],
    ["POST", `${workspace}/agent-plugins/demo/update/zip`, "application/zip"],
    ["PUT", `${workspace}/site-shares/artifacts/token/site.zip`, "application/zip"],
  ];
  for (const [method, path, type] of routes) {
    const response = await fetch(base + path, { method, headers: { "content-type": type }, body: "x" });
    assert.equal(response.status, 204, `${method} ${path}`);
  }
});

test("other admin writes still require JSON, and an upload route still refuses a foreign origin", async t => {
  const app = admittingApp();
  app.use((_req, res) => { res.sendStatus(204); });
  const base = await startTestServer(app, t);
  const zip = { "content-type": "application/zip" };
  for (const [method, path] of [["POST", `${workspace}/posts`], ["PUT", `${workspace}/site-imports/uploads`]] as const) {
    const response = await fetch(base + path, { method, headers: zip, body: "x" });
    assert.equal(response.status, 415, `${method} ${path}`);
  }
  const foreign = await fetch(`${base}${workspace}/site-imports/uploads`, {
    method: "POST", headers: { ...zip, origin: "https://foreign.example" }, body: "x",
  });
  assert.equal(foreign.status, 403);
});

test("a site import's ZIP upload and owner form reach the registered routes through admission", async t => {
  const calls: string[] = [];
  const backend = {
    upload: async () => { calls.push("upload"); return { uploadId: "u1" }; },
    // The owner route looks the import up before it reads the form.
    get: () => ({ importId: "00000000-0000-4000-8000-000000000001", state: "needs-owner" }),
    completeOwner: async () => { calls.push("owner"); return { state: "ready" }; },
  } as unknown as SiteImportBackend;
  const app = admittingApp();
  app.use((_req, res, next) => { res.locals.principal = { id: "owner" }; res.locals.authCredentialKind = "session"; next(); });
  registerAdminSiteImportRoutes({ errors: createRouteIncidentReporter().errors, app, deps: {
    workspaceId: "ws", tracker: createNoopTracker({}), authorize: async () => ({ allowed: true, reason: "test" }), siteImportBackend: backend,
  } });
  const base = await startTestServer(app, t);
  const root = `${base}${workspace}/site-imports`;

  const upload = await fetch(`${root}/uploads`, { method: "POST", headers: { "content-type": "application/zip" }, body: "zip" });
  assert.equal(upload.status, 201);
  const owner = await fetch(`${root}/00000000-0000-4000-8000-000000000001/owner`, {
    method: "POST", headers: { origin: base }, body: new URLSearchParams({ adminPassword: "new-password" }),
  });
  assert.equal(owner.status, 200);
  assert.deepEqual(calls, ["upload", "owner"]);
});
