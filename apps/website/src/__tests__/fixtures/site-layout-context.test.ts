import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { existsSync } from "node:fs";
import { createTempSiteLayoutFixture, deferredTestAgentPluginLayout, testSiteLayoutContext } from "./site-layout-context.js";

test("deferred plugin paths follow the current site and plugin-root override on every read", (t) => {
  const fixture = createTempSiteLayoutFixture({});
  const savedSite = process.env.TOVU_SITE_DIR;
  const savedPlugins = process.env.TOVU_AGENT_PLUGINS_DIR;
  t.after(() => {
    if (savedSite === undefined) delete process.env.TOVU_SITE_DIR;
    else process.env.TOVU_SITE_DIR = savedSite;
    if (savedPlugins === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR;
    else process.env.TOVU_AGENT_PLUGINS_DIR = savedPlugins;
    fixture.cleanup();
  });
  process.env.TOVU_SITE_DIR = fixture.siteDir;
  delete process.env.TOVU_AGENT_PLUGINS_DIR;
  const workspaceId = "11111111-1111-4111-8111-111111111111";
  assert.equal(deferredTestAgentPluginLayout.root, path.join(fixture.siteDir, "agent-plugins"));
  assert.equal(deferredTestAgentPluginLayout.workspacesDir, path.join(fixture.siteDir, "agent-plugins/ws"));
  assert.equal(deferredTestAgentPluginLayout.forWorkspace({ workspaceId }).root, path.join(fixture.siteDir, "agent-plugins/ws", workspaceId));
  const override = path.join(fixture.siteDir, "relocated-plugins");
  process.env.TOVU_AGENT_PLUGINS_DIR = override;
  assert.equal(deferredTestAgentPluginLayout.root, override);
  assert.equal(deferredTestAgentPluginLayout.workspacesDir, path.join(override, "ws"));
  assert.equal(deferredTestAgentPluginLayout.forWorkspace({ workspaceId }).root, path.join(override, "ws", workspaceId));
  fixture.cleanup();
  assert.equal(existsSync(fixture.siteDir), false);
});

test("legacy context loaders forward the requested workspace through the supplied lifecycle", async (t) => {
  const fixture = createTempSiteLayoutFixture({});
  t.after(fixture.cleanup);
  const workspaceId = "22222222-2222-4222-8222-222222222222";
  const requestedWorkspaceId = "33333333-3333-4333-8333-333333333333";
  const context = testSiteLayoutContext({ ...fixture.deps, workspaceId });
  const lifecycle = context.agentPluginLifecycle;
  const calls: string[] = [];
  const recorded: typeof lifecycle = { ...lifecycle, loadPluginContributions: (required, optional) => {
    calls.push(required.workspaceId);
    return lifecycle.loadPluginContributions(required, optional);
  } };
  const lookups: string[] = [];
  const layout = fixture.deps.agentPluginLayout;
  const observedLayout: typeof layout = { ...layout, forWorkspace: required => {
    lookups.push(required.workspaceId);
    return layout.forWorkspace(required);
  } };
  const wired = testSiteLayoutContext({ ...fixture.deps, agentPluginLayout: observedLayout, workspaceId, agentPluginLifecycle: recorded });
  const providers = await wired.loadSourceControlProviders({ workspaceId: requestedWorkspaceId });
  assert.deepEqual(providers.list(), []);
  assert.deepEqual(providers.refusals, []);
  assert.deepEqual([...new Set(calls)], [requestedWorkspaceId]);
  calls.length = 0;
  assert.deepEqual(await wired.loadAuthSchemes({ workspaceId: requestedWorkspaceId }), []);
  assert.deepEqual([...new Set(calls)], [requestedWorkspaceId]);
  // A provider query must use this context's fixed workspace layout, even without an env override.
  assert.equal(await wired.providerFaces.linkedProvider({ pluginId: "missing-plugin" }), undefined);
  assert.deepEqual([...new Set(lookups)], [workspaceId]);
});
