import { bindPostsHooks } from "@jini-ai/admin/posts/hooks/use-posts.hooks";
import { useFetchQuery, useFetchMutation, useCachedLoader, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useWiredAdminLocale } from "@/hooks/use-admin-locale.hooks";
import { t as translate } from "../posts-i18n";
import { navigate as defaultNavigate } from "@jini-ai/admin/shell/lib/router";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { POSTS_RESOURCE, buildPostRowMenuHandleMap } from "@jini-ai/cms/react/posts/posts-list-rules";
import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { postsApi } from "@/features/posts/posts-host-ports";
import { ApiError } from "@/lib/admin-http/request";
import { POST_VERSION_CONFLICT_CODE } from "@jini-ai/cms/react/posts/post-editor-rules";
import type { PostsListPort } from "@jini-ai/admin/posts/hooks/posts-list-port.hooks";

/**
 * @file Host binding for Jini's Posts list controller and its transport port.
 * Jini owns list behavior; this module supplies the request client, locale, cache hooks,
 * content-refresh subscription, and create route. The fake below models this host's ApiError contract.
 */

/** The live implementation, as a module-level singleton. */
export const defaultPostsListPort: PostsListPort = {
  listPosts: () => postsApi.listPosts(),
  updatePost: ({ target, patch }, _optional = {}) => postsApi.updatePost(target, { options: patch }),
  deletePost: ({ id }, _optional = {}) => postsApi.deletePost({ id }),
};

/** Seed state for {@link createFakePostsListPort}. */
export interface FakePostsListPortOptions {
  posts?: AdminPost[];
  /** When set, `updatePost()` rejects with this instead of resolving — for disable-failure
   *  tests. */
  updateError?: Error;
  /** When set, `deletePost()` rejects with this instead of resolving — for delete-failure
   *  tests. */
  deleteError?: Error;
}

/**
 * An in-memory {@link PostsListPort} for tests — "every port gets a fake" (see
 * `assistant-chats-dependencies.hooks.ts`). Mirrors `pages-dependencies.hooks.ts`'s
 * `createFakePagesPort` — `Pages.tsx`/`Posts.tsx` are twin screens over the same shape of route.
 */
export function createFakePostsListPort(options: FakePostsListPortOptions = {}): PostsListPort & {
  /** Every post currently in the fake's store, in list order. */
  readonly posts: AdminPost[];
  /** Advances one stored row's version as though a DIFFERENT operator (the full editor, or another
   *  list action) had just saved it, without the caller under test knowing — the only way to reach a
   *  genuine stale-basis conflict rather than seeding a canned rejection. Mirrors
   *  `post-editor-dependencies.hooks.ts`'s identical `simulateConcurrentSave`. */
  simulateConcurrentSave(required: { id: string }, optional?: { title?: string }): void;
} {
  const posts = [...(options.posts ?? [])];

  return {
    posts,
    simulateConcurrentSave({ id }, { title = "Saved by someone else" } = {}) {
      const index = posts.findIndex((p) => p.id === id);
      if (index < 0) throw new Error(`fake post not found: ${id}`);
      posts[index] = { ...posts[index], title, version: posts[index].version + 1 };
    },
    async listPosts() {
      return { posts: posts.map((post) => ({ post })) };
    },
    async updatePost({ target: { id }, patch }, _optional = {}) {
      if (options.updateError) throw options.updateError;
      const index = posts.findIndex((p) => p.id === id);
      if (index < 0) throw new Error(`fake post not found: ${id}`);
      const current = posts[index];
      // The real route's optimistic-concurrency guard, modeled rather than stubbed — see
      // `post-editor-dependencies.hooks.ts`'s identical comment on its own `updatePost` for why this
      // is modeled (a caller reaches a conflict by genuinely being stale) rather than a canned
      // rejection (which would pass even if the caller never sent a version at all).
      const { expectedVersion, ...fields } = patch;
      if (expectedVersion !== undefined && expectedVersion !== current.version) {
        throw new ApiError(
          { message: `post '${current.id}' was modified by another save (expected version ${expectedVersion}, current version ${current.version})`,
          status: 409 },
          { code: POST_VERSION_CONFLICT_CODE,
          body: { details: { expectedVersion, currentVersion: current.version } } }
        );
      }
      const updated = { ...current, ...fields, version: current.version + 1 };
      posts[index] = updated;
      return { post: updated };
    },
    async deletePost({ id }, _optional = {}) {
      if (options.deleteError) throw options.deleteError;
      const index = posts.findIndex((p) => p.id === id);
      if (index < 0) throw new Error(`fake post not found: ${id}`);
      const [removed] = posts.splice(index, 1);
      return { post: removed };
    },
  };
}

/** Bind the reusable list controller to this host's transport, locale, and editor route. */
export const useWiredPosts = bindPostsHooks({
  hooks: { useFetchQuery, useFetchMutation, useCachedLoader, useInvalidate, useContentRefreshSubscription, useLocaleHook: useWiredAdminLocale },
  deps: {
    port: defaultPostsListPort,
    navigate: (routePath) => defaultNavigate({ routePath }),
    createRoutePath: "/posts?create=1", resource: POSTS_RESOURCE,
    translate, buildPostRowMenuHandleMap,
  },
});
