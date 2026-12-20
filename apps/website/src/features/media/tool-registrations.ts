import { buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId } from "@jini-ai/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import type { MediaWhereUsedRouteDeps } from "@jini-ai/cms/admin-http/routes/media/where-used";
import { mediaUsageMetadata } from "../../contracts/core/tool-metadata/admin-parity.js";
import { UPLOAD_CAPS } from "@tovu/contracts/upload-limits";
import { captureMediaUploaded } from "@jini-ai/cms/media/site/analytics";
import { withLargeUploadRouting } from "@jini-ai/cms/media/site/large-upload-routing";
import { LARGE_UPLOAD_ROUTING } from "./large-upload-routing-copy.js";
import { withChatPreview } from "@jini-ai/cms/media/site/chat-preview";
import { CONVERT_VIDEO_TOOL_ID, type ImageCodecPort, type MediaTranscoderPort, type VideoCodecProbePort } from "@jini-ai/cms/media";
import { createDerivedMediaLink } from "@jini-ai/cms/media/site/derived-media-link";
import { toolMetadata as jiniMediaMetadata } from '@jini-ai/core/tool-metadata/media';
import { toolMetadata as videoConversionMetadata } from "@jini-ai/core/tool-metadata/media-video-conversion";
import { withToolMetadata } from '@jini-ai/core';
import { nowIso } from "@jini-ai/core/primitives";

