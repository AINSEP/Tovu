import type { AdminJsonRoutePortDeps } from "@jini-ai/http-kit/admin/request-ports";
import { MEDIA_CREDENTIAL_BINDINGS } from "#src/features/media/provider-credential-bindings";
import { adminRouteMountOptions, type AdminJsonRouteMountOptions } from "#src/server/inbound/admin-http/admin-request-ports";
import { createHash } from "node:crypto";
import { defineJsonRoute, ok, type JsonRouteAuthorize, type RouteErrorPorts, type RouteInputContext } from "@jini-ai/core/contracts/server";
/**
 * Owner policy: 50 MiB for media uploads, including Library documents, and 500 MiB for video
 * (owner 2026-11-24). One source: `@tovu/contracts/upload-limits`. Call sites pass the caps as
 * uploadMedia's override; Jini's default for other consumers' image/video uploads stays 10 MiB.
 */
import { MEDIA_JSON_UPLOAD_MAX_BYTES, UPLOAD_CAPS } from "@tovu/contracts/upload-limits";
import type { Express, Request, RequestHandler } from "express";
import { describeRequestFailure } from "@jini-ai/core";
import { ADMIN_FAILURE_VOCABULARY } from "@tovu/contracts/admin-failure-copy";

import { mediaDeleteRoute } from "@jini-ai/cms/admin-http/routes/media/delete";
import { MEDIA_PROVIDERS_REVISION_REQUEST_HEADER } from "@jini-ai/cms/admin-http/routes/media/get-providers";
import { mediaGetProvidersRoute } from "@jini-ai/cms/admin-http/routes/media/get-providers";
import { mediaImportUrlRoute } from "@jini-ai/cms/admin-http/routes/media/import-url";
import { mediaPutProvidersRoute, type MediaProvidersSaveOutcome } from "@jini-ai/cms/admin-http/routes/media/put-providers";
import { mediaPatchProviderRoute } from "@jini-ai/cms/admin-http/routes/media/patch-provider";
import { mediaBatchProvidersRoute, type MediaBatchProvidersRouteDeps } from "@jini-ai/cms/admin-http/routes/media/batch-providers";
import { mediaDeleteProviderRoute } from "@jini-ai/cms/admin-http/routes/media/delete-provider";
import { mediaProviderCatalogRoute } from "@jini-ai/cms/admin-http/routes/media/provider-catalog";
import { projectMediaProviderCatalog } from "@jini-ai/integrations/media-providers/catalog-projection";
import { MEDIA_PROVIDER_ALIASES } from "#src/features/media-generation/host-media-providers";
import { authorizeMedia, mediaActorId, MEDIA_CONFLICT, MEDIA_UPLOAD_SIZE, MEDIA_VALIDATION, rejectMediaError, type MediaAssetLookups, type MediaErrorMapping, type MediaRoutePrincipal } from "@jini-ai/cms/admin-http/routes/media/shared";
import { mediaTrashRoute } from "@jini-ai/cms/admin-http/routes/media/trash";
import { mediaUpdateRoute } from "@jini-ai/cms/admin-http/routes/media/update";
import type { MediaRecord } from "@jini-ai/cms/media";
import { createConvertingUploader, type VideoImportOptions } from "#src/features/media/import-video-conversion";
import { toAdminMediaResponse } from "@jini-ai/cms/admin-http/http/media";
import { readRecordedContentType } from "@jini-ai/cms/media/site/content-type-resolution";
import { purgeMedia } from "@jini-ai/cms/media/site/purge-media";
import { getMediaProviderCredentialsModel, MediaProviderCredentialSecretStoreUnconfiguredError, MediaProviderCredentialStaleError, MediaProviderCredentialValidationError, patchMediaProvider, removeMediaProvider, saveMediaProviderCredentials } from "@jini-ai/cms/media/site/provider-credential-store";
import { applyMediaProviderChanges } from "@jini-ai/cms/media/site/provider-credential-batch";
import { fetchImage } from "#src/features/media-import/fetch-image";
import { EgressRefusedError } from "#src/platform/http/index";
import { resolveMediaPublicUrls } from "#src/features/media/public-urls";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { resolveMediaByteSizes } from "@jini-ai/cms/admin-http/routes/media/byte-size";
import { mediaWhereUsedRoute } from "@jini-ai/cms/admin-http/routes/media/where-used";
import { mediaGridRoute, type MediaGridRouteDeps } from "@jini-ai/cms/admin-http/routes/media/grid";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import type { SqlMediaRepo } from "#src/platform/db/repos/media-repo";
import { findMediaWhereUsed } from "@jini-ai/cms/media/site/where-used";
import type { RouteDeps } from "#src/server/routes/types";
import { mediaTextRoute } from "@jini-ai/cms/admin-http/routes/media/text";
import { mediaReplaceRoute, type MediaReplacement } from "@jini-ai/cms/admin-http/routes/media/replace";
import { mediaUploadRoute, type MediaUploadInput, type MediaUploadRouteDeps } from "@jini-ai/cms/admin-http/routes/media/upload";
import { documentContentType, readDocumentText, replaceMediaFile, type MediaKind, type VideoCodecProbePort } from "@jini-ai/cms/media";
import type { AdminMediaDto, MediaUploadResult } from "@jini-ai/core/contracts/site/cms-media";
import { resolveUploadContentType } from "@jini-ai/cms/media/site/upload-content-type";
import { captureMediaUploaded } from "@jini-ai/cms/media/site/analytics";
import { createDocumentArchiveReader } from "@jini-ai/cms/media/site/document-archive";
import * as yauzl from "yauzl";
import { createYauzlAgentPluginArchiveReader, type YauzlPort } from "@jini-ai/agent-plugins/lifecycle/yauzl";

