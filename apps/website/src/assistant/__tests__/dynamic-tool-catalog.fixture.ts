import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestContext } from "node:test";
import { createIssuedTokenMemories } from "@jini-ai/agent-plugins/lifecycle/tools";
import { createToolRegistry } from "@jini-ai/core";
import type { PluginDiscoveryRecord } from "@jini-ai/core/contracts/site/host-node";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { connectMcpHttpSession, createFetchMcpHttpExchange, type ResolvedFederatedConnection } from "@jini-ai/mcp/federation";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { InMemoryPluginActivationRepo } from "@jini-ai/plugins/host";
import { createTempSiteLayoutFixture } from "#src/__tests__/fixtures/site-layout-context";
import { installSupportingFilesFixture } from "#src/features/agent-plugins/__tests__/fixtures/supporting-files";
import { agentPluginActivations } from "#src/features/agent-plugins/activation-effects";
import type { AgentPluginExecutableToolHost } from "#src/features/agent-plugins/executable-tools/host-bindings";
import { WORD_COUNT_MANIFEST } from "#src/features/plugin-runtime/built-ins/word-count/index";
import { InMemoryPostRepo } from "#src/features/post/repo.memory";
import { registerInstalledExtensionTools } from "#src/server/runtime/composition/installed-extension-tools";
import { attachAssistantToolExtensions } from "../installed-extension-tools.js";
import { tovuFederationMessages } from "../mcp-federation/presets.js";

const clock = createSystemClock();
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

function executableContributions(): AgentPluginExecutableToolHost {
  return {
    loadContributions: async () => ({ items: [{
      pluginId: "ui-ux-design",
      descriptor: { name: "countBookedSeats", description: "Counts assigned places in a workshop.", effect: "read", module: "tools/booked.mjs",
        inputSchema: { type: "object", properties: { workshop: { type: "string" } }, required: ["workshop"], additionalProperties: false } },
      module: { invoke: async () => assert.fail("invalid input ran an executable plugin tool") },
    }], refusals: [] }),
    connections: { readAccount: async () => null, getAccessToken: async () => assert.fail("no account calls") },
    http: { send: async () => assert.fail("no network calls") },
    limiter: { check: async () => ({ allowed: true }) }, state: () => ({ get: async () => null }),
    apiOrigins: async () => [], issuedTokens: createIssuedTokenMemories(),
  };
}

const wordCount: PluginDiscoveryRecord = {
  id: WORD_COUNT_MANIFEST.id, name: WORD_COUNT_MANIFEST.name, version: WORD_COUNT_MANIFEST.version,
  source: "built-in", tier: WORD_COUNT_MANIFEST.tier, status: "valid", errors: [], manifest: WORD_COUNT_MANIFEST,
};

async function writeSkill({ root, slug, description }: { root: string; slug: string; description: string }) {
  const directory = path.join(root, slug);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "SKILL.md"), `---\nname: ${slug}\ndescription: ${description}\n---\n\n# Work steps\n`, "utf8");
}

/** Registers through the production extension composition. Only the remote server and executable module are fakes. */
export async function dynamicToolCatalog({ t }: { t: TestContext }, _optional = {}) {
  const plugin = await installSupportingFilesFixture({});
  t.after(plugin.cleanup);
  const site = createTempSiteLayoutFixture({});
  t.after(site.cleanup);
  const { workspaceId, agentPluginLayout } = plugin;
  const skillsRoot = site.deps.skillLayout.forWorkspace({ workspaceId }).root;
  await writeSkill({ root: skillsRoot, slug: "release-handoff", description: "Guide for transferring a finished release to the on-call team." });
  const authorize = async () => ({ allowed: true, reason: "matched" as const });
  const registry = createToolRegistry({}) as ReturnType<typeof createToolRegistry> & { refreshInstalledSkills?: () => Promise<boolean> };
  let connections = [connection];
  const surfaces = { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock,
    idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) };
  const pluginActivationRepo = new InMemoryPluginActivationRepo({ initialRows: [
    { pluginId: wordCount.id, workspaceId, version: wordCount.version, enabled: true, updatedAt: new Date(clock.nowMs()).toISOString() },
  ] });
  const { installed, federation } = attachAssistantToolExtensions({ registry, log: "[dynamic-catalog]",
    deps: { ...site.deps, workspaceId, agentPluginLayout, postRepo: new InMemoryPostRepo({}), surfaces,
      pluginActivationRepo, authorize, discoverPlugins: async () => [wordCount], agentPluginTools: executableContributions(),
      registerInstalled: registerInstalledExtensionTools,
      federation: { deps: { workspaceId, authorize }, resolveConnections: async () => connections, connect: connectFixture } },
  });
  await installed;
  await federation.start();
  t.after(async () => { connections = []; await federation.reload(); });

  const activation = { workspaceRoot: agentPluginLayout.forWorkspace({ workspaceId }).root, pluginId: "ui-ux-design", actor: "owner" };
  const setPluginEnabled = async (enabled: boolean) => {
    await agentPluginActivations.setAgentPluginActivation({ ...activation, enabled });
    await federation.reload();
  };
  const installAnotherSkill = async () => {
    await writeSkill({ root: skillsRoot, slug: "meeting-brief", description: "Gather an agenda and carry decisions forward before a meeting." });
    assert.ok(registry.refreshInstalledSkills, "the composed registry can refresh installed skills");
    await registry.refreshInstalledSkills();
  };
  return { registry, installAnotherSkill, setPluginEnabled };
}
