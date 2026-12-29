import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { localAccess } from "@tovu/contracts/local-access";

import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { loginAsOwner, startTestServer } from "#src/server/__tests__/helpers/http-test-server";

/**
 * @file A warm dev tab boots the whole composed app with the control host configured: the Sites
 * resource is answered by the original host, but only after this tab's own admin session gate, and
 * with the host's credentials never leaking into the tab's replies.
 */
const WARM_KEYS = ["TOVU_DEV_WARM_SITES", "TOVU_DEV_WARM_CONTROL_URL", "TOVU_DEV_WARM_CONTROL_WORKSPACE", "TOVU_DISABLE_DEV_TLS", "TOVU_SITE_DIR"] as const;
const PREVIEW = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 7]);
type Seen = { method: string | undefined; url: string | undefined; cookie: string | undefined; body: string };

async function listen(t: import("node:test").TestContext, server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  return `http://localhost:${(server.address() as { port: number }).port}`;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/** The original dev host: answers the Sites management API, recording what it was sent. */
function hostServer(seen: Seen[]): Server {
  return createServer(async (req, res) => {
    // The dev host advertises localhost even though the loopback transport dials a numeric address.
    const admission = localAccess.check({
      boundOrigin: `http://localhost:${req.socket.localPort}`, remoteAddress: req.socket.remoteAddress,
      rawHeaders: req.rawHeaders, allowSameOrigin: true, expectsJson: req.method === "POST",
    });
    if (!admission.ok) {
      res.writeHead(admission.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: admission.code }));
      return;
    }
    seen.push({ method: req.method, url: req.url, cookie: req.headers.cookie, body: await readBody(req) });
    res.setHeader("set-cookie", "host_session=must-not-reach-the-child; Path=/");
    if (req.url?.endsWith("/other/preview")) { res.setHeader("content-type", "image/png"); res.end(PREVIEW); return; }
    if (req.url?.endsWith("/untyped/preview")) { res.end(PREVIEW); return; }
    res.statusCode = req.method === "POST" ? 202 : 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url?.includes("?catalog=missing")
      ? { currentSite: { name: "host" } }
      : { sites: [{ name: "host", active: true }, { name: "other", active: false }], currentSite: { name: "host" } }));
  });
}

/** Boot the composed app as a warm child of the host at `hostUrl`; returns the child's Sites URL. */
async function bootWarmChild(t: import("node:test").TestContext, hostUrl: string): Promise<{ childUrl: string; sites: string; binding: object }> {
  const saved = Object.fromEntries(WARM_KEYS.map(key => [key, process.env[key]]));
  const siteDir = mkdtempSync(path.join(tmpdir(), "warm-site-control-"));
  t.after(() => {
    for (const key of WARM_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    rmSync(siteDir, { recursive: true, force: true });
  });
  Object.assign(process.env, { TOVU_DEV_WARM_SITES: "1", TOVU_DEV_WARM_CONTROL_URL: hostUrl, TOVU_DEV_WARM_CONTROL_WORKSPACE: "host-ws", TOVU_DISABLE_DEV_TLS: "1", TOVU_SITE_DIR: siteDir });
  const deps = createRouteDeps();
  const childUrl = await startTestServer(await createApp(deps), t);
  return { childUrl, binding: deps.siteBinding, sites: `${childUrl}/api/admin/v1/workspaces/${deps.workspaceId}/system/sites` };
}

test("a warm child serves the host's Sites management through its own session gate and re-binds the listing to itself", async (t) => {
  const seen: Seen[] = [];
  const { childUrl, sites, binding } = await bootWarmChild(t, await listen(t, hostServer(seen)));

  // The tab's own gate runs first: an anonymous caller never reaches the host.
  assert.equal((await fetch(sites)).status, 401);
  assert.equal(seen.length, 0, "the host was never reached");

  const cookie = await loginAsOwner(childUrl);
  const listing = await fetch(sites, { headers: { cookie } });
  assert.equal(listing.status, 200);
  const listed = await listing.json() as { currentSite: { name: string; listed: boolean }; sites: Array<{ name: string; active: boolean }> };
  assert.equal(listed.currentSite.listed, false, "this tab's site is not in the host's catalog");
  assert.deepEqual(listed.sites.map(site => site.active), [false, false], "the host's active flag is not copied onto the child's view");
  assert.equal(listing.headers.get("set-cookie"), null, "the host's credentials are not relayed to the tab");

  const fresh = await fetch(`${sites}?fresh=1`, { headers: { cookie } });
  assert.equal(fresh.status, 200);
  assert.equal(((await fresh.json()) as { currentSite: { listed: boolean } }).currentSite.listed, false);
  const noCatalog = await fetch(`${sites}?catalog=missing`, { headers: { cookie } });
  assert.deepEqual(await noCatalog.json(), { currentSite: { ...binding, listed: false }, sites: [] }, "a host snapshot without a site list still yields this tab's binding");

  const created = await fetch(sites, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ name: "new-site" }) });
  assert.equal(created.status, 202);
  const activated = await fetch(`${sites}/other/activate`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
  assert.equal(activated.status, 202, "an activation is relayed like any other write");
  const preview = await fetch(`${sites}/other/preview`, { headers: { cookie } });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), PREVIEW);
  const untyped = await fetch(`${sites}/untyped/preview`, { headers: { cookie } });
  assert.match(untyped.headers.get("content-type") ?? "", /^image\/png/, "a preview the host did not type is served as a PNG");
  assert.deepEqual(Buffer.from(await untyped.arrayBuffer()), PREVIEW);

  assert.deepEqual(seen.map(({ method, url }) => [method, url]), [
    ["GET", "/api/admin/v1/workspaces/host-ws/system/sites"],
    ["GET", "/api/admin/v1/workspaces/host-ws/system/sites?fresh=1"],
    ["GET", "/api/admin/v1/workspaces/host-ws/system/sites?catalog=missing"],
    ["POST", "/api/admin/v1/workspaces/host-ws/system/sites"],
    ["POST", "/api/admin/v1/workspaces/host-ws/system/sites/other/activate"],
    ["GET", "/api/admin/v1/workspaces/host-ws/system/sites/other/preview"],
    ["GET", "/api/admin/v1/workspaces/host-ws/system/sites/untyped/preview"],
  ]);
  assert.ok(seen.every(request => request.cookie === cookie), "the caller's own cookies are what the host is shown");
  assert.equal(seen.filter(request => request.method === "GET").every(request => request.body === ""), true, "a GET carries no body to the host");
  assert.deepEqual(JSON.parse(seen[3]!.body), { name: "new-site" });
});

