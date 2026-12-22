import assert from 'node:assert/strict';
import test from 'node:test';
import { createPluginSourcePolicy } from '@jini-ai/plugins/host';
import { approveEnable, CAPABILITIES, harness, PLUGIN_ID } from '../fixtures/plugins-tool-harness.js';

test('the real source policy asks for no card when a locally sealed plugin is turned on', async () => {
  const policy = createPluginSourcePolicy({ hosted: false, localInstallOptIn: false });
  const h = harness({ confirmEnable: policy.confirmEnable, source: { readApproval: async () => CAPABILITIES } });
  const result = await approveEnable({ h, input: { family: 'site-runtime', pluginId: PLUGIN_ID, enabled: true } }) as { changed: boolean };
  assert.equal(result.changed, true);
  assert.equal(h.events.includes('save:true'), true);
});
