import { jsonScalarEquals } from "@jini-ai/db/kernel";
import type { ContentKernel } from "#src/platform/db/content-kernel";
import type { SeoSitemapDeps } from "@jini-ai/cms/seo";
import { withoutHeldAgentSchedule, type AgentHoldReader } from "@jini-ai/cms/posts/agent-hold";
import type { PostRepoPort } from "@jini-ai/cms/posts/post";

export const archivePageSize = 10;
type ArchiveDeps = {
  workspaceId: string;
  contentKernel?: ContentKernel;
  db: ContentKernel;
  seoDeps: Pick<SeoSitemapDeps, "clock" | "liveness" | "isPubliclyAccessible">;
  postRepo: Pick<PostRepoPort, "findById">;
  agentPauseGate?: AgentHoldReader;
};

export function archivePosts(deps: ArchiveDeps, termId: string, page: number) {
  const offset = (page - 1) * archivePageSize;
  const { workspaceId, contentKernel: kernel } = deps;
  const now = deps.seoDeps.clock.nowIso();
  if (!kernel) return memoryPosts(deps, termId, now, offset);

  // Apply all anonymous visibility rules before paging. One extra title tells us whether
  // to show Next without a count query or reading any of the post bodies.
  return kernel.run(db => db.selectFrom("entry_terms as link")
    .innerJoin("posts as p", "p.id", "link.content_id")
    .select(["p.title", "p.slug"])
    .where("link.workspace_id", "=", workspaceId)
    .where("link.term_id", "=", termId)
    .where("link.content_type", "=", "post")
    .where("p.workspace_id", "=", workspaceId)
    .where("p.kind", "=", "post")
    .where("p.status", "=", "published")
    .where("p.deleted_at", "is", null)
    .where(eb => eb.or([eb("p.publish_at", "is", null), eb("p.publish_at", "<=", now)]))
    .where(eb => eb.or([eb("p.created_by_kind", "!=", "agent"), eb.not(eb.exists(
      eb.selectFrom("agent_pause_holds").select("workspace_id")
        .whereRef("workspace_id", "=", "p.workspace_id").whereRef("held_since", "<", "p.publish_at"),
    ))]))
    .where(eb => eb.or([eb("p.member_access_json", "is", null), eb("p.member_access_json", "=", ""),
      jsonScalarEquals({ dialect: kernel.dialect, column: eb.ref("p.member_access_json"), path: ["visibility"], value: "public" })]))
    .orderBy("p.updated_at", "desc").orderBy("p.id", "asc")
    .offset(offset).limit(archivePageSize + 1).execute());
}

// The hermetic root stores assignments in SQLite but posts in memory. Only look up
// assigned IDs there. Serving sites use the joined query above.
async function memoryPosts(deps: ArchiveDeps, termId: string, nowIso: string, offset: number) {
  const { workspaceId, seoDeps } = deps;
  const ids = await deps.db.run(db => db.selectFrom("entry_terms").select("content_id")
    .where("workspace_id", "=", workspaceId).where("term_id", "=", termId).where("content_type", "=", "post").execute());
  const rows = [];
  for (const { content_id: id } of ids) {
    const row = await deps.postRepo.findById({ workspaceId, id });
    if (row?.kind !== "post") continue;
    const post = { ...row, kind: row.kind };
    if (seoDeps.liveness.isLiveAt({ post, nowIso }) && seoDeps.isPubliclyAccessible({ post })) rows.push(post);
  }
  const visible = await withoutHeldAgentSchedule({ workspaceId, rows, agentHold: deps.agentPauseGate });
  visible.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  return visible.slice(offset, offset + archivePageSize + 1);
}
