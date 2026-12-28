/** Tovu asset source adapter: existing fs root/deny rules or the media owner's original reader.
 * Generic guarded I/O stays in Jini; this adapter only selects Tovu's source and permission.
 */
import { relative } from "node:path";
import { ToolInputError, requireInputRecord, requireString, type ToolExecutionContext } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { refuseUnexpectedKeys } from "@jini-ai/core";
import { findMediaByIdOrSlug, sniffContentType } from "@jini-ai/cms/media";
import { isNonArrayRecord } from "@jini-ai/core/records";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import type { MediaDeps } from "#src/server/routes/types";
import { readStoredBytes } from "@jini-ai/cms/media/site/original-bytes";
import { FS_FILES_READ_PERMISSION } from "@jini-ai/cms/fs-files/agent-tools";
import { inspectWriteTarget } from "@jini-ai/cms/fs-files/write-files";
import { openFsFileForRead, resolveFsFilePath } from "../fs-files/fs-files.js";
import { resolvePickedFolder } from "../fs-files/tool-registrations.js";

import type { AssetTheme } from '@jini-ai/core/contracts/site/asset-transfer-tool-ports';
import type { DocumentArchiveReaderPort, VersionedMediaRepoPort } from '@jini-ai/cms/media';
import type { FsFilesToolDeps } from '../fs-files/tool-registrations.js';
import type { bindMediaImportTools, MediaImportToolDeps } from '@jini-ai/cms/media/site-import/bindings';
import type { ImageImportPolicy } from '@jini-ai/cms/media/import';
import type { HttpClientPort } from '#src/platform/http/index';

/** The host's theme policy and Library saver for asset tools, bound once at the tool composition root.
 * Method syntax on purpose: the host binds it over its own richer theme type. */
export interface AssetHostPort<T extends AssetTheme = AssetTheme> {
  readonly themeWritePermission: string;
  /** @throws the theme owner's unknown-theme error, a caller shape error. */
  findTheme(required: { themeId: string }): T;
  /** Theme write scope and themes-root containment for one path; never writes. */
  checkThemeWrite(required: { theme: T; relativePath: string }): void;
  writeThemeFile(required: { theme: T; relativePath: string; bytes: Buffer }): void;
  reloadTheme(required: { theme: T; themeId: string }): T;
  sniffThemeImportType(required: { bytes: Uint8Array }): string;
  /** The theme owner's safe-fetch byte/type policy and Accept header for URL copies into a theme. */
  readonly themeImportFetch: { policy?: ImageImportPolicy; accept?: string; signal?: AbortSignal | undefined };
  isThemeShapeRejection(required: { error: unknown }): boolean;
  saveLibraryDocument(required: { bytes: Uint8Array; name: string; principalId: string }, optional: { archiveReader?: DocumentArchiveReaderPort }): Promise<{ document: unknown }>;
}
/** The media tools edit metadata compare-and-set, so the shared repo also carries `saveIfVersion`. */
export type AssetToolDeps = FsFilesToolDeps & MediaImportToolDeps & Pick<MediaDeps, "imageTransformer"> & { mediaRepo: MediaImportToolDeps["mediaRepo"] & Pick<VersionedMediaRepoPort, "saveIfVersion">; mediaImportHttpClient: HttpClientPort; assetHost: AssetHostPort; documentArchiveReader?: DocumentArchiveReaderPort; resolveImportedMediaUrls: Parameters<ReturnType<typeof bindMediaImportTools>["persistImportedMedia"]>[0]["resolvePublicUrls"] };

export const ASSET_SOURCE_SCHEMA = { type: "object", additionalProperties: false, required: ["root", "path"], properties: {
  root: { type: "string", enum: ["site", "picked", "theme", "media"] },
  path: { type: "string", minLength: 1, description: "Relative file path; media: item id or slug." },
  themeId: { type: "string", minLength: 1, description: "Required for root theme; path is relative to this theme." },
} } as const;

/** The folder a local source reads from. The picked folder uses fs_write_files' folder rule (it
 * lies outside the site); a theme must sit inside the site (owner 2026-10-23: site agents read only
 * this site). @throws Root, theme and containment refusals. @complexity O(path depth). */
function sourceFolder({ deps, source }: { deps: AssetToolDeps; source: Record<string, unknown> }): string {
  const root = requireString({ input: source, key: "root" });
  const siteDir = deps.siteBinding.dir;
  if (root === "site") return siteDir;
  if (root === "picked") return resolvePickedFolder({ routeDeps: deps });
  if (root !== "theme") throw new ToolInputError({ message: "source.root must be site, picked, theme, media or url" });
  return resolveFsFilePath({ rootPath: siteDir, relativePath: relative(siteDir, deps.assetHost.findTheme({ themeId: requireString({ input: source, key: "themeId" }) }).dir) });
}

