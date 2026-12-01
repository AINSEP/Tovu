import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAgentPluginConnectCard, buildAgentPluginAccessTokenOutcome } from '../../connect-card-ui.js';
import type { AgentPluginConnectCardSpec } from '@jini-ai/agent-plugins/connect';

test('completed and skipped sign-in cards need no sign-in URL or credential fields', () => {
  const connected: Extract<AgentPluginConnectCardSpec, { state: 'connected' }> = {
    pluginId: 'example', pluginDisplayName: 'Example', state: 'connected',
  };
  const skipped: Extract<AgentPluginConnectCardSpec, { state: 'skipped' }> = {
    pluginId: 'example', pluginDisplayName: 'Example', state: 'skipped',
  };
  const success = buildAgentPluginConnectCard(connected).resource.text;
  const dismissed = buildAgentPluginConnectCard(skipped).resource.text;
  assert.equal(typeof success, 'string');
  assert.equal(typeof dismissed, 'string');
  assert.match(String(success), /Example connected/);
  assert.match(String(dismissed), /Sign-in skipped/);
  assert.doesNotMatch(String(success), /data-mcpui-action="open-link"/);
  assert.doesNotMatch(String(dismissed), /data-mcpui-action="open-link"/);
});

test('token outcomes retain the caller result and use the dedicated Tovu outcome app', () => {
  for (const state of ['success', 'failure'] as const) {
    const spec = { pluginDisplayName: 'Office', state, title: 'Token checked', message: 'The connection was checked.' };
    assert.deepEqual(buildAgentPluginAccessTokenOutcome(spec), {
      title: 'Token checked', details: [{ label: 'Connection', value: 'Office' }], state,
      message: 'The connection was checked.', app: { appName: 'tovu-agent-plugins-access-token-outcome', appVersion: '1' },
    });
    assert.deepEqual(spec, { pluginDisplayName: 'Office', state, title: 'Token checked', message: 'The connection was checked.' });
  }
});
