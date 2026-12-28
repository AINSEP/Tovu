/** @file The assistant's setter for a video's caption track: the record field the public player already renders. */
import { buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, requireString, ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId, type ToolRegistration } from "@jini-ai/core";
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import { nowIso, type Clock } from "@jini-ai/core/primitives";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { parseOptionalMediaVersion, type MediaRecord, type MediaToolDeps } from "@jini-ai/cms/media";
import type { MediaContentTypeStorePort } from "@jini-ai/cms/media/site/content-type-store";
import { mediaCaptionsMetadata } from "../../contracts/core/tool-metadata/admin-parity.js";

/** The language tags the caption player accepts; it silently drops the whole track for any other. */
const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

export interface MediaCaptionsToolDeps {
  authorize: AuthorizeFn;
  workspaceId: string;
  clock: Clock;
  mediaRepo: MediaToolDeps["mediaRepo"];
  mediaContentTypeStore: MediaContentTypeStorePort;
}

const captionsTool: AgentToolDefinition = {
  name: "media_set_captions",
  description: "Set, change or remove the captions (subtitles) track shown on a video. Upload the WebVTT (.vtt) file to media first, then give its media ID and language. "
    + "An empty captionsAssetId removes the captions. Omit captionsAssetId, srclang or label to keep the current value; an empty label clears it. "
    + "Pass expectedVersion from content_read.media_asset so a newer edit is not overwritten.",
  sideEffects: "mutates-durable-state",
  authorization: { permission: "media.update" },
  inputExample: { mediaId: "asset-launch-video", captionsAssetId: "asset-launch-captions", srclang: "en", label: "English" },
  inputSchema: {
    type: "object", additionalProperties: false, required: ["mediaId"],
    properties: {
      mediaId: { type: "string", minLength: 1 },
      captionsAssetId: { type: "string" },
      srclang: { type: "string" },
      label: { type: "string" },
      expectedVersion: { type: "integer", minimum: 1 },
    },
  },
};

export const mediaCaptionsCatalog = [captionsTool] as const;
export const mediaCaptionsRisk: DerivedRiskByToolId = new Map([[captionsTool.name, "mutates-durable-state"]]);

async function requireLiveMedia({ deps, id, expectedVersion }: { deps: MediaCaptionsToolDeps; id: string; expectedVersion: number | undefined }): Promise<MediaRecord> {
  const media = await deps.mediaRepo.findById({ workspaceId: deps.workspaceId, id });
  if (!media) throw new ToolInputError({ message: "Media was not found. Use content_read.media_asset to find an asset ID." });
  if (media.status !== "active") throw new ToolInputError({ message: "That media is in Trash. Restore it before changing its captions." });
  if (expectedVersion !== undefined && expectedVersion !== media.version) {
    throw new ToolInputError({ message: `This media changed since you read it (it is now version ${media.version}). Read it again, then retry.` });
  }
  return media;
}

/** The type sniffed from the stored bytes, which is what the player goes by; unrecorded files have none. */
async function storedType({ deps, record }: { deps: MediaCaptionsToolDeps; record: MediaRecord }): Promise<string | undefined> {
  const types = await deps.mediaContentTypeStore.getMany({ workspaceId: deps.workspaceId, sha256s: [record.source.sha256] });
  return types.get(record.source.sha256);
}

async function requireCaptionsFile({ deps, id }: { deps: MediaCaptionsToolDeps; id: string }): Promise<void> {
  const file = await deps.mediaRepo.findById({ workspaceId: deps.workspaceId, id });
  if (!file) throw new ToolInputError({ message: `No captions file has the ID '${id}'. Upload the .vtt file to media, then use its ID.` });
  if (file.status !== "active") throw new ToolInputError({ message: `The captions file '${file.title}' is in Trash. Restore it, or choose another .vtt file.` });
  if ((await storedType({ deps, record: file })) !== "text/vtt") {
    throw new ToolInputError({ message: `'${file.title}' is not a .vtt captions file. Upload a WebVTT (.vtt) file and use its ID.` });
  }
}

