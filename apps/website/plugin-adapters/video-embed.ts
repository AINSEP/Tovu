import { extractYoutubeVideoId } from "@jini-ai/cms/html/site/safe-url";

/** Preserve the published hook targeted by current and existing themes. */
export const videoEmbed = { className: "youtube-embed", extractId: extractYoutubeVideoId };
