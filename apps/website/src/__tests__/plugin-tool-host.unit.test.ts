import assert from "node:assert/strict";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { createTempSiteLayoutFixture } from "./fixtures/site-layout-context.js";
import { buildPluginsRegistrations, contributePluginsTools, type PluginsToolDeps } from "./support/plugin-tool-host.js";
import { context, harness, installedAgentPlugin, WORKSPACE_ID } from "../features/plugin-runtime/__tests__/fixtures/plugins-tool-harness.js";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";

function isolatePluginEnvironment({ t }: { t: TestContext }, { override = false } = {}) {
  const fixture = createTempSiteLayoutFixture({});
  const previous = { TOVU_SITE_DIR: process.env.TOVU_SITE_DIR, TOVU_AGENT_PLUGINS_DIR: process.env.TOVU_AGENT_PLUGINS_DIR };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fixture.cleanup();
  });
  process.env.TOVU_SITE_DIR = fixture.siteDir;
  if (override) process.env.TOVU_AGENT_PLUGINS_DIR = path.join(fixture.siteDir, "plugin-override");
  else delete process.env.TOVU_AGENT_PLUGINS_DIR;
  return fixture;
}

async function listPlugins(
  { deps, surfaces }: { deps: PluginsToolDeps; surfaces: AssistantSurfaceDeps },
  { contributor = false } = {},
) {
  const registrations = contributor ? contributePluginsTools().build(deps, surfaces) : buildPluginsRegistrations(deps, surfaces);
  const registration = registrations.find(({ descriptor }) => descriptor.id === "plugins_list");
  assert.ok(registration, "the test adapter must wire plugins_list");
  return await registration.handler(context({}), {}) as { agentPlugins: unknown[] };
}

test("the plugin contributor preserves an injected layout and serves the injected host's installed plugins", async (t) => {
  const fixture = isolatePluginEnvironment({ t }, { override: true });
  const h = harness({ layout: fixture.deps.agentPluginLayout, agentHost: {
    listInstalled: async () => [installedAgentPlugin({ pluginId: "bound-plugin", version: "7.8.9", archiveDigest: "b".repeat(64) })],
  } });
  const host = h.deps.pluginHost;
  const result = await listPlugins({ deps: h.deps, surfaces: { surfaceExchanges: h.surfaceExchanges } }, { contributor: true });
  assert.equal(h.deps.agentPluginLayout, fixture.deps.agentPluginLayout);
  assert.equal(h.deps.agentPluginLayout.root, path.join(fixture.siteDir, "agent-plugins"));
  assert.equal(h.deps.pluginHost, host);
  assert.deepEqual(result.agentPlugins, [
    { pluginId: "bound-plugin", version: "7.8.9", archiveDigest: "b".repeat(64), skills: [], exports: [] },
  ]);
  assert.deepEqual(h.events, ["discover", "listInstalled"]);
});

test("a legacy plugin fixture captures its directory override once across later builds", async (t) => {
  const fixture = isolatePluginEnvironment({ t }, { override: true });
  const directories: unknown[] = [];
  const h = harness({ injected: { listInstalledAgentPlugins: async (input) => { directories.push(input); return []; } } });
  // Legacy fixtures omit the layout at runtime; the adapter explicitly supports and fills that shape.
  assert.equal(Reflect.deleteProperty(h.deps, "agentPluginLayout"), true);
  const first = await listPlugins({ deps: h.deps, surfaces: { surfaceExchanges: h.surfaceExchanges } });
  const captured = h.deps.agentPluginLayout;
  process.env.TOVU_AGENT_PLUGINS_DIR = path.join(fixture.siteDir, "later-override");
  const second = await listPlugins({ deps: h.deps, surfaces: { surfaceExchanges: h.surfaceExchanges } });
  assert.equal(captured.root, path.join(fixture.siteDir, "plugin-override"));
  assert.equal(h.deps.agentPluginLayout, captured);
  assert.deepEqual(directories, [
    { workspaceRoot: path.join(fixture.siteDir, "plugin-override", "ws", WORKSPACE_ID) },
    { workspaceRoot: path.join(fixture.siteDir, "plugin-override", "ws", WORKSPACE_ID) },
  ]);
  assert.deepEqual(first.agentPlugins, []);
  assert.deepEqual(second.agentPlugins, []);
});

test("a legacy plugin fixture without a directory override reads plugins from the selected site's workspace", async (t) => {
  const fixture = isolatePluginEnvironment({ t });
  const directories: unknown[] = [];
  const h = harness({ injected: { listInstalledAgentPlugins: async (input) => { directories.push(input); return [installedAgentPlugin()]; } } });
  assert.equal(Reflect.deleteProperty(h.deps, "agentPluginLayout"), true);
  const result = await listPlugins({ deps: h.deps, surfaces: { surfaceExchanges: h.surfaceExchanges } });
  assert.equal(h.deps.agentPluginLayout.root, path.join(fixture.siteDir, "agent-plugins"));
  assert.deepEqual(directories, [{ workspaceRoot: path.join(fixture.siteDir, "agent-plugins", "ws", WORKSPACE_ID) }]);
  assert.deepEqual(result.agentPlugins, [
    { pluginId: "higgsfield", version: "1.0.0", archiveDigest: "a".repeat(64), skills: [], exports: [] },
  ]);
});
