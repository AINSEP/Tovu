/** Shared public URL policy for legacy photo aliases in HTTP responses and static exports. */
import { findMediaByIdOrSlug, getLatestTransformDefinition, type TransformDefinitionRepoPort } from "@jini-ai/cms/media";
import { CORE_PUBLIC_TRANSFORM_NAME } from "@jini-ai/cms/media/site/bootstrap";
import { resolveContentTypes, type ContentTypeDeps } from "@jini-ai/cms/media/site/content-type-resolution";
import { EXT_BY_TRANSFORM_FORMAT, mediaPublicPath } from "@jini-ai/cms/media/site/public-path";

type PhotoDeps = ContentTypeDeps & Parameters<typeof findMediaByIdOrSlug>[0]["deps"] & { transformDefinitionRepo: TransformDefinitionRepoPort };

export async function findPhoto({ deps, key }: { deps: PhotoDeps; key: string }, _optional = {}) {
  const { workspaceId } = deps;
  const asset = await findMediaByIdOrSlug({ deps, input: { workspaceId, idOrSlug: key } });
  if (!asset || asset.kind === "document" || asset.source.private || asset.status !== "active") return null;
  // Older uploads may have neither a stored source type nor a content-type cache entry.
  const type = asset.source.contentType ?? (await resolveContentTypes({ deps, media: [asset] })).get(asset.source.sha256);
  return isRasterPhoto({ type }) ? asset : null;
}

function isRasterPhoto({ type }: { type?: string }, _optional = {}): boolean {
  return type?.startsWith("image/") === true && type !== "image/svg+xml";
}

export function latestPhotoTransform({ deps }: { deps: PhotoDeps }, _optional = {}) {
  return getLatestTransformDefinition({ deps: { transformRepo: deps.transformDefinitionRepo },
    input: { workspaceId: deps.workspaceId, name: CORE_PUBLIC_TRANSFORM_NAME } });
}

export function photoRenditionPath({ key, sha256, definition }: {
  key: string; sha256: string; definition: NonNullable<Awaited<ReturnType<typeof latestPhotoTransform>>>;
}, _optional = {}) {
  return mediaPublicPath({ key, sha256, variant: { kind: "transform", name: CORE_PUBLIC_TRANSFORM_NAME,
    version: definition.version, ext: EXT_BY_TRANSFORM_FORMAT[definition.params.format] } });
}

export const LEGACY_ORIGINAL_TRANSFORM = /^original\.v\d+$/i;