/** Authorize and select a local source folder; callers lstat-walk each file before reading it.
 * @returns The folder and the requested relative path. @complexity O(path depth). */
export async function resolveAssetSource({ deps, ctx, source }: { deps: AssetToolDeps; ctx: ToolExecutionContext; source: Record<string, unknown> }, _options = {}) {
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: FS_FILES_READ_PERMISSION }, { entityType: "fs-root", entityId: String(source.root) });
  return { rootPath: sourceFolder({ deps, source }), relativePath: requireString({ input: source, key: "path" }) };
}

/** One local file: the writer's lstat walk refuses every symlink (even one pointing inside), then
 * the guarded reader re-checks denylist/containment and the byte cap. @complexity O(bytes). */
export async function readLocalFile({ rootPath, relativePath, maxBytes }: { rootPath: string; relativePath: string; maxBytes: number }, _options = {}): Promise<Buffer> {
  inspectWriteTarget({ folder: rootPath, path: relativePath, resolveFsFilePath });
  return Buffer.from(await openFsFileForRead({ rootPath, relativePath, maxBytes }));
}

/** A theme asset can be served directly, so its copy must already have been re-encoded. */
async function mediaFileForTheme({ bytes, transformer, maxBytes }: {
  bytes: Buffer; transformer: MediaDeps["imageTransformer"]; maxBytes: number;
}, _optional = {}) {
  const format = THEME_PHOTO_FORMAT.get(sniffContentType({ bytes }));
  if (!format) return { bytes };
  let processed: Uint8Array;
  try {
    processed = (await transformer.transform({ bytes, params: { format } })).bytes;
  } catch (err) {
    throw new ToolInputError({ message: `Could not process the photo for the theme. Check that the photo opens and try again. ${describeErrorForLog({ err })}` });
  }
  if (processed.byteLength > maxBytes) throw new ToolInputError({ message: "The processed photo is too large to copy to the theme." });
  return { bytes: Buffer.from(processed), type: `image/${format}` };
}

const THEME_PHOTO_FORMAT = new Map<string, "jpeg" | "png" | "webp" | "gif">([
  ["image/jpeg", "jpeg"], ["image/png", "png"], ["image/webp", "webp"], ["image/gif", "gif"], ["image/avif", "webp"],
]);

function isThemeDestination(value: unknown): boolean {
  const input = { value };
  if (!isNonArrayRecord(input)) return false;
  const destination = { value: input.value.destination };
  return isNonArrayRecord(destination) && destination.value.kind === "theme";
}

/** Read a bounded original image/file. Media reads reuse library identity and storage owners.
 * @returns Bytes and a display filename. @throws ToolInputError and existing guarded I/O errors.
 * @complexity O(bytes), capped before reads. @example await readAssetSource({ deps, ctx, input, maxBytes: 1000000 }); */
export async function readAssetSource({ deps, ctx, input, maxBytes }: { deps: AssetToolDeps; ctx: ToolExecutionContext; input: unknown; maxBytes: number }, { prepareThemePhoto = false } = {}) {
  const source = requireInputRecord({ input });
  refuseUnexpectedKeys({ input: source, allowed: ["root", "path", "themeId"] });
  const path = requireString({ input: source, key: "path" });
  if (source.root !== "media") return { path, bytes: await readLocalFile({ ...await resolveAssetSource({ deps, ctx, source }), maxBytes }) };
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "media.read" }, { entityType: "media" });
  const media = await findMediaByIdOrSlug({ deps, input: { workspaceId: deps.workspaceId, idOrSlug: path } });
  if (!media || media.status !== "active") throw new ToolInputError({ message: "Restore this media item from Trash before using its file" });
  const bytes = Buffer.from(await readStoredBytes({ deps, asset: media, errorPrefix: "media_view_image" }, { maxBytes }));
  const file: { bytes: Buffer; type?: string } = prepareThemePhoto && isThemeDestination(ctx.input)
    ? await mediaFileForTheme({ bytes, transformer: deps.imageTransformer, maxBytes }) : { bytes };
  const type = file.type ?? deps.assetHost.sniffThemeImportType({ bytes: file.bytes });
  const extension = ({ "image/jpeg": "jpg", "image/svg+xml": "svg", "image/x-icon": "ico" } as Record<string, string>)[type] ?? type.split("/")[1];
  return { path: `${media.slug}.${extension}`, bytes: file.bytes };
}
