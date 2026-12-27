import assert from "node:assert/strict";
import fs from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import { SiteShareRegistry } from "#src/features/site-backup/share-registry";
import { createSiteShare } from "#src/features/site-backup/share-service";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { registerAdminSiteShareRoutes } from "#src/server/runtime/composition/modules/system-site-shares";
import type { RouteDeps } from "#src/server/routes/types";

/**
 * @file The gates and refusals of the host-side share routes (download and artifact upload) and of the
 * two create bodies, over real HTTP against a real registry directory: foreign workspace, a connected
 * computer on an admin-only operation, a missing backend, an expired link, a body the raw parser
 * refuses, a backend that vanishes while the upload body is still being read, and the owner's expiry
 * choice on both create bodies.
 */
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("zip body")]);
const TOKEN = "AbCdEfGhIjKlMnOp";
const ARTIFACT = `/artifacts/${TOKEN}/site.tovu.zip`;

async function boot(t: test.TestContext, { json = true }: { json?: boolean } = {}) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), "share-gates-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const registry = new SiteShareRegistry({ directory, now: () => Date.now() });
  const routeErrors = createRouteIncidentReporter().errors;
  const incidents = recordingComposedReporter();
  const created: unknown[] = [];
  const state = { trusted: false, backend: true, dropBackendAfterBody: false };
  const destroyed: string[] = [];
  const backend = { registry, create: async (input: unknown) => { created.push(input); return { status: "active" }; } };
  const deps = { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }),
    get siteShareBackend() { return state.backend ? backend : undefined; } } as unknown as RouteDeps;
  const app = express();
  if (json) app.use(express.json({ strict: false }));
  app.use((req, res, next) => {
    res.locals.principal = { id: "owner" };
    res.locals.failureReporter = incidents.reporter;
    const destroy = res.destroy.bind(res);
    res.destroy = (error?: Error) => { destroyed.push(`headersSent=${res.headersSent}`); return destroy(error); };
    // A site switch can unset the backend while an upload is still streaming; the gate has long passed.
    req.on("end", () => { if (state.dropBackendAfterBody) state.backend = false; });
    if (state.trusted) res.locals.publishTrust = { sourceInstallationId: "source", capabilities: ["publish_content.apply"], entityTypes: [], generation: 1 };
    next();
  });
  registerAdminSiteShareRoutes({ errors: { ...routeErrors, reporter: incidents.reporter }, app, deps });
  const root = `${await startTestServer(app, t)}/api/admin/v1/workspaces`;
  return { registry, state, created, incidents, destroyed, root, ws: `${root}/ws/site-shares`, other: `${root}/other/site-shares` };
}

test("a foreign workspace is the step's own NOT_FOUND on download and upload, before any session or storage check", async (t) => {
  const { other, registry } = await boot(t);
  const row = await createSiteShare({ registry, site: "ws", name: "site", archive: ZIP });
  const download = await fetch(`${other}/${row.shareId}/download`);
  assert.equal(download.status, 404);
  assert.deepEqual(await download.json(), { code: "NOT_FOUND", message: "Export download failed: this workspace is not available." });
  assert.equal(download.headers.get("cache-control"), "no-store");
  const upload = await fetch(`${other}${ARTIFACT}`, { method: "PUT", headers: { "content-type": "application/zip" }, body: new Uint8Array(ZIP) });
  assert.equal(upload.status, 404);
  assert.deepEqual(await upload.json(), { code: "NOT_FOUND", message: "Share artifact upload failed: this workspace is not available." });
});

test("a connected-computer session cannot download an export, and a missing backend is reported before any lookup", async (t) => {
  const { ws, registry, state } = await boot(t);
  const row = await createSiteShare({ registry, site: "ws", name: "site", archive: ZIP });
  state.trusted = true;
  const refused = await fetch(`${ws}/${row.shareId}/download`);
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { code: "FORBIDDEN", message: "Export download requires an authorized admin session." });
  state.trusted = false;
  state.backend = false;
  const unavailable = await fetch(`${ws}/${row.shareId}/download`);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { code: "UNAVAILABLE", message: "Export download requires a site folder and private artifact storage." });
});

test("a connected computer's grant admits the artifact upload that an admin-only download refuses", async (t) => {
  const { ws, state } = await boot(t);
  state.trusted = true;
  const uploaded = await fetch(`${ws}${ARTIFACT}`, { method: "PUT", headers: { "content-type": "application/zip" }, body: new Uint8Array(ZIP) });
  assert.equal(uploaded.status, 201);
  assert.equal(((await uploaded.json()) as { bytes: number }).bytes, ZIP.length);
});

test("the owner download of an expired export answers 410 with the expiry date and never serves the file", async (t) => {
  const { ws, registry } = await boot(t);
  const row = await createSiteShare({ registry, site: "ws", name: "site", archive: ZIP });
  await registry.markExpired({ shareId: row.shareId, expiresAt: "2026-11-20T00:00:00.000Z" });
  await registry.put({ record: { ...row, expiresAt: "2026-11-20T00:00:00.000Z" } });
  const response = await fetch(`${ws}/${row.shareId}/download`);
  assert.equal(response.status, 410);
  assert.deepEqual(await response.json(), { error: { code: "EXPIRED", message: "This link expired on 2026-11-20 and its file was removed." } });
  assert.equal(response.headers.get("content-disposition"), null);
});

