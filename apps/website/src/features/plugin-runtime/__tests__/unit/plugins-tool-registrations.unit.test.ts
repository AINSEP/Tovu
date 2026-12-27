import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import { AgentPluginLinkedError } from "../../../agent-plugins/provider-plugin-link.js";
import { ToolInputError } from "@jini-ai/core";
import { AgentPluginActivationsUnreadableError, AgentPluginNotInstalledError } from "@jini-ai/agent-plugins/lifecycle";
import type { PluginConflict } from "@jini-ai/core/contracts/site/plugins-host";

import type { AgentPluginLayout } from "@jini-ai/core/contracts/headless/plugin-host";
import type { AssistantToolRegistryDeps } from "../../../../assistant/tool-registrations.js";
import { toAssistantRegistryDeps } from "../../../../assistant/__tests__/fixtures/registry-deps.js";
import { createRouteDeps } from "../../../../server/runtime/composition/app.js";
import { contributePluginsTools, pluginsDerivedRisk, type PluginsToolDeps } from "../../tool-registrations.js";
import { pluginApprovalIdentity } from "@jini-ai/plugins/host/tools";
import { bindPluginApprovalIdentity } from "../../host-tool-binding.js";
import { ABANDONED_NOTE, PLUGIN_ID, WORKSPACE_ID, answerCard, approveEnable, context, harness, installedAgentPlugin, noDialog, siteRecord } from "../fixtures/plugins-tool-harness.js";

/**
 * @file The Plugins tool handlers' remaining boundaries: `plugins_list`'s per-plugin conflicts, the
 * uninstall run cancelled after approval, the Agent Plugin approval identity's order independence,
 * and the contributor seam's host binding.
 */

test("plugins_list attaches each plugin's own conflicts and an empty list to plugins without one", async () => {
  const conflict: PluginConflict = { kind: "hook", key: "content.entry.beforeSave", heldBy: "other", heldByName: "Other", heldKey: "content.entry.beforeSave" };
  const h = harness({
    discovery: () => [siteRecord(), siteRecord({ id: "quiet", name: "Quiet" })],
    initialRows: [PLUGIN_ID, 'quiet'].map(pluginId => ({ pluginId, workspaceId: WORKSPACE_ID, version: '1.0.0', enabled: true, updatedAt: '2026-11-04T00:00:00.000Z' })),
    listPluginConflicts: async () => new Map([[PLUGIN_ID, [conflict]]]),
  });
  const result = await h.tool("plugins_list").handler(context({}), {}) as { plugins: Array<{ id: string; conflicts: readonly PluginConflict[] }> };
  assert.deepEqual(result.plugins.map(({ id, conflicts }) => [id, conflicts]), [[PLUGIN_ID, [conflict]], ["quiet", []]]);
});

test("plugins_uninstall: a run cancelled during the post-approval re-check returns abandoned and removes nothing", async () => {
  const controller = new AbortController();
  const removed: string[] = [];
  const h = harness({
    authorize: (call) => { if (call === 2) controller.abort(); return true; },
    removePlugin: async ({ id }) => { removed.push(id); return { ok: true, version: null }; },
  });
  const { outcome } = await answerCard({ tool: h.tool("plugins_uninstall"), surfaceExchanges: h.surfaceExchanges, input: { family: "site-runtime", pluginId: PLUGIN_ID }, decision: "confirm", signal: controller.signal });
  assert.deepEqual(await outcome, { uninstalled: false, cancelled: false, reason: "abandoned", note: ABANDONED_NOTE });
  assert.deepEqual(removed, []);
});

