import type { ToolRegistration } from "@jini-ai/core";

const imageSavingTools = new Set([
  "media_generate_asset",
  "media_import_from_url",
  "media_import_local_file",
  "media_promote_chat_attachment",
  "media_replace_file",
  "media_upload_asset",
]);

const describeVisibleContent = "Write one short, plain-language description of what is visible. "
  + "Use the actual pixels and omit sensitive details. A filename, caption, URL, or generation prompt is insufficient evidence.";

const describeSavedImage = "After a successful still-image save, check the returned preview. "
  + "Use media_view_image with the saved mediaId if you cannot see the image or need its current metadata. "
  + "Describe each image, including each successful image in a batch.";

const persistDescription = "For a saved image on the current site with no description, use media_update_metadata with mediaId, "
  + "expectedVersion from the observed asset, and description when the task permits media edits. "
  + "Preserve existing descriptions, including an explicitly cleared description. "
  + "If the version changed, check the image and its metadata again before deciding whether to save.";

const viewGuidance = `${describeVisibleContent} ${persistDescription} For inspection-only or cross-site work, describe the image in the reply.`;
const saveGuidance = `${describeSavedImage} ${describeVisibleContent} ${persistDescription}`;

/** Add the site's editorial guidance to the shared media tools' model-facing descriptions. */
export function withMediaDescriptionGuidance({ registration }: { registration: ToolRegistration }, { imageType }: { imageType?: (sha256: string) => Promise<string | undefined> } = {}): ToolRegistration {
  const { descriptor } = registration;
  const guidance = descriptor.id === "media_view_image" ? viewGuidance : saveGuidance;
  // Other tool results have their own contracts and may contain non-media visual evidence.
  if (descriptor.id !== "media_view_image" && !imageSavingTools.has(descriptor.id)) return registration;
  const handler: ToolRegistration["handler"] = !imageType || descriptor.id === "media_view_image"
    ? registration.handler
    : async (ctx, options) => {
      const result = await registration.handler(ctx, options);
      return describeImageResult(result, imageType);
    };
  return { ...registration, handler, descriptor: { ...descriptor, description: `${descriptor.description}\n${guidance}` } };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function missingDescription(result: Record<string, unknown>) {
  const asset = result.media;
  // An empty string is a deliberate editorial choice.
  if (!record(asset) || asset.description !== undefined || typeof asset.id !== "string") return result;
  return { ...result, descriptionMissing: true, nextTool: "media_update_metadata", mediaId: asset.id, expectedVersion: asset.version };
}

/** Decorate each approved save before batching. Keep previews and failed saves intact. */
export async function describeImageResult(result: unknown, imageType: (sha256: string) => Promise<string | undefined>) {
  if (!record(result)) return result;
  try {
    if (Array.isArray(result.content)) return describePreview(result, result.content);
    const asset = result.media;
    if (!record(asset) || typeof asset.sha256 !== "string" || asset.description !== undefined) return result;
    const type = await imageType(asset.sha256);
    return type?.startsWith("image/") ? missingDescription(result) : result;
  } catch (error) {
    // A metadata lookup must never turn a successful upload into a retry.
    console.warn("Image guidance unavailable", { reason: error instanceof SyntaxError ? "invalid preview" : "metadata unavailable" });
    return result;
  }
}

function describePreview(result: Record<string, unknown>, content: unknown[]) {
  if (!content.some(item => record(item) && item.type === "image")) return result;
  return { ...result, content: content.map(item => {
    if (!record(item) || item.type !== "text" || typeof item.text !== "string") return item;
    const data: unknown = JSON.parse(item.text);
    return record(data) ? { ...item, text: JSON.stringify(missingDescription(data)) } : item;
  }) };
}
