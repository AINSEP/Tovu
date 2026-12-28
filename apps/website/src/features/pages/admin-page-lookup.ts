import { PostNotFoundError, ROOT_SLUG, isPublicPost } from "@jini-ai/cms/posts/post";
import { getAdminPostByIdOrSlug, type GetPostByIdOrSlugRequired } from "@jini-ai/cms/posts/post-read";
import { isTrashed } from "@jini-ai/core/contracts/site/soft-delete";

/** A missing root must never be retried as a literal id by the assistant. */
export class HomePageNotFoundError extends PostNotFoundError {}

export function isAdminHomeHandle({ selector }: { selector: string }, _options = {}): boolean {
  return /^\/*home\/*$/iu.test(selector.trim());
}

/**
 * Mirrors pageAdminPath in the admin. The root owns the home handle and a page with
 * the literal slug home uses its id. Ordinary selectors keep Jini's lookup rules.
 * @complexity One indexed slug lookup for home, at most two reads otherwise.
 */
export async function getAdminPageByHandle(required: GetPostByIdOrSlugRequired, _options = {}) {
  const { workspaceId, idOrSlug } = required.input;
  if (!isAdminHomeHandle({ selector: idOrSlug })) {
    return getAdminPostByIdOrSlug(required);
  }
  const post = await required.deps.repo.findBySlug({ workspaceId, slug: ROOT_SLUG });
  if (!isPublicPost(post) || post.kind !== "page" || isTrashed(post)) {
    throw new HomePageNotFoundError(
      `There is no home page yet. Give a page the address '${ROOT_SLUG}' to make it the home page.`,
    );
  }
  return { post };
}
