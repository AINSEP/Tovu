import type { TrashItem } from "@jini-ai/cms/trash";
import type { TrashDb } from "./db-port.js";

type PostDisplayKind = "post" | "page";

/** Resolve visible post/page kinds without parsing deleted content or changing Trash identity. */
export async function loadTrashPostDisplayKinds({ db, workspaceId, items }: {
  db: TrashDb;
  workspaceId: string;
  items: readonly Pick<TrashItem, "entityType" | "entityId">[];
}, _optional = {}): Promise<ReadonlyMap<string, PostDisplayKind>> {
  const ids = items.filter(item => item.entityType === "post").map(item => item.entityId);
  const kinds = new Map<string, PostDisplayKind>();
  // Empty Trash can span many pages. Keep the number of SQL parameters bounded.
  const batchSize = 100;
  for (let start = 0; start < ids.length; start += batchSize) {
    const posts = await db.run(query => query.selectFrom("posts")
      .select(["id", "kind"])
      .where("workspace_id", "=", workspaceId)
      .where("id", "in", ids.slice(start, start + batchSize))
      .where("kind", "in", ["page", "post"])
      .$narrowType<{ kind: PostDisplayKind }>()
      .execute());
    for (const post of posts) kinds.set(post.id, post.kind);
  }
  return kinds;
}
