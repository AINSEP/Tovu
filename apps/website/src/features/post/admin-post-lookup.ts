import { getAdminPostByIdOrSlug as lookupAdminPostByIdOrSlug } from "@jini-ai/cms/posts/post-read";
import { PostNotFoundError, ROOT_SLUG, type PostRepoPort, type PublicPostRecord } from "@jini-ai/cms/posts/post";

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
 * mapping until it moves there. The handle is canonical, matching `pageAdminPath` and the tools'
 * `adminUrl`: `home` names the Page claiming `/`, and a real Page whose slug is literally `home`
 * is addressed by its id instead. A Post that owns the `home` slug is not a Page and keeps
 * resolving to itself, so the alias never hijacks a post operation.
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

/** The exact selector's row, or `null` for a genuine miss; any other failure propagates.
 *  @complexity One indexed lookup. */
async function lookupExact(
  required: { deps: { repo: PostRepoPort }; input: { workspaceId: string; idOrSlug: string } },
  _optional: Record<string, never> = {},
): Promise<{ post: PublicPostRecord } | null> {
  try {
    return await lookupAdminPostByIdOrSlug(required);
  } catch (error) {
    if (error instanceof PostNotFoundError) return null;
    throw error;
  }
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
): Promise<{ post: PublicPostRecord }> {
  if (!isHomeHandle({ selector: required.input.idOrSlug })) return lookupAdminPostByIdOrSlug(required);
  const exact = await lookupExact(required);
  if (exact?.post.kind === "post") return exact;
  try {
    return await lookupAdminPostByIdOrSlug({ ...required, input: { ...required.input, idOrSlug: ROOT_SLUG } });
  } catch (rootError) {
    if (!(rootError instanceof PostNotFoundError)) throw rootError;
    throw new PostNotFoundError(
      `${rootError.message} (the admin's '${HOME_PAGE_HANDLE}' handle means the page at slug '${ROOT_SLUG}', which no page claims; content_read.content_post without id lists real ids and slugs)`,
    );
  }
}
