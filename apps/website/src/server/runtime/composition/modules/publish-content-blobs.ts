import { statfs } from "node:fs/promises";
import { DatabaseDiskSpaceError } from "@jini-ai/db/sqlite";
import { orFallback } from "@jini-ai/core/errors/idioms";
import type { AdminJsonRoutePortDeps } from "@jini-ai/http-kit/admin/request-ports";
import { adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import { bytesMatchSha256 } from "@jini-ai/cms/publish/transfer/blob-staging";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { blobGetRoute, type BlobGetRouteDeps } from "@jini-ai/cms/admin-http/routes/publish-content/blob-get";
import { blobPutRoute, type BlobPutRouteDeps } from "@jini-ai/cms/admin-http/routes/publish-content/blob-put";
import { exportRoute, type ExportRouteDeps } from "@jini-ai/cms/admin-http/routes/publish-content/export";
import { computeBlobStorageKey, isDocumentOnlyBlob } from "@jini-ai/cms/media";
import { MAX_UPLOAD_BYTES } from "@tovu/contracts/upload-limits";
import { createHostBlobWriteBindings } from "@jini-ai/cms/media/site/blob-write-bindings";
import { createCompositePeerBlobSource } from "@jini-ai/cms/publish/content/composite-blob-source";
import { buildPublishContentCatalog } from "#src/features/publish-content/type-registry";
import { packAuthorizedEntities } from "@jini-ai/cms/publish/content/export-bundle";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { mountAdminRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import { adminPublishTrustFor } from "#src/server/inbound/admin-http/admin-request-facts";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import { toPublishContentDeps, type PublishContentRouteRegistrar } from "#src/server/inbound/admin-http/routes/publish-content/deps";

/**
 * @file The publish-content export stream and the blob channel (GET/PUT `blobs/:sha`): the host
 * registrars for the `@jini-ai/cms` specs. `RouteDeps` is read only here; each spec gets the small
 * deps it names. All three asked `authorizeOrRespond` (guarded); the two blob routes refused a
 * malformed `:sha` before reading the session, so their mounts opt into `deferMissingPrincipal`.
 */

/** `GET …/publish-content/export` — the streamed bundle, a raw route (the body is piped, one entity at a time). */
export const registerPublishContentExportRoute: (required: Parameters<PublishContentRouteRegistrar>[0] & { errors: RouteErrorPorts }, optional?: Record<string, never>) => void = ({ errors, app, deps }, _options = {}) => {
  const routeDeps: ExportRouteDeps & AdminJsonRoutePortDeps = {
    ...adminRoutePortDeps({ deps }),
    workspaceRepo: { findById: (input) => deps.workspaceRepo.findById(input) },
    isPublishingCredential: ({ context }) => Boolean(adminPublishTrustFor({ context: context as OperatorPrincipalRecord | undefined })),
    packEntities: ({ principalId }) => packAuthorizedEntities({ workspaceId: deps.workspaceId, principalId, authorize: deps.authorize, catalog: { build: buildPublishContentCatalog }, publishContentDeps: toPublishContentDeps(deps) }),
  };
  mountAdminRawRoute({ errors, app, spec: exportRoute, deps: routeDeps }, { authorization: "guarded", failure: { operation: "routes/publish-content/export", code: "INTERNAL_ERROR" } });
};

type BlobWrite = Pick<BlobPutRouteDeps["blobStore"], "putIfAbsent">;

/** Without this a full volume reaches the publisher as a bare 500. It refuses only a write that already
 *  failed, so a blob that fits is never turned away. */
async function putBlobOrSayVolumeFull({ store, uploadsDir, input }: { store: BlobWrite; uploadsDir: string; input: Parameters<BlobWrite["putIfAbsent"]>[0] }) {
  try {
    return await store.putIfAbsent(input);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOSPC") throw error;
    // An unreadable volume must not replace the disk refusal with a second, unrelated failure.
    const volume = await orFallback({ work: () => statfs(uploadsDir), fallback: undefined, step: "Read the uploads volume free space" });
    throw new DatabaseDiskSpaceError({ freeBytes: volume ? volume.bavail * volume.bsize : 0, requiredBytes: input.bytes.byteLength });
  }
}

/** `PUT …/publish-content/blobs/:sha` — one blob upload, refused unless the bytes hash to the claimed sha. */
export const registerPublishContentBlobPutRoute: PublishContentRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  const routeDeps: BlobPutRouteDeps & AdminJsonRoutePortDeps = {
    ...adminRoutePortDeps({ deps }),
    blobStore: { putIfAbsent: (input) => putBlobOrSayVolumeFull({ store: deps.blobStore, uploadsDir: deps.siteStoragePaths.mediaUploadsDir, input }) },
    ...createHostBlobWriteBindings({ blobStore: deps.blobStore, bytesMatchSha256 }),
    maxUploadBytes: MAX_UPLOAD_BYTES,
  };
  mountAdminJsonRoute(
    { app, errors, spec: blobPutRoute, deps: routeDeps },
    { authorization: "guarded", deferMissingPrincipal: true, failure: { operation: "routes/publish-content/blob-put", code: "INTERNAL_ERROR" } },
  );
};

/** `GET …/publish-content/blobs/:sha` — one blob download through the composite (blob store, then file-blob index) source. */
export const registerPublishContentBlobGetRoute: PublishContentRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  const routeDeps: BlobGetRouteDeps & AdminJsonRoutePortDeps = {
    ...adminRoutePortDeps({ deps }),
    isDocumentOnlyBlob: ({ sha256 }) => isDocumentOnlyBlob({ deps: { mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo }, input: { workspaceId: deps.workspaceId, sha256 } }),
    storageKeyFor: ({ sha256 }) => computeBlobStorageKey({ workspaceId: deps.workspaceId, sha256 }),
    maxTransferBytes: MAX_UPLOAD_BYTES,
    blobSource: () => createCompositePeerBlobSource({ blobStore: deps.blobStore, fileBlobIndex: deps.fileBlobIndex }),
  };
  mountAdminJsonRoute(
    { app, errors, spec: blobGetRoute, deps: routeDeps },
    { authorization: "guarded", deferMissingPrincipal: true, failure: { operation: "routes/publish-content/blob-get", code: "INTERNAL_ERROR" } },
  );
};
