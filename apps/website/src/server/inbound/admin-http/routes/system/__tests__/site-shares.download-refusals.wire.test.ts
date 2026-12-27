import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, get as httpGet } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import { recordingComposedReporter } from "#src/server/__tests__/helpers/composed-reporter-probe";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { registerAdminSiteShareRoutes } from "#src/server/runtime/composition/modules/system-site-shares";
import type { RouteDeps } from "#src/server/routes/types";

/**
 * @file The wire of the host-side share download between the registry row and the stored bytes (an
 * export awaiting acknowledgement, a ZIP that is missing, unreadable or dropped mid-stream by the
 * client) and of an artifact upload whose backend disappears while the body is still arriving. The
 * registry is a fixed-row port; the route, its gate and Express's real `sendFile` run unchanged.
 */
type Row = { shareId: string; file: string; status: string; needsAcknowledgement?: boolean; credentialWarnings?: unknown[] };
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("zip body")]);

/** Serve the share routes over a fixed registry row rooted at `directory`; returns the share root URL. */
async function serveShares(t: test.TestContext, { row, directory, backendGone }: { row?: Row; directory: string; backendGone?: { after: "body" } }) {
  const sinks = recordingComposedReporter();
  let present = true;
  const registry = { directory, get: async () => row };
  const app = express();
  app.use((req, res, next) => {
    res.locals.principal = { id: "owner" };
    res.locals.failureReporter = sinks.reporter;
    // A site switch can unset the backend while an upload is still streaming; the gate has long passed.
    if (backendGone) req.on("end", () => { present = false; });
    next();
  });
  const deps = { workspaceId: "ws", authorize: async () => ({ allowed: true, reason: "test" }),
    get siteShareBackend() { return present ? { registry } : undefined; } } as unknown as RouteDeps;
  registerAdminSiteShareRoutes({ errors: { ...createRouteIncidentReporter().errors, reporter: sinks.reporter }, app, deps });
  return { base: `${await startTestServer(app, t)}/api/admin/v1/workspaces/ws/site-shares`, sinks };
}

async function scratch(t: test.TestContext, prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const ACK_MESSAGE = "This export may contain credentials. Review the warnings and acknowledge that you understand before downloading.";

test("an export whose credential warnings are unacknowledged is refused with those warnings even though its ZIP is stored", async (t) => {
  const directory = await scratch(t, "share-ack-");
  await writeFile(path.join(directory, "share-ack.tovu.zip"), ZIP);
  const warnings = [{ path: "config/.env", kind: "env-file" }];
  const { base } = await serveShares(t, { directory, row: { shareId: "share-ack", file: "site.tovu.zip", status: "ready", needsAcknowledgement: true, credentialWarnings: warnings } });
  const response = await fetch(`${base}/share-ack/download`);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: { code: "ACKNOWLEDGE_CREDENTIALS", message: ACK_MESSAGE, details: { credentialWarnings: warnings } } });
  assert.equal(response.headers.get("content-disposition"), null, "no attachment is offered");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("an unacknowledged export that lists no warnings is refused with an empty list, not an undefined one", async (t) => {
  const { base } = await serveShares(t, { directory: await scratch(t, "share-ack-bare-"), row: { shareId: "bare", file: "site.tovu.zip", status: "ready", needsAcknowledgement: true } });
  const response = await fetch(`${base}/bare/download`);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: { code: "ACKNOWLEDGE_CREDENTIALS", message: ACK_MESSAGE, details: { credentialWarnings: [] } } });
});

test("a ZIP that is missing from storage is reported as missing, with the JSON type and no attachment header", async (t) => {
  const { base } = await serveShares(t, { directory: await scratch(t, "share-missing-"), row: { shareId: "gone", file: "site.tovu.zip", status: "ready", needsAcknowledgement: false } });
  const response = await fetch(`${base}/gone/download`);
  assert.equal(response.status, 404);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
  assert.equal(response.headers.get("content-disposition"), null);
  assert.deepEqual(await response.json(), { error: { code: "NOT_FOUND", message: "Export download failed: the ZIP is missing from storage. Create a new export." } });
});

test("a stored path that cannot be streamed for another reason (a directory) is a reported server error, not a 404", async (t) => {
  const directory = await scratch(t, "share-dir-");
  await mkdir(path.join(directory, "share-dir.tovu.zip"));
  const { base, sinks } = await serveShares(t, { directory, row: { shareId: "share-dir", file: "site.tovu.zip", status: "ready", needsAcknowledgement: false } });
  const response = await fetch(`${base}/share-dir/download`);
  assert.equal(response.status, 500);
  const body = await response.json() as { code: string; details: { failure: { message: string; step: string } } };
  assert.equal(body.code, "SHARE_FAILED");
  assert.equal(body.details.failure.step, "Export download");
  assert.equal(response.headers.get("content-disposition"), null);
  assert.equal(sinks.reports.length, 1, "the unexpected failure is reported once");
});

test("a client that drops the connection mid-download gets its socket destroyed, with no JSON rewrite and no incident", async (t) => {
  const directory = await scratch(t, "share-abort-");
  await writeFile(path.join(directory, "share-big.tovu.zip"), Buffer.alloc(32 * 1024 * 1024, 7));
  const sinks = recordingComposedReporter();
  const registry = { directory, get: async () => ({ shareId: "share-big", file: "site.tovu.zip", status: "ready", needsAcknowledgement: false }) };
  const app = express();
  const events: string[] = [];
  let closed!: () => void;
  const serverClosed = new Promise<void>(resolve => { closed = resolve; });
  app.use((_req, res, next) => {
    res.locals.principal = { id: "owner" };
    res.locals.failureReporter = sinks.reporter;
    const destroy = res.destroy.bind(res);
    res.destroy = (error?: Error) => { events.push(`destroy:headersSent=${res.headersSent}`); return destroy(error); };
    res.on("close", () => { setTimeout(closed, 50); });
    next();
  });
  registerAdminSiteShareRoutes({ errors: { ...createRouteIncidentReporter().errors, reporter: sinks.reporter }, app, deps: { workspaceId: "ws", authorize: async () => ({ allowed: true }), siteShareBackend: { registry } } as unknown as RouteDeps });
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const status = await new Promise<number>((resolve, reject) => {
    const request = httpGet({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/api/admin/v1/workspaces/ws/site-shares/share-big/download" }, response => {
      resolve(response.statusCode ?? 0);
      request.destroy();
    });
    request.on("error", error => { if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") reject(error); });
  });
  await serverClosed;
  assert.equal(status, 200, "the head was sent before the client dropped");
  assert.deepEqual(events, ["destroy:headersSent=true"]);
  assert.deepEqual(sinks.reports, []);
});

test("an upload whose backend disappears while the body is still arriving ends in the sanitized failure, not a crash", async (t) => {
  const { base, sinks } = await serveShares(t, { directory: await scratch(t, "share-vanish-"), backendGone: { after: "body" } });
  const response = await fetch(`${base}/artifacts/AbCdEfGhIjKlMnOp/site.tovu.zip`, { method: "PUT", headers: { "content-type": "application/zip" }, body: new Uint8Array(ZIP) });
  assert.equal(response.status, 500);
  const body = await response.json() as { code: string; message: string };
  assert.equal(body.code, "SHARE_FAILED");
  assert.match(body.message, /^Share artifact upload could not finish\./);
  assert.doesNotMatch(JSON.stringify(body), /no share backend/, "the internal reason stays in the incident report");
  assert.equal(sinks.reports.length, 1);
});
