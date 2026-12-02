/**
 * @file Public surface of the `posts` feature.
 *
 * `panels.tsx` imports from HERE, never from a file inside this folder. That indirection is the
 * point of the feature boundary: everything below can be split, renamed, or grown a `hooks/`
 * directory without the router noticing. Adding a file to this feature is not an API change unless
 * it is exported from this line.
 */
import { bindPosts } from "@jini-ai/admin/posts/Posts";
import { t as translateForPosts } from "./posts-i18n";
import { siteUrl } from "../../lib/site-url";
import { navigate } from "@jini-ai/admin/shell/lib/router";
import { postRowMenuItems } from "@jini-ai/cms/react/posts/posts-list-rules";
import { useWiredPosts } from "./hooks/posts-list-dependencies.hooks";
import { ServerLabel } from "@/components/status-labels";
import { useWiredAdminLocale } from "../../hooks/use-admin-locale.hooks";
import { PublishSectionButton } from "../publish-content/publish-section-button-binding";
import { VIEWER_TIME_ZONE } from "@jini-ai/admin/shell/lib/viewer-time-zone";
import {
  DEFAULT_ADMIN_POST_SORT, compareAdminPostsByTitle, compareAdminPostsBySlug,
  compareAdminPostsByStatus, compareAdminPostsByUpdated, columnSortLabel, updatedColumnSortLabel,
} from "@jini-ai/admin/shell/lib/admin-post-list-sort";

export { PostEditor } from "./PostEditor";

export const Posts = bindPosts({
  hooks: { usePostsHook: useWiredPosts, useLocaleHook: useWiredAdminLocale },
  kit: { ServerLabel, PublishSectionButton },
  deps: {
    translate: translateForPosts, siteUrl, navigate, postRowMenuItems,
    sorting: { DEFAULT_ADMIN_POST_SORT, compareAdminPostsByTitle, compareAdminPostsBySlug,
      compareAdminPostsByStatus, compareAdminPostsByUpdated, columnSortLabel, updatedColumnSortLabel },
    postAdminPath: ({ slug }) => `/admin/posts/${slug}`,
    postEditorRoute: ({ slug }) => `/posts/${slug}`,
    viewerTimeZone: VIEWER_TIME_ZONE,
  },
});