import type { ToolContributor } from "@jini-ai/core";
import { buildMediaRegistrations, mediaDerivedRisk, type MediaRecord, type MediaToolDeps } from "@jini-ai/cms/media";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { requireInputRecord, requireString, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { sniffContentType } from "@jini-ai/cms/media";
import { resolveMediaPublicUrls } from "./public-urls.js";
import { assertAllowedSniffedContentType } from "@jini-ai/cms/media/site/upload-content-type";
import type { MediaPublicUrlDeps, RemoveMediaFn } from "@jini-ai/cms/media/site/contracts";
import type { StagedMediaTranscoderPort } from "@jini-ai/core/contracts/site/cms-media";

/**
 * `media_upload_asset`'s real `recordUploadContentType` implementation for this host — sniffs the
 * REAL type from the uploaded bytes (`sniffContentType`) and records it via `mediaContentTypeStore`,
 * the SAME store/method the HTTP admin upload route and `media_generate_asset`
 * (`features/media-generation/tool-registrations.ts`) already write through. Never the caller's
 * declared `contentType` string: recording that instead would let an operator's "Images"/"Videos"
 * tab, and this host's own `/m/...` public rendition route, disagree with what the bytes actually
 * are — the exact "an attacker/careless-caller-controlled `contentType` header is trusted" gap
 * `uploadMedia`'s own header (`@jini-ai/cms/media`) already discloses for the upload-validation step,
 * and `content-type-store.ts`'s header states as this store's own invariant.
 *
 * ALWAYS returns a hook, even when `routeDeps.mediaContentTypeStore` is not wired: the allowlist
 * check below must run on every upload, not only on hosts that opted into content-type recording.
 * `assertAllowedSniffedContentType` (`upload-content-type.ts`) sniffs the bytes and throws the SAME
 * `MediaValidationError` `resolveUploadContentType`'s declared-type check throws, so this is a shape
 * rejection Jini's `uploadMedia` caller-facing contract already surfaces to the model (see that
 * file's `tool-registrations.ts:136-138`). Only once that passes does this record the type — and
 * only when `store` exists, matching the pre-fix degrade-soft contract for hosts with no store.
 *
 * @throws MediaValidationError bytes sniff outside `DEFAULT_ALLOWED_MIME_TYPES` — the caller's own
 *   rollback-and-rethrow (Jini's `media_upload_asset` handler) deletes the media/blob/rendition rows
 *   `uploadMedia()` just wrote, so no unlabeled OR mistyped row survives.
 * @complexity O(bytes.length) once, bounded by `sniffContentType`'s own fixed-window magic-byte
 *   scan (see that function's own doc) — not proportional to the upload size cap.
 */
function buildRecordUploadContentType(
  routeDeps: MediaToolDeps & MediaPublicUrlDeps
): (params: { media: MediaRecord; bytes: Uint8Array }) => Promise<void> {
  const store = routeDeps.mediaContentTypeStore;
  return async ({ media, bytes }) => {
    const contentType = assertAllowedSniffedContentType({ bytes });
    if (store) {
      await store.set({ workspaceId: routeDeps.workspaceId, sha256: media.source.sha256, contentType });
    }
    const family = contentType.split("/")[0];
    // Jini calls this hook only for a fresh row stamped from this invocation's ctx.principal.id.
    if (media.createdBy == null) throw new Error("Uploaded media has no creating principal");
    captureMediaUploaded({ tracker: routeDeps.tracker, actorId: media.createdBy, byteLength: bytes.length,
      kind: family === "image" || family === "audio" || family === "video" ? family : "other", source: "assistant" });
  };
}

/** Host-injected video converter (an ffmpeg adapter built at the composition root). Absent means this
 * host cannot convert video, so `media_convert_video` is not offered. Never vendored into core. */
/** The host video adapters: the converter, and the codec probe whose result the store keeps as a playback hint. */
export interface MediaConversionPorts { transcoder?: MediaTranscoderPort; stagedTranscoder?: StagedMediaTranscoderPort; videoCodecProbe?: VideoCodecProbePort }

const MEDIA_TRASH_TOOL_ID = "media_trash_asset";

/** See `trash/trash-item-tool.ts`'s identical constant's doc — duplicated here rather than
 *  imported, the same "structurally typed, no `features/trash` import" convention this file's own
 *  {@link RemoveMediaFn} doc already follows. */
const ASSISTANT_ACTOR_PLUGIN_ID = "assistant";

/**
 * The one field this shim adds to Jini's `MediaToolDeps`.
 *
 * Declared here (rather than widening `MediaToolDeps` in `@jini-ai/cms`) for the same reason the
 * confirmation gate itself lives here: `@jini-ai/cms` is host-agnostic and knows nothing about
 * Tovu's Trash. It is folded into `assistant/tool-registrations.ts`'s `AssistantToolRegistryDeps`
 * so both composition roots satisfy it structurally.
 */
export interface MediaTrashToolDeps {
  removeMedia: RemoveMediaFn;
}

/** Records reversible media removal in the host's Trash, then uses the package handler's reply.
 * Both permission checks and the transactional version check remain; no consent card is needed. */
function buildMediaTrashHandler(
  routeDeps: MediaToolDeps & MediaTrashToolDeps,
  originalHandler: ToolHandler
): ToolHandler {
  return async (ctx) => {
    const mediaId = requireString({ input: requireInputRecord({ input: ctx.input }), key: "mediaId" });
    await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "media.delete" }, { entityType: "media", entityId: mediaId });

    const existing = await routeDeps.mediaRepo.findById({ workspaceId: routeDeps.workspaceId, id: mediaId });
    if (!existing) throw new Error(`media asset '${mediaId}' was not found`);

    // Resolve the latest version for the transactional removal.
    const current = await routeDeps.mediaRepo.findById({ workspaceId: routeDeps.workspaceId, id: mediaId });
    if (!current) throw new Error(`media asset '${mediaId}' was not found`);

    // The marker flip and the Trash index row, as one transaction. `originalHandler` still runs
    // afterwards and still owns the tool's reply shape — `trashMedia` is idempotent (an asset
    // already `trashed` is returned unchanged, no second version bump), so it renders the row
    // this flip produced instead of performing a second one. That is what keeps the agent path
    // and the HTTP route on the same single delete chokepoint with no change to `@jini-ai/cms`.
    const removed = await routeDeps.removeMedia({
      workspaceId: routeDeps.workspaceId,
      id: mediaId,
      display: { title: current.title, subtitle: current.slug },
      at: nowIso({ clock: routeDeps.clock }),
      expectedVersion: current.version,
      actor: { principalId: ctx.principal.id, pluginId: ASSISTANT_ACTOR_PLUGIN_ID },
    });
    if (!removed.ok) {
      throw new Error(
        removed.reason === "not-found"
          ? `media asset '${mediaId}' was not found`
          : `media asset '${mediaId}' changed during removal — nothing was trashed`
      );
    }

    const result = (await originalHandler(ctx)) as Record<string, unknown>;
    return { trashed: true, cancelled: false, ...result };

  };
}

