import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runningSiteOrigins, registerLocalSitesRoutes, type LocalSitesRouteDeps } from "#src/server/runtime/composition/modules/sites";
import { createCapturingResponse, extractRouteHandler, startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { createLocalSiteSupervisor, type LocalSiteProcessPort } from "#src/platform/site-dir/local-site-supervisor";

const ROOT = "/api/admin/v1/workspaces/:workspaceId/system/sites";
function fixture() {
  let allowed = true, enabled = true, writes = 0;
  const effects: unknown[] = [];
  const processPort: LocalSiteProcessPort = { isPortFree: async () => true,
    launch: async () => ({ pid: 123, onExit() {}, ready: async () => true, terminate: async () => {}, killNow() {} }), schedule: () => () => {} };
  const supervisor = createLocalSiteSupervisor({ processPort, servingName: "owner", scheme: "https" });
  const deps: LocalSitesRouteDeps = { workspaceId: "ws", siteBinding: { name: "owner", dir: "/repo/sites/owner", dirOverridden: false, switcherCompatible: true },
    authorize: async () => ({ allowed, reason: "test" }), isSiteSwitcherEnabled: () => enabled, localSiteSupervisor: supervisor,
    siteTrash: { trash({ name }) { writes++; return { name, id: "trash-id", displayName: name }; },
      restore(input) { writes++; effects.push(["restore", input]); }, remove(input) { writes++; effects.push(["remove", input]); } } };
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.principal = { id: "operator" }; next(); });
  registerLocalSitesRoutes({ errors: createRouteIncidentReporter().errors, app, deps });
  async function request(suffix: string, name: string, body: object = {}, workspaceId = "ws") {
    const handler = extractRouteHandler(app, "post", ROOT + suffix);
    const { res, capture } = createCapturingResponse(); res.locals.principal = { id: "operator" };
    await handler({ params: { workspaceId, name }, body }, res);
    return capture;
  }
  async function requestWithParams(suffix: string, params: Record<string, string>, body: object) {
    const handler = extractRouteHandler(app, "post", ROOT + suffix);
    const { res, capture } = createCapturingResponse(); res.locals.principal = { id: "operator" };
    await handler({ params, body }, res);
    return capture;
  }
  return { app, deps, effects, request, requestWithParams, supervisor, writes: () => writes, deny: () => { allowed = false; }, disable: () => { enabled = false; } };
}

for (const action of ["restore", "delete"] as const) {
  test(`Trash ${action} forwards the exact bound base and item id through HTTP`, async t => {
    const f = fixture();
    const origin = await startTestServer(f.app, t);
    const id = "alpha--00000000-0000-0000-0000-000000000000";
    const response = await fetch(`${origin}/api/admin/v1/workspaces/ws/system/sites/trash/${id}/${action}`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(action === "delete" ? { checked: true, confirmed: true } : {}),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.deepEqual(f.effects, action === "delete"
      ? [["remove", { base: "/repo", id, checked: true, confirmed: true }]]
      : [["restore", { base: "/repo", id }]]);
    assert.equal(f.writes(), 1);
    assert.deepEqual(f.supervisor.list(), []);
  });
}
test("local routes enforce workspace/auth/capability before process and folder effects", async () => {
  const f = fixture();
  assert.equal((await f.request("/:name/start", "alpha", {}, "wrong")).statusCode, 404);
  f.deny(); assert.equal((await f.request("/:name/start", "alpha")).statusCode, 403);
  assert.deepEqual(f.supervisor.list(), []);
  f.disable(); assert.equal((await f.request("/:name/trash", "alpha", { confirmed: true })).statusCode, 403);
  assert.equal(f.writes(), 0);
});
test("delete refuses serving, starting/running, unconfirmed and malformed names", async () => {
  const f = fixture();
  assert.equal((await f.request("/:name/trash", "owner", { confirmed: true })).statusCode, 409);
  assert.equal((await f.request("/:name/start", "alpha")).statusCode, 200);
  assert.equal((await f.request("/:name/trash", "alpha", { confirmed: true })).statusCode, 409);
  assert.equal((await f.request("/:name/stop", "alpha")).statusCode, 200);
  assert.equal((await f.request("/:name/trash", "alpha")).statusCode, 400);
  assert.equal((await f.request("/:name/trash", "../alpha", { confirmed: true })).statusCode, 400);
  assert.equal(f.writes(), 0);
  assert.equal((await f.request("/:name/trash", "alpha", { confirmed: true })).statusCode, 200);
  assert.equal(f.writes(), 1);
});

test("Trash permanent removal requires explicit checkbox and confirm even for an authorized caller", async () => {
  const app = express(); let removed = false;
  const processPort: LocalSiteProcessPort = { isPortFree: async () => true, launch: async () => { throw new Error("no launch"); }, schedule: () => () => {} };
  const localSiteSupervisor = createLocalSiteSupervisor({ processPort, servingName: "owner", scheme: "http" });
  registerLocalSitesRoutes({ errors: createRouteIncidentReporter().errors, app, deps: { workspaceId: "ws", siteBinding: { name: "owner", dir: "/repo/sites/owner", dirOverridden: false, switcherCompatible: true },
    authorize: async () => ({ allowed: true, reason: "owner" }), isSiteSwitcherEnabled: () => true, localSiteSupervisor,
    siteTrash: { trash() { throw new Error("unused"); }, restore() {}, remove() {
      // Confirmation belongs to the route and directory owner; this fake records only the effect.
      removed = true;
    } } } });
  const handler = extractRouteHandler(app, "post", ROOT + "/trash/:id/delete");
  for (const [checked, confirmed] of [[false, true], [true, false], [true, true]]) {
    const { res, capture } = createCapturingResponse(); res.locals.principal = { id: "owner" };
    await handler({ params: { workspaceId: "ws", id: "alpha--00000000-0000-0000-0000-000000000000" }, body: { confirmed, checked } }, res);
    assert.equal(capture.statusCode, checked && confirmed ? 200 : 400);
    assert.equal(removed, checked && confirmed);
  }
});

test("a request without its :name/:id param reaches the effect as an empty name and is refused, never acted on (direct handler call)", async () => {
  const f = fixture();
  for (const [suffix, body] of [["/:name/start", {}], ["/:name/stop", {}], ["/:name/trash", { confirmed: true }],
    ["/trash/:id/restore", {}], ["/trash/:id/delete", { checked: true, confirmed: true }]] as const) {
    const capture = await f.requestWithParams(suffix, { workspaceId: "ws" }, body);
    assert.deepEqual(capture, { statusCode: 400, jsonBody: { code: "VALIDATION_ERROR", error: "VALIDATION_ERROR" } }, suffix);
  }
  assert.deepEqual(f.supervisor.list(), []);
  assert.equal(f.writes(), 0);
});

test("without an injected siteTrash the routes use the real site-trash module against the bound base", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "local-sites-default-trash-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const processPort: LocalSiteProcessPort = { isPortFree: async () => true, launch: async () => { throw new Error("no launch"); }, schedule: () => () => {} };
  const app = express();
  registerLocalSitesRoutes({ errors: routeErrors, app, deps: { workspaceId: "ws",
    siteBinding: { name: "owner", dir: path.join(tmp, "sites", "owner"), dirOverridden: false, switcherCompatible: true },
    authorize: async () => ({ allowed: true, reason: "owner" }), isSiteSwitcherEnabled: () => true,
    localSiteSupervisor: createLocalSiteSupervisor({ processPort, servingName: "owner", scheme: "http" }) } });
  const handler = extractRouteHandler(app, "post", ROOT + "/trash/:id/restore");
  const { res, capture } = createCapturingResponse(); res.locals.principal = { id: "owner" };
  await handler({ params: { workspaceId: "ws", id: "alpha--00000000-0000-0000-0000-000000000000" }, body: {} }, res);
  assert.deepEqual(capture, { statusCode: 404, jsonBody: { code: "SITE_NOT_FOUND", error: "SITE_NOT_FOUND" } });
});

