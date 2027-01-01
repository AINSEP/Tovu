import type { SeoHostBindings } from "./index.js";

/** Use the sitemap's anonymous access policy and schedule-aware, hold-aware reader. */
export async function publicContent({ seoDeps, workspaceId }: { seoDeps: SeoHostBindings; workspaceId: string }) {
  const nowIso = seoDeps.clock.nowIso();
  const posts = await seoDeps.postRepo.list({ workspaceId });
  return posts.filter(post => post.workspaceId === workspaceId && !seoDeps.postRepo.isTrashed({ post })
    && seoDeps.liveness.isLiveAt({ post, nowIso }) && seoDeps.isPubliclyAccessible({ post }));
}