test("an Agent Plugin's approval identity covers every installed digest, independent of listing order", async () => {
  const older = installedAgentPlugin({ version: "1.0.0", archiveDigest: "b".repeat(64) });
  const newer = installedAgentPlugin({ version: "2.0.0", archiveDigest: "c".repeat(64) });
  const unrelated = installedAgentPlugin({ pluginId: "other", version: "9.0.0" });
  const identity = async (installed: readonly ReturnType<typeof installedAgentPlugin>[]) =>
    pluginApprovalIdentity({ deps: bindPluginApprovalIdentity({ deps: harness({ agentHost: { listInstalled: async () => installed } }).deps }), request: { family: "agent-plugin", pluginId: "higgsfield" } });
  const forward = await identity([older, unrelated, newer]);
  const reversed = await identity([newer, older]);
  const onlyOlder = await identity([older]);
  assert.equal(forward.key, reversed.key);
  assert.notEqual(forward.key, onlyOlder.key, "a new digest is a new identity");
  assert.deepEqual([forward.version, forward.label, forward.discovery], ["1.0.0, 2.0.0", "higgsfield", undefined]);
});

test("an unversioned Agent Plugin digest still changes the identity but is left out of the shown version", async () => {
  const versioned = installedAgentPlugin({ version: "1.0.0", archiveDigest: "b".repeat(64) });
  const unversioned = installedAgentPlugin({ version: undefined, archiveDigest: "d".repeat(64) });
  const identity = async (installed: readonly ReturnType<typeof installedAgentPlugin>[]) =>
    pluginApprovalIdentity({ deps: bindPluginApprovalIdentity({ deps: harness({ agentHost: { listInstalled: async () => installed } }).deps }), request: { family: "agent-plugin", pluginId: "higgsfield" } });
  const both = await identity([versioned, unversioned]);
  assert.notEqual(both.key, (await identity([versioned])).key);
  assert.equal(both.version, "1.0.0");
});

test("approval identity refuses an Agent Plugin that is not installed and a site plugin missing from discovery, by name", async () => {
  const agent = pluginApprovalIdentity({ deps: bindPluginApprovalIdentity({ deps: harness({ agentHost: { listInstalled: async () => [installedAgentPlugin({ pluginId: "other" })] } }).deps }), request: { family: "agent-plugin", pluginId: "higgsfield" } });
  await assert.rejects(agent, (error: unknown) => error instanceof ToolInputError && error.message === "Agent Plugin 'higgsfield' is not installed");
  const site = pluginApprovalIdentity({ deps: bindPluginApprovalIdentity({ deps: harness({ discovery: () => [siteRecord({ id: "quiet", name: "Quiet" })] }).deps }), request: { family: "site-runtime", pluginId: "ghost-plugin" } });
  await assert.rejects(site, (error: unknown) => error instanceof ToolInputError && error.message === "plugin 'ghost-plugin' was not found in the current discovery snapshot");
});

/** The composed assistant registry deps with this harness's Plugins ports laid over them, minus any
 *  bound host. The composed clock is kept: other domains in the registry need its `nowIso`. */
function registryDepsWithoutHost(deps: PluginsToolDeps): Omit<AssistantToolRegistryDeps, "pluginHost"> & Pick<PluginsToolDeps, "providerFaces"> {
  const base = toAssistantRegistryDeps({ routeDeps: createRouteDeps() });
  const { pluginHost: _composedHost, ...composed } = { ...base, ...deps, clock: base.clock };
  return composed;
}

test("the contributor uses the plugin host supplied through its dependency bag", async () => {
  let listings = 0;
  const { deps, surfaceExchanges } = harness({ agentHost: { listInstalled: async () => { listings++; return []; } } });
  const host = deps.pluginHost;
  assert.ok(host, "the harness binds a plugin host");
  const contributor = contributePluginsTools();
  assert.deepEqual([contributor.domain, contributor.risk], ["plugins", pluginsDerivedRisk]);
  const registrations = contributor.build({ ...registryDepsWithoutHost(deps), pluginHost: host }, { surfaceExchanges });
  assert.deepEqual(registrations.map(registration => registration.descriptor.id).sort(), ["plugins_list", "plugins_set_enabled", "plugins_uninstall"]);
  const list = registrations.find(registration => registration.descriptor.id === "plugins_list");
  assert.ok(list);
  await list.handler(context({}), {});
  assert.equal(listings, 1, "the supplied host owns Agent Plugin discovery");
});

