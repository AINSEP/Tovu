import '../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { createTempSiteLayoutFixture } from '../fixtures/site-layout-context.js';
import { context, harness } from '../../features/plugin-runtime/__tests__/fixtures/plugins-tool-harness.js';
import { buildPluginsRegistrations, contributePluginsTools } from './plugin-tool-host.js';

test('plugin fixture retains an explicit layout and host when executing a lifecycle operation', async t => {
  const layout = createTempSiteLayoutFixture({});
  t.after(layout.cleanup);
  const h = harness({ layout: layout.deps.agentPluginLayout });
  const host = h.deps.pluginHost;
  const registrations = contributePluginsTools().build(h.deps, { surfaceExchanges: h.surfaceExchanges });
  const tool = registrations.find(registration => registration.descriptor.id === 'plugins_set_enabled');
  assert.ok(tool);
  await tool.handler(context({ family: 'agent-plugin', pluginId: 'higgsfield', enabled: false }), {});
  assert.deepEqual(h.events, ['setEnabled:false']);
  assert.equal(h.deps.pluginHost, host);
  assert.equal(h.deps.agentPluginLayout, layout.deps.agentPluginLayout);
});

for (const overridden of [false, true]) {
  test(`legacy plugin fixture binds a missing layout with plugin directory override ${overridden}`, async t => {
    const layout = createTempSiteLayoutFixture({});
    t.after(layout.cleanup);
    const oldSite = process.env.TOVU_SITE_DIR;
    const oldPlugins = process.env.TOVU_AGENT_PLUGINS_DIR;
    t.after(() => {
      if (oldSite === undefined) delete process.env.TOVU_SITE_DIR; else process.env.TOVU_SITE_DIR = oldSite;
      if (oldPlugins === undefined) delete process.env.TOVU_AGENT_PLUGINS_DIR; else process.env.TOVU_AGENT_PLUGINS_DIR = oldPlugins;
    });
    process.env.TOVU_SITE_DIR = layout.siteDir;
    if (overridden) process.env.TOVU_AGENT_PLUGINS_DIR = path.join(layout.siteDir, 'custom-plugins');
    else delete process.env.TOVU_AGENT_PLUGINS_DIR;
    const h = harness();
    // Legacy callers omit this required production port; exercise the adapter's documented repair.
    assert.equal(Reflect.deleteProperty(h.deps, 'agentPluginLayout'), true);
    const registrations = buildPluginsRegistrations(h.deps, { surfaceExchanges: h.surfaceExchanges });
    const expectedRoot = path.join(layout.siteDir, overridden ? 'custom-plugins' : 'agent-plugins');
    assert.equal(h.deps.agentPluginLayout.root, expectedRoot);
    assert.equal(h.deps.agentPluginLayout.forWorkspace({ workspaceId: h.deps.workspaceId }).root,
      path.join(expectedRoot, 'ws', h.deps.workspaceId));
    const tool = registrations.find(registration => registration.descriptor.id === 'plugins_set_enabled');
    assert.ok(tool);
    await tool.handler(context({ family: 'agent-plugin', pluginId: 'higgsfield', enabled: false }), {});
    assert.deepEqual(h.events, ['setEnabled:false']);
  });
}
