import assert from 'node:assert/strict';
import test from 'node:test';
import { MCP_UI_EXPIRES_AT_META_KEY } from '@jini-ai/protocol/mcp-ui';
import { renderHumanApproval } from './render-human-approval.js';

test('approval fixture renders an access card with bound actions and the requested deadline', async () => {
  const ui = await renderHumanApproval({ exchangeId: 'scoped-card', expiresAtMs: 1_500_000, spec: {
    toolId: 'settings_set_value', errorCode: 'ACCESS', title: 'Change mail access?', confirmLabel: 'Allow', details: [],
    access: { resources: [{ id: 'mail', label: 'Mail access', scope: { personId: 'owner', siteId: 'site' },
      previous: [], proposed: ['send'], revision: 'v2' }] },
  } });
  assert.equal(ui.resource.uri, 'ui://tovu/settings-set-value/scoped-card');
  assert.equal(ui.resource._meta?.[MCP_UI_EXPIRES_AT_META_KEY], 1_500_000);
  const html = ui.resource.text;
  assert.ok(html);
  assert.match(html, /Change mail access\?/);
  assert.match(html, /Mail access/);
  const plan = html.match(/var PLAN = (.*);/);
  assert.ok(plan);
  const actions = JSON.parse(plan[1]!);
  assert.deepEqual(actions.confirm, { toolName: 'settings_set_value', params: { __exchangeId: 'scoped-card', decision: 'confirm' } });
  assert.deepEqual(actions.cancel, { toolName: 'settings_set_value', params: { __exchangeId: 'scoped-card', decision: 'cancel' } });
});