test("with no host bound, an Agent Plugin operation is an explicit refusal", async () => {
  const { deps, surfaceExchanges } = harness();
  const uninstall = contributePluginsTools().build(registryDepsWithoutHost(deps), { surfaceExchanges }).find((registration) => registration.descriptor.id === "plugins_uninstall");
  assert.ok(uninstall, "plugins_uninstall is registered without a bound host");
  await assert.rejects(uninstall.handler(context({ family: "agent-plugin", pluginId: "higgsfield" }), {}),
    (error: unknown) => error instanceof ToolInputError && error.message === "The host does not provide agent-plugin lifecycle operations.");
});

/** A layout whose only reachable member is this workspace's root. */
function layoutAt(root: string): AgentPluginLayout {
  const unread = (): string => assert.fail("only the workspace root is read");
  return {
    root: "/fake", workspacesDir: "/fake/ws",
    forWorkspace: ({ workspaceId }) => ({ root: `${root}/${workspaceId}`, packages: "", staging: "", pluginRootDir: unread, pluginPackagesDir: unread, pluginMemoryDir: unread, pluginDataDir: unread }),
  };
}

test("injected Agent Plugin owners are used in place of the host capability, scoped to this workspace's root and layout", async () => {
  const calls: unknown[] = [];
  const layout = layoutAt("/ws-root");
  const h = harness({
    layout,
    confirmEnable: () => false,
    injected: {
      assertAgentPluginActivationsWritable: async (required) => { calls.push(["assert", required]); },
      listInstalledAgentPlugins: async ({ workspaceRoot }) => { calls.push(["list", workspaceRoot]); return [installedAgentPlugin()]; },
      setAgentPluginEnabled: async (required) => { calls.push(["set", required.enabled, required.agentPluginLayout === layout]); return { pluginId: required.pluginId, enabled: required.enabled }; },
    },
  });
  const result = await approveEnable({ h, input: { family: "agent-plugin", pluginId: "higgsfield", enabled: true } }) as { changed: boolean };
  assert.equal(result.changed, true);
  const root = `/ws-root/${WORKSPACE_ID}`;
  assert.deepEqual(calls, [["assert", { workspaceRoot: root }], ["list", root], ["list", root], ["list", root], ["set", true, true]], "host-compatibility pre-flight, identity, identity re-check");
  assert.deepEqual(h.events, ["provisionMcp:higgsfield"], "only MCP provisioning still goes through the host");
});

test("an unreadable activation record found by the injected pre-flight is a not-changed result naming the reason", async (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  const h = harness({
    layout: layoutAt("/ws-root"),
    injected: { assertAgentPluginActivationsWritable: async () => { throw new AgentPluginActivationsUnreadableError({ filePath: "/ws-root/activations.json", reason: "not JSON" }); } },
  });
  const result = await h.tool("plugins_set_enabled").handler(context({ family: "agent-plugin", pluginId: "higgsfield", enabled: true }), {});
  assert.deepEqual(result, {
    changed: false, cancelled: false, family: "agent-plugin", pluginId: "higgsfield", restartRequired: false, reason: "activations-unreadable",
    note: "Nothing changed: this workspace's Agent Plugin activation record could not be read, so 'higgsfield' was NOT enabled. Tell the user an operator has to repair activations.json first (the server log names the file and the fault); until then every Agent Plugin tool call in this workspace is refused.",
  });
  assert.equal(warn.mock.callCount(), 1);
});

const AGENT_ENABLE = { family: "agent-plugin", pluginId: "higgsfield", enabled: true } as const;

test("any other pre-flight failure propagates unchanged, before identity or card", async () => {
  const h = harness({ confirmEnable: () => true, agentHost: { assertWritable: async () => { throw new Error("activation store offline"); } } });
  await assert.rejects(h.tool("plugins_set_enabled").handler(context(AGENT_ENABLE), {}), /^Error: activation store offline$/);
  assert.deepEqual(h.events, ["assertWritable"]);
});

