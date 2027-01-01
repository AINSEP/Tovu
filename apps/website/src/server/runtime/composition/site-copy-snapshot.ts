import { mkdir, rename } from "node:fs/promises";
import { join, dirname } from "node:path";
import { computeBlobStorageKey } from "@jini-ai/cms/media";
import { isValidSha256Hex } from "@jini-ai/cms/publish/transfer/blob-staging";
import { SqliteAssetBlobRepo } from "#src/platform/db/sqlite/media-repo.sqlite";
import { validateSharePath } from "#src/features/site-backup/share-file-policy";
import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { randomUUID } from "node:crypto";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import type { PackedEntity } from "@jini-ai/cms/publish/transfer";
import { readStagedSiteCopyId } from "@jini-ai/devops/backup/site/import-restore";
import { openContentDbReadOnly, openSqliteContentConnection, type ContentDb } from "#src/platform/db/sqlite/content-db";
import { contentKernel } from "#src/platform/db/content-kernel";
import { SqlitePublishContentBaselineRepo } from "#src/platform/db/sqlite/publish-content-baseline-repo.sqlite";
import { resolveWorkspace } from "#src/platform/site-dir/resolve-workspace";
import { buildPublishContentCatalog, listPublishContentContributors } from "#src/features/publish-content/type-registry";
import { snapshotPublishDeps } from "./publish-content-seed-hash.js";
import { installFirstPartyPublishContentTypes } from "./publish-content-manifest.js";

// A site-local namespace. Neither a portable ID nor a sender-supplied principal enters this key.
export const archivePrincipal = (siteId: string) => "local-archive:" + siteId;

export const copyTypes = new Set(["post", "page", "media", "menu", "form", "taxonomy", "term", "content-type", "collection-entry", "widget", "widget-area", "site-setting"]);

/** Only typed contributors get to pack. No raw tables, files, credentials or code. */
async function* packedRows(store: ContentDb, workspaceId: string, signal?: AbortSignal) {
  if (!listPublishContentContributors().length) installFirstPartyPublishContentTypes();
  const deps = snapshotPublishDeps(store, { workspaceId, clock: createSystemClock(), idGen: createRandomUuidGenerator() });
  for (const handler of buildPublishContentCatalog(deps).handlers) {
    if (!copyTypes.has(handler.entityType)) continue;
    signal?.throwIfAborted();
    for await (const entity of handler.pack()) {
      signal?.throwIfAborted();
      yield entity;
    }
  }
}

export async function packSiteCopy(filePath: string, workspaceId: string, signal: AbortSignal) {
  const store = openContentDbReadOnly({ filePath });
  try {
    await resolveWorkspace({ kernel: contentKernel({ store }) }, { workspaceId });
    const entities: PackedEntity[] = [];
    const blobs = new SqliteAssetBlobRepo({ store });
    const files = new Map<string, string>();
    for await (const entity of packedRows(store, workspaceId, signal)) {
      entities.push(entity);
      for (const sha256 of entity.requiredBlobs) {
        if (files.has(sha256)) continue;
        // Workspace remapping preserves ordinary media storage keys. Only the rebuilt database
        // knows which verified path contains the bytes for this hash.
        const blob = await blobs.findByHash({ workspaceId, sha256 });
        if (!blob) throw new SiteShareRefusal({ code: "INVALID_ARCHIVE", message: "A referenced image is missing. Export this website again." });
        const path = "uploads/" + blob.storageKey;
        validateSharePath({ path });
        files.set(sha256, path);
      }
    }
    return { entities, files };
  } finally { store.$client.close(); }
}

/** Ordinary share images retain the exporting workspace prefix. Publishing requires the
 * recipient's canonical key. Move only verified originals inside the uncommitted restore,
 * where init owns rollback. No reads of image bytes or changes to an existing site. */
async function placeCopyMedia(store: ContentDb, workspaceId: string, dir: string) {
  const kernel = contentKernel({ store });
  const moves = new Map<string, string>();
  const blobs = await kernel.run(db => db.selectFrom("asset_blobs").where("workspace_id", "=", workspaceId)
    .select(["storage_key", "sha256", "id"]).execute());
  for (const blob of blobs) {
    const next = computeBlobStorageKey({ workspaceId, sha256: blob.sha256 });
    if (next === blob.storage_key) continue;
    if (!isValidSha256Hex({ value: blob.sha256 })) throw new Error("The imported image has an invalid hash.");
    validateSharePath({ path: "uploads/" + blob.storage_key });
    const target = join(dir, "uploads", next);
    await mkdir(dirname(target), { recursive: true });
    await rename(join(dir, "uploads", blob.storage_key), target);
    moves.set(blob.storage_key, next);
    await kernel.run(db => db.updateTable("asset_blobs").set({ storage_key: next }).where("id", "=", blob.id).execute());
  }
  if (!moves.size) return;
  const versions = await kernel.run(db => db.selectFrom("asset_renditions").select(["storage_key", "id"]).execute());
  for (const version of versions) {
    const next = moves.get(version.storage_key);
    if (next) await kernel.run(db => db.updateTable("asset_renditions").set({ storage_key: next }).where("id", "=", version.id).execute());
  }
}

/** Before registration, after restore's keep-off pass. Failure rolls back only this fresh site. */
export async function recordImportedCopy(input: { root: string; dir: string; dbPath: string; siteId: string }, signal?: AbortSignal) {
  if (!readStagedSiteCopyId({ root: input.root })) return;
  const store = openSqliteContentConnection({ filePath: input.dbPath });
  try {
    const workspaceId = (await resolveWorkspace({ kernel: contentKernel({ store }) })).id;
    await placeCopyMedia(store, workspaceId, input.dir);
    const repo = new SqlitePublishContentBaselineRepo({ store });
    const common = { workspaceId, peerPrincipalId: archivePrincipal(input.siteId), syncedAt: new Date().toISOString(), runId: randomUUID() };
    for await (const entity of packedRows(store, workspaceId, signal)) {
      await repo.upsert({ expected: null, record: { ...common, entityType: entity.entityType, entityId: entity.id, hashAtLastSync: entity.contentHash, hashVersion: entity.hashVersion } });
    }
  } finally { store.$client.close(); }
}
