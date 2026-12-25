import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import { createApp, createRouteDeps } from "../../app.js";
import { bootAuthenticated, loginAsBarePrincipal } from "#src/server/__tests__/helpers/http-test-server";
import { DESKTOP_SITE_TOOLS_PATH, registerDesktopSiteToolRoutes } from "../desktop-site-tools.js";
import { MCP_UI_TOOL_CALLS_PATH } from "#src/assistant/index";
import { SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { ALL_CHAT_DELETE_TOOLS } from "#src/assistant/permanent-delete-tool-gate";
import { ASSISTANT_PERMANENT_DELETES_NAMESPACE, ASSISTANT_PERMANENT_DELETES_KEY } from "#src/contracts/headless/index";
import { set as setSiteSetting } from "#src/features/settings/index";
import { toWriteServiceDeps } from "#src/server/inbound/admin-http/routes/settings/shared";
import { POST_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/post";
import type { RouteDeps } from "#src/server/routes/types";
import express from "express";
import { registerAuthRoutes } from "#src/server/inbound/admin-http/dev-auth";
import { assertRecordedIncidentId, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createAssistantByokModule } from "../assistant-byok.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";

type Grant = { id: string; expiresAt: number; runId: string; workspaceId: string };
type Site = { deps: RouteDeps; baseUrl: string; cookie: string };

async function boot({ t }: { t: test.TestContext }, _optional = {}): Promise<Site> {
  const deps = createRouteDeps();
  return { deps, ...await bootAuthenticated(createApp(deps), t) };
}

async function bootAdapter({ t, now = Date.now, ttlMs = 300_000, reporter = testToolReporter() }: {
  t: test.TestContext; now?: () => number; ttlMs?: number; reporter?: ReturnType<typeof testToolReporter>;
}, _optional = {}) {
  const deps = createRouteDeps();
  const app = express();
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  const module = createAssistantByokModule({ routeDeps: deps, reporter });
  const sessions = registerDesktopSiteToolRoutes({ app, deps, reporter, calls: module.toolSurface.daemonCalls }, { now, ttlMs });
  t.after(() => sessions.close({}));
  return { site: { deps, ...await bootAuthenticated(app, t) }, sessions, surface: module.toolSurface };
}

function post({ site, path, body, cookie = site.cookie }: {
  site: Site; path: string; body: unknown; cookie?: string;
}, _optional = {}): Promise<Response> {
  return fetch(`${site.baseUrl}${path}`, { method: "POST", headers: { cookie, origin: site.baseUrl, "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function issue({ site, runId = "desktop-run" }: { site: Site; runId?: string }, _optional = {}): Promise<Grant> {
  const res = await post({ site, path: DESKTOP_SITE_TOOLS_PATH, body: { workspaceId: site.deps.workspaceId, runId } });
  assert.equal(res.status, 201, await res.clone().text());
  assert.equal(res.headers.get("cache-control"), "no-store");
  const grant = await res.json() as Grant;
  assert.equal(grant.runId, runId);
  assert.equal(grant.workspaceId, site.deps.workspaceId);
  return grant;
}

function execute({ site, grant, toolId, input = {}, runId = grant.runId }: {
  site: Site; grant: Grant; toolId: string; input?: unknown; runId?: string;
}, _optional = {}): Promise<Response> {
  return post({ site, path: `${DESKTOP_SITE_TOOLS_PATH}/${grant.id}/executions`, body: {
    workspaceId: site.deps.workspaceId, runId, executionId: `call-${toolId}`, toolId, input,
  } });
}

function catalog({ site, grant, runId = grant.runId }: { site: Site; grant: Grant; runId?: string }, _optional = {}): Promise<Response> {
  const query = new URLSearchParams({ workspaceId: site.deps.workspaceId, runId });
  return fetch(`${site.baseUrl}${DESKTOP_SITE_TOOLS_PATH}/${grant.id}/tools?${query}`, { headers: { cookie: site.cookie, origin: site.baseUrl } });
}

test("desktop site endpoints use the real executor and audit without accepting a site-chat turn", async t => {
  const site = await boot({ t });
  const histories = t.mock.method(site.deps, "chatHistory");
  const grant = await issue({ site });
  assert.equal(grant.runId, "desktop-run");
  assert.ok(grant.expiresAt > Date.parse(site.deps.clock.nowIso()));
  const tools = await catalog({ site, grant });
  assert.equal(tools.status, 200);
  assert.match(await tools.text(), /content_read.site/);
  const response = await execute({ site, grant, toolId: "content_read.site" });
  assert.equal(response.status, 200);
  const wire = await response.text();
  assert.match(wire, /"type":"result"/);
  assert.match(wire, /"status":"completed"/);
  const sink = site.deps.toolAttemptAuditSink as unknown as { events: Array<{ phase: string; runId: string; principalId: string }> };
  const ownerId = await site.deps.ownerPrincipalId;
  assert.ok(sink.events.some(event => event.phase === "completed" && event.runId === grant.runId && event.principalId === ownerId));
  assert.ok(!await site.deps.chatRunLedger.durable!.find({ runId: grant.runId }, {}));
  assert.equal(histories.mock.callCount(), 0);
});

test("desktop streams the failed content read with its selector, code and one recorded reference", async t => {
  const incidents = createRouteIncidentReporter();
  const { site } = await bootAdapter({ t, reporter: incidents.reporter });
  const grant = await issue({ site });
  const response = await execute({ site, grant, toolId: "content_read.content_post", input: { slug: "missing-entry" } });
  assert.equal(response.status, 200);
  const line = (await response.text()).trim().split("\n").at(-1);
  assert.ok(line);
  const terminal = JSON.parse(line);
  assert.equal(incidents.reports.length, 1);
  const errorId = assertRecordedIncidentId({ report: incidents.reports[0] });
  assert.equal(terminal.type, "result");
  assert.equal(typeof terminal.result.executionId, "string");
  assert.equal(terminal.result.status, "failed");
  assert.equal(terminal.result.errorKind, "validation");
  assert.equal(terminal.result.errorCode, "CONTENT_POST_NOT_FOUND");
  assert.equal(terminal.result.errorId, errorId);
  assert.equal(terminal.result.error, `No post or page with slug missing-entry was found. (error ${errorId})`);
});

test("only the authenticated owner session may issue grants; wire identity cannot grant authority", async t => {
  const site = await boot({ t });
  const path = DESKTOP_SITE_TOOLS_PATH;
  assert.equal((await post({ site, path, body: { runId: "anonymous" }, cookie: "" })).status, 401);
  const cookie = await loginAsBarePrincipal(site.deps, site.baseUrl, { username: "desktop-bare" });
  assert.equal((await post({ site, path, body: { runId: "bare" }, cookie })).status, 403);
  assert.equal((await post({ site, path, body: { runId: "forged", workspaceId: "foreign" } })).status, 403);
  const forged = await post({ site, path, body: { workspaceId: site.deps.workspaceId, runId: "forged",
    principal: { id: "bare-desktop-bare", toolAccess: "read-only" } } });
  assert.equal(forged.status, 201, "a wire principal is ignored in favor of the authenticated owner");
  const grant = await forged.json() as Grant;
  const wire = await (await execute({ site, grant, toolId: "content_read.site" })).text();
  assert.match(wire, /"status":"completed"/);
});

test("catalog, execution and revocation are bound to the issued run", async t => {
  const site = await boot({ t });
  const grant = await issue({ site });
  assert.equal((await catalog({ site, grant, runId: "other-run" })).status, 403);
  assert.equal((await execute({ site, grant, runId: "other-run", toolId: "content_read.site" })).status, 403);
  const query = new URLSearchParams({ workspaceId: site.deps.workspaceId, runId: grant.runId });
  const revoke = await fetch(`${site.baseUrl}${DESKTOP_SITE_TOOLS_PATH}/${grant.id}?${query}`, { method: "DELETE", headers: { cookie: site.cookie, origin: site.baseUrl } });
  assert.equal(revoke.status, 204);
  assert.equal((await catalog({ site, grant })).status, 403);
  assert.equal((await execute({ site, grant, toolId: "content_read.site" })).status, 403);
});

test("a grant does not bypass the site's permanent-delete policy", async t => {
  const site = await boot({ t });
  const grant = await issue({ site });
  const listed = await catalog({ site, grant });
  assert.doesNotMatch(await listed.text(), /"id":"trash_purge_item"/);
  const response = await execute({ site, grant, toolId: "trash_purge_item", input: { trashItemId: "must-survive" } });
  assert.match(await response.text(), /"type":"throw"|"status":"(?:denied|failed)"/);
});

test("owner logout and foreign browser origins cannot use a live grant", async t => {
  const site = await boot({ t });
  const grant = await issue({ site });
  const query = new URLSearchParams({ workspaceId: site.deps.workspaceId, runId: grant.runId });
  const path = `${site.baseUrl}${DESKTOP_SITE_TOOLS_PATH}/${grant.id}/tools?${query}`;
  const foreign = await fetch(path, { headers: { cookie: site.cookie, origin: "https://foreign.example" } });
  assert.equal(foreign.status, 403);
  const logout = await post({ site, path: "/api/admin/v1/auth/logout", body: {} });
  assert.equal(logout.status, 200);
  assert.equal((await catalog({ site, grant })).status, 401);
  assert.equal((await execute({ site, grant, toolId: "content_read.site" })).status, 401);
});

test("expired and shutdown grants fail closed using the same owner-session authentication", async t => {
  let time = Date.now();
  const { site, sessions } = await bootAdapter({ t, now: () => time, ttlMs: 1000 });
  const expired = await issue({ site });
  time += 1000;
  assert.equal((await catalog({ site, grant: expired })).status, 403);
  assert.equal((await execute({ site, grant: expired, toolId: "content_read.site" })).status, 403);
  const live = await issue({ site, runId: "live-before-shutdown" });
  await sessions.close({});
  assert.equal((await catalog({ site, grant: live })).status, 403);
});

test("desktop federation, frontend controls and tools added after issuance cannot enter a grant", async t => {
  const { site, surface } = await bootAdapter({ t });
  let calls = 0;
  for (const descriptor of [
    { id: "mcp__desktop_probe__list", metadata: { mcpSource: { id: "tovu-desktop", host: "127.0.0.1" } } },
    { id: "page.desktop_probe" },
  ]) surface.registry.register({ descriptor, policy: { authorize: () => "allow" }, handler: async () => { calls++; return {}; } });
  const grant = await issue({ site });
  surface.registry.register({ descriptor: { id: "desktop_late_tool" },
    policy: { authorize: () => "allow" }, handler: async () => { calls++; return {}; } });
  const listed = await catalog({ site, grant });
  assert.doesNotMatch(await listed.text(), /mcp__desktop_probe__list|page.desktop_probe|desktop_late_tool/);
  for (const toolId of ["mcp__desktop_probe__list", "page.desktop_probe", "desktop_late_tool"]) {
    assert.match(await (await execute({ site, grant, toolId })).text(), /"type":"throw"/);
  }
  assert.equal(calls, 0);
});

async function seedPurge({ site }: { site: Site }, _optional = {}): Promise<string> {
  const deps = site.deps;
  await Promise.all([deps.identityReady, deps.settingsUiTabsReady]);
  await setSiteSetting({ deps: toWriteServiceDeps(deps), input: {
    namespace: ASSISTANT_PERMANENT_DELETES_NAMESPACE, key: ASSISTANT_PERMANENT_DELETES_KEY,
    scope: "workspace", value: ALL_CHAT_DELETE_TOOLS, workspaceId: deps.workspaceId,
    authWorkspaceId: deps.workspaceId, callerPrincipalId: await deps.ownerPrincipalId,
  } });
  await deps.postRepo.save({ id: "desktop-purge", workspaceId: deps.workspaceId, title: "Desktop purge", slug: "desktop-purge",
    bodyJson: { type: "doc", content: [] }, bodyFormat: "doc", bodyHtml: null, status: "draft", kind: "post", updatedAt: deps.clock.nowIso(), version: 1 });
  assert.equal((await deps.trash.trash({ workspaceId: deps.workspaceId, entityType: POST_ENTITY_TYPE, entityId: "desktop-purge",
    actor: { principalId: "seed" }, display: { title: "Desktop purge" }, at: deps.clock.nowIso(), expectedVersion: 1 })).ok, true);
  const rows = await deps.trash.list({ workspaceId: deps.workspaceId, now: deps.clock.nowIso(), limit: 50 });
  const id = rows.items.find(item => item.entityId === "desktop-purge")?.id;
  assert.ok(id);
  return id;
}

async function readSurface({ response }: { response: Response }, _optional = {}) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false, "execution must park and emit its approval surface");
    buffer += decoder.decode(chunk.value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines.filter(Boolean)) {
      const value = JSON.parse(line) as { type: string; emission?: unknown };
      if (value.type === "surface") return { reader, buffer, emission: value.emission };
      assert.notEqual(value.type, "result", "a gated write cannot complete before approval");
    }
  }
}

test("desktop approval surfaces use the site's existing confirmation store and audit", { timeout: 20_000 }, async t => {
  const site = await boot({ t });
  const trashItemId = await seedPurge({ site });
  const grant = await issue({ site });
  const response = await execute({ site, grant, toolId: "trash_purge_item", input: { trashItemId } });
  assert.equal(response.status, 200);
  const { reader, buffer, emission } = await readSurface({ response });
  t.after(() => reader.cancel().catch(() => undefined));
  const exchangeId = /__exchangeId\\*":\\*"([^"\\]+)/.exec(JSON.stringify(emission))?.[1];
  assert.ok(exchangeId, "approval remains redeemable through the site surface exchange");
  const redeem = await post({ site, path: MCP_UI_TOOL_CALLS_PATH, body: {
    toolName: "trash_purge_item", params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, decision: "confirm" },
  } });
  assert.equal(redeem.status, 202);
  let terminal = buffer;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) terminal += new TextDecoder().decode(chunk.value);
  assert.match(terminal, /"status":"completed"/);
  const remaining = await site.deps.trash.list({ workspaceId: site.deps.workspaceId, now: site.deps.clock.nowIso(), limit: 50 });
  assert.equal(remaining.items.some(item => item.id === trashItemId), false);
});

test("revoking a desktop grant cancels a pending site approval and preserves its trash row", { timeout: 20_000 }, async t => {
  const site = await boot({ t });
  const trashItemId = await seedPurge({ site });
  const grant = await issue({ site });
  const response = await execute({ site, grant, toolId: "trash_purge_item", input: { trashItemId } });
  const { reader, buffer } = await readSurface({ response });
  t.after(() => reader.cancel().catch(() => undefined));
  const query = new URLSearchParams({ workspaceId: site.deps.workspaceId, runId: grant.runId });
  const revoked = await fetch(`${site.baseUrl}${DESKTOP_SITE_TOOLS_PATH}/${grant.id}?${query}`, {
    method: "DELETE", headers: { cookie: site.cookie, origin: site.baseUrl },
  });
  assert.equal(revoked.status, 204);
  let terminal = buffer;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) terminal += new TextDecoder().decode(chunk.value);
  assert.doesNotMatch(terminal, /"status":"completed"/);
  const remaining = await site.deps.trash.list({ workspaceId: site.deps.workspaceId, now: site.deps.clock.nowIso(), limit: 50 });
  assert.equal(remaining.items.some(item => item.id === trashItemId), true);
  const sink = site.deps.toolAttemptAuditSink as unknown as { events: Array<{ phase: string; runId: string }> };
  assert.ok(sink.events.some(event => event.phase === "cancelled" && event.runId === grant.runId));
});