/** Host binding: the installed yauzl SDK + agent-plugins streaming reader back the document archive guard. */
const documentArchiveDeps = { yauzl: yauzl as unknown as YauzlPort, createArchiveReader: createYauzlAgentPluginArchiveReader };
import { toStoredMediaResponse } from "@jini-ai/cms/admin-http/routes/media/stored-media-response";
import type { FailureOptions } from "#src/server/inbound/shared/admin-failure";
import { registerAdminMediaListRoute } from "#src/server/inbound/admin-http/routes/media/list";
import { registerAdminMediaOriginalRoute } from "#src/server/inbound/admin-http/routes/media/original";
import type { MediaProviderRouteDeps, MediaProviderRouteRegistrar, MediaRenditionRouteDeps, MediaRouteDeps, MediaRouteRegistrar } from "#src/server/inbound/admin-http/routes/media/deps";
import { registerPublicMediaRoutes } from "#src/server/inbound/public-http/routes/site/media-rendition";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";

/**
 * @file ADR-046 Phase 3 (SPEC-034) — the `media` server module.
 *
 * Owns the 6 admin media routes (list/upload/update/trash/delete/original, ADR-027 §7) plus the
 * public, unauthenticated rendition-serving route (`GET /m/:assetId/...`, ADR-027 §4 frozen URL
 * contract) that exercises the `sharp`-backed transform lifecycle (`imageTransformer.transform()`
 * via `resolveMediaRendition`) — moved here verbatim from `app.ts`'s `createApp()`, same registrar
 * function bodies, no behavior change.
 *
 * `registerAdminMediaOriginalRoute` (`apps/website/src/server/inbound/admin-http/routes/media/original.ts`) is new: an authenticated,
 * workspace-scoped `GET .../media/:mediaId/original` that serves an asset's ORIGINAL bytes with a
 * server-sniffed `Content-Type` — distinct from, and not a replacement for, the public rendition
 * route above (which only serves named/registered TRANSFORMS, and 404s for every asset today since
 * `transform_registry` is empty in a real deployment). See that route's own file header for the
 * full security rationale (content-type sniffing, SVG/HTML defusal, Range support).
 *
 * Ordering note (disclosed): in `app.ts` the public rendition route previously registered much
 * later, alongside the store/comments/analytics/forms "must precede the site `/:slug` catch-all"
 * group (~line 724). This module registers all 7 routes together at the point the admin media
 * block used to occupy (~line 535) — earlier than before, but the ONLY real constraint on that
 * route ("must precede `/:slug`") still holds trivially, since it's now registered even earlier
 * relative to the catch-all, and its fixed `/m/` prefix never overlaps any other route class in
 * this app. See SPEC-034 for the full disclosure.
 *
 * `registerPublicMediaRoutes` mounts the original-video and rendition routes. The original-video
 * route serves the source bytes and follows the rendition route in the Express stack.
 *
 * `ServerModuleHandle` factories receive already-built ports, per the ADR-046 Phase 3 convention
 * established by `modules/forms.ts`/`modules/integrations.ts` — this module does not construct
 * `SharpImageTransformer`/`InMemoryImageTransformer` itself; the composition root
 * (`apps/website/src/server/runtime/composition/app.ts`/`apps/website/src/server/runtime/composition/deps.ts`) still selects which concrete adapter `imageTransformer` is.
 *
 * 2026-09-03 member-gating sweep: the deps parameter widened from `MediaRouteDeps` alone to also
 * include `MediaRenditionRouteDeps`'s `postRepo`/member-repo fields, needed by
 * `registerPublicMediaRoutes` (see that type's own doc). No
 * new plumbing at the call site: `apps/website/src/server/runtime/composition/app.ts` already passes this factory the full `routeDeps`
 * object, which has carried `postRepo` and the three member repos since ADR-030.
 */
/**
 * K1 (RT-K1-adm-media): update, trash, delete and the two provider routes are Jini route specs
 * (`@jini-ai/cms/admin-http/routes/media/*`) mounted behind the admin ports below; `RouteDeps` is read
 * only here, at registration, and each mount builds that route's own small deps. The host services
 * those specs need are injected here: the recorded-type/public-URL/blob-size lookups, the
 * transactional trash flip, the reference-checked purge and the provider credential store with its
 * error refusals. where-used and import-url (w3 C4/C4b) answer their own 403 bodies through `forbidden`.
 * text, replace and upload (w3 C4c) are JSON specs too: their bodies are the app-wide `express.json()`
 * parse, so no raw mount is needed. list and original stay hand-written (byte responses — see the K1 report).
 */

/** The host's outward wording of a classified refusal (the specs' REQUIRED `outwardErrorMessage`
 *  port): this host lets the classified error's own message through. */
const outwardErrorMessage = ({ error }: { error: Error }): string => error.message;

/** The two port fields every media mount passes, plus the outward-copy port the specs that refuse with
 *  a domain error's copy require. `authorize` is read per request, as the hand-written routes read
 *  `deps.authorize`, so a later reassignment of it (or a test's later `t.mock.method(deps, …)`) is still honoured. */
function mediaPortDeps(
  { deps }: { deps: Pick<MediaRouteDeps, "workspaceId" | "authorize"> },
  _optional: Record<string, never> = {},
): AdminJsonRoutePortDeps & { outwardErrorMessage: typeof outwardErrorMessage } {
  return { workspaceId: deps.workspaceId, authorize: (params) => deps.authorize(params), outwardErrorMessage };
}