test("an Agent Plugin missing at the write is a ToolInputError carrying the lifecycle's message", async () => {
  const h = harness({ confirmEnable: () => false, agentHost: { setEnabled: async ({ pluginId }) => { throw new AgentPluginNotInstalledError({ pluginId }); } } });
  await assert.rejects(approveEnable({ h, input: AGENT_ENABLE }),
    (error: unknown) => error instanceof ToolInputError && error.message === "agent plugin 'higgsfield' is not installed in this workspace");
});

test("any other Agent Plugin write failure propagates unchanged and provisions nothing", async () => {
  const h = harness({ confirmEnable: () => false, agentHost: { setEnabled: async () => { throw new Error("disk full"); } } });
  await assert.rejects(approveEnable({ h, input: AGENT_ENABLE }), /^Error: disk full$/);
  assert.equal(h.events.includes("provisionMcp:higgsfield"), false);
});

test("plugins_uninstall: a confirmed uninstall of an unchanged site plugin removes it and reports what was trashed", async () => {
  const removed: string[] = [];
  const h = harness({ removePlugin: async ({ id }) => { removed.push(id); return { ok: true, version: null }; } });
  const { outcome } = await answerCard({ tool: h.tool("plugins_uninstall"), surfaceExchanges: h.surfaceExchanges, input: { family: "site-runtime", pluginId: PLUGIN_ID }, decision: "confirm" });
  const result = await outcome as { pluginId: string; trashed: unknown };
  assert.equal(result.pluginId, PLUGIN_ID);
  assert.deepEqual(Object.keys(result).sort(), ["pluginId", "trashed"]);
  assert.deepEqual(removed, [PLUGIN_ID]);
});

test("plugins_uninstall: a plugin that changed after the user confirmed is not removed, and says so", async () => {
  const removed: string[] = [];
  let scans = 0;
  const h = harness({
    discovery: () => [siteRecord(++scans > 1 ? { version: "9.9.9" } : {})],
    removePlugin: async ({ id }) => { removed.push(id); return { ok: true, version: null }; },
  });
  const { outcome } = await answerCard({ tool: h.tool("plugins_uninstall"), surfaceExchanges: h.surfaceExchanges, input: { family: "site-runtime", pluginId: PLUGIN_ID }, decision: "confirm" });
  const result = await outcome as { uninstalled: boolean; reason: string; note: string };
  assert.equal(result.uninstalled, false);
  assert.equal(result.reason, "changed-since-confirmation");
  assert.match(result.note, /Nothing was removed/);
  assert.deepEqual(removed, []);
});

test("plugins_uninstall explains why an enabled plugin cannot be removed after confirmation", async () => {
  const h = harness();
  let scans = 0;
  h.deps.discoverPlugins = async () => {
    if (++scans === 2) {
      await h.activationRepo.save({
        pluginId: PLUGIN_ID, workspaceId: WORKSPACE_ID, version: "1.0.0",
        enabled: true, updatedAt: "2026-11-04T00:00:00.000Z",
      });
    }
    return [siteRecord()];
  };

  const { outcome } = await answerCard({
    tool: h.tool("plugins_uninstall"), surfaceExchanges: h.surfaceExchanges,
    input: { family: "site-runtime", pluginId: PLUGIN_ID }, decision: "confirm",
  });
  await assert.rejects(outcome, (error: unknown) =>
    error instanceof ToolInputError && /^PLUGIN_ENABLED: .*must be disabled in every workspace/.test(error.message));
  assert.equal((await h.activationRepo.getActivation({ workspaceId: WORKSPACE_ID, pluginId: PLUGIN_ID }))?.enabled, true);
});

test("plugins_uninstall: a declined confirmation removes nothing", async () => {
  const removed: string[] = [];
  const h = harness({ removePlugin: async ({ id }) => { removed.push(id); return { ok: true, version: null }; } });
  const { outcome } = await answerCard({ tool: h.tool("plugins_uninstall"), surfaceExchanges: h.surfaceExchanges, input: { family: "site-runtime", pluginId: PLUGIN_ID }, decision: "cancel" });
  const result = await outcome as { pluginId: string; uninstalled: boolean };
  assert.equal(result.pluginId, PLUGIN_ID);
  assert.equal(result.uninstalled, false);
  assert.deepEqual(removed, []);
});