/** Only a video shows its track, so captions saved on anything else would never be seen. */
async function requireVideo({ deps, media }: { deps: MediaCaptionsToolDeps; media: MediaRecord }): Promise<void> {
  if (!(await storedType({ deps, record: media }))?.startsWith("video/")) {
    throw new ToolInputError({ message: `'${media.title}' is not a video, so captions on it would never be shown. Choose a video.` });
  }
}

function optionalText({ input, key }: { input: Record<string, unknown>; key: string }): string | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new ToolInputError({ message: `${key} must be text.` });
  return value.trim();
}

/** The parts of the track the caller gave; an omitted one is left out so the saved value survives the merge. */
function givenTrackParts({ input }: { input: Record<string, unknown> }): { assetId?: string; srclang?: string; label?: string } {
  const assetId = optionalText({ input, key: "captionsAssetId" });
  const srclang = optionalText({ input, key: "srclang" });
  const label = optionalText({ input, key: "label" });
  return { ...(assetId === undefined ? {} : { assetId }), ...(srclang === undefined ? {} : { srclang }), ...(label === undefined ? {} : { label }) };
}

function requireLanguage({ srclang }: { srclang: string | undefined }): string {
  if (srclang && LANGUAGE_TAG.test(srclang)) return srclang;
  throw new ToolInputError({ message: "Give the captions language as a short code in srclang, for example en, es or pt-BR." });
}

/** The track to store: `null` removes it, which is allowed on any media so a stray one can be cleared. */
async function nextTrack({ deps, input, media }: { deps: MediaCaptionsToolDeps; input: Record<string, unknown>; media: MediaRecord }): Promise<MediaRecord["captions"]> {
  const given = givenTrackParts({ input });
  if (given.assetId === "") return null;
  await requireVideo({ deps, media });
  const { assetId, srclang, label } = { ...media.captions, ...given };
  if (!assetId) throw new ToolInputError({ message: "This video has no captions yet. Give the media ID of a .vtt file as captionsAssetId." });
  const language = requireLanguage({ srclang });
  // A kept file is not re-checked, so its language or name can still be corrected while it is in Trash.
  if (given.assetId !== undefined) await requireCaptionsFile({ deps, id: assetId });
  return { assetId, srclang: language, label: label || null };
}

export function buildMediaCaptionsRegistrations(deps: MediaCaptionsToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "media-captions", catalogModule: "features/media/captions-tool.ts", metadata: mediaCaptionsMetadata,
    catalog: indexCatalogById({ catalog: mediaCaptionsCatalog }), derivedRisk: mediaCaptionsRisk,
    handlers: { media_set_captions: async ctx => {
      const input = requireInputRecord({ input: ctx.input });
      refuseUnexpectedKeys({ input, allowed: ["mediaId", "captionsAssetId", "srclang", "label", "expectedVersion"] });
      const mediaId = requireString({ input, key: "mediaId" });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
        principalId: ctx.principal.id, permission: "media.update" }, { entityType: "media", entityId: mediaId });
      const media = await requireLiveMedia({ deps, id: mediaId, expectedVersion: parseOptionalMediaVersion({ raw: input.expectedVersion }) });
      const captions = await nextTrack({ deps, input, media });
      // Compare-and-set on the version just read, as other media edits do.
      const record: MediaRecord = { ...media, captions, updatedAt: nowIso({ clock: deps.clock }), version: media.version + 1 };
      // Validation awaits storage reads, so honor a stop before starting the durable write.
      ctx.signal.throwIfAborted();
      const { applied } = await deps.mediaRepo.saveIfVersion({ record, ifVersion: media.version });
      if (!applied) throw new ToolInputError({ message: "This media changed while the captions were being saved. Read it again, then retry." });
      return { mediaId, version: record.version, captions };
    } },
  });
}
