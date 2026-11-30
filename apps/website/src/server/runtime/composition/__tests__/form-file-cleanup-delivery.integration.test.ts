import assert from "node:assert/strict";
import { test } from "node:test";
import { trashMedia } from "@jini-ai/cms/media";
import {
  assertCleanupBytes, cleanupJob, drainCleanup, openCleanupSite, purgeCleanupAttachment,
  ORIGINAL_BYTES, RENDITION_BYTES, uploadCleanupMedia,
} from "./form-file-cleanup.fixture.js";

test("delayed cleanup delivers the reopened purge journal through the composed subscriber at its due time", async t => {
  const fixture = await openCleanupSite({ t });
  const attachment = await purgeCleanupAttachment({ site: fixture.site });
  const site = await fixture.reopen({});
  const saved = await cleanupJob({ site, mediaId: attachment.mediaId });
  assert.deepEqual(saved, attachment.job, "reopening preserves the journal and its due time");
  assert.equal(await site.deps.mediaRepo.findById({ workspaceId: site.deps.workspaceId, id: attachment.mediaId }), null);
  assert.deepEqual(await site.deps.assetRenditionRepo.listByAsset({ workspaceId: site.deps.workspaceId, assetId: attachment.mediaId }), []);
  const early = await drainCleanup({ site, job: saved }, { offsetMs: -1 });
  assert.deepEqual(early, saved, "the job is not claimed one millisecond before grace expires");
  await assertCleanupBytes({ site, ...attachment });

  const delivered = await drainCleanup({ site, job: saved });
  assert.equal(delivered.status, "delivered");
  assert.equal(delivered.attempts, 1);
  assert.equal(delivered.eventJson, saved.eventJson);
  assert.equal(await site.deps.blobStore.exists({ storageKey: attachment.originalKey }), false);
  assert.equal(await site.deps.blobStore.exists({ storageKey: attachment.renditionKey }), false);
  assert.equal(await site.deps.assetBlobRepo.findByHash({ workspaceId: site.deps.workspaceId, sha256: attachment.sha256 }), null);
  await site.deps.bus.publish(saved.event);
  assert.deepEqual(await drainCleanup({ site, job: saved }), delivered, "replay neither recreates work nor reclaims a delivered row");
});

test("delayed cleanup removes captured original and rendition bytes after the blob row is already absent", async t => {
  const { site } = await openCleanupSite({ t });
  const attachment = await purgeCleanupAttachment({ site });
  await site.deps.assetBlobRepo.remove({ workspaceId: site.deps.workspaceId, sha256: attachment.sha256 });
  await assertCleanupBytes({ site, ...attachment });
  const delivered = await drainCleanup({ site, job: attachment.job });
  assert.equal(delivered.status, "delivered");
  assert.equal(delivered.attempts, 1);
  assert.equal(await site.deps.blobStore.exists({ storageKey: attachment.originalKey }), false);
  assert.equal(await site.deps.blobStore.exists({ storageKey: attachment.renditionKey }), false);
  await site.deps.bus.publish(attachment.job.event);
  assert.equal(await site.deps.assetBlobRepo.findByHash({ workspaceId: site.deps.workspaceId, sha256: attachment.sha256 }), null);
});

for (const status of ["active", "trashed"] as const) {
  test(`delayed cleanup retains original bytes for ${status} media despite a stale tombstone`, async t => {
    const { site } = await openCleanupSite({ t });
    const { deps } = site;
    const attachment = await purgeCleanupAttachment({ site });
    const tombstone = await deps.assetBlobRepo.findByHash({ workspaceId: deps.workspaceId, sha256: attachment.sha256 });
    assert.ok(tombstone);
    const { media: owner } = await uploadCleanupMedia({ deps, filename: "new-owner.png" });
    assert.equal(owner.source.sha256, attachment.sha256);
    if (status === "trashed") await trashMedia({ deps: { mediaRepo: deps.mediaRepo, clock: deps.clock },
      input: { workspaceId: deps.workspaceId, id: owner.id } });
    // A stale cleanup tombstone must never overrule a new live or restorable media owner.
    await deps.assetBlobRepo.save(tombstone);
    const delivered = await drainCleanup({ site, job: attachment.job });
    assert.equal(delivered.status, "delivered");
    assert.equal(delivered.attempts, 1);
    assert.equal((await deps.mediaRepo.findById({ workspaceId: deps.workspaceId, id: owner.id }))?.status, status);
    assert.equal((await deps.assetBlobRepo.findByHash({ workspaceId: deps.workspaceId, sha256: attachment.sha256 }))?.status, "tombstoned");
    assert.deepEqual(new Uint8Array(await deps.blobStore.get({ storageKey: attachment.originalKey })), ORIGINAL_BYTES);
    assert.equal(await deps.blobStore.exists({ storageKey: attachment.renditionKey }), false);
  });
}

test("delayed cleanup retains another asset's exact rendition key when its own original row is absent", async t => {
  const { site } = await openCleanupSite({ t });
  const { deps } = site;
  const attachment = await purgeCleanupAttachment({ site });
  const { media: owner } = await uploadCleanupMedia({ deps, filename: "rendition-owner.png" },
    { bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0) });
  await deps.assetRenditionRepo.save({ workspaceId: deps.workspaceId, id: "shared-thumb", assetId: owner.id,
    transformName: "thumb", version: 1, storageKey: attachment.renditionKey, createdAt: owner.createdAt });
  await deps.assetBlobRepo.remove({ workspaceId: deps.workspaceId, sha256: attachment.sha256 });
  const delivered = await drainCleanup({ site, job: attachment.job });
  assert.equal(delivered.status, "delivered");
  assert.equal(delivered.attempts, 1);
  assert.equal(await deps.blobStore.exists({ storageKey: attachment.originalKey }), false);
  assert.deepEqual(new Uint8Array(await deps.blobStore.get({ storageKey: attachment.renditionKey })), RENDITION_BYTES);
  assert.equal((await deps.assetRenditionRepo.findOne({ workspaceId: deps.workspaceId, assetId: owner.id,
    transformName: "thumb", version: 1 }))?.storageKey, attachment.renditionKey);
  assert.equal((await deps.mediaRepo.findById({ workspaceId: deps.workspaceId, id: owner.id }))?.status, "active");
});

test("delayed cleanup keeps a journal with an unknown captured-key layout retryable and retains bytes", async t => {
  const { site } = await openCleanupSite({ t });
  const attachment = await purgeCleanupAttachment({ site });
  // Model a persisted legacy key; the delivery boundary must refuse to guess its byte identity.
  const event = { ...attachment.job.event, payload: { workspaceId: site.deps.workspaceId, sha256: attachment.sha256,
    storageKeys: ["unknown-layout", attachment.originalKey, attachment.renditionKey] } };
  await site.kernel.run(db => db.updateTable("outbox_events").set({ event_json: JSON.stringify(event) })
    .where("id", "=", attachment.job.id).execute());
  const saved = await cleanupJob({ site, mediaId: attachment.mediaId });
  const retry = await drainCleanup({ site, job: saved });
  assert.equal(retry.status, "pending");
  assert.equal(retry.attempts, 1);
  assert.ok(Date.parse(retry.nextAttemptAt) > Date.parse(saved.nextAttemptAt));
  assert.equal(retry.eventJson, saved.eventJson, "a retry preserves the refused key for investigation");
  await assertCleanupBytes({ site, ...attachment });
  assert.equal((await site.deps.assetBlobRepo.findByHash({ workspaceId: site.deps.workspaceId, sha256: attachment.sha256 }))?.status, "tombstoned");
});