/** update's hand-written 500 came from `adminFailureResponse` with the operation alone, never the
 *  request's method/route, so its copy is the operation-derived one. `sendAdminFailure` prefers the
 *  route. With today's vocabulary the two happen to match ("Save media item"), but a route-keyed
 *  vocabulary entry would silently change the moved route. Pinned here as explicit copy, as seo.ts
 *  does for put-entry, so the route keeps answering as before. */
function operationOnlyFailure({ operation }: { operation: string }, _optional: Record<string, never> = {}): AdminJsonRouteMountOptions["failure"] {
  const copy = describeRequestFailure({ operation, vocabulary: ADMIN_FAILURE_VOCABULARY });
  return { operation, message: copy.message, failure: { action: copy.action, step: copy.step } };
}

/** The single-asset DTO lookups, bound to the host's content-type store, public-URL resolver and blob sizes. */
function mediaAssetLookups({ deps }: { deps: MediaRouteDeps }, _optional: Record<string, never> = {}): MediaAssetLookups {
  return {
    readContentType: ({ sha256 }) => readRecordedContentType({ deps, sha256 }),
    resolvePublicUrl: async ({ media }) => (await resolveMediaPublicUrls({ deps, assets: [media] })).get(media.id) ?? null,
    resolveByteSize: async ({ media }) => (await resolveMediaByteSizes({ deps, media: [media] })).get(media.source.sha256) ?? null,
  };
}

/** The provider store's refusals: its own validation message (400), and the operator copy for a
 *  missing site key (503), detected before any write lands. */
const MEDIA_PROVIDER_SAVE_ERRORS: readonly MediaErrorMapping[] = [
  { matches: ({ err }) => err instanceof MediaProviderCredentialValidationError, status: 400, code: "MEDIA_PROVIDER_CREDENTIAL_VALIDATION_ERROR" },
  {
    matches: ({ err }) => err instanceof MediaProviderCredentialSecretStoreUnconfiguredError, status: 503, code: "SECRET_STORE_UNCONFIGURED",
    error: "the media provider credential store is not configured — set TOVU_SITE_KEY (a hex-encoded site key) in the server environment",
  },
];

/** `text`: Jini `mediaTextRoute` with the host's 64 KiB document-text pager bound. Its hand-written check
 *  called `deps.authorize` directly (`"direct"`) and denied with its own body (no `details`), kept by
 *  `forbidden`; its 500 was `sendAdminFailure`'s route-derived copy, so the mount names no `failure`. */
export function registerAdminMediaTextRoute(required: { errors: RouteErrorPorts; app: Express; deps: MediaRouteDeps }, _optional: Record<string, never> = {}): void {
  const { app, deps } = required;
  const readText = (input: { workspaceId: string; id: string; offset: number }) => readDocumentText({
    deps: { mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo, blobStore: deps.blobStore, documentTextExtractors: deps.documentTextExtractors }, input,
  });
  mountAdminJsonRoute({ errors: required.errors, app, spec: mediaTextRoute, deps: { ...mediaPortDeps({ deps }), readText } }, {
    authorization: "direct",
    forbidden: () => ({ status: 403, body: { error: "media.read is required", code: "FORBIDDEN" } }),
  });
}

/** The private 500 upload and replace shared (`sendValidationOrInternalError`'s operation and copy). */
const MEDIA_WRITE_FAILURE: FailureOptions = { operation: "routes/media/route-guards", code: "INTERNAL_ERROR", message: "The media upload or change could not finish." };

/** `replace`: Jini `mediaReplaceRoute` with the host's transactional file switch (50 MiB owner cap) and the
 *  stored-asset describer bound. Its hand-written check used `authorizeDirectOrRespond` (`"direct"`). */
export function registerAdminMediaReplaceRoute(
  { errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MediaRouteDeps },
  { videoCodecProbe }: { videoCodecProbe?: VideoCodecProbePort | undefined } = {},
): void {
  const replaceDeps = {
    ...mediaPortDeps({ deps }),
    mediaRepo: deps.mediaRepo,
    ...UPLOAD_CAPS,
    maxJsonUploadBytes: MEDIA_JSON_UPLOAD_MAX_BYTES,
    replaceFile: (input: MediaReplacement) => replaceMediaFile({ deps: { ...deps, createHash }, ...input }, { ...UPLOAD_CAPS, videoCodecProbe }),
    describeStored: (input: { media: MediaRecord; contentType: string; byteLength: number }) => toStoredMediaResponse({ ...input, resolvePublicUrls: ({ media }) => resolveMediaPublicUrls({ deps, assets: media }), resolveByteSizes: ({ media }) => resolveMediaByteSizes({ deps, media }) }),
  };
  mountAdminJsonRoute({ errors, app, spec: mediaReplaceRoute, deps: replaceDeps }, { authorization: "direct", failure: MEDIA_WRITE_FAILURE });
}

/** The product-event kind of an upload: its document/media kind refined by the verified MIME family. */
function uploadedMediaKind(required: { kind: string; contentType: string }, _optional = {}): "document" | "image" | "audio" | "video" | "other" {
  const family = required.contentType.split("/")[0];
  if (required.kind === "document") return "document";
  if (family === "image" || family === "audio" || family === "video") return family;
  return "other";
}

/** The JSON upload route's own input and answer, so the raw branch shares one spec and one mount. */
type JiniUploadInput = Parameters<typeof mediaUploadRoute.handle>[0]["input"];
type JiniUploadAnswer = Awaited<ReturnType<typeof mediaUploadRoute.handle>>;
type MediaUploadOutput = MediaUploadResult<AdminMediaDto>;

/** One raw upload: the bytes plus the fields a JSON body used to carry. */
interface RawUploadRequest {
  bytes: Buffer;
  kind: MediaKind;
  filename: string;
  contentType: string;
  alt: string | undefined;
  caption: string | undefined;
  credit: string | undefined;
}

