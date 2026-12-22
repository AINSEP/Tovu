import { bindVideoImportUploaders, operatorLogVideoNote } from "@jini-ai/cms/media/site/import-video-conversion";

export type { VideoImportHostOptions as VideoImportOptions } from "@jini-ai/cms/media/site/import-video-conversion";

export const { createConvertingUploader, createConvertingStagedUploader } = bindVideoImportUploaders({
  description: ({ title }) => `Web-playable copy of "${title}".`,
  refusal: "The converted video could not be linked to its original, so it was not kept.",
});

/** The operator's log line for a skipped conversion, with the cause kept in the incident record. */
export function operatorVideoNote({ reporter }: NonNullable<Parameters<typeof operatorLogVideoNote>[1]>, _optional = {}) {
  return operatorLogVideoNote({ warn: (line, cause) => console.warn(line, cause) }, { reporter });
}
