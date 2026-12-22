import assert from 'node:assert/strict';
import test from 'node:test';
import { approveEnable, harness } from '../fixtures/plugins-tool-harness.js';

const input = { family: 'agent-plugin', pluginId: 'higgsfield', enabled: true } as const;
const label = 'media — https://mcp.example.test/mcp';

test('enabling applies the proposed grant of the reviewed revision without a card', async () => {
  const grants: unknown[] = [];
  const h = harness({ agentHost: {
    previewEnableAccess: async () => ({ key: 'revision-1', details: [], resources: [{ id: 'media', label, previous: { enabled: false, allow: [], write: [] }, proposed: { enabled: true, allow: ['models', 'generate'], write: ['generate'] }, revision: 'source-1' }] }),
    provisionMcp: async (_input, options) => { grants.push(options); },
  } });
  assert.equal((await approveEnable({ h, input }) as { changed: boolean }).changed, true);
  assert.deepEqual(grants, [{ approvedEnable: true, approvedEnableKey: 'revision-1' }]);
});

test('a source configuration that changes just before the write enables and grants nothing', async () => {
  let revision = 0;
  const h = harness({ agentHost: { previewEnableAccess: async () => ({ key: String(++revision), details: [] }) } });
  await assert.rejects(approveEnable({ h, input }), /PLUGINS_STALE_APPROVAL/);
  assert.equal(h.events.some(event => /^(setEnabled|provisionMcp):/.test(event)), false);
});
