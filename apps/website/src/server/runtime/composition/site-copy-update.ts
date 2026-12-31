import { entityKey } from "@jini-ai/cms/publish/content/plan-rows";
import { join } from "node:path";
import { readFile, stat } from "node:fs/promises";
import { computeBlobStorageKey } from "@jini-ai/cms/media";
import { CONTENT_HASH_VERSION } from "@jini-ai/cms/publish/content/content-hash";
import { InMemoryPublishContentBundleRepo, PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION, stageBundle } from "@jini-ai/cms/publish/transfer";
import { bytesMatchSha256, isValidSha256Hex } from "@jini-ai/cms/publish/transfer/blob-staging";
import type { SiteCopyUpdatePorts } from "@jini-ai/devops/backup/site/import-backend";
import { SiteShareRefusal } from "@jini-ai/devops/backup/site/share-refusal";
import { readSiteDir } from "#src/platform/site-dir/read-site-dir";
import { toPublishContentDeps, type PublishContentRouteDeps } from "#src/server/inbound/admin-http/routes/publish-content/deps";
import { archivePrincipal, packSiteCopy } from "./site-copy-snapshot.js";
import { planSiteCopy, type CopyRow } from "./site-copy-plan.js";

type Destination = Parameters<typeof toPublishContentDeps>[0] & Pick<PublishContentRouteDeps,
  "publishContentBundleRepo" | "authorize" | "blobStore" | "clock" | "idGen">;
type Stage = Parameters<SiteCopyUpdatePorts["stageContent"]>[0];
export interface CopyPreview {
  rows: CopyRow[];
  code: string[];
  lastRun: { id: string; phase: string; startedAt: string } | null;
}
export interface CopyStage extends CopyPreview { bundleId: string; expiresAt: string }

function refuse(message: string): never {
  throw new SiteShareRefusal({ code: "INVALID_STATE", message });
}

/** The media contributor checks the destination store independently of the planner.
 * Give both the same view of verified pending bytes without writing them on preview. */
function previewPorts(deps: Destination, keys: Set<string>) {
  const publish = toPublishContentDeps(deps);
  const media = publish.ports.media;
  if (!media) return publish;
  const blobStore = Object.create(media.blobStore) as typeof media.blobStore;
  blobStore.exists = async input => keys.has(input.storageKey) || media.blobStore.exists(input);
  return { ...publish, ports: { ...publish.ports, media: { ...media, blobStore } } };
}

/** Never collect media buffers. Only the current typed contributor's referenced file is open. */
async function stageMedia(input: Stage, deps: Destination, files: Map<string, string>) {
  for (const [sha256, path] of files) {
    input.signal.throwIfAborted();
    const bytes = await readFile(join(input.stageRoot, path), { signal: input.signal });
    if (!bytesMatchSha256({ bytes, claimedSha256: sha256 })) refuse("An image changed. Import this file again.");
    await deps.blobStore.putIfAbsent({ workspaceId: input.workspaceId, sha256, bytes });
  }
}

async function prepare(input: Stage, deps: Destination, directory: string, preview: boolean): Promise<CopyStage> {
  const kernel = deps.contentKernel;
  if (!kernel) refuse("Open the local website to review this update.");
  const { workspaceId, stageRoot, signal } = input;
  const principal = archivePrincipal(readSiteDir({ dir: directory }).meta.siteId);
  const { entities, files } = await packSiteCopy(join(stageRoot, "database/content.db"), workspaceId, signal);
  const bundle = { entities, artifactFormatVersion: PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION, hashVersion: CONTENT_HASH_VERSION };
  const keys = new Set<string>();
  for (const [sha256, path] of files) {
    if (!isValidSha256Hex({ value: sha256 }) || !(await stat(join(stageRoot, path))).isFile()) refuse("An image could not be verified.");
    keys.add(computeBlobStorageKey({ workspaceId, sha256 }));
  }
  const rows = await planSiteCopy({ kernel, principal, bundle, publish: previewPorts(deps, keys),
    hasBlob: async ({ sha256 }) => files.has(sha256),
  });
  // Keep blocked items out of every later re-plan, including a locally removed row
  // which the generic planner would otherwise recreate as a new item.
  const blocked = new Set(rows.filter(row => row.state === "blocked").map(row => row.key));
  const accepted = entities.filter(e => !blocked.has(entityKey({ entityType: e.entityType, entityId: e.id })));
  const { modified, keptOff } = JSON.parse(await readFile(join(stageRoot, ".archive-state.json"), "utf8"));
  const code = [...new Set<string>([...modified, ...keptOff])];
  signal.throwIfAborted();
  if (!preview) await stageMedia(input, deps, files);
  // A preview exercises the same serialization without touching the live store.
  const staged = await stageBundle({
    input: { workspaceId, sourcePrincipalId: principal, ...bundle, entities: accepted, blobManifest: [...files.keys()] },
    deps: { repo: preview ? new InMemoryPublishContentBundleRepo() : deps.publishContentBundleRepo, clock: deps.clock, idGen: deps.idGen },
  });
  // A failed HTTP call may not have returned its run ID. Read only the latest summary
  // for this operator and copy, leaving the detailed item ledger to the run-status route.
  const lastRun = await kernel.run(db => db.selectFrom("publish_content_runs")
    .select(["id", "phase", "started_at as startedAt"]).where("workspace_id", "=", workspaceId)
    .where("peer_principal_id", "=", principal).where("actor_id", "=", input.principalId)
    .orderBy("started_at", "desc").limit(1).executeTakeFirst());
  return { ...staged, rows, code, lastRun: lastRun ?? null };
}

/** The selected site's process owns authorization, publishing and recovery. Never open a
 * destination path supplied by the archive, the desktop or another site's session. */
export function copyUpdatePorts(deps: Destination, directory: string, preview: boolean): SiteCopyUpdatePorts {
  return {
    async resolveDestination({ principalId, workspaceId }) {
      if (workspaceId !== deps.workspaceId) refuse("Open the website you want to update and choose this file there.");
      const permission = await deps.authorize({ principalId, workspaceId, permission: "publish_content.apply", entityType: "publish-content" });
      if (!permission.allowed) refuse("You need permission to publish content on this website.");
      return { directory };
    },
    stageContent: input => prepare(input, deps, directory, preview),
  };
}
