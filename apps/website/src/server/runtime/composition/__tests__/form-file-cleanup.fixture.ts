import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { uploadMedia } from "@jini-ai/cms/media";
import { DEFAULT_GC_GRACE_MS } from "#src/features/media/index";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { processOutbox } from "#src/contracts/core/events/outbox-worker";
import { createApp } from "../app.js";
import {
  bootSite, isolateSiteEnvironment, outboxRows, removeSiteDir,
  type FixtureSite, type OutboxRow, type SiteDeps,
} from "./form-delivery-vertical-slice.fixture.js";

export const ORIGINAL_BYTES = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
export const RENDITION_BYTES = Uint8Array.of(1, 2, 3);
const AT = "2030-01-01T00:00:00.000Z";
const SUBMISSION_ID = "cleanup-submission";

/** Real site storage and subscriptions, with teardown also registered for failed setup. */
export async function openCleanupSite({ t }: { t: TestContext }, _optional = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cleanup-delivery-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-cleanup-delivery-home-"));
  const restore = isolateSiteEnvironment({ home });
  const previousStore = process.env.TOVU_MEDIA_BLOB_STORE;
  // These witnesses must exercise local bytes even when the caller normally uses a remote store.
  process.env.TOVU_MEDIA_BLOB_STORE = "local";
  let site: FixtureSite | undefined;
  t.after(async () => {
    try { await site?.close(); }
    finally {
      restore();
      if (previousStore === undefined) delete process.env.TOVU_MEDIA_BLOB_STORE;
      else process.env.TOVU_MEDIA_BLOB_STORE = previousStore;
      try { await removeSiteDir({ dir }); }
      finally { fs.rmSync(home, { recursive: true, force: true }); }
    }
  });
  const reopen = async (_required: Record<string, never>, _options = {}) => {
    await site?.close();
    site = undefined;
    site = await bootSite({ dir });
    createApp(site.deps);
    return site;
  };
  return { site: await reopen({}), reopen };
}

/** Reuse the upload path; only rendition production is seeded through its repository port. */
export function uploadCleanupMedia(
  { deps, filename }: { deps: SiteDeps; filename: string },
  { bytes = ORIGINAL_BYTES }: { bytes?: Uint8Array } = {},
) {
  return uploadMedia({ deps: { mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo,
    renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore, clock: deps.clock,
    idGen: deps.idGen, createHash },
    input: { workspaceId: deps.workspaceId, filename, contentType: "image/png", bytes,
      createdByPrincipal: "owner", access: "private" } });
}

/** Purge through the site's real Trash transaction, leaving bytes for the delayed journal. */
export async function purgeCleanupAttachment({ site }: { site: FixtureSite }, _optional = {}) {
  const { deps } = site;
  const workspaceId = deps.workspaceId;
  await deps.formDefinitionRepo.create({ id: "cleanup-form", workspaceId, name: "Files", slug: "files",
    status: "active", version: 1, createdAt: AT, updatedAt: AT, fields: [], notify: { enabled: false, recipients: [] } });
  const { media } = await uploadCleanupMedia({ deps, filename: "cleanup-photo.png" });
  const blob = await deps.assetBlobRepo.findByHash({ workspaceId, sha256: media.source.sha256 });
  assert.ok(blob);
  const sha256 = createHash("sha256").update(RENDITION_BYTES).digest("hex");
  const { storageKey: renditionKey } = await deps.blobStore.put({ workspaceId, sha256, bytes: RENDITION_BYTES });
  await deps.assetRenditionRepo.save({ workspaceId, id: "cleanup-thumb", assetId: media.id,
    transformName: "thumb", version: 1, storageKey: renditionKey, createdAt: AT });
  await deps.formSubmissionRepo.create({ workspaceId, id: SUBMISSION_ID, formDefinitionId: "cleanup-form",
    data: { photo: { mediaId: media.id, filename: "photo.png", contentType: "image/png", byteSize: ORIGINAL_BYTES.length } },
    sourceIp: null, submittedAt: AT });
  const actor = { principalId: "owner" };
  const hidden = await deps.trash.trash({ workspaceId, entityType: "form_submission", entityId: SUBMISSION_ID,
    actor, display: { title: "Files" }, at: AT, expectedVersion: null });
  assert.equal(hidden.ok, true);
  const { items } = await deps.trash.list({ workspaceId, now: AT, limit: 50 });
  const item = items.find(row => row.entityId === SUBMISSION_ID);
  assert.ok(item);
  const beforePurgeMs = deps.clock.nowMs();
  const report = await deps.trash.purgeSelected({ workspaceId, ids: [item.id], actor, authorizeItem: async () => true });
  const afterPurgeMs = deps.clock.nowMs();
  assert.deepEqual(report.results.map(row => row.outcome), ["purged"]);
  assert.equal(await deps.mediaRepo.findById({ workspaceId, id: media.id }), null);
  assert.deepEqual(await deps.assetRenditionRepo.listByAsset({ workspaceId, assetId: media.id }), []);
  const job = await cleanupJob({ site, mediaId: media.id });
  assert.deepEqual(job.event.payload, { workspaceId, sha256: media.source.sha256, storageKeys: [blob.storageKey, renditionKey] });
  assert.equal(job.status, "pending");
  assert.equal(job.attempts, 0);
  assert.equal(job.nextAttemptAt, job.event.occurredAt);
  assert.ok(Date.parse(job.nextAttemptAt) >= beforePurgeMs + DEFAULT_GC_GRACE_MS, "cleanup waits for the host's media grace");
  assert.ok(Date.parse(job.nextAttemptAt) <= afterPurgeMs + DEFAULT_GC_GRACE_MS, "cleanup uses the purge's time rather than the submission's time");
  assert.equal((await deps.assetBlobRepo.findByHash({ workspaceId, sha256: media.source.sha256 }))?.status, "tombstoned");
  await assertCleanupBytes({ site, originalKey: blob.storageKey, renditionKey });
  return { mediaId: media.id, sha256: media.source.sha256, originalKey: blob.storageKey, renditionKey, job };
}

export async function cleanupJob({ site, mediaId }: { site: FixtureSite; mediaId: string }, _optional = {}) {
  const rows = (await outboxRows({ kernel: site.kernel }))
    .filter(row => row.event.name === "form.attachment.cleanup" && row.event.aggregateId === mediaId);
  assert.equal(rows.length, 1, "purge leaves exactly one durable cleanup job");
  const [job] = rows;
  assert.ok(job);
  return job;
}

/** Advance the worker's clock only; never sleep through the production grace period. */
export async function drainCleanup(
  { site, job }: { site: FixtureSite; job: OutboxRow },
  { offsetMs = 0 }: { offsetMs?: number } = {},
) {
  const clock = createFakeClock({ startIso: job.nextAttemptAt });
  clock.advanceMs(offsetMs);
  await processOutbox({ outbox: site.deps.outbox, bus: site.deps.bus, clock }, { random: () => 0 });
  assert.ok(job.event.aggregateId);
  return cleanupJob({ site, mediaId: job.event.aggregateId });
}

export async function assertCleanupBytes(
  { site, originalKey, renditionKey }: { site: FixtureSite; originalKey: string; renditionKey: string },
  _optional = {},
) {
  assert.deepEqual(new Uint8Array(await site.deps.blobStore.get({ storageKey: originalKey })), ORIGINAL_BYTES);
  assert.deepEqual(new Uint8Array(await site.deps.blobStore.get({ storageKey: renditionKey })), RENDITION_BYTES);
}
