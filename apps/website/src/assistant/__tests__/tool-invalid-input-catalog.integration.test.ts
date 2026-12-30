import assert from "node:assert/strict";
import test from "node:test";
import { createInMemoryEventLog, createRunLifecycle, createToolExecutor } from "@jini-ai/daemon";
import { delegatedToolExecuteRoute } from "@jini-ai/daemon/http";
import { createRouteIncidentReporter } from "../../server/__tests__/helpers/route-incident-reporter.js";
import { realToolCatalog } from "./real-tool-catalog.fixture.js";
import { dynamicToolCatalog } from "./dynamic-tool-catalog.fixture.js";
import express from "express";
import type { ToolDescriptor, ToolRegistry } from "@jini-ai/core";
import { createChatSettingsSnapshot } from "@jini-ai/daemon/chat-settings";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/observability/tool-audit/repo.memory";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { daemonRouteHost, mountJiniRoutes } from "#src/platform/express/jini-routes";
import { createScopeToolRegistry } from "#src/server/inbound/assistant/agent-daemon-scope-tools";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";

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

const wrongValueByType = new Map<string, unknown>([
  ["array", false], ["boolean", {}], ["integer", {}], ["number", {}], ["object", false], ["string", {}],
]);

/** Reach the named-argument checks as well as the executor's outer object check. */
function wrongRequiredField({ inputSchema }: ToolDescriptor): { name: string; input: Record<string, unknown> } | undefined {
  const schema = inputSchema as { required?: readonly string[]; properties?: Record<string, { type?: string }> } | undefined;
  for (const name of schema?.required ?? []) {
    const type = schema?.properties?.[name]?.type;
    const bad = type === undefined ? undefined : wrongValueByType.get(type);
    if (bad !== undefined) return { name, input: { [name]: bad } };
  }
}

test("registered first-party commands reject wrong types in named required arguments", async t => {
  const { registry, catalog, principal } = await realToolCatalog();
  t.after(() => catalog.dispose());
  const { execute } = await delegatedCalls({ registry, principal, contextRef: "invalid-required-arguments" });
  await checkRequiredFields({ registry, execute }, { allowPolicyDenial: true });
});

async function delegatedCalls({ registry, principal, contextRef }: {
  registry: ToolRegistry; principal: { id: string }; contextRef: string;
}) {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run } = await lifecycle.start({ contextRef });
  const deps = { lifecycle, toolExecutor: createToolExecutor({ registry }), resolvePrincipal: () => principal,
    toolRegistry: registry, reportInternalError: createRouteIncidentReporter().reportInternalError };
  let attempt = 0;
  const execute = (toolId: string, input: unknown) => delegatedToolExecuteRoute.handle({
    deps, input: { toolId, runId: run.id, toolUseId: `invalid-${toolId}-${++attempt}`, input },
  });
  return { lifecycle, run, execute };
}

test("invalid publishing peer selectors keep the route's reason in chat", async t => {
  const { registry, catalog, principal } = await realToolCatalog();
  t.after(() => catalog.dispose());
  const { execute } = await delegatedCalls({ registry, principal, contextRef: "invalid-publish-peer" });
  const input = { peerId: "no-such-peer", label: "Review site" };
  const result = await execute("publish_content_rename_peer", input);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, "BAD_REQUEST");
    assert.match(result.error.message, /publishing peer.*not found/i);
  }
});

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
  await checkRequiredFields({ registry, execute });
}

async function checkRequiredFields({ registry, execute }: Parameters<typeof malformedCatalog>[0], { allowPolicyDenial = false } = {}) {
  const failures: string[] = [];
  let checked = 0;
  for (const descriptor of registry.list({})) {
    const malformed = wrongRequiredField(descriptor);
    if (!malformed) continue;
    checked++;
    const result = await execute(descriptor.id, malformed.input);
    if (result.ok) failures.push(descriptor.id + ": accepted invalid " + malformed.name);
    else if (!result.error.message.trim() || !(result.error.code === "BAD_REQUEST"
      || (allowPolicyDenial && result.error.code === "TOOL_OPERATION_DENIED"))) {
      failures.push(descriptor.id + ": invalid " + malformed.name + " returned " + result.error.code);
    }
  }
  assert.ok(checked, "this catalog must include tools with named required arguments");
  assert.deepEqual(failures, [], "wrong field types must be refused with a reason");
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
  assert.ok(stream.body, "the frontend session stream has a body");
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
  assert.ok(registry.list({}).length > 1, "the registry holds the composed tools");
  const execute = await frontendBinding({ t, frontendControl, registry });
  await malformedCatalog({ registry, execute });
});

test("installed, refreshed, plugin and external tools refuse malformed calls with their reasons", { timeout: 10_000 }, async t => {
  const { registry, setPluginEnabled, installAnotherSkill } = await dynamicToolCatalog({ t });
  const { execute } = await delegatedCalls({ registry, principal: { id: "owner" }, contextRef: "extensions" });
  for (const toolId of ["agent_plugin_ui_ux_design", "skill_release_handoff", "plugin_capability_word_count",
    "p_ui_ux_design__countBookedSeats", "mcp__inventory__getStock"]) {
    assert.ok(registry.has({ toolId }), "the production extension surface registered " + toolId);
  }
  await malformedCatalog({ registry, execute });
  await setPluginEnabled(false);
  assert.equal(registry.has({ toolId: "agent_plugin_ui_ux_design" }), false);
  await setPluginEnabled(true);
  assert.ok(registry.has({ toolId: "agent_plugin_ui_ux_design" }), "the installed Agent Plugin tool is registered");
  assert.equal(registry.has({ toolId: "skill_meeting_brief" }), false);
  await installAnotherSkill();
  assert.ok(registry.has({ toolId: "skill_meeting_brief" }), "the installed skill tool is registered");
  await malformedCatalog({ registry, execute });
  for (const { toolId, input, reason } of [
    { toolId: "mcp__inventory__getStock", input: { sku: "unknown" }, reason: /sku is not a catalog identifier/ },
    { toolId: "plugin_capability_word_count", input: { postId: "missing-post" }, reason: /post.*not found/i },
  ]) {
    const result = await execute(toolId, input);
    assert.equal(result.ok, false, toolId);
    if (!result.ok) {
      assert.equal(result.error.code, "BAD_REQUEST", toolId);
      assert.match(result.error.message, reason, toolId);
    }
  }
});
