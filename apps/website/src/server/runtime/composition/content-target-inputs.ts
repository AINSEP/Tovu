import { mediaAgentToolCatalog } from "@jini-ai/cms/media";
import { ToolInputError } from "@jini-ai/core";
import { applyContentTargetInputs } from "#src/assistant/content-target-inputs";
import { currentToolIdFor } from "#src/assistant/content-read-tool";
import type { AssistantToolContributions } from "#src/assistant/tool-registrations";
import { getAdminPostByIdOrSlug } from "#src/features/post/index";
import { getAdminPageByHandle, HomePageNotFoundError, isAdminHomeHandle } from "#src/features/pages/admin-page-lookup";
import { PostNotFoundError } from "@jini-ai/cms/posts/post";
import { postAgentToolCatalog } from "#src/features/post/post-catalog-host";
import { postPreviewAgentToolCatalog } from "#src/features/post/preview-tool";
import { pagesAgentToolCatalog } from "#src/features/pages/tool-host";
import { buildMediaViewImageCatalog } from "#src/features/media/tool-registrations";
import { createMediaViewVideoCatalog } from "@jini-ai/cms/media/site/view-video-tool";
const videoCatalog = createMediaViewVideoCatalog({ mediaAssetReadToolId: "content_read.media_asset" });
import { mediaImportAgentToolCatalog } from "#src/features/media-import/tool-registrations";
import { permanentDeleteAgentToolCatalog } from "#src/features/permanent-delete/tool-registrations";
import { getSeoAgentToolCatalog } from "@jini-ai/cms/seo";

/** A home handle with no home page, under the code the calling tool family uses. */
function noHomePageRefusal({ error }: { error: HomePageNotFoundError }, { pageRead }: { pageRead?: "html" | "content" } = {}): ToolInputError {
  const code = pageRead === "html" ? "PAGES_NOT_FOUND" : "CONTENT_POST_NOT_FOUND";
  return new ToolInputError({ message: `${code}: ${error.message} Use content_read.content_post without id to list ids and slugs.` }, { cause: error });
}

/** Bind the one assistant adapter to existing CMS owners and their declared permissions.
 * Peers pass their own dependencies through this same binding, never the active site's repos.
 * @complexity O(t) catalog/registration work; at most two indexed post lookups per invocation.
 */
export function bindContentTargetInputs(
  { registrations, routeDeps, beforeLookup }: Parameters<NonNullable<AssistantToolContributions["contentTargetInputs"]>>[0], _options = {},
) {
  const permissions = new Map([...postAgentToolCatalog, ...postPreviewAgentToolCatalog, ...pagesAgentToolCatalog,
    ...mediaAgentToolCatalog, ...buildMediaViewImageCatalog({ mediaAssetReadToolId: "content_read.media_asset", mediaMetadataWriteToolId: "media_update_metadata" }), ...videoCatalog, ...mediaImportAgentToolCatalog, ...permanentDeleteAgentToolCatalog, ...getSeoAgentToolCatalog()]
    .flatMap(tool => [[tool.name, tool.authorization.permission] as const, [currentToolIdFor({ toolId: tool.name }), tool.authorization.permission] as const]));
  return applyContentTargetInputs({ registrations, deps: {
    workspaceId: routeDeps.workspaceId, authorize: routeDeps.authorize, mediaRepo: routeDeps.mediaRepo, beforeLookup,
    permissionFor: ({ toolId }) => {
      const permission = permissions.get(toolId);
      if (!permission) throw new ToolInputError({ message: `${toolId}: target permission is unavailable.` });
      return permission;
    },
    resolvePost: async ({ selector }, { pageRead, checkPageWrite } = {}) => {
      const lookup = pageRead ? getAdminPageByHandle : getAdminPostByIdOrSlug;
      let post: Awaited<ReturnType<typeof getAdminPostByIdOrSlug>>["post"];
      try {
        ({ post } = await lookup({ deps: { repo: routeDeps.postRepo }, input: { workspaceId: routeDeps.workspaceId, idOrSlug: selector } }));
      } catch (error) {
        // Home owns this handle, so a missing root must never fall through to a literal id.
        if (error instanceof HomePageNotFoundError) throw noHomePageRefusal({ error }, { pageRead });
        // Preserve the domain's own not-found reply, including Pages' stable error code.
        if (error instanceof PostNotFoundError) return selector;
        throw error;
      }
      // The home alias is convenient for reads; edits must use the resolved page id or root path.
      if (checkPageWrite && post.kind === "page" && isAdminHomeHandle({ selector })) {
        throw new ToolInputError({ message: "Use the page id from the read result to edit this page. For the root page, you can also use '/'." });
      }
      return post.id;
    },
  } });
}