test("a plugin family outside the two systems is an input error naming both", async () => {
  const h = harness();
  await assert.rejects(Promise.resolve(h.tool("plugins_set_enabled").handler(context({ family: "other", pluginId: PLUGIN_ID, enabled: true }), {})),
    (error: unknown) => error instanceof ToolInputError && /'site-runtime'.*'agent-plugin'/s.test((error as Error).message));
});

test("plugins_list degrades its Agent Plugin half to empty on a read failure, and shows a missing version as null", async () => {
  const failing = harness({ agentHost: { listInstalled: async () => { throw new Error("disk unavailable"); } } });
  const degraded = await failing.tool("plugins_list").handler(context({}), {}) as Record<string, unknown>;
  assert.ok(JSON.stringify(degraded).includes(PLUGIN_ID), "the site half still answers");
  assert.equal(JSON.stringify(degraded).includes("higgsfield"), false);
  const skills = [{ name: "media", skillPath: "skills/media/SKILL.md" }] as unknown as ReturnType<typeof installedAgentPlugin>["skills"];
  const unversioned = harness({ agentHost: { listInstalled: async () => [installedAgentPlugin({ version: undefined, skills })] } });
  const listed = await unversioned.tool("plugins_list").handler(context({}), {});
  assert.match(JSON.stringify(listed), /"pluginId":"higgsfield","version":null,"archiveDigest":"a{64}","skills":\["media"\]/);
});

test("plugins_uninstall: a removal failure other than a changed plugin propagates unchanged", async () => {
  const failure = new Error("trash unavailable");
  const h = harness({ removePlugin: async () => { throw failure; } });
  const { outcome } = await answerCard({ tool: h.tool("plugins_uninstall"), surfaceExchanges: h.surfaceExchanges, input: { family: "site-runtime", pluginId: PLUGIN_ID }, decision: "confirm" });
  await assert.rejects(outcome, (error: unknown) => error === failure || (error instanceof Error && /trash unavailable/.test(error.message)));
});

test("an unreadable activation record on a disable says the plugin was NOT disabled", async (t) => {
  t.mock.method(console, "warn", () => undefined);
  const h = harness({
    layout: layoutAt("/ws-root"),
    injected: { setAgentPluginEnabled: async () => { throw new AgentPluginActivationsUnreadableError({ filePath: "/ws-root/activations.json", reason: "not JSON" }); } },
  });
  const result = await h.tool("plugins_set_enabled").handler(context({ family: "agent-plugin", pluginId: "higgsfield", enabled: false }), {}) as { reason: string; note: string };
  assert.equal(result.reason, "activations-unreadable");
  assert.match(result.note, /'higgsfield' was NOT disabled\./);
});

test("the injected provider link refuses a face before identity, confirmation or write", async () => {
  const failure = new AgentPluginLinkedError({ pluginId: "higgsfield", providerPluginId: "provider" });
  const calls: unknown[] = [];
  const h = harness({ confirmEnable: () => true, providerFaces: {
    linkedProvider: async (input) => { calls.push(input); return "provider"; },
    describeLinkedFace: (input) => { calls.push(input); return failure; },
  } });
  const result = await h.tool("plugins_set_enabled").handler(context(AGENT_ENABLE), { emitSurface: noDialog });
  assert.deepEqual(result, { changed: false, cancelled: false, family: "agent-plugin", pluginId: "higgsfield",
    restartRequired: false, reason: "linked", code: failure.code, providerPluginId: "provider", note: `Nothing changed. ${failure.message}` });
  assert.deepEqual(calls, [{ pluginId: "higgsfield" }, { pluginId: "higgsfield", providerPluginId: "provider" }]);
  assert.deepEqual(h.events, ["assertWritable"]);
});

