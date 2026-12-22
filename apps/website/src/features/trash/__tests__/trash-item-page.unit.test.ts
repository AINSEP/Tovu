/** s5: pages share the post adapter and must reuse its permission and delete handler. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolRegistration } from '@jini-ai/core';
import { deriveTrashItemRegistrations, getTrashItemAgentToolCatalog, type TrashItemToolDeps } from '../trash-item-tool.js';
import { executeRegisteredTool } from '../../../assistant/__tests__/fixtures/execute-registered-tool.js';

test('trash_item describes an immediate, reversible move to Trash', () => {
  const tool = getTrashItemAgentToolCatalog().find(entry => entry.name === 'trash_item');
  assert.ok(tool);
  assert.match(tool.description, /^Move a live site item to the Trash/);
  assert.match(tool.description, /so it can be recovered/);
  assert.doesNotMatch(tool.description, /waits for human approval/i);
});

test('page kind delegates to content_post_delete with the real row kind and canonical post Trash kind', async () => {
  const calls: unknown[] = [];
  let allowed = true;
  const delegate: ToolRegistration = {
    descriptor: { id: 'content_post_delete' },
    policy: { authorize: () => 'allow' },
    handler: async ctx => { calls.push(ctx.input); return { trashed: true }; },
  };
  const deps = { workspaceId: 'ws', registry: new Map(), isTrashableEntityType: ({ entityType: kind }: { entityType: string }) => kind === 'post',
    authorize: async ({ permission }: { permission: string }) => { calls.push(permission); return { allowed, reason: 'test policy' }; },
    postRepo: { findById: async () => ({ kind: 'page' }) },
  } as unknown as TrashItemToolDeps;
  const registration = deriveTrashItemRegistrations({ registrations: [delegate], routeDeps: deps })[0]!;
  const result = await executeRegisteredTool({ registration, input: { kind: 'page', entityId: 'about' } });
  assert.equal(result.status, 'completed');
  assert.deepEqual(calls, ['content.write', { id: 'about', kind: 'page' }]);
  const output = result.output as { entityType: string; via: string; outcome: unknown };
  assert.equal(output.entityType, 'post');
  assert.equal(output.via, 'content_post_delete');
  assert.deepEqual(output.outcome, { trashed: true });
  allowed = false;
  calls.length = 0;
  assert.equal((await executeRegisteredTool({ registration, input: { entityType: 'page', entityId: 'about' } })).status, 'failed');
  assert.deepEqual(calls, ['content.write']);
});