/**
 * `buildMediaRegistrations` wired with this host's real `resolvePublicUrls`
 * ({@link resolveMediaPublicUrls}) and `recordUploadContentType`
 * ({@link buildRecordUploadContentType}) implementations, plus `media_trash_asset`'s Trash
 * adapter ({@link buildMediaTrashHandler}) wrapped over the Jini-provided handler — this is
 * what `contributeMediaTools` below registers, in place of passing `buildMediaRegistrations` straight
 * through.
 *
 * Exported (2026-09-08) so a test can call it directly with a fake `MediaToolDeps &
 * MediaPublicUrlDeps` mirroring every sibling domain's own
 * `build<Domain>Registrations` export (`buildWidgetsRegistrations`, `buildRedirectsRegistrations`,
 * ...) — `media/__tests__/agent-tools.trash-confirmation.test.ts` is what needed it.
 *
 * `UPLOAD_CAPS` (2026-09-21): every OTHER upload path into this package
 * (the admin HTTP upload route, `duplicate-asset.ts`, `media-generation`'s and `media-import`'s own
 * tool registrations) already calls `uploadMedia` with this host's upload-limit override
 * instead of `@jini-ai/cms/media`'s 10 MiB `DEFAULT_MAX_UPLOAD_BYTES` — this was the one remaining
 * upload path (and the one a chat attachment promoted into the library also goes through) still
 * silently stuck at 10 MiB, because `MediaToolDeps` had no field to carry a cap until
 * `@jini-ai/cms/media`'s `maxUploadBytes` addition. Passed explicitly here (not merely via
 * `...routeDeps`) since `RouteDeps` itself has no `maxUploadBytes` field — this host's cap is a fixed
 * constant, not a per-request value.
 */
export function buildMediaRegistrationsForTovu(
  { routeDeps }: {
    routeDeps: MediaToolDeps & MediaPublicUrlDeps & MediaTrashToolDeps & { imageCodec?: ImageCodecPort };
  },
  { transcoder }: MediaConversionPorts = {},
): ToolRegistration[] {
  // Jini binds creation attribution to each invocation's authenticated principal, so parallel
  // agent/user uploads and chat promotions never share mutable actor state.
  // `videoConversion` is passed only when the host injected a converter: with none, the assistant
  // is never shown `media_convert_video` (Jini leaves the tool out), rather than shown a tool that
  // can only refuse.
  const registrations = buildMediaRegistrations(routeDeps, {
    listContentTypes: routeDeps.mediaContentTypeStore,
    resolvePublicUrls: ({ assets }) => resolveMediaPublicUrls({ deps: routeDeps, assets }),
    recordUploadContentType: buildRecordUploadContentType(routeDeps),
    ...UPLOAD_CAPS,
    ...(transcoder ? { videoConversion: { transcoder, linkDerivedMedia: createDerivedMediaLink({ mediaRepo: routeDeps.mediaRepo, clock: routeDeps.clock, description: ({ title }) => `Web-playable copy of "${title}".`, refusal: "The converted video could not be linked to its original, so it was not kept." }) } } : {}),
  });

  return withToolMetadata({ registrations, metadata: jiniMediaMetadata }).map((registration): ToolRegistration => {
    // Replace the shipped card with the same declaration plus this host's search words.
    if (registration.descriptor.id === CONVERT_VIDEO_TOOL_ID) {
      return { ...registration, descriptor: { ...registration.descriptor, metadata: videoConversionMetadata[CONVERT_VIDEO_TOOL_ID] } };
    }
    if (registration.descriptor.id === "media_upload_asset") {
      return { ...registration, handler: async (ctx, optional = {}) => {
        const result = await registration.handler(ctx, optional) as { media: { title: string; publicUrl: string | null } };
        if (!routeDeps.imageCodec) return result;
        // Reuse the successful upload's bytes; attachment promotion delegates to this same handler.
        const input = requireInputRecord({ input: ctx.input });
        const bytes = Buffer.from(requireString({ input, key: "dataBase64" }), "base64");
        return withChatPreview({ routeDeps, bytes, contentType: sniffContentType({ bytes }), result });
      } };
    }
    if (registration.descriptor.id === MEDIA_TRASH_TOOL_ID) {
      return { ...registration, handler: buildMediaTrashHandler(routeDeps, registration.handler) };
    }
    return registration;
  }).map((registration) => withLargeUploadRouting({ registration, routingText: LARGE_UPLOAD_ROUTING }));
}

