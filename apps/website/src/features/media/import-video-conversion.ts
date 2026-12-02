import { bindVideoImportUploaders } from "@jini-ai/cms/media/site/import-video-conversion";

export type { VideoImportHostOptions as VideoImportOptions } from "@jini-ai/cms/media/site/import-video-conversion";

export const { createConvertingUploader, createConvertingStagedUploader } = bindVideoImportUploaders({
  description: ({ title }) => `Web-playable copy of "${title}".`,
  refusal: "The converted video could not be linked to its original, so it was not kept.",
});
