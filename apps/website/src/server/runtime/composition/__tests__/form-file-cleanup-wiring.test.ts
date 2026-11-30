import '../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { contentKernel, type ContentKernel } from '#src/platform/db/content-kernel';
import { openContentDb } from '#src/platform/db/sqlite/content-db';
import { createApp, createRouteDeps } from '../app.js';

const at = '2026-11-04T00:00:00.000Z';

async function seedOwner({ kernel, workspaceId, status }: {
  kernel: ContentKernel; workspaceId: string; status: 'active' | 'trashed';
}, _optional = {}) {
  await kernel.run(db => db.insertInto('workspaces').values({ id: workspaceId, name: 'Cleanup', slug: 'cleanup', created_at: at }).execute());
  await kernel.run(db => db.insertInto('media').values({
    id: 'live-or-restorable-media', workspace_id: workspaceId, created_by: null, kind: 'media',
    original_filename: 'photo.png', title: '', slug: 'photo', alt: '', caption: '', credit: '',
    source_sha256: 'fixture-hash', source_metadata_json: '{}', status, created_at: at, updated_at: at,
    version: 1, width: null, height: null, css_class: null, html_attributes: null,
    captions_media_id: null, captions_srclang: null, captions_label: null, description: null,
  }).execute());
}

const cases = [
  { owned: true, ownerStatus: 'active', retained: true, expectedEffects: ['owner-probe'] },
  { owned: false, ownerStatus: null, retained: false, expectedEffects: ['owner-probe', 'owner-probe', 'delete-bytes', 'remove-blob'] },
  { owned: 'no-database', ownerStatus: null, retained: true, expectedEffects: [] },
  { owned: 'restorable', ownerStatus: 'trashed', retained: true, expectedEffects: ['owner-probe'] },
] as const;

for (const { owned, ownerStatus, retained, expectedEffects } of cases) {
  test(`delayed form cleanup uses the composed content database and retains owned bytes: ${owned}`, async t => {
    const deps = createRouteDeps();
    await Promise.all([deps.identityReady, deps.siteTitleReady, deps.siteConsentReady]);
    const db = openContentDb({ filePath: ':memory:' });
    t.after(() => db.$client.close());
    const kernel = contentKernel({ store: db });
    if (owned !== 'no-database') deps.contentKernel = kernel;
    if (ownerStatus) await seedOwner({ kernel, workspaceId: deps.workspaceId, status: ownerStatus });
    const { storageKey } = await deps.blobStore.put({ workspaceId: deps.workspaceId, sha256: 'fixture-hash', bytes: Uint8Array.of(1) });
    await deps.assetBlobRepo.save({ id: 'cleanup-blob', workspaceId: deps.workspaceId, sha256: 'fixture-hash', storageKey,
      status: 'tombstoned', createdAt: at, createdByPrincipal: 'system', tombstonedAt: at });
    createApp(deps);
    const effects: string[] = [];
    const run = kernel.run.bind(kernel);
    const probe: ContentKernel['run'] = async work => { effects.push('owner-probe'); return run(work); };
    const probes = t.mock.method(kernel, 'run', probe);
    const deleteBytes = deps.blobStore.remove.bind(deps.blobStore);
    const deleteBlob = deps.assetBlobRepo.remove.bind(deps.assetBlobRepo);
    const removeBytes = t.mock.method(deps.blobStore, 'remove', async input => { effects.push('delete-bytes'); await deleteBytes(input); });
    const removeBlob = t.mock.method(deps.assetBlobRepo, 'remove', async input => { effects.push('remove-blob'); await deleteBlob(input); });
    await deps.bus.publish({ id: 'cleanup-job', name: 'form.attachment.cleanup', workspaceId: deps.workspaceId,
      aggregateId: 'media-1', occurredAt: '2026-11-04T00:00:00.000Z',
      payload: { workspaceId: deps.workspaceId, sha256: 'fixture-hash' } });
    // Unowned media still requires the exact storage-key/rendition ownership probe before deletion.
    assert.deepEqual(effects, expectedEffects);
    assert.equal(probes.mock.callCount(), expectedEffects.filter(effect => effect === 'owner-probe').length);
    assert.equal(removeBytes.mock.callCount(), Number(!retained));
    assert.equal(removeBlob.mock.callCount(), Number(!retained));
    assert.equal(await deps.blobStore.exists({ storageKey }), retained);
    assert.equal((await deps.assetBlobRepo.findByHash({ workspaceId: deps.workspaceId, sha256: 'fixture-hash' })) !== null, retained);
    if (!retained) {
      assert.deepEqual(removeBytes.mock.calls[0]!.arguments, [{ storageKey }]);
      assert.deepEqual(removeBlob.mock.calls[0]!.arguments, [{ workspaceId: deps.workspaceId, sha256: 'fixture-hash' }]);
    }
  });
}