/** What {@link mediaRawUploadParser} leaves on `req.body` for an octet-stream upload. */
interface RawMediaUploadBody {
  readonly mediaUploadBytes: Buffer;
  readonly kind: string;
  readonly filename: string;
  readonly contentType: string;
  readonly alt?: string | undefined;
  readonly caption?: string | undefined;
  readonly credit?: string | undefined;
}

function isRawMediaUploadBody(body: unknown): body is RawMediaUploadBody {
  return typeof body === "object" && body !== null && Buffer.isBuffer((body as { mediaUploadBytes?: unknown }).mediaUploadBytes);
}

/** One upload field from the `x-media-<name>` header (camelCase becomes kebab-case) or the same-named query parameter. */
function rawUploadField({ req, name }: { req: Request; name: string }): string | undefined {
  const header = `x-media-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
  const query = req.query[name];
  const value = req.get(header) ?? (typeof query === "string" ? query : undefined);
  return value === undefined || value === "" ? undefined : value;
}

/** A declared video may reach the 500 MiB owner cap; everything else keeps 50 MiB. The declaration only
 *  picks the buffer ceiling — `uploadMedia` re-checks the real sniffed bytes against the real cap. */
function rawUploadLimit({ req }: { req: Request }): number {
  return rawUploadField({ req, name: "contentType" })?.toLowerCase().startsWith("video/") ? UPLOAD_CAPS.maxVideoUploadBytes : UPLOAD_CAPS.maxUploadBytes;
}

type RawRead = { ok: true; bytes: Buffer } | { ok: false; tooLarge: true };

/**
 * Reads the request body into ONE buffer. A declared length is allocated once and each chunk copied
 * straight in; collecting a chunk list and concatenating afterwards would hold the file twice at the
 * concat. An unknown length (chunked) falls back to collecting.
 *
 * `destroyOnReturn: false` keeps the socket alive when we stop at the cap, so the 413 can still be written.
 * @complexity O(n) in the body length, one copy per chunk.
 */
async function readRawUpload({ req, limitBytes }: { req: Request; limitBytes: number }): Promise<RawRead> {
  const declared = Number(req.headers["content-length"]);
  const expected = Number.isSafeInteger(declared) && declared >= 0 ? declared : undefined;
  if (expected !== undefined && expected > limitBytes) return { ok: false, tooLarge: true };
  const bytes = expected === undefined ? undefined : Buffer.allocUnsafe(expected);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const received of req.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(received) ? received : Buffer.from(received as Uint8Array);
    total += chunk.length;
    if (total > limitBytes) return { ok: false, tooLarge: true };
    if (bytes === undefined) chunks.push(chunk);
    else chunk.copy(bytes, total - chunk.length);
  }
  return { ok: true, bytes: bytes === undefined ? Buffer.concat(chunks, total) : bytes.subarray(0, total) };
}

/**
 * The media upload's raw form: an `application/octet-stream` body becomes `{@link RawMediaUploadBody}`
 * on `req.body` (name/type/metadata ride `x-media-*` headers or query parameters), so a whole file never
 * passes through a JSON string plus base64 (about 2.4x its size held in heap). Every other content type
 * is left for the JSON parser unchanged.
 * @complexity O(n) in the body length.
 */
function mediaRawUploadParser(): RequestHandler {
  return (req, res, next) => {
    // express.json() parks an empty object on every request it does not parse, so "already parsed" is
    // body-parser's own `_body` flag (or a hand-built test request carrying the body directly).
    const alreadyParsed = (req as { _body?: boolean })._body === true || Buffer.isBuffer(req.body) || isRawMediaUploadBody(req.body);
    if (!req.is("application/octet-stream") || alreadyParsed) {
      next();
      return;
    }
    void readRawUpload({ req, limitBytes: rawUploadLimit({ req }) }).then((read) => {
      if (!read.ok) {
        req.resume();
        res.status(413).json({ error: "Request body is too large.", code: "PAYLOAD_TOO_LARGE" });
        return;
      }
      req.body = {
        mediaUploadBytes: read.bytes,
        kind: rawUploadField({ req, name: "kind" }) ?? "media",
        filename: rawUploadField({ req, name: "filename" }) ?? "",
        contentType: rawUploadField({ req, name: "contentType" }) ?? "",
        alt: rawUploadField({ req, name: "alt" }),
        caption: rawUploadField({ req, name: "caption" }),
        credit: rawUploadField({ req, name: "credit" }),
      } satisfies RawMediaUploadBody;
      next();
    }, next);
  };
}

/** The raw body's fields, validated like the JSON route's: a known kind, a name, a type for media, and bytes. */
function rawUploadRequest({ body, query }: { body: Buffer | RawMediaUploadBody; query: RouteInputContext["query"] }): RawUploadRequest {
  const queryField = (name: string): string | undefined => (typeof query[name] === "string" ? (query[name] as string) : undefined);
  const fields = isRawMediaUploadBody(body)
    ? { bytes: body.mediaUploadBytes, kind: body.kind, filename: body.filename, contentType: body.contentType, alt: body.alt, caption: body.caption, credit: body.credit }
    : { bytes: body, kind: queryField("kind") ?? "media", filename: queryField("filename") ?? "", contentType: queryField("contentType") ?? "", alt: queryField("alt"), caption: queryField("caption"), credit: queryField("credit") };
  if (fields.kind !== "media" && fields.kind !== "document") rejectRoute({ status: 400, error: "invalid media kind" });
  if (!fields.filename || (fields.kind === "media" && !fields.contentType) || fields.bytes.byteLength === 0) {
    rejectRoute({ status: 400, error: "filename, contentType, and the file bytes are required" });
  }
  return { ...fields, kind: fields.kind };
}

/** Stores one raw upload through the SAME host pipeline the JSON route uses, then records, reports and
 *  describes it exactly as that route does; its refusal ladder is the same one. */
async function storeRawUpload(
  { bytes, kind, filename, contentType, alt, caption, credit, deps, context, authorize }: RawUploadRequest & {
    deps: MediaUploadRouteDeps; context: MediaRoutePrincipal | undefined; authorize: JsonRouteAuthorize | undefined;
  },
  _optional: { signal?: AbortSignal | undefined } = {},
): Promise<JiniUploadAnswer> {
  await authorizeMedia({ authorize, permission: "media.upload" });
  const actorId = mediaActorId({ context });
  try {
    const verified = kind === "document" ? documentContentType({ filename }) : resolveUploadContentType({ bytes, declaredContentType: contentType });
    const result = await deps.storeUpload({ kind, bytes, filename, contentType: verified, alt, caption, credit, createdByPrincipal: actorId });
    // Only media uses the per-blob sniff cache; a document's type is its validated filename policy.
    if (kind === "media") await deps.recordContentType({ sha256: result.media.source.sha256, contentType: verified });
    deps.onUploaded({ actorId, kind, contentType: verified, byteLength: bytes.byteLength });
    const response = await deps.describeStored({ media: result.media, contentType: verified, byteLength: bytes.byteLength });
    return ok({ value: {
      ...response,
      ...(result.descriptionCapture === undefined ? {} : { descriptionCapture: result.descriptionCapture }),
      ...(result.conversionNotice === "web-copy-unavailable" ? { conversionNotice: "web-copy-unavailable" as const } : {}),
    } });
  } catch (err) {
    rejectMediaError({ err, mappings: [MEDIA_CONFLICT, MEDIA_UPLOAD_SIZE, MEDIA_VALIDATION], outwardErrorMessage: deps.outwardErrorMessage });
  }
}

type RawAwareUploadInput = { source: "json"; input: JiniUploadInput } | { source: "raw"; request: RawUploadRequest };

/** The upload spec with the raw branch added: an octet-stream body parses its own fields, every other
 *  body is Jini's JSON route unchanged (so old base64 clients keep working for one release). */
const rawAwareMediaUploadRoute = defineJsonRoute<RawAwareUploadInput, MediaUploadOutput, MediaUploadRouteDeps, MediaRoutePrincipal>({
  method: mediaUploadRoute.method,
  path: mediaUploadRoute.path,
  parse: (raw) => {
    if (Buffer.isBuffer(raw.body) || isRawMediaUploadBody(raw.body)) return ok({ value: { source: "raw", request: rawUploadRequest({ body: raw.body, query: raw.query }) } });
    const parsed = mediaUploadRoute.parse(raw);
    if (!parsed.ok) return parsed;
    return ok({ value: { source: "json", input: parsed.value } });
  },
  handle: async (args, optional) => {
    if (args.input.source === "json") return mediaUploadRoute.handle({ ...args, input: args.input.input }, optional);
    return storeRawUpload({ ...args.input.request, deps: args.deps, context: args.context, authorize: args.authorize }, optional);
  },
}, { successStatus: mediaUploadRoute.successStatus });

/**
 * `upload`: Jini `mediaUploadRoute` with the host's upload pipeline (50 MiB owner cap, document archive
 * reader), sniff-type store, product event and stored-asset describer bound. Its hand-written route
 * refused a bad body BEFORE reading the session, so the mount defers a missing principal to `authorize`;
 * its check used `authorizeDirectOrRespond` (`"direct"`).
 *
 * Two body forms reach it. `application/octet-stream` is the raw form: {@link mediaRawUploadParser}
 * reads the bytes once (no JSON string, no base64) and the name/type/metadata ride `x-media-*` headers
 * or query parameters. JSON with base64-encoded bytes (`dataBase64`) stays for old clients for one
 * release; `express.json()`'s limit in `server/runtime/composition/app.ts` is still sized for it.
 * The video import rule (2026-10-31) is opt-in through `videoImport`, so a bare mount never converts.
 */
export function registerAdminMediaUploadRoute(
  { errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MediaRouteDeps },
  { videoImport }: { videoImport?: VideoImportOptions } = {},
): void {
  const uploadPorts = {
    createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo,
    renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore, documentArchiveReader: createDocumentArchiveReader(documentArchiveDeps),
  };
  // The owner's video import size rule (a video over the import size is converted after it is stored, the original stays)
  // is applied by the one shared uploader every import path uses; see import-video-conversion.ts.
  const convertingUpload = createConvertingUploader({ uploadDeps: uploadPorts, caps: UPLOAD_CAPS, mediaRepo: deps.mediaRepo, clock: deps.clock }, { video: videoImport });
  const storeUpload = (input: MediaUploadInput) => convertingUpload({ workspaceId: deps.workspaceId, ...input });
  const uploadDeps = {
    ...mediaPortDeps({ deps }),
    maxJsonUploadBytes: MEDIA_JSON_UPLOAD_MAX_BYTES,
    storeUpload,
    recordContentType: ({ sha256, contentType }: { sha256: string; contentType: string }) => deps.mediaContentTypeStore.set({ workspaceId: deps.workspaceId, sha256, contentType }),
    onUploaded: ({ actorId, kind, contentType, byteLength }: { actorId: string; kind: MediaKind; contentType: string; byteLength: number }) => captureMediaUploaded({
      tracker: deps.tracker, actorId, byteLength, kind: uploadedMediaKind({ kind, contentType }), source: "admin",
    }),
    describeStored: (input: { media: MediaRecord; contentType: string; byteLength: number }) => toStoredMediaResponse({ ...input, resolvePublicUrls: ({ media }) => resolveMediaPublicUrls({ deps, assets: media }), resolveByteSizes: ({ media }) => resolveMediaByteSizes({ deps, media }) }),
  };
  mountAdminJsonRoute({ errors, app, spec: rawAwareMediaUploadRoute, deps: uploadDeps }, {
    authorization: "direct", failure: MEDIA_WRITE_FAILURE, deferMissingPrincipal: true, bodyParsers: [mediaRawUploadParser()],
  });
}

export const registerAdminMediaUpdateRoute: MediaRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const updateDeps = { ...mediaPortDeps({ deps }), ...mediaAssetLookups({ deps }), clock: deps.clock, mediaRepo: deps.mediaRepo };
  mountAdminJsonRoute({ errors, app, spec: mediaUpdateRoute, deps: updateDeps }, { authorization: "direct", failure: operationOnlyFailure({ operation: "routes/media/update" }) });
};

export const registerAdminMediaTrashRoute: MediaRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const trashDeps = { ...mediaPortDeps({ deps }), ...mediaAssetLookups({ deps }), clock: deps.clock, mediaRepo: deps.mediaRepo, removeMedia: deps.removeMedia };
  mountAdminJsonRoute({ errors, app, spec: mediaTrashRoute, deps: trashDeps }, adminRouteMountOptions({ operation: "routes/media/trash", authorization: "direct" }));
};

export const registerAdminMediaDeleteRoute = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MediaRouteDeps & MediaWhereUsedDeps }, _optional: Record<string, never> = {}): void => {
  const purgeDeps = {
    mediaRepo: deps.mediaRepo, entryRefsRepo: deps.entryRefsRepo, postRepo: deps.postRepo, blobRepo: deps.assetBlobRepo,
    renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore, clock: deps.clock,
  };
  const deleteDeps = {
    ...mediaPortDeps({ deps }),
    purgeMedia: (input: { workspaceId: string; id: string }) => purgeMedia({ deps: purgeDeps, input }),
    forgetRemovedMedia: (input: { workspaceId: string; id: string }) => deps.forgetRemovedMedia(input),
  };
  mountAdminJsonRoute({ errors, app, spec: mediaDeleteRoute, deps: deleteDeps }, adminRouteMountOptions({ operation: "routes/media/delete", authorization: "guarded" }));
};

/** The provider store's deps, read from `deps` per request so a test's later replacement is honoured. */
function mediaProviderStoreDeps({ deps }: { deps: MediaProviderRouteDeps }, _optional: Record<string, never> = {}) {
  return {
    repo: deps.mediaProviderCredentialRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring,
    clock: deps.clock, idGen: deps.idGen, providerCatalog: deps.mediaProviderRegistry,
  };
}

export const registerAdminMediaGetProvidersRoute: MediaProviderRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const getProviders = ({ workspaceId }: { workspaceId: string }) => getMediaProviderCredentialsModel({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: deps.mediaProviderCredentialRepo }, workspaceId });
  mountAdminJsonRoute({ errors, app, spec: mediaGetProvidersRoute, deps: { ...mediaPortDeps({ deps }), getProviders } }, adminRouteMountOptions({ operation: "routes/media/get-providers", authorization: "direct" }));
};

/** GET the admin provider cards, projected per request from the live registry generation uses, so a
 *  plugin vendor mounted after boot is listed exactly when it can generate. */
export const registerAdminMediaProviderCatalogRoute: MediaProviderRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const listCatalog = () => projectMediaProviderCatalog({ registry: deps.mediaProviderRegistry, aliases: MEDIA_PROVIDER_ALIASES });
  mountAdminJsonRoute({ errors, app, spec: mediaProviderCatalogRoute, deps: { ...mediaPortDeps({ deps }), listCatalog } }, adminRouteMountOptions({ operation: "routes/media/provider-catalog", authorization: "direct" }));
};

/** The legacy whole-set PUT: its `If-Match` basis is compared by the store INSIDE the writer boundary
 *  (`saveMediaProviderCredentials`' planner), and a mismatch answers `stale` with nothing written. The
 *  saved answer is re-read in one list so the map and its revision describe the same stored set. */
export const registerAdminMediaPutProvidersRoute: MediaProviderRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const saveProviders = async (
    { workspaceId, providers, expectedRevision }: { workspaceId: string; providers: Record<string, unknown>; expectedRevision: string },
  ): Promise<MediaProvidersSaveOutcome> => {
    try {
      await saveMediaProviderCredentials({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...mediaProviderStoreDeps({ deps }) }, input: { workspaceId, providers: providers as Record<string, never> } }, { expectedRevision });
    } catch (err) {
      if (err instanceof MediaProviderCredentialStaleError) return { outcome: "stale" };
      throw err;
    }
    return { outcome: "saved", ...(await getMediaProviderCredentialsModel({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: deps.mediaProviderCredentialRepo }, workspaceId })) };
  };
  const putDeps = { ...mediaPortDeps({ deps }), saveProviders, saveErrorMappings: MEDIA_PROVIDER_SAVE_ERRORS };
  const spec = { ...mediaPutProvidersRoute, readHeaders: [MEDIA_PROVIDERS_REVISION_REQUEST_HEADER] };
  mountAdminJsonRoute({ errors, app, spec, deps: putDeps }, adminRouteMountOptions({ operation: "routes/media/put-providers", authorization: "direct" }));
};

/** PATCH one provider: only the named provider is written, merged against its current row. */
export const registerAdminMediaPatchProviderRoute: MediaProviderRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const patchProvider = ({ workspaceId, providerId, fields }: { workspaceId: string; providerId: string; fields: { apiKey?: string; baseUrl?: string; model?: string } }) =>
    patchMediaProvider({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...mediaProviderStoreDeps({ deps }) }, workspaceId, providerId, fields });
  const patchDeps = { ...mediaPortDeps({ deps }), patchProvider, saveErrorMappings: MEDIA_PROVIDER_SAVE_ERRORS };
  mountAdminJsonRoute({ errors, app, spec: mediaPatchProviderRoute, deps: patchDeps }, adminRouteMountOptions({ operation: "routes/media/patch-provider", authorization: "direct" }));
};

const registerAdminMediaBatchProvidersRoute: MediaProviderRouteRegistrar = ({ errors, app, deps }, _optional = {}) => {
  const applyProviderChanges: MediaBatchProvidersRouteDeps["applyProviderChanges"] = (required, _optional = {}) =>
    applyMediaProviderChanges({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, ...mediaProviderStoreDeps({ deps }) }, ...required });
  const batchDeps = { ...mediaPortDeps({ deps }), applyProviderChanges, saveErrorMappings: MEDIA_PROVIDER_SAVE_ERRORS };
  mountAdminJsonRoute({ errors, app, spec: mediaBatchProvidersRoute, deps: batchDeps }, adminRouteMountOptions({ operation: "routes/media/batch-providers", authorization: "direct" }));
};

/** DELETE one provider: exactly the bound workspace and the named provider, catalog or not. */
export const registerAdminMediaDeleteProviderRoute: MediaProviderRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  const removeProvider = ({ workspaceId, providerId }: { workspaceId: string; providerId: string }) =>
    removeMediaProvider({ deps: { ...MEDIA_CREDENTIAL_BINDINGS, repo: deps.mediaProviderCredentialRepo }, workspaceId, providerId });
  const deleteDeps = { ...mediaPortDeps({ deps }), removeProvider, saveErrorMappings: MEDIA_PROVIDER_SAVE_ERRORS };
  mountAdminJsonRoute({ errors, app, spec: mediaDeleteProviderRoute, deps: deleteDeps }, adminRouteMountOptions({ operation: "routes/media/delete-provider", authorization: "direct" }));
};

/** The `RouteDeps` slice the usage route reads (the usage scan's repos plus the port fields). */
type MediaWhereUsedDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "mediaRepo" | "entryRefsRepo" | "postRepo">;

/** Resolve the same workspace-scoped asset and reference scan for either entry point. */
export function bindMediaUsage({ deps }: { deps: MediaWhereUsedDeps }, _optional = {}): import("#src/features/media/tool-registrations").MediaUsageToolDeps {
  return {
    workspaceId: deps.workspaceId, authorize: (input) => deps.authorize(input),
    mediaRepo: { findById: (input) => deps.mediaRepo.findById(input) },
    findWhereUsed: (input) => findMediaWhereUsed({ deps, input }),
  };
}

/** GET where-used (Jini spec `mediaWhereUsedRoute`). It read `deps.authorize` directly, never the
 *  publishing-credential override, so it mounts with `authorizeDirectOrRespond` semantics. The usage
 *  scan reads `deps` per request, so a test's later replacement of a repo method is still honoured. */
export const registerAdminMediaWhereUsedRoute = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MediaWhereUsedDeps }, _optional: Record<string, never> = {}): void => {
  mountAdminJsonRoute({ errors, app, spec: mediaWhereUsedRoute, deps: {
    ...mediaPortDeps({ deps }),
    ...bindMediaUsage({ deps }),
  } }, adminRouteMountOptions({ operation: "routes/media/where-used", authorization: "direct" }));
};

/** The `RouteDeps` slice the URL import reads: the asset routes' deps plus the dedicated egress client. */
type MediaImportUrlRouteDeps = MediaRouteDeps & Pick<RouteDeps, "mediaImportHttpClient">;

/** The bounded grid queries; the durable SQL media repo provides them, in-memory doubles do not. */
type MediaGridQueries = Pick<SqlMediaRepo, "listGridPage" | "findGridItem" | "listGridTrashDeadlines">;

/** The repo's bounded grid queries, or a plain 501 when this store has none. Read per
 *  request so a test's later replacement of the repo or one of its methods is honoured.
 *  @complexity O(1). */
function gridQueries({ repo }: { repo: MediaRouteDeps["mediaRepo"] }, _optional: Record<string, never> = {}): MediaGridQueries {
  const candidate = repo as Partial<MediaGridQueries>;
  if (typeof candidate.listGridPage === "function" && typeof candidate.findGridItem === "function") return repo as unknown as MediaGridQueries;
  // Never fall back to a full-library read and slice it: that is the unbounded path this route replaces.
  return rejectRoute({ status: 501, error: "this media store cannot answer grid pages" });
}

/** DTO enrichment for exactly the answered rows: recorded content types only (no byte sniffing on a
 *  grid read), public URLs and blob sizes. @complexity O(n) in `media.length` plus the batch lookups. */
async function enrichGridMedia({ deps, media }: { deps: MediaRouteDeps; media: readonly MediaRecord[] }, _optional: Record<string, never> = {}): ReturnType<MediaGridRouteDeps["enrichMedia"]> {
  const sha256s = [...new Set(media.filter((item) => item.kind !== "document").map((item) => item.source.sha256))];
  const [contentTypesBySha256, publicUrlsById, byteSizesBySha256] = await Promise.all([
    deps.mediaContentTypeStore.getMany({ workspaceId: deps.workspaceId, sha256s }),
    resolveMediaPublicUrls({ deps, assets: media }),
    resolveMediaByteSizes({ deps, media }),
  ]);
  return { contentTypesBySha256, publicUrlsById, byteSizesBySha256 };
}

/** GET grid (Jini spec `mediaGridRoute`): one bounded page or one exact asset, beside the full list.
 *  Like the list route it answers 404 for a foreign workspace and asks `media.read` directly. Both
 *  orders page: alphabetical is decided in the repo over a bounded id + title key set, because no SQL
 *  collation reproduces the admin's `localeCompare` title order (`media-grid-query.ts`).
 *  @complexity O(1) setup; per request one bounded page read plus the summary aggregate. */
export const registerAdminMediaGridRoute = ({ errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MediaRouteDeps }, _optional: Record<string, never> = {}): void => {
  mountAdminJsonRoute({ errors, app, spec: mediaGridRoute, deps: {
    ...mediaPortDeps({ deps }),
    clock: deps.clock,
    retentionDays: TRASH_RETENTION_DAYS,
    readTrashDeadlines: (required, optional) => gridQueries({ repo: deps.mediaRepo }).listGridTrashDeadlines(required, optional),
    readPage: (required, optional) => gridQueries({ repo: deps.mediaRepo }).listGridPage(required, optional),
    findItem: (required) => gridQueries({ repo: deps.mediaRepo }).findGridItem(required),
    enrichMedia: ({ media }) => enrichGridMedia({ deps, media }),
  } }, adminRouteMountOptions({ operation: "routes/media/grid", authorization: "direct" }));
};

/** POST import-url (Jini spec `mediaImportUrlRoute`). It read `deps.authorize` directly, so it mounts
 *  with `authorizeDirectOrRespond` semantics. `logEgressRefusal` receives an egress refusal's full
 *  diagnosis; without it, the operator console does.
 *  @complexity O(1) setup; per request as the spec. */
export function registerAdminMediaImportUrlRoute(
  { errors, app, deps }: { errors: RouteErrorPorts; app: Express; deps: MediaImportUrlRouteDeps },
  optional: { logEgressRefusal?: (line: string) => void; videoImport?: VideoImportOptions } = {},
): void {
  const convertingUpload = createConvertingUploader({
    uploadDeps: { createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo, renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore },
    caps: UPLOAD_CAPS, mediaRepo: deps.mediaRepo, clock: deps.clock,
  }, { video: optional.videoImport });
  mountAdminJsonRoute({ errors, app, spec: mediaImportUrlRoute, deps: {
    ...mediaPortDeps({ deps }),
    // This is the dedicated MEDIA_IMPORT_EGRESS_POLICY client from composition, never the
    // credentialed-request client (which has a smaller cap and a different redirect policy).
    fetchImage: ({ url }) => fetchImage({ deps: { httpClient: deps.mediaImportHttpClient }, url }),
    uploadMedia: (input) => convertingUpload(input),
    mediaContentTypeStore: { set: (input) => deps.mediaContentTypeStore.set(input) },
    egressRefusalMessage: ({ error }) => egressRefusalMessage({ error }, { log: optional.logEgressRefusal }),
    toMediaResponse: async ({ media, contentType, byteSize }) => {
      const publicUrl = (await resolveMediaPublicUrls({ deps, assets: [media] })).get(media.id) ?? null;
      return toAdminMediaResponse({ media, contentType, publicUrl, byteSize });
    },
  } }, adminRouteMountOptions({ operation: "routes/media/import-url", authorization: "direct" }));
}

/** The caller-safe sentence for an egress refusal, or `undefined` for any other failure.
 *  @complexity O(1). */
function egressRefusalMessage({ error }: { error: unknown }, optional: { log?: ((line: string) => void) | undefined } = {}): string | undefined {
  if (!(error instanceof EgressRefusedError)) return undefined;
  // Full DNS diagnosis is operator-log-only, matching the assistant tool's refusal contract.
  (optional.log ?? console.warn)(`[media-import] admin URL import refused: ${error.message}`);
  return error.callerSafeMessage;
}

export function createMediaModule(
  deps: MediaRouteDeps & MediaProviderRouteDeps & MediaRenditionRouteDeps & MediaImportUrlRouteDeps & MediaWhereUsedDeps,
  { videoImport }: { videoImport?: VideoImportOptions } = {},
): ServerModuleHandle<RouteRegistration> {
  return {
    name: "media",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerAdminMediaListRoute({ errors, app, deps });
      registerAdminMediaGridRoute({ errors, app, deps });
      registerAdminMediaWhereUsedRoute({ errors, app, deps });
      registerAdminMediaUploadRoute({ errors, app, deps }, { videoImport });
      registerAdminMediaImportUrlRoute({ errors, app, deps }, { videoImport });
      registerAdminMediaReplaceRoute({ errors, app, deps }, { videoCodecProbe: videoImport?.ports.videoCodecProbe });
      registerAdminMediaUpdateRoute({ errors, app, deps });
      registerAdminMediaTrashRoute({ errors, app, deps });
      registerAdminMediaDeleteRoute({ errors, app, deps });
      registerAdminMediaOriginalRoute({ errors, app, deps });
      registerAdminMediaTextRoute({ errors, app, deps });
      registerPublicMediaRoutes({ app, deps });
      registerAdminMediaProviderCatalogRoute({ errors, app, deps });
      registerAdminMediaGetProvidersRoute({ errors, app, deps });
      registerAdminMediaPutProvidersRoute({ errors, app, deps });
      registerAdminMediaPatchProviderRoute({ errors, app, deps });
      registerAdminMediaBatchProvidersRoute({ errors, app, deps });
      registerAdminMediaDeleteProviderRoute({ errors, app, deps });
    },
  };
}
