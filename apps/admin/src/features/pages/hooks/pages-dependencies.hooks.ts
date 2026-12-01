import type { AdminPost } from "@jini-ai/admin/posts/api/posts-api.types";
import { postsApi } from "@/features/posts/posts-host-ports";
import { pagesApi } from "@/features/pages/api/pages-api";
import type { PagesPort } from "@jini-ai/admin/pages/hooks/pages-port.hooks";

/**
 * @file The only place `use-pages.hooks.ts` reaches `lib/api` — see `pages-port.hooks.ts` for why
 * the split exists.
 * Now: the port interface is `@jini-ai/admin/pages/hooks/pages-port.hooks`; `use-pages.hooks.ts`'s
 * `useWiredPages` binds this into `usePages`.
 */

/**
 * The host's pages port: `@jini-ai/admin`'s structural `PagesPort` instantiated over this app's own
 * `AdminPost` row, with the page editor's richer patch (`templateChoice`/`overridesThemePage` on
 * top of the list's title/slug/body/status). `PageEditorPort` picks its `updatePost`/`deletePage`
 * from here, so the editor keeps the full `AdminPost` it saves and reads back.
 */
type AdminPagesPort = PagesPort<
  AdminPost,
  Partial<Pick<AdminPost, "title" | "slug" | "bodyJson" | "status" | "templateChoice" | "overridesThemePage">> & { expectedVersion?: number }
>;

/** The live implementation, as a module-level singleton. */
export const defaultPagesPort: AdminPagesPort = {
  listPages: () => pagesApi.listPages(),
  createPage: ({ title }, _options = {}) => pagesApi.createPage({ title }),
  updatePost: ({ target, patch }, _options = {}) => postsApi.updatePost(target, { options: patch, entry: "page" }),
  deletePage: ({ id }, _options = {}) => pagesApi.deletePage({ id }),
};
