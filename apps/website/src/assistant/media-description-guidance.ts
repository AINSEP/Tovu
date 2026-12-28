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
export function withMediaDescriptionGuidance({ registration }: { registration: ToolRegistration }, _optional = {}): ToolRegistration {
  const { descriptor } = registration;
  const guidance = descriptor.id === "media_view_image" ? viewGuidance : saveGuidance;
  // Other tool results have their own contracts and may contain non-media visual evidence.
  if (descriptor.id !== "media_view_image" && !imageSavingTools.has(descriptor.id)) return registration;
  return { ...registration, descriptor: { ...descriptor, description: `${descriptor.description}\n${guidance}` } };
}