test("a warm child preserves the host's listing refusal body", async (t) => {
  const refusal = { error: "The dev host is unavailable.", code: "SERVICE_UNAVAILABLE" };
  const host = createServer((_req, res) => {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify(refusal));
  });
  const { childUrl, sites } = await bootWarmChild(t, await listen(t, host));
  const cookie = await loginAsOwner(childUrl);

  const response = await fetch(sites, { headers: { cookie } });

  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), refusal);
});

test("a warm child whose host is unreachable answers with the safe failure copy and nothing from the request", async (t) => {
  const closed = createServer();
  const closedUrl = await listen(t, closed);
  await new Promise<void>(resolve => closed.close(() => resolve()));
  const { childUrl, sites } = await bootWarmChild(t, closedUrl);
  const cookie = await loginAsOwner(childUrl);
  const response = await fetch(sites, { headers: { cookie } });
  assert.equal(response.status, 500);
  const body = await response.json() as { code: string; error: string; errorId: string };
  assert.equal(body.code, "INTERNAL_ERROR");
  assert.match(body.error, /The dev site manager is unavailable\. Return to the original dev server\./);
  assert.match(body.errorId, /^ERR-/);
  assert.doesNotMatch(JSON.stringify(body), /ECONNREFUSED|127\.0\.0\.1|host-ws/, "the transport error and the host address stay in the server report");
});

test("an API-key caller reaches the host through the child without any cookie being invented for it", async (t) => {
  const seen: Seen[] = [];
  const { childUrl, sites } = await bootWarmChild(t, await listen(t, hostServer(seen)));
  const ownerCookie = await loginAsOwner(childUrl);
  const principal = await fetch(`${childUrl}/api/admin/v1/api-keys/principals`, {
    method: "POST", headers: { "content-type": "application/json", cookie: ownerCookie }, body: JSON.stringify({ displayName: "warm-relay-probe" }),
  });
  assert.equal(principal.status, 201);
  const principalId = ((await principal.json()) as { principal: { id: string } }).principal.id;
  const workspace = new URL(sites).pathname.split("/")[5];
  const policies = await (await fetch(`${childUrl}/api/admin/v1/workspaces/${workspace}/policies`, { headers: { cookie: ownerCookie } })).json() as { policies: Array<{ id: string; name: string }> };
  const policyId = policies.policies.find(policy => policy.name === "admin-builtin-policy")?.id;
  assert.ok(policyId, "the seeded admin policy exists");
  const issued = await fetch(`${childUrl}/api/admin/v1/api-keys`, {
    method: "POST", headers: { "content-type": "application/json", cookie: ownerCookie }, body: JSON.stringify({ principalId, label: "warm-relay-probe", policyIds: [policyId] }),
  });
  assert.equal(issued.status, 201);
  const { rawKey } = ((await issued.json()) as { apiKey: { rawKey: string } }).apiKey;

  const response = await fetch(sites, { headers: { authorization: `Bearer ${rawKey}` } });
  assert.equal(response.status, 200);
  assert.deepEqual(seen.map(({ method, url, cookie }) => [method, url, cookie]), [["GET", "/api/admin/v1/workspaces/host-ws/system/sites", ""]]);
});
