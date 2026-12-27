import { CONTENT_TITLE_MAX_LENGTH } from "./title-limit.js";
import type { PostToolHost } from "@jini-ai/cms/posts/post-tool-deps";
import { createPostFeaturedImageRefusals } from "@jini-ai/cms/posts/post-tool-policy";
import { isDeepStrictEqual } from "node:util";
import { indexCatalogById } from "@jini-ai/core";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { postPublicPath } from "#src/platform/routing/index";
import { executeCommand } from "@jini-ai/cms/core/commands";
import { processOutbox } from "#src/contracts/core/events/outbox-worker";
import { withPluginHookRefusals } from "@jini-ai/plugins/host/hook-refusals";
import { findMediaByIdOrSlug } from "@jini-ai/cms/media";
import { copyBodyJsonWithFreshEmbedPlacements } from "@jini-ai/cms/widgets";
import { postAgentToolCatalog } from "./post-catalog-host.js";
import { headerNavigationView, postToolViewDeps } from "./post-tool-view-deps.js";
import { readPostTemplateOptions } from "./template-options.js";

/**
 * Tovu routing, catalogs, theme options and hook ports for the Jini post tools. The shared
 * authorization, public-URL and bounded-list rationale lives with Jini's post-tool-policy.ts.
 */
export const POST_TOOL_HOST = {
  maxTitleLength: CONTENT_TITLE_MAX_LENGTH, reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual, copyBodyJsonWithFreshEmbedPlacements,
  contentPostReadToolId: "content_read.content_post", contentReadPermission: "content.read", contentWritePermission: "content.write", assistantActorPluginId: "assistant",
  catalog: indexCatalogById({ catalog: postAgentToolCatalog }), executeCommand, processOutbox, withPluginHookRefusals,
  postToolViewDeps, headerNavigationView, readPostTemplateOptions, findMediaByIdOrSlug,
  featuredImageRefusals: createPostFeaturedImageRefusals({ mediaAssetReadToolId: "content_read.media_asset" }),
} satisfies PostToolHost;
