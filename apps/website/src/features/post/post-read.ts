import { withoutHeldAgentSchedule, type AgentHoldReader } from "@jini-ai/cms/posts/agent-hold";
import type { PostRecord, PostRepoPort } from "@jini-ai/cms/posts/post";

/**
 * @file The post reads public pages render from. The go-live, listing and sitemap queries already
 * drop an assistant-scheduled post while agent work is paused; the plain `findById`/`findBySlug`/`list`
 * reads do not, so a held post would still go live at its own address. Writes and admin reads keep
 * `postRepo` itself: they must see held rows, or a held post's slug would look free.
 */

/**
 * `postRepo` as a visitor may see it: the same repository, minus posts the pause is holding.
 * @example findPublishedPostBySlug({ deps: { repo: publicPostRepo(deps) }, input })
 * @complexity One extra hold lookup per read; rows filtered in O(rows).
 */
export function publicPostRepo(
  { postRepo, agentPauseGate }: { postRepo: PostRepoPort; agentPauseGate?: AgentHoldReader },
  _optional: Record<string, never> = {},
): PostRepoPort {
  if (!agentPauseGate) return postRepo;
  const shown = (workspaceId: string, rows: PostRecord[]) => withoutHeldAgentSchedule({ workspaceId, rows, agentHold: agentPauseGate });
  const one = async (post: PostRecord | null) => (post && (await shown(post.workspaceId, [post])).length > 0 ? post : null);
  const reads: Partial<PostRepoPort> = {
    findById: async (input) => one(await postRepo.findById(input)),
    findBySlug: async (input) => one(await postRepo.findBySlug(input)),
    list: async (input) => shown(input.workspaceId, await postRepo.list(input)),
  };
  // A proxy, because the repositories are class instances whose methods live on the prototype.
  return new Proxy(postRepo, {
    get(target, key) {
      if (key in reads) return reads[key as keyof PostRepoPort];
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
