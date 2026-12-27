import { createPostPreviewAgentToolCatalog, bindPostPreviewTools } from "@jini-ai/cms/posts/preview-tool";
import { readPageBodyOptions, shapePageBody } from "@jini-ai/observability/web-evidence/page-body";
import { readPostTemplateOptions } from "./template-options.js";

export const postPreviewAgentToolCatalog = createPostPreviewAgentToolCatalog({ fetchPublishedPageToolId: "fetch_published_page", fetchLiveUrlToolId: "fetch_live_url" });

export const { buildPostPreviewRegistrations, contributePostPreviewTools } = bindPostPreviewTools({
  catalog: postPreviewAgentToolCatalog, readPermission: "content.read", readPageBodyOptions, shapePageBody,
  readPostTemplateOptions, contentPostReadToolId: "content_read.content_post",
});
