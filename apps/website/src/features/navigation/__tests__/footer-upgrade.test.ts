import assert from "node:assert/strict";
import test from "node:test";
import { freshSqliteContentKernel } from "#src/platform/db/kernel/__tests__/dialect-matrix";
import { seedWorkspaces } from "#src/platform/db/kernel/__tests__/content-seeds";
import { migrateFooterPageLinks } from "../migrate-footer-page-links.js";

for (const [label, doc] of Object.entries({
  truncatedJson: "{",
  missingItems: '{}',
  missingTarget: '{"items":[{"id":"menu-item-1","label":"About"}]}',
  unexpectedChildren: '{"items":[{"children":"legacy"}]}',
  nullItem: '{"items":[null]}',
})) {
  test(`footer upgrade leaves a legacy menu with ${label} intact across boots`, async t => {
    const kernel = freshSqliteContentKernel();
    t.after(() => kernel.close());
    await seedWorkspaces(kernel, ["ws"]);
    await kernel.run(db => db.insertInto("menus").values({
      id: "menu-footer-nav", workspace_id: "ws", slug: "footer-nav", title: "Footer", status: "published",
      doc_json: doc, locations_json: "[]", updated_at: "2026-10-04", version: 1,
    }).execute());
    const repair = () => migrateFooterPageLinks({ kernel, stampWatermark: async () => assert.fail("unexpected write") });
    assert.deepEqual(await repair(), { converted: 0 });
    assert.deepEqual(await repair(), { converted: 0 });
    const row = await kernel.run(db => db.selectFrom("menus").select(["doc_json", "version"]).executeTakeFirstOrThrow());
    assert.equal(row.doc_json, doc);
    assert.equal(row.version, 1);
  });
}
