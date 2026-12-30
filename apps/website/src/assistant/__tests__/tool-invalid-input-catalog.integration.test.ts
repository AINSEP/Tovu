import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from "@jini-ai/daemon";
import { delegatedToolExecuteRoute } from "@jini-ai/daemon/http";
import { createRouteIncidentReporter } from "../../server/__tests__/helpers/route-incident-reporter.js";
import { realToolCatalog } from "./real-tool-catalog.fixture.js";
import express from "express";
import { createToolRegistry, type ToolRegistry } from "@jini-ai/core";
import { createChatSettingsSnapshot } from "@jini-ai/daemon/chat-settings";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { connectMcpHttpSession, createFetchMcpHttpExchange, type ResolvedFederatedConnection } from "@jini-ai/mcp/federation";
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/observability/tool-audit/repo.memory";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import { createTempSiteLayoutFixture } from "#src/__tests__/fixtures/site-layout-context";
import { InMemoryPostRepo } from "#src/features/post/repo.memory";
import { installSupportingFilesFixture } from "#src/features/agent-plugins/__tests__/fixtures/supporting-files";
import { agentPluginActivations } from "#src/features/agent-plugins/activation-effects";
import { daemonRouteHost, mountJiniRoutes } from "#src/platform/express/jini-routes";
import { registerInstalledExtensionTools } from "#src/server/runtime/composition/installed-extension-tools";
import { createScopeToolRegistry } from "#src/server/inbound/assistant/agent-daemon-scope-tools";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";
import { attachAssistantToolExtensions } from "../installed-extension-tools.js";
import { tovuFederationMessages } from "../mcp-federation/presets.js";

test("malformed input to each registered first-party tool is refused with a reason", async t => {
  const { registry, catalog, principal } = await realToolCatalog();
  t.after(() => catalog.dispose());
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef: "invalid-input-catalog" }, { runId: "invalid-input-catalog" });
  const deps = { lifecycle, toolExecutor: createToolExecutor({ registry }), resolvePrincipal: () => principal,
    toolRegistry: registry, reportInternalError: createRouteIncidentReporter().reportInternalError };
  const tools = registry.list({});
  assert.ok(tools.length > 100, "exercise the composed catalog rather than the fixture's empty state");
  const failures: string[] = [];

  for (const { id } of tools) {
    const result = await delegatedToolExecuteRoute.handle({
      deps, input: { toolId: id, runId: run.id, toolUseId: `invalid-${id}`, input: [] },
    });
    if (result.ok) {
      failures.push(`${id}: accepted an array where the tool expects arguments by name`);
      continue;
    }
    const { code, message } = result.error;
    // Schema validation follows the execution policy. A refused operation keeps its policy answer.
    if (!message.trim() || (code !== "BAD_REQUEST" && code !== "TOOL_OPERATION_DENIED")) {
      failures.push(`${id}: ${code} ${message}`);
    }
  }
  assert.deepEqual(failures, [], "each malformed call must have a caller-facing validation or policy refusal");
});


async function delegatedCalls({ registry, principal, contextRef }: {
  registry: ToolRegistry; principal: { id: string }; contextRef: string;
}) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef });
  const deps = { lifecycle, toolExecutor: createToolExecutor({ registry }), resolvePrincipal: () => principal,
    toolRegistry: registry, reportInternalError: createRouteIncidentReporter().reportInternalError };
  const execute = (toolId: string, input: unknown) => delegatedToolExecuteRoute.handle({
    deps, input: { toolId, runId: run.id, toolUseId: `invalid-${toolId}`, input },
  });
  return { lifecycle, run, execute };
}

async function malformedCatalog({ registry, execute }: {
  registry: ToolRegistry; execute: Awaited<ReturnType<typeof delegatedCalls>>["execute"];
}) {
  const failures: string[] = [];
  for (const { id } of registry.list({})) {
    const result = await execute(id, []);
    if (result.ok) {
      failures.push(`${id}: accepted an array where the tool expects arguments by name`);
      continue;
    }
    const { code, message } = result.error;
    if (!message.trim() || code !== "BAD_REQUEST") failures.push(`${id}: ${code} ${message}`);
  }
  assert.deepEqual(failures, [], "each malformed call must return a validation error with a reason");
}

async function frontendBinding({ t, frontendControl, registry }: {
  t: test.TestContext; frontendControl: ReturnType<typeof createScopeToolRegistry>["frontendControl"]; registry: ToolRegistry;
}) {
  const app = express();
  const host = daemonRouteHost({ context: { originPolicy: { isSameOrigin: () => true } }, parserLimitBytes: 1024, errors: createRouteIncidentReporter().errors });
  mountJiniRoutes({ app, routes: frontendControl.routes({ host }) });
  const base = await startTestServer(app, t);
  const url = new URL("/api/frontend-sessions/stream", base);
  for (const { id } of registry.list({})) url.searchParams.append("capability", id);
  const principal = { id: "owner" };
  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = await fetch(url, { headers: { [RUN_PRINCIPAL_HEADER]: principal.id, "x-frontend-tab-id": "tab" }, signal: controller.signal });
  assert.equal(stream.status, 200);
  assert.ok(stream.body);
  const { value } = await stream.body.getReader().read();
  const frame = new TextDecoder().decode(value);
  const data = /^data: (.*)$/m.exec(frame)?.[1];
  assert.ok(data, "the frontend session sent a binding frame");
  const attached = JSON.parse(data) as { type: string; bindToken: string };
  assert.equal(attached.type, "attached");
  const contextRef = JSON.stringify({ principalId: principal.id, frontendTabId: "tab", frontendBindToken: attached.bindToken });
  const { lifecycle, run, execute } = await delegatedCalls({ registry, principal, contextRef });
  frontendControl.bindOnStarted({ request: { contextRef }, run, lifecycle });
  return execute;
}

