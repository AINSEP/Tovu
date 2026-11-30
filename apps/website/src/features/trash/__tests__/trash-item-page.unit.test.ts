/** s5: pages share the post adapter and must reuse its permission and delete handler. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolRegistration } from '@jini-ai/core';
import { deriveTrashItemRegistrations, type TrashItemToolDeps } from '../trash-item-tool.js';
import { executeRegisteredTool } from '../../../assistant/__tests__/fixtures/execute-registered-tool.js';

test('page kind delegates to content_post_delete with the real row kind and canonical post Trash kind', async () => {
  const calls: unknown[] = [];
  const allowed = true;
  const delegate: ToolRegistration = {
    descriptor: { id: 'content_post_delete' },
    policy: { authorize: () => 'allow' },
    handler: async ctx => { calls.push(ctx.input); return { trashed: true }; },
  };
  const deps = { workspaceId: 'ws', registry: new Map(), isTrashableEntityType: ({ entityType: kind }: { entityType: string }) => kind === 'post',
    authorize: async ({ permission }: { permission: string }) => { calls.push(permission); return { allowed }; },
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
  // The binding copies routeDeps when it derives, so a denying authorize needs its own derivation
  // (mutating `deps.authorize` afterwards never reaches the bound handler).
  const deniedDeps = { ...deps, authorize: async () => ({ allowed: false, reason: 'denied' }) } as unknown as TrashItemToolDeps;
  const denied = deriveTrashItemRegistrations({ registrations: [delegate], routeDeps: deniedDeps })[0]!;
  calls.length = 0;
  const refused = await executeRegisteredTool({ registration: denied, input: { entityType: 'page', entityId: 'about' } });
  assert.equal(refused.status, 'failed');
  assert.match(String(refused.error), /not authorized for 'content\.write'/);
  assert.deepEqual(calls, []);
});