/**
 * Contributes Media's AI tools to the assistant's catalog — called once by
 * `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`, not by importing this
 * module. `assistant/tool-registrations.ts` no longer imports `buildMediaRegistrations`/
 * `mediaDerivedRisk` by name (only `MediaToolDeps` as an erased `import type`); this is the seam that
 * replaced it — see this file's own header above for why the earlier attempt closed a cycle and why
 * this retry does not.
 */
export function contributeMediaTools(ports: MediaConversionPorts = {}): ToolContributor<MediaToolDeps & MediaPublicUrlDeps & MediaTrashToolDeps & { imageCodec?: ImageCodecPort }, AssistantSurfaceDeps> {
  // `media_convert_video` is wired exactly when a transcoder is injected, so it is classified exactly
  // then: it writes a new derived asset (Jini's own classification of the same handler).
  const risk = ports.transcoder ? new Map([...mediaDerivedRisk, [CONVERT_VIDEO_TOOL_ID, "mutates-durable-state" as const]]) : mediaDerivedRisk;
  return { domain: "media", build: (routeDeps) => buildMediaRegistrationsForTovu({ routeDeps }, ports), risk };
}

export interface MediaUsageToolDeps extends MediaWhereUsedRouteDeps {
  authorize: AuthorizeFn;
}

const usageTool: AgentToolDefinition = {
  name: "media_where_used",
  description:
    "Find every post, page, and widget referencing a media asset by ID, including both its current slug and any retired slugs.\n" +
    "Use when: checking where an image, video, or file is used across the site before replacing, editing, or trashing it.\n" +
    "Don't use when: listing media assets or finding a mediaId first (use content_read.media_asset instead) or trashing an unused asset (use media_trash_asset or trash_item instead).\n" +
    "Arguments: mediaId — required non-empty media asset ID from content_read.media_asset.\n" +
    "Returns: { mediaId, whereUsed } listing every referencing post, page, and widget.\n" +
    "Side effects: None; read-only reference scan.\n" +
    "Fails when: caller lacks media.read permission, or throws ToolInputError if unexpected keys are passed, mediaId is missing, or no media asset matches mediaId.\n" +
    'Keywords: where image used, media references, find asset usage. Example requests: "Which pages and posts use this hero image?"; "Check if this media asset is used anywhere before I delete it".',
  sideEffects: "none",
  authorization: { permission: "media.read" },
  inputExample: { mediaId: "asset-homepage-hero" }, inputSchema: { type: "object", additionalProperties: false, required: ["mediaId"], properties: { mediaId: { type: "string", minLength: 1 } } },
};

export const mediaUsageCatalog = [usageTool] as const;
export const mediaUsageRisk: DerivedRiskByToolId = new Map([[usageTool.name, "none"]]);

export function buildMediaUsageRegistrations(deps: MediaUsageToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "media-usage", catalogModule: "features/media/tool-registrations.ts", metadata: mediaUsageMetadata,
    catalog: indexCatalogById({ catalog: mediaUsageCatalog }), derivedRisk: mediaUsageRisk,
    handlers: { media_where_used: async ctx => {
      const input = requireInputRecord({ input: ctx.input });
      refuseUnexpectedKeys({ input, allowed: ["mediaId"] });
      const id = requireString({ input, key: "mediaId" });
      const { workspaceId } = deps;
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId,
        principalId: ctx.principal.id, permission: "media.read" }, { entityType: "media" });
      const media = await deps.mediaRepo.findById({ workspaceId, id });
      if (!media) throw new ToolInputError({ message: "Media was not found. Use content_read.media_asset to find an asset ID." });
      return { mediaId: media.id, whereUsed: await deps.findWhereUsed({ workspaceId, mediaId: media.id, slug: media.slug }) };
    } },
  });
}
