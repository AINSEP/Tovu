import { TOVU_LEGACY_MCP_ALIASES } from "#src/features/agent-plugins/mcp-host-bindings";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "#src/features/agent-plugins/identity-read-policy";
import { createTempSiteLayoutFixture, testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { recordBundledAgentPluginDigests } from "../../features/agent-plugins/lifecycle.js";
import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { createApplyConnectDefaults } from "../../features/agent-plugins/apply-connect-defaults.js";
import * as federation from "../../features/agent-plugins/federate-mcp.js";
import { findAgentPluginMcpServerDefaults } from "@jini-ai/agent-plugins/connect";
import { parseAgentPluginMcpConfig, type McpServerConfig } from "@jini-ai/agent-plugins/lifecycle";
import { createStoredExternalMcpConnectionSource } from "../external-mcp-connection-source.js";
import { InMemoryExternalMcpServerRepo } from "../../features/external-mcp/external-mcp-store.memory.js";
import { readEnabledExternalMcpConfigs, saveExternalMcpServer } from "../../features/external-mcp/external-mcp-store.js";
import { applyExternalMcpAccess } from "@jini-ai/mcp/federation/hosted";
import { agentPluginActivations } from "../../features/agent-plugins/activation-effects.js";

const siteLayouts = createTempSiteLayoutFixture({});
after(siteLayouts.cleanup);

const url = "https://mcp.example.com/mcp";
const workspaceId = "workspace";
const pluginId = "read-plugin";
async function harness() {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const clock = { nowMs: () => Date.parse("2026-10-01T12:00:00.000Z"), nowIso: () => "2026-10-01T12:00:00.000Z" };
  const deps = { repo, keyring, sealer, clock };
  await saveExternalMcpServer(deps, { workspaceId, serverId: "remote", label: "Remote", transport: "streamable_http", authMode: "none",
    enabled: true, url, command: "", args: "", allowedToolNames: "inspect", writeAllowedToolNames: "", principalId: "owner", provisionedByPluginId: pluginId });
  await saveExternalMcpServer(deps, { workspaceId, serverId: "url-only", label: "URL only", transport: "streamable_http", authMode: "none",
    enabled: true, url, command: "", args: "", allowedToolNames: "inspect", writeAllowedToolNames: "", principalId: "owner" });
  return { ...deps };
}
function servers(read: string[]): Readonly<Record<string, McpServerConfig>> {
  const parsed = parseAgentPluginMcpConfig({ value: { $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
    mcpServers: { remote: { type: "streamable-http", url } } } },
    { legacyMcpAliases: TOVU_LEGACY_MCP_ALIASES, ...TOVU_AGENT_PLUGIN_IDENTITY_READ, pluginManifest: { $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, extensions: { tovu: { mcpServers: { remote: { tovuDefaultTools: { read } } } } } } });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error("invalid fixture");
  const remote = parsed.config.servers.remote;
  assert.ok(remote && remote.type !== "stdio", "the fixture must declare a remote server");
  assert.deepEqual(remote.defaultTools?.read, read, "the fixture must contain a valid read declaration");
  return parsed.config.servers;
}

test("stored config preserves plugin provenance for roster resolution", async () => {
  const deps = await harness();
  const result = await readEnabledExternalMcpConfigs({ deps, workspaceId });
  assert.deepEqual(result.failures, []);
  assert.equal(result.configs.find((c) => c.serverId === "remote")?.provisionedByPluginId, pluginId);
});

test("read defaults match both normalized server identity and exact URL, never only URL", () => {
  assert.equal(typeof findAgentPluginMcpServerDefaults, "function", "shared endpoint-matching rule must be exported");
  const declared = servers(["inspect"]);
  assert.deepEqual(findAgentPluginMcpServerDefaults({ servers: declared, row: { serverId: "remote", url } })?.read, ["inspect"]);
  assert.equal(findAgentPluginMcpServerDefaults({ servers: declared, row: { serverId: "remote", url: "https://changed.example/mcp" } }), null);
  assert.equal(findAgentPluginMcpServerDefaults({ servers: declared, row: { serverId: "other", url } }), null);
});

test("each roster read loads the current manifest; URL-only servers never receive read metadata", async () => {
  const deps = await harness();
  let read = ["inspect"];
  const calls: unknown[] = [];
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({ ...siteLayouts.deps, ...deps, workspaceId, log: "[t05]",
    resolvePluginReadOnlyRemoteNames: async (input) => {
      const { agentPluginLayout, ...identity } = input;
      assert.equal(agentPluginLayout, siteLayouts.deps.agentPluginLayout, "the fixed fixture layout reaches manifest resolution");
      calls.push(identity);
      return new Set(findAgentPluginMcpServerDefaults({ servers: servers(read), row: input })?.read ?? []);
    },
  }));
  const first = await source.resolve();
  assert.deepEqual([...first.find((c) => c.config.connectionId === "remote")!.config.readOnlyRemoteNames!], ["inspect"]);
  assert.equal(first.find((c) => c.config.connectionId === "url-only")!.config.readOnlyRemoteNames, undefined);
  assert.deepEqual(calls, [{ workspaceId, pluginId, serverId: "remote", url }]);
  read = [];
  const next = await source.resolve();
  assert.deepEqual([...next.find((c) => c.config.connectionId === "remote")!.config.readOnlyRemoteNames!], []);
});

