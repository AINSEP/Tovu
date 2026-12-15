import { getAdminPostByIdOrSlug as lookupAdminPostByIdOrSlug } from "@jini-ai/cms/posts/post-read";
import { PostNotFoundError, ROOT_SLUG, type PostRecord, type PostRepoPort } from "@jini-ai/cms/posts/post";

/**
 * @file The admin's id-or-slug lookup with its own `home` route handle understood.
 *
 * `apps/admin/src/features/pages/rules.ts` publishes the Page claiming the root slug as
 * `/admin/pages/home` (`HOME_PAGE_HANDLE`), and the content tools' `adminUrl` does the same
 * (`features/post/__tests__/tool-registrations.admin-url.test.ts`). But the underlying lookup in
 * `@jini-ai/cms/posts/post-read` (`getAdminPostByIdOrSlug`) only knows the stored slug, which for
 * that Page is `/` (`ROOT_SLUG`) — so an agent following the handle it was just given back asks
 * for `home` and gets `post 'home' was not found`.
 *
 * The fix belongs in the lookup, but that function is Jini's
 * (`Jini/packages/cms/src/posts/post-read.ts:234`), so this host adapter supplies the handle
 * mapping until it moves there. The exact selector is always tried first: a real Page whose slug
 * is literally `home` keeps resolving to itself (its admin URL uses its id), and only a genuine
 * miss falls back to the root Page.
 */

/** Mirrors `apps/admin/src/features/pages/rules.ts`'s `HOME_PAGE_HANDLE`; the server cannot import
 *  the admin bundle, so the two are kept in sync by this comment and their tests. */
const HOME_PAGE_HANDLE = "home";

/** Whether a selector spells the home handle the way Jini's slug fallback would read it
 *  (trimmed, case-insensitive, slashes ignored) rather than a different id or slug.
 *  @complexity O(n) in selector length. */
function isHomeHandle({ selector }: { selector: string }, _optional: Record<string, never> = {}): boolean {
  return selector.trim().replace(/^\/+|\/+$/gu, "").toLowerCase() === HOME_PAGE_HANDLE;
}

/**
 * `getAdminPostByIdOrSlug` with `home` resolving to the Page claiming `/`.
 *
 * @throws {PostNotFoundError} Jini's own error unchanged for any other miss; for `home`, one that
 *         names the root slug it stands for and how to list real ids and slugs.
 * @complexity Two indexed lookups at most.
 */
export async function getAdminPostByIdOrSlug(
  required: { deps: { repo: PostRepoPort }; input: { workspaceId: string; idOrSlug: string } },
  _optional: Record<string, never> = {},
): Promise<{ post: PostRecord }> {
  try {
    return await lookupAdminPostByIdOrSlug(required);
  } catch (error) {
    if (!(error instanceof PostNotFoundError) || !isHomeHandle({ selector: required.input.idOrSlug })) throw error;
    try {
      return await lookupAdminPostByIdOrSlug({ ...required, input: { ...required.input, idOrSlug: ROOT_SLUG } });
    } catch (rootError) {
      if (!(rootError instanceof PostNotFoundError)) throw rootError;
      throw new PostNotFoundError(
        `${error.message} (the admin's '${HOME_PAGE_HANDLE}' handle means the page at slug '${ROOT_SLUG}', which no page claims; content_read.content_post without id lists real ids and slugs)`,
      );
    }
  }
}
