import type { EntryRepoPort } from "@jini-ai/cms/entries";
import type { TrashEntry } from "@jini-ai/cms/trash";

export const ENTRY_TRASH_TYPE = "entry";
export const ENTRY_TRASH_REGISTRATION: TrashEntry = {
  entityType: ENTRY_TRASH_TYPE,
  label: "Collection entry",
  permission: "admin.collections.manage",
  table: "entries",
  idColumn: "id",
  workspaceColumn: "workspace_id",
  marker: { kind: "timestamp", column: "deleted_at" },
  versionColumn: "version",
  touchColumn: "updated_at",
  display: { title: "entries.title", subtitle: "entries.slug" },
  purgeFirst: [
    { table: "entry_revisions", parentIdColumn: "entry_id" },
    { table: "entry_refs", parentIdColumn: "source_entry_id" },
  ],
};

export function isCollectionEntry({ type }: { type: string }, _optional = {}): boolean {
  // Widgets have their own permissions. Widget areas are seeded by the active theme.
  return type !== "widget" && type !== "widget_area";
}

export async function readCollectionTrashSnapshot(
  { entryRepo, workspaceId, entityId }: { entryRepo: Pick<EntryRepoPort, "findById">; workspaceId: string; entityId: string },
  _optional = {},
) {
  const row = await entryRepo.findById({ workspaceId, id: entityId });
  return row && isCollectionEntry(row) ? { title: row.title, subtitle: row.slug, version: row.version } : null;
}