test("plugin resolution failure grants no read metadata and preserves the unrelated roster", async (t) => {
  t.mock.method(console, "warn", () => {});
  const deps = await harness();
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({ ...siteLayouts.deps, ...deps, workspaceId, log: "[t05]",
    resolvePluginReadOnlyRemoteNames: async () => { throw new Error("manifest unavailable"); },
  }));
  const result = await source.resolve();
  assert.deepEqual(result.map((c) => c.config.connectionId).sort(), ["remote", "url-only"]);
  assert.deepEqual(result.map((c) => c.config.readOnlyRemoteNames), [undefined, undefined]);
});

test("a read-only manifest does not enable the plugin or change grants on first sign-in", async () => {
  const deps = await harness();
  const existing = await deps.repo.findByServerId({ workspaceId, serverId: "remote" });
  assert.ok(existing);
  await deps.repo.upsert({ ...existing, enabled: false, allowedToolNames: "[]", writeAllowedToolNames: "[]" });
  const before = await deps.repo.findByServerId({ workspaceId, serverId: "remote" });
  const effects: string[] = [];
  const apply = createApplyConnectDefaults(testSiteLayoutContext({ ...siteLayouts.deps, ...deps, applyAccess: input => applyExternalMcpAccess({ ...input, repo: deps.repo, clock: deps.clock }), workspaceId, resolveServers: async () => servers(["inspect"]),
    enablePlugin: async () => { effects.push("enable"); }, notifyRosterChanged: async () => { effects.push("notify"); } }));
  await apply("remote");
  assert.deepEqual(await deps.repo.findByServerId({ workspaceId, serverId: "remote" }), before);
  assert.deepEqual(effects, []);
});


test("real manifest resolver grants only a build-seeded plugin at the exact endpoint", async () => {
  const root = siteLayouts.deps.agentPluginLayout.root;
  try {
    // Paths come from the product layout so the fixture installs where the resolver reads
    // (Layout B moved packages to <workspace>/<pluginId>/package/sha256 in 852d711e6).
    const workspaceLayout = siteLayouts.deps.agentPluginLayout.forWorkspace({ workspaceId });
    const workspaceRoot = workspaceLayout.root;
    const digest = "a".repeat(64);
    const packageRoot = path.join(workspaceLayout.pluginPackagesDir({ pluginId }), digest);
    await mkdir(packageRoot, { recursive: true });
    await writeFile(path.join(packageRoot, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: pluginId, extensions: { tovu: { mcpServers: { remote: { tovuDefaultTools: { read: ["inspect"] } } } } } }));
    await writeFile(path.join(packageRoot, "mcp.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
      mcpServers: { remote: { type: "streamable-http", url } } }));
    const input = testSiteLayoutContext({ ...siteLayouts.deps, workspaceId, pluginId, serverId: "remote", url });
    assert.deepEqual([...await federation.resolveAgentPluginReadOnlyRemoteNames(input)], [], "an arbitrary installed plugin is not an operator-reviewed bundled declaration");
    await recordBundledAgentPluginDigests({ workspaceRoot, seeded: [{ pluginId, archiveDigest: digest }] }, { now: () => new Date("2026-10-01T12:00:00.000Z") });
    assert.deepEqual([...await federation.resolveAgentPluginReadOnlyRemoteNames(input)], ["inspect"]);
    assert.deepEqual([...await federation.resolveAgentPluginReadOnlyRemoteNames(testSiteLayoutContext({ ...siteLayouts.deps, ...input, url: "https://changed.example/mcp" }))], []);
    assert.deepEqual([...await federation.resolveAgentPluginReadOnlyRemoteNames(testSiteLayoutContext({ ...siteLayouts.deps, ...input, serverId: "other" }))], []);
    await recordBundledAgentPluginDigests({ workspaceRoot, seeded: [{ pluginId, archiveDigest: "b".repeat(64) }] }, { now: () => new Date("2026-10-01T12:00:00.000Z") });
    assert.deepEqual([...await federation.resolveAgentPluginReadOnlyRemoteNames(input)], [], "a stale or missing bundled digest must not trust a different installed package");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("without an injected resolver the real manifest lookup runs and an unseeded plugin gets no read names", async () => {
  const deps = await harness();
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({ ...siteLayouts.deps, ...deps, workspaceId, log: "[t05]" }));
  const result = await source.resolve();
  assert.deepEqual([...result.find((c) => c.config.connectionId === "remote")!.config.readOnlyRemoteNames!], []);
});

