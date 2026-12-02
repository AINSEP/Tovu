import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { createTovuAgentPluginLifecycle } from "../../features/agent-plugins/lifecycle.js";
import {
  createTempSiteLayoutFixture, deferredTestAgentPluginLayout, testSiteLayoutContext,
} from "./site-layout-context.js";

test("deferred plugin paths follow the current override and fall back to the selected site", (t) => {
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
  process.env.TOVU_AGENT_PLUGINS_DIR = path.join(fixture.siteDir, "custom-plugins");
  const context = testSiteLayoutContext({});
  const customRoot = path.join(fixture.siteDir, "custom-plugins");
  assert.equal(deferredTestAgentPluginLayout.root, customRoot);
  assert.equal(deferredTestAgentPluginLayout.workspacesDir, path.join(customRoot, "ws"));
  assert.equal(deferredTestAgentPluginLayout.forWorkspace({ workspaceId: "workspace-a" }).root, path.join(customRoot, "ws", "workspace-a"));
  assert.equal(context.agentPluginLayout.root, customRoot);
  delete process.env.TOVU_AGENT_PLUGINS_DIR;
  const defaultRoot = path.join(fixture.siteDir, "agent-plugins");
  assert.equal(deferredTestAgentPluginLayout.root, defaultRoot);
  assert.equal(deferredTestAgentPluginLayout.workspacesDir, path.join(defaultRoot, "ws"));
  assert.equal(deferredTestAgentPluginLayout.forWorkspace({ workspaceId: "workspace-b" }).root, path.join(defaultRoot, "ws", "workspace-b"));
  assert.equal(context.agentPluginLayout.root, defaultRoot);
});

test("provider-face lookups use the injected layout and the context's current workspace", async (t) => {
  const fixture = createTempSiteLayoutFixture({});
  t.after(fixture.cleanup);
  const calls: Array<{ workspaceId: string }> = [];
  const layout = {
    ...fixture.deps.agentPluginLayout,
    forWorkspace: (required: { workspaceId: string }, _optional = {}) => {
      calls.push(required);
      return fixture.deps.agentPluginLayout.forWorkspace(required);
    },
  };
  const input = { workspaceId: "workspace-a", agentPluginLayout: layout };
  const context = testSiteLayoutContext(input);
  assert.equal(context, input);
  assert.equal(context.agentPluginLayout, layout);
  const faces = context.providerFaces;
  assert.deepEqual(await faces.affectedPluginIds({ pluginId: "example-provider" }), ["example-provider"]);
  assert.deepEqual(calls, [{ workspaceId: "workspace-a" }]);
  input.workspaceId = "workspace-b";
  assert.deepEqual(await faces.affectedPluginIds({ pluginId: "other-provider" }), ["other-provider"]);
  assert.deepEqual(calls, [{ workspaceId: "workspace-a" }, { workspaceId: "workspace-b" }]);
});

test("source-control registry requests use the supplied lifecycle and requested workspace", async (t) => {
  const fixture = createTempSiteLayoutFixture({});
  t.after(fixture.cleanup);
  const lifecycle = createTovuAgentPluginLifecycle({ layout: fixture.deps.agentPluginLayout });
  const calls: Array<{ workspaceId: string; filename: string; ordered: boolean | undefined }> = [];
  const loadPluginContributions: typeof lifecycle.loadPluginContributions = async (required, optional = {}) => {
    calls.push({ workspaceId: required.workspaceId, filename: required.definition.filename, ordered: optional.orderByPluginId });
    return { items: [], refusals: [`${required.definition.filename} unavailable`] };
  };
  const context = testSiteLayoutContext({
    workspaceId: "different-context-workspace", agentPluginLayout: fixture.deps.agentPluginLayout,
    agentPluginLifecycle: { ...lifecycle, loadPluginContributions },
  });
  const registry = await context.loadSourceControlProviders({ workspaceId: "requested-workspace" });
  assert.deepEqual(calls, [
    { workspaceId: "requested-workspace", filename: "jini-source-control.json", ordered: true },
    { workspaceId: "requested-workspace", filename: "tovu-source-control.json", ordered: true },
  ]);
  assert.deepEqual(registry.list(), []);
  assert.deepEqual(registry.refusals, ["jini-source-control.json unavailable", "tovu-source-control.json unavailable"]);
});
