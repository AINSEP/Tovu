import assert from "node:assert/strict";
import test from "node:test";
import { buildWidgetInstanceFieldsJson, parseWidgetInstancePayload } from "@jini-ai/cms/widgets";
import { openContentDb } from "../../../platform/db/sqlite/content-db.js";
import { closeSqliteConnection } from "../../../platform/db/kernel/drivers/sqlite.js";
import { resolveSiteDatabasePaths } from "../../../platform/site-dir/site-databases.js";
import { importFixture, OWNER_PASSWORD, stamp } from "./import.fixture.js";

test("a site ZIP keeps a shared block, its page placement and its usage index", async t => {
  const h = await importFixture(t);
  const config = { mode: "html", html: "<h2>Opening hours</h2><button>Contact</button>" };
  const fields = buildWidgetInstanceFieldsJson({ payload: { widgetType: "media", status: "active", config } });
  const body = { type: "doc", content: [{ type: "widgetEmbed", attrs: { placementId: "one", widgetEntryId: "hours" } }] };
  h.db.$client.prepare(`INSERT INTO entries (id,workspace_id,type,slug,status,title,fields_json,created_at,updated_at,version)
    VALUES ('hours','ws','widget','reusable-block-hours','draft','Hours',?,?,?,1)`).run(JSON.stringify(fields), stamp, stamp);
  h.db.$client.prepare("UPDATE posts SET body_json = ? WHERE id = 'post-1'").run(JSON.stringify(body));
  h.db.$client.prepare(`INSERT INTO entry_refs (workspace_id,source_entry_id,source_kind,field_path,target_kind,target_id)
    VALUES ('ws','post-1','widget-embed','bodyJson.content[0]','entry','hours')`).run();
  const { archive } = await h.prepareProductionShare();
  const principalId = "recipient";
  const { uploadId } = await h.backend.upload({ principalId, archive });
  const { importId } = await h.backend.importBackup({ principalId, source: { uploadId }, requestId: "block-transfer" });
  const created = await h.backend.completeOwner({ principalId, importId, adminPassword: OWNER_PASSWORD });
  assert.equal(created.state, "ready");
  const site = h.workspace.registry({}).list({}).find(row => row.id === created.newSiteId);
  assert.ok(site, "The archive must import as a site");
  const imported = openContentDb({ filePath: resolveSiteDatabasePaths({ dir: site.path }, { workspace: h.workspace }).contentDbPath });
  t.after(() => closeSqliteConnection({ source: imported }));
  const row = imported.$client.prepare("SELECT fields_json FROM entries WHERE id = 'hours'").get() as { fields_json: string };
  assert.deepEqual(parseWidgetInstancePayload({ fieldsJson: JSON.parse(row.fields_json) }).config, config);
  const page = imported.$client.prepare("SELECT body_json FROM posts WHERE id = 'post-1'").get() as { body_json: string };
  assert.deepEqual(JSON.parse(page.body_json), body);
  const ref = imported.$client.prepare("SELECT source_entry_id FROM entry_refs WHERE target_id = 'hours'").get();
  assert.deepEqual(ref, { source_entry_id: "post-1" });
});