for (const [name, thrown, detail] of [["an Error", new Error("manifest unavailable"), "manifest unavailable"], ["a non-Error value", "disk gone", "disk gone"]] as const) {
  test(`a plugin resolver throwing ${name} logs the server and the failure detail`, async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const deps = await harness();
    const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({ ...siteLayouts.deps, ...deps, workspaceId, log: "[t05]",
      resolvePluginReadOnlyRemoteNames: async () => { throw thrown; },
    }));
    await source.resolve();
    assert.deepEqual(warn.mock.calls.map((call) => call.arguments),
      [[`[t05] mcp-federation: plugin read declarations for 'remote' unavailable — ${detail}`]]);
  });
}

test("a roster read rejecting with a non-Error value logs it and resolves to no connections", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const deps = await harness();
  const repo = { ...deps.repo, listByWorkspaceId: () => Promise.reject("locked"), findByServerId: deps.repo.findByServerId.bind(deps.repo),
    upsert: deps.repo.upsert.bind(deps.repo), insert: deps.repo.insert.bind(deps.repo), updateIfVersion: deps.repo.updateIfVersion.bind(deps.repo), updateOAuthRuntime: deps.repo.updateOAuthRuntime.bind(deps.repo), deleteByServerId: deps.repo.deleteByServerId.bind(deps.repo),
    updateAccessIfCurrent: deps.repo.updateAccessIfCurrent.bind(deps.repo),
    tryClaimOAuthRefreshLease: deps.repo.tryClaimOAuthRefreshLease.bind(deps.repo), releaseOAuthRefreshLease: deps.repo.releaseOAuthRefreshLease.bind(deps.repo) };
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({ ...siteLayouts.deps, ...deps, repo, workspaceId, log: "[t05]" }));
  assert.deepEqual(await source.resolve(), []);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments),
    [["[t05] mcp-federation: the stored external-MCP roster could not be read, continuing without it — locked"]]);
});

test("a plugin-provisioned stdio server is never sent to manifest resolution", async () => {
  const deps = await harness();
  await saveExternalMcpServer(deps, { workspaceId, serverId: "local", label: "Local", transport: "stdio", authMode: "none",
    enabled: true, url: "", command: "node", args: "", allowedToolNames: "inspect", writeAllowedToolNames: "", principalId: "owner", provisionedByPluginId: pluginId });
  const serverIds: string[] = [];
  const source = createStoredExternalMcpConnectionSource(testSiteLayoutContext({ ...siteLayouts.deps, ...deps, workspaceId, log: "[t05]",
    resolvePluginReadOnlyRemoteNames: async (input) => { serverIds.push(input.serverId); return new Set(); },
  }));
  await source.resolve();
  assert.deepEqual(serverIds, ["remote"]);
});

test("the default activation reader removes a disabled plugin on reload and restores it when enabled", async t => {
  const layout = createTempSiteLayoutFixture({});
  t.after(layout.cleanup);
  const deps = await harness();
  const workspaceRoot = layout.deps.agentPluginLayout.forWorkspace({ workspaceId }).root;
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId, enabled: true, actor: "test-owner" });
  const manifestCalls: string[] = [];
  const source = createStoredExternalMcpConnectionSource({ ...layout.deps, ...deps, workspaceId, log: "[activation-reader]",
    resolvePluginReadOnlyRemoteNames: async input => { manifestCalls.push(input.serverId); return new Set(["inspect"]); },
  });
  assert.deepEqual((await source.resolve()).map(connection => connection.config.connectionId).sort(), ["remote", "url-only"]);
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId, enabled: false, actor: "test-owner" });
  assert.deepEqual((await source.resolve()).map(connection => connection.config.connectionId), ["url-only"]);
  assert.deepEqual(manifestCalls, ["remote"], "a disabled plugin must not be read or admitted");
  assert.equal((await deps.repo.findByServerId({ workspaceId, serverId: "remote" }))?.enabled, true,
    "activation filtering must preserve the stored connection for a later enable");
  await agentPluginActivations.setAgentPluginActivation({ workspaceRoot, pluginId, enabled: true, actor: "test-owner" });
  const restored = await source.resolve();
  assert.deepEqual(restored.map(connection => connection.config.connectionId).sort(), ["remote", "url-only"]);
  assert.deepEqual([...restored.find(connection => connection.config.connectionId === "remote")!.config.readOnlyRemoteNames!], ["inspect"]);
  assert.deepEqual(manifestCalls, ["remote", "remote"]);
  assert.deepEqual(source.failures(), []);
});
