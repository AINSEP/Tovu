import assert from "node:assert/strict";
import { test } from "node:test";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import type { EntryRecord } from "@jini-ai/cms/entries";
import { describeEachDialect } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { createCollectionEntryTrashAdapter } from "#src/server/runtime/composition/site-deps/entry-trash-adapter";
import { entryRepoFor } from "#src/features/entries/entry-repo";

const at = "2026-12-02T00:00:00.000Z";
const entry: EntryRecord = {
  id: "entry", workspaceId: "workspace", slug: "soup", type: "recipe", title: "Soup",
  bodyJson: null, fieldsJson: { ext: { site: { ingredients: ["onion"] } } },
  status: "published", publishedAt: at, createdAt: at, updatedAt: at, version: 1,
};
const widget: EntryRecord = { ...entry, id: "widget", type: "widget" };

describeEachDialect("collection entry Trash", {
  tables: ["entries", "entry_revisions", "entry_refs", "entry_terms"],
  make: kernel => ({ kernel, adapter: createCollectionEntryTrashAdapter({ kernel }),
    repo: entryRepoFor({ store: kernel, mediaAccessEvidence: createMediaAccessEvidence() }) }),
}, make => {
  test("retains the entry and its term links until purge and refuses widgets", async () => {
    const { kernel, adapter, repo } = make();
    await repo.save(entry);
    await repo.save(widget);
    await kernel.run(db => db.insertInto("entry_terms").values([
      { workspace_id: entry.workspaceId, content_id: entry.id, content_type: entry.type, term_id: "term", added_at: at },
      { workspace_id: entry.workspaceId, content_id: entry.id, content_type: "post", term_id: "term", added_at: at },
    ]).execute());
    const scope = { workspaceId: entry.workspaceId, entityId: entry.id, at };
    const lookup = { workspaceId: entry.workspaceId, id: entry.id };
    const links = () => kernel.run(db => db.selectFrom("entry_terms").select("content_type")
      .where("workspace_id", "=", entry.workspaceId).where("content_id", "=", entry.id).orderBy("content_type").execute());
    assert.deepEqual(await adapter.hide({ ...scope, entityId: widget.id, expectedVersion: 1 }), { ok: false, reason: "not-found" });
    assert.deepEqual(await adapter.hide({ ...scope, expectedVersion: 1 }), { ok: true, version: 2 });
    assert.equal(await repo.findById(lookup), null);
    assert.deepEqual(await links(), [{ content_type: "post" }, { content_type: entry.type }]);
    assert.deepEqual(await adapter.unhide({ ...scope, expectedVersion: 2 }), { ok: true, version: 3 });
    assert.deepEqual(await repo.findById(lookup), { ...entry, version: 3 });

    assert.deepEqual(await adapter.hide({ ...scope, expectedVersion: 3 }), { ok: true, version: 4 });
    assert.equal(await adapter.purge({ ...scope, expectedVersion: 4 }), "purged");
    assert.equal(await repo.findAnyById(lookup), null);
    assert.deepEqual(await links(), [{ content_type: "post" }]);
    assert.deepEqual(await repo.findById({ ...lookup, id: widget.id }), widget);
  });
});
