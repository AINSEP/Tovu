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

const fromAnotherSite = { "sec-fetch-site": "cross-site", accept: "text/html,application/xhtml+xml,*/*;q=0.8" };

test("a person whose admin link is refused reads a page with a button that opens the admin", async t => {
  const app = admittingApp();
  app.use((_req, res) => { res.sendStatus(204); });
  const base = await startTestServer(app, t);

  const refused = await fetch(`${base}/admin/settings?from=<x>`, { headers: fromAnotherSite });
  assert.equal(refused.status, 403);
  assert.match(refused.headers.get("content-type") ?? "", /^text\/html/);
  // The button is a same-origin click, so no other site may frame it.
  assert.equal(refused.headers.get("content-security-policy"), "frame-ancestors 'none'");
  assert.equal(refused.headers.get("x-frame-options"), "DENY");
  assert.equal(refused.headers.get("cache-control"), "no-store");
  const page = await refused.text();
  assert.match(page, /opened from another website or address/);
  assert.equal(/href="([^"]+)"/.exec(page)?.[1], `${base}/admin/`);
  assert.ok(!page.includes("settings"), "the refused address is not repeated or offered");

  // What the browser sends when the button on that page is pressed.
  const pressed = await fetch(`${base}/admin/`, { headers: { ...fromAnotherSite, "sec-fetch-site": "same-origin" } });
  assert.equal(pressed.status, 204);
});

test("the admin opened at this computer's other name goes to the address it is served from", async t => {
  const app = express();
  let origin = "";
  applyLocalAdmission({ app, localAccess: openAccess, listener: () => ({ origin, address: "127.0.0.1" }) });
  app.use((_req, res) => { res.sendStatus(204); });
  const base = await startTestServer(app, t);
  const { port } = new URL(base);
  const other = `http://127.0.0.1:${port}`;
  origin = `http://localhost:${port}`;
  const accept = fromAnotherSite.accept;

  const typed = await fetch(`${other}/admin/pages?tab=1`, { headers: { accept, "sec-fetch-site": "none" }, redirect: "manual" });
  assert.equal(typed.status, 302);
  assert.equal(typed.headers.get("location"), `${origin}/admin/pages?tab=1`);
  assert.equal(typed.headers.get("cache-control"), "no-store");

  // Moving to the right address admits nobody: a link from another site is refused again there.
  const linked = await fetch(`${other}/admin/`, { headers: fromAnotherSite, redirect: "manual" });
  assert.equal(linked.headers.get("location"), `${origin}/admin/`);
  origin = other;
  const arrived = await fetch(`${other}/admin/`, { headers: fromAnotherSite, redirect: "manual" });
  assert.equal(arrived.status, 403);
  assert.match(await arrived.text(), /opened from another website or address/);
});

test("scripts, admin API calls and writes keep the JSON refusal", async t => {
  const app = admittingApp();
  app.use((_req, res) => { res.sendStatus(204); });
  const base = await startTestServer(app, t);
  for (const [method, path, accept] of [
    ["GET", "/admin/src/main.tsx", "*/*"],
    ["GET", `${workspace}/posts`, fromAnotherSite.accept],
    ["POST", "/admin/", fromAnotherSite.accept],
  ] as const) {
    const response = await fetch(base + path, { method, headers: { ...fromAnotherSite, accept } });
    assert.equal(response.status, 403, `${method} ${path}`);
    assert.deepEqual(await response.json(), { code: "LOCAL_ACCESS_REFUSED" }, `${method} ${path}`);
  }
});

test("the refusal page says what to do on a network address and while access is still unknown", async t => {
  const network = express();
  applyLocalAdmission({ app: network, localAccess: openAccess, listener: () => ({ origin: "http://192.168.1.5:3000", address: "192.168.1.5" }) });
  const networkBase = await startTestServer(network, t);
  const onNetwork = await fetch(`${networkBase}/admin/`, { headers: { accept: "text/html" } });
  assert.equal(onNetwork.status, 403);
  const networkPage = await onNetwork.text();
  assert.match(networkPage, /Start the site on localhost/);
  assert.ok(!networkPage.includes("href="), "no button can open the admin from this address");

  const starting = express();
  applyLocalAdmission({ app: starting, localAccess: { ...openAccess, mode: () => undefined } });
  const startingBase = await startTestServer(starting, t);
  const early = await fetch(`${startingBase}/admin/`, { headers: { accept: "text/html" } });
  assert.equal(early.status, 503);
  assert.match(await early.text(), /not ready yet/);
});