test("Sites lifecycle tools preserve host, running-site and restore-conflict guards", async () => {
  const f = fixture();
  const { bindSitesAdminTools } = await import("#src/server/runtime/composition/modules/sites");
  const { buildSitesAdminRegistrations } = await import("#src/features/sites/tool-registrations");
  const { LocalSiteError } = await import("#src/platform/site-dir/index");
  let host = false;
  const deps = { ...f.deps, get localSiteSupervisor() { return host ? f.supervisor : undefined; },
    siteTrash: { ...f.deps.siteTrash!, restore() { throw new LocalSiteError({ code: "SITE_ALREADY_EXISTS" }); } } };
  const tools = buildSitesAdminRegistrations({ deps: bindSitesAdminTools({ deps }, { supervisorForHost: () => undefined }), surfaces: {} as never });
  const call = (id: string, input: unknown) => tools.find(tool => tool.descriptor.id === id)!.handler({
    executionId: "e", run: { id: "r" }, principal: { id: "operator" }, input, signal: new AbortController().signal,
  });
  await assert.rejects(call("sites_start_site", { name: "alpha" }), /SITE_HOST_UNAVAILABLE/);
  host = true;
  await call("sites_start_site", { name: "alpha" });
  await assert.rejects(call("sites_trash_site", { name: "alpha" }), /SITE_RUNNING/);
  await call("sites_stop_site", { name: "alpha" });
  assert.deepEqual(await call("sites_trash_site", { name: "alpha" }), { site: { id: "trash-id", name: "alpha", displayName: "alpha" } });
  await assert.rejects(call("sites_restore_site", { id: "alpha--00000000-0000-0000-0000-000000000000" }), /SITE_ALREADY_EXISTS/);
});

test("screenshots follow the supervisor's running peers and never grant a daemon or external port", () => {
  const { deps, supervisor, disable } = fixture();
  const peer = { name: "peer", status: "running" as const, port: 4411, daemonPort: 4412, pid: 1, adminUrl: "https://localhost:4411/admin/" };
  supervisor.list = () => [
    peer, { ...peer, name: "owner", port: 4413, adminUrl: "https://localhost:4413/admin/" },
    { ...peer, status: "starting" }, { ...peer, status: "crashed" }, { ...peer, external: true },
    { ...peer, adminUrl: "https://localhost:4412/admin/" }, { ...peer, adminUrl: "https://example.org:4411/admin/" },
    { ...peer, port: null }, { ...peer, adminUrl: null },
  ];
  const read = () => runningSiteOrigins({ deps });
  assert.deepEqual(read(), ["https://localhost:4411"]);
  supervisor.list = () => [{ ...peer, status: "stopped" }];
  assert.deepEqual(read(), []);
  supervisor.list = () => [{ ...peer, port: 4415, adminUrl: "http://localhost:4415/admin/" }];
  assert.deepEqual(read(), ["http://localhost:4415"]);
  disable();
  assert.deepEqual(read(), []);
});
