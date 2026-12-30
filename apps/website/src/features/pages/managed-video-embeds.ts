import { findMediaByIdOrSlug, type MediaRecord, type MediaRepoPort } from "@jini-ai/cms/media";
import type { MediaContentTypeStorePort } from "@jini-ai/cms/media/site/content-type-store";
import { embedMarkerTarget, scanEmbedMarkers } from "@jini-ai/cms/widgets/markers";
import { countMissingMediaSources } from "../../contracts/core/html-media-embeds.js";

export type ManagedVideoDeps = { mediaRepo?: MediaRepoPort; mediaContentTypeStore?: MediaContentTypeStorePort };

function mediaTargets({ html }: { html: string }) {
  if (!/data-embed-config/i.test(html)) return [];
  return scanEmbedMarkers({ html }).markers.flatMap(marker => {
    if (marker.type.toLowerCase() !== "media") return [];
    const target = embedMarkerTarget(marker);
    return target && "value" in target ? [{ key: target.key, value: target.value }] : [];
  });
}

type Target = ReturnType<typeof mediaTargets>[number];
function targetKey(target: Target): string {
  return JSON.stringify([target.key, target.value]);
}

async function resolveTargets({ mediaRepo, workspaceId, targets }: {
  mediaRepo: MediaRepoPort; workspaceId: string; targets: Target[];
}) {
  const unique = new Map(targets.map(target => [targetKey(target), target]));
  const result = new Map<string, MediaRecord>();
  await Promise.all([...unique].map(async ([key, target]) => {
    const record = target.key === "slug"
      ? await mediaRepo.findBySlug({ workspaceId, slug: target.value })
      : await findMediaByIdOrSlug({ deps: { mediaRepo }, input: { workspaceId, idOrSlug: target.value } });
    if (record?.status === "active") result.set(key, record);
  }));
  return result;
}

/** Media-library markers render players only when the stored file is a video. */
export async function countRemovedManagedVideos({ deps, workspaceId, before, after }: {
  deps: ManagedVideoDeps; workspaceId: string; before: string; after: string;
}, _optional = {}): Promise<number> {
  const { mediaRepo, mediaContentTypeStore } = deps;
  if (!mediaRepo || !mediaContentTypeStore) return 0;
  const oldTargets = mediaTargets({ html: before });
  if (oldTargets.length === 0) return 0;
  const newTargets = mediaTargets({ html: after });
  if (!countMissingMediaSources({ before: oldTargets.map(targetKey), after: newTargets.map(targetKey) })) return 0;

  const assets = await resolveTargets({ mediaRepo, workspaceId, targets: [...oldTargets, ...newTargets] });
  const hashes = [...new Set([...assets.values()].map(asset => asset.source.sha256))];
  if (hashes.length === 0) return 0;
  const types = await mediaContentTypeStore.getMany({ workspaceId, sha256s: hashes });
  const videoIds = (targets: Target[]) => targets.flatMap(target => {
    const asset = assets.get(targetKey(target));
    return asset && types.get(asset.source.sha256)?.startsWith("video/") ? [asset.id] : [];
  });
  return countMissingMediaSources({ before: videoIds(oldTargets), after: videoIds(newTargets) });
}