test("an upload the raw parser cannot accept is answered by the share failure copy, not stored", async (t) => {
  const { ws, registry } = await boot(t);
  // The parser never inflates (a compressed body would defeat the archive cap), so a declared encoding is refused.
  const response = await fetch(`${ws}${ARTIFACT}`, { method: "PUT", headers: { "content-type": "application/zip", "content-encoding": "gzip" }, body: new Uint8Array(ZIP) });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { code: "INVALID_INPUT", message: "Share artifact upload failed: upload raw application/zip bytes within the 300 MiB cap." });
  assert.equal(await registry.findToken({ token: TOKEN, file: "site.tovu.zip" }), null, "nothing was stored");
});

test("a backend that vanishes while the upload body is read ends in the sanitized failure, with one incident", async (t) => {
  const { ws, state, incidents } = await boot(t);
  state.dropBackendAfterBody = true;
  const response = await fetch(`${ws}${ARTIFACT}`, { method: "PUT", headers: { "content-type": "application/zip" }, body: new Uint8Array(ZIP) });
  assert.equal(response.status, 500);
  const body = await response.json() as { code: string; message: string };
  assert.equal(body.code, "SHARE_FAILED");
  assert.match(body.message, /^Share artifact upload could not finish\./);
  assert.doesNotMatch(JSON.stringify(body), /no share backend/, "the internal reason stays in the incident report");
  assert.equal(incidents.reports.length, 1);
});

test("the static create body carries the owner's expiry beside its selection, and an absent body is the default selection", async (t) => {
  const { ws, created } = await boot(t);
  const post = (body?: unknown) => fetch(`${ws}/static`, { method: "POST", headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  assert.equal((await post()).status, 200);
  assert.equal((await post({ themeIds: ["poster"], expiresInDays: 30 })).status, 200);
  assert.deepEqual(created.map(input => { const { signal: _signal, ...rest } = input as Record<string, unknown>; return rest; }), [
    { principalId: "owner", format: "static" },
    { principalId: "owner", format: "static", themeIds: ["poster"], expiresInDays: 30 },
  ]);
});

test("an expiry other than 7, 30 or 90 days is refused on both create bodies before any backend call", async (t) => {
  const { ws, created } = await boot(t);
  for (const route of [ws, `${ws}/static`]) {
    const response = await fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expiresInDays: 14 }) });
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { code: string }).code, "INVALID_INPUT");
  }
  assert.equal(created.length, 0);
});

test("a static create reaching the route with no parsed body at all is the default selection, not an error", async (t) => {
  const { ws, created } = await boot(t, { json: false });
  const response = await fetch(`${ws}/static`, { method: "POST" });
  assert.equal(response.status, 200);
  assert.deepEqual(created.map(input => { const { signal: _signal, ...rest } = input as Record<string, unknown>; return rest; }), [{ principalId: "owner", format: "static" }]);
});

test("an export whose credential warnings are unacknowledged is refused with those warnings even though its ZIP is stored", async (t) => {
  const { ws, registry } = await boot(t);
  const row = await createSiteShare({ registry, site: "ws", name: "site", archive: ZIP });
  const warnings = [{ path: "config/.env", kind: "env-file" }];
  await registry.put({ record: { ...row, needsAcknowledgement: true, credentialWarnings: warnings } });
  const response = await fetch(`${ws}/${row.shareId}/download`);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: { code: "ACKNOWLEDGE_CREDENTIALS", details: { credentialWarnings: warnings },
    message: "This export may contain credentials. Review the warnings and acknowledge that you understand before downloading." } });
  assert.equal(response.headers.get("content-disposition"), null, "no attachment is offered");
  const bare = await createSiteShare({ registry, site: "ws", name: "bare", archive: ZIP });
  await registry.put({ record: { ...bare, needsAcknowledgement: true } });
  const refused = await fetch(`${ws}/${bare.shareId}/download`);
  assert.equal(refused.status, 403);
  assert.deepEqual(((await refused.json()) as { error: { details: unknown } }).error.details, { credentialWarnings: [] }, "an export that lists no warnings still answers an empty list");
});

test("a stored ZIP that cannot be streamed for a reason other than being missing is a reported 500 without the attachment header", async (t) => {
  const { ws, registry, incidents } = await boot(t);
  const row = await createSiteShare({ registry, site: "ws", name: "site", archive: ZIP });
  const file = registry.artifactPath({ shareId: row.shareId });
  fs.rmSync(file);
  fs.mkdirSync(file);
  const response = await fetch(`${ws}/${row.shareId}/download`);
  assert.equal(response.status, 500);
  assert.equal(((await response.json()) as { code: string }).code, "SHARE_FAILED");
  assert.equal(response.headers.get("content-disposition"), null);
  assert.equal(incidents.reports.length, 1);
});

test("a client that drops the connection mid-download gets its socket destroyed, with no JSON rewrite and no incident", async (t) => {
  const { ws, registry, incidents, destroyed } = await boot(t);
  const row = await createSiteShare({ registry, site: "ws", name: "big", archive: Buffer.concat([ZIP, Buffer.alloc(32 * 1024 * 1024, 7)]) });
  const url = new URL(`${ws}/${row.shareId}/download`);
  const status = await new Promise<number>((resolve, reject) => {
    const request = httpGet({ host: url.hostname, port: Number(url.port), path: url.pathname }, response => {
      resolve(response.statusCode ?? 0);
      request.destroy();
    });
    request.on("error", error => { if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") reject(error); });
  });
  assert.equal(status, 200, "the head was sent before the client dropped");
  for (let waited = 0; destroyed.length === 0 && waited < 50; waited++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.deepEqual(destroyed, ["headersSent=true"]);
  assert.deepEqual(incidents.reports, []);
});