test("every daemon-local tool refuses malformed input when an admin tab is attached", { timeout: 5000 }, async t => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { registry, frontendControl } = createScopeToolRegistry({
    env: { TOVU_SITE_CALLBACK_ORIGIN: "http://localhost" }, siteToolToken: "",
    routeDeps: { workspaceId: "invalid-input", toolAttemptAuditSink: createInMemoryToolAttemptAuditSink() },
    surfaceExchanges, readSnapshot: () => createChatSettingsSnapshot({ agentId: "test",
      permissions: { enabled: false, capabilities: {} }, plan: { verdict: "RUN" }, isolation: "none" }),
    contextFor: () => ({}), execute: async () => assert.fail("malformed input reached browser approval"),
  });
  assert.ok(registry.list({}).length > 1);
  const execute = await frontendBinding({ t, frontendControl, registry });
  await malformedCatalog({ registry, execute });
});

const connection: ResolvedFederatedConnection = {
  config: { connectionId: "inventory", label: "Inventory", allowedToolNames: ["getStock"], readOnlyRemoteNames: new Set(["getStock"]),
    writeAllowedToolNames: [], connectTimeoutMs: 1000, callTimeoutMs: 1000, maxResultBytes: 4096, origin: { kind: "roster", admissionRevision: "stock-v1" } },
  launch: { url: "https://inventory.example.test/mcp", headers: {} },
};

function connectFixture() {
  const exchange = createFetchMcpHttpExchange({ fetch: async (_url, init) => {
    const call = JSON.parse(String(init?.body)) as { id: number; method: string };
    const result = {
      initialize: { protocolVersion: "2025-06-18", serverInfo: { name: "Inventory", version: "1" }, capabilities: { tools: {} } },
      "tools/list": { tools: [{ name: "getStock", annotations: { readOnlyHint: true },
        inputSchema: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] } }] },
    }[call.method];
    if (call.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (call.method === "tools/call") return Response.json({ jsonrpc: "2.0", id: call.id, error: { code: -32602, message: "sku is not a catalog identifier" } });
    assert.ok(result, call.method);
    return Response.json({ jsonrpc: "2.0", id: call.id, result });
  } });
  return connectMcpHttpSession({ exchange, spec: { url: "https://inventory.example.test/mcp", headers: {} },
    messages: tovuFederationMessages, requestTimeoutMs: 1000, clientInfo: { name: "test", version: "1" }, bearerToken: async () => undefined });
}

test("installed, refreshed, plugin and external tools refuse malformed calls with their reasons", { timeout: 10_000 }, async t => {
  const plugin = await installSupportingFilesFixture({});
  t.after(plugin.cleanup);
  const site = createTempSiteLayoutFixture({});
  t.after(site.cleanup);
  const { workspaceId, agentPluginLayout } = plugin;
  const authorize = async () => ({ allowed: true, reason: "matched" as const });
  const registry = createToolRegistry({});
  let connections = [connection];
  const { installed, federation } = attachAssistantToolExtensions({ registry, log: "[invalid-input]",
    deps: { ...site.deps, workspaceId, agentPluginLayout, postRepo: new InMemoryPostRepo({}),
      pluginActivationRepo: new InMemoryPluginActivationRepo(), authorize, discoverPlugins: async () => [],
      registerInstalled: registerInstalledExtensionTools,
      federation: { deps: { workspaceId, authorize }, resolveConnections: async () => connections, connect: connectFixture } },
  });
  await installed;
  await federation.start();
  t.after(async () => { connections = []; await federation.reload(); });
  const { execute } = await delegatedCalls({ registry, principal: { id: "owner" }, contextRef: "extensions" });
  const activation = { workspaceRoot: agentPluginLayout.forWorkspace({ workspaceId }).root, pluginId: "ui-ux-design", actor: "owner" };
  assert.ok(registry.has({ toolId: "agent_plugin_ui_ux_design" }));
  assert.ok(registry.has({ toolId: "mcp__inventory__getStock" }));
  await malformedCatalog({ registry, execute });
  await agentPluginActivations.setAgentPluginActivation({ ...activation, enabled: false });
  await federation.reload();
  assert.equal(registry.has({ toolId: "agent_plugin_ui_ux_design" }), false);
  await agentPluginActivations.setAgentPluginActivation({ ...activation, enabled: true });
  await federation.reload();
  assert.ok(registry.has({ toolId: "agent_plugin_ui_ux_design" }));
  await malformedCatalog({ registry, execute });
  const result = await execute("mcp__inventory__getStock", { sku: "unknown" });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, "BAD_REQUEST");
    assert.match(result.error.message, /sku is not a catalog identifier/);
  }
});
