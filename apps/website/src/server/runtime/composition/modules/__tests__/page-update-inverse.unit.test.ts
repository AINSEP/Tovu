import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChangeSetItemRecord } from '@jini-ai/core/contracts/events';
import { InMemoryOutbox } from '@jini-ai/infra/events/memory-bus';
import { createPostReverters } from '@jini-ai/cms/posts/reverters';
import { InMemoryPostRepo } from '#src/features/post/repo.memory';
import { buildPostRecord } from '#src/features/post/__tests__/post-record.fixture';
import { pageUpdateInverse } from '../content-write-bindings.js';

for (const ext of [undefined, { plugin: { label: 'original metadata' } }]) {
  test(`undoing a page update restores ${ext ? 'the prior plugin metadata' : 'an absent plugin namespace'}`, async () => {
    const prior = buildPostRecord({ kind: 'page', ...(ext === undefined ? {} : { ext }) });
    const current = { ...prior, version: 2, title: 'Edited', ext: { plugin: { label: 'edited metadata' } } };
    const repo = new InMemoryPostRepo({}, { initialRows: [current] });
    const reverter = createPostReverters({ postRepo: repo, outbox: new InMemoryOutbox(),
      clock: { nowMs: () => Date.parse('2026-12-01T00:00:00Z') }, forgetRemoved: async () => {} }).update;
    const item: ChangeSetItemRecord = { id: 'item', changeSetId: 'change', entityType: 'post', entityId: prior.id,
      operation: 'update', position: 0, entityVersionAtApply: current.version, inversePayload: pageUpdateInverse({ prior }) };
    await reverter.applyInverse({ workspaceId: prior.workspaceId, item });
    const restored = await repo.findById({ workspaceId: prior.workspaceId, id: prior.id });
    assert.equal(restored?.title, prior.title);
    assert.deepEqual(restored?.ext, ext);
    assert.equal(restored?.version, 3);
  });
}