test("a linked Agent Plugin uses the owner's default switch guidance before confirmation or write", async () => {
  const links: unknown[] = [];
  const h = harness({ providerFaces: {
    linkedProvider: async (input) => { links.push(input); return "image-provider"; },
  } });
  const result = await h.tool("plugins_set_enabled").handler(context(AGENT_ENABLE), { emitSurface: noDialog });
  assert.deepEqual(result, {
    changed: false, cancelled: false, family: "agent-plugin", pluginId: "higgsfield",
    restartRequired: false, reason: "linked", code: "AGENT_PLUGIN_LINKED", providerPluginId: "image-provider",
    note: "Nothing changed. 'higgsfield' is part of the 'image-provider' plugin and turns on and off with it. " +
      "Switch 'image-provider' instead: Add-Ons → Plugins, or plugins_set_enabled with family 'site-runtime' and pluginId 'image-provider'.",
  });
  assert.deepEqual(links, [{ pluginId: "higgsfield" }]);
  assert.deepEqual(h.events, ["assertWritable"]);
  assert.deepEqual(h.policyCalls, []);
  assert.equal(await h.activationRepo.getActivation({ workspaceId: WORKSPACE_ID, pluginId: "higgsfield" }), null);
});

test("no Agent Plugin is refused as not ready: a Soon one is written like any other, and a linked face is refused as linked", async () => {
  const neverAsked = async () => assert.fail("an enable never asks whether the plugin is ready");
  const plain = harness({ confirmEnable: () => false, providerFaces: { describeNotReady: neverAsked } });
  const written = await approveEnable({ h: plain, input: AGENT_ENABLE }) as { reason?: string };
  assert.notEqual(written.reason, "not-ready");
  assert.ok(plain.events.includes("setEnabled:true"), "the plugin is switched on");
  const linked = harness({ confirmEnable: () => true, providerFaces: { linkedProvider: async () => "provider", describeNotReady: neverAsked } });
  const refused = await linked.tool("plugins_set_enabled").handler(context(AGENT_ENABLE), { emitSurface: noDialog }) as { reason?: string };
  assert.equal(refused.reason, "linked");
  assert.ok(!linked.events.some(event => event.startsWith("setEnabled")), "nothing is written");
});

test("turning a plugin off writes without asking whether it is ready", async () => {
  const off = harness({ providerFaces: { describeNotReady: async () => assert.fail("turning off never asks whether the plugin is ready") } });
  await off.tool("plugins_set_enabled").handler(context({ ...AGENT_ENABLE, enabled: false }), { emitSurface: noDialog });
  assert.ok(off.events.includes("setEnabled:false"), "turning a plugin off writes setEnabled:false");
});

test("the injected classifier keeps the owner's linked-switch refusal at write time", async () => {
  const failure = new AgentPluginLinkedError({ pluginId: "higgsfield", providerPluginId: "provider" });
  const h = harness({ agentHost: { setEnabled: async () => { throw failure; } } });
  const result = await h.tool("plugins_set_enabled").handler(context({ ...AGENT_ENABLE, enabled: false }), { emitSurface: noDialog });
  assert.deepEqual(result, { changed: false, cancelled: false, family: "agent-plugin", pluginId: "higgsfield",
    restartRequired: false, reason: "linked", code: failure.code, providerPluginId: "provider", note: `Nothing changed. ${failure.message}` });
  assert.deepEqual(h.events, ["setEnabled:false"]);
});

test("an unreadable provider link is left to the existing write and provisioning path", async () => {
  const h = harness({ confirmEnable: () => false, providerFaces: { linkedProvider: async () => { throw new Error("manifest unreadable"); } } });
  const result = await approveEnable({ h, input: AGENT_ENABLE }) as { changed: boolean };
  assert.equal(result.changed, true);
  assert.deepEqual(h.events.slice(-2), ["setEnabled:true", "provisionMcp:higgsfield"]);
});

test("a lookalike linked error is not classified as the owner's safe refusal", async () => {
  const failure = Object.assign(new Error("internal failure"), { code: "AGENT_PLUGIN_LINKED", providerPluginId: "provider" });
  const h = harness({ agentHost: { setEnabled: async () => { throw failure; } } });
  await assert.rejects(h.tool("plugins_set_enabled").handler(context({ ...AGENT_ENABLE, enabled: false }), {}), (error: unknown) => error === failure);
  assert.deepEqual(h.events, ["setEnabled:false"]);
});
