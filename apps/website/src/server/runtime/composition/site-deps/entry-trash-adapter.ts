import { withFollowUps, type TrashAdapter } from "@jini-ai/cms/trash";
import { createTableTrashAdapter } from "@jini-ai/cms/trash/sql";
import { ENTRY_TRASH_REGISTRATION, ENTRY_TRASH_TYPE, isCollectionEntry } from "#src/features/entries/entry-trash";
import type { TrashDb } from "#src/features/trash/db-port";
import { TRASH_TABLES } from "#src/features/trash/repo.sqlite";

export function createCollectionEntryTrashAdapter({ kernel }: { kernel: TrashDb }, _optional = {}): TrashAdapter {
  const adapterFor = async ({ workspaceId, entityId }: { workspaceId: string; entityId: string }) => {
    const row = await kernel.run(db => db.selectFrom("entries").select("type")
      .where("workspace_id", "=", workspaceId).where("id", "=", entityId).executeTakeFirst());
    if (!row || !isCollectionEntry(row)) return null;
    // Every subsequent statement enforces the same workspace and exact content type.
    const entry = { ...ENTRY_TRASH_REGISTRATION, scope: { column: "type", equals: row.type } };
    const adapter = createTableTrashAdapter({ entry, kernel, tables: TRASH_TABLES });
    return withFollowUps({ adapter }, {
      afterPurge: () => clearCollectionEntryTerms({ kernel, workspaceId, entityId, type: row.type }),
    });
  };
  return {
    entityType: ENTRY_TRASH_TYPE,
    async hide(input, options) {
      const adapter = await adapterFor(input);
      return adapter ? adapter.hide(input, options) : { ok: false, reason: "not-found" };
    },
    async unhide(input, options) {
      const adapter = await adapterFor(input);
      return adapter ? adapter.unhide(input, options) : { ok: false, reason: "not-found" };
    },
    purge: (input) => kernel.transaction(async () => {
      const adapter = await adapterFor(input);
      return adapter ? adapter.purge(input) : "already-gone";
    }),
  };
}


// Other content kinds can use the same id in the taxonomy link table.
export async function clearCollectionEntryTerms(
  { kernel, workspaceId, entityId, type }: { kernel: TrashDb; workspaceId: string; entityId: string; type: string },
  _optional = {},
): Promise<void> {
  await kernel.run(db => db.deleteFrom("entry_terms").where("workspace_id", "=", workspaceId)
    .where("content_type", "=", type).where("content_id", "=", entityId).execute());
}
