import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { sql, type RawBuilder } from "kysely";
import { sqliteKernel, type SqliteKernel } from "../../../platform/db/kernel/drivers/sqlite.js";
import { createKeyAttachments } from "@jini-ai/user-management/project-keys/sql/attachments";
import { jsonText } from "@jini-ai/db/kernel";
import { siteKeyAttachments } from "../../../platform/db/migrations/project/0002_site_key_attachments.js";

function attachmentsFor({ kernel }: { kernel: SqliteKernel<unknown> }, _optional = {}) {
  return createKeyAttachments({ sql: {
    dialect: kernel.dialect,
    query: <Row>(statement: RawBuilder<unknown>) => kernel.query(statement.$castTo<Row>()),
    execute: statement => kernel.execute(statement),
  }, tables: { attachments: "site_key_attachments", vault: "secrets_vault" },
    nowIso: () => "2026-11-26T00:00:00.000Z", credentialTypeText: ({ column }) => jsonText({ dialect: kernel.dialect, column, path: ["credentialType"] }),
    policy: { ownerWorkspaceId: "project", customKind: "custom", vendorKind: "vendor", vendorCredentialType: "custom", maxGrants: 100,
      tooManyKeys: "This site uses more than 100 saved keys. Remove unused site grants in Shared Keys before continuing.",
      ambiguousLabel: "More than one granted key has this label. Revoke the extra site grant in Shared Keys and choose one key.",
      noSiteId: "This site has no id yet; restart it." } });
}

test("SQL attachment identity, retry, renaming and cleanup preserve other sites and keys", async t => {
  const db = new Database(":memory:"); t.after(() => db.close());
  const kernel = sqliteKernel<unknown>({ source: db });
  await siteKeyAttachments({ checksum: "new-step" }).up(kernel, { note() {} });
  const attachments = attachmentsFor({ kernel });
  const a = { siteId: "uuid-a", keyId: "key-a", siteName: "A" };
  await attachments.attach(a); await attachments.attach(a);
  await attachments.attach({ siteId: "uuid-b", keyId: "key-a", siteName: "B" });
  await attachments.attach({ ...a, keyId: "key-b" });
  assert.deepEqual(await attachments.usersOf({ keyId: "key-a" }), [{ siteId: "uuid-a", siteName: "A" }, { siteId: "uuid-b", siteName: "B" }]);
  await attachments.renameSite({ siteId: "uuid-a", siteName: "Renamed" });
  assert.deepEqual(await attachments.usersOf({ keyId: "key-b" }), [{ siteId: "uuid-a", siteName: "Renamed" }]);
  await attachments.detach(a);
  assert.equal(await attachments.isAttached(a), false);
  assert.equal(await attachments.isAttached({ siteId: "uuid-b", keyId: "key-a" }), true);
  await attachments.removeKey({ keyId: "key-a" });
  assert.deepEqual(await attachments.usersOf({ keyId: "key-a" }), []);
  assert.equal(await attachments.isAttached({ ...a, keyId: "key-b" }), true);
  assert.equal(await attachments.isAttached({ ...a, siteId: "" }), false);
  await assert.rejects(attachments.attach({ ...a, siteId: "" }), { message: "This site has no id yet; restart it." });
  assert.equal((await kernel.query(sql`SELECT * FROM site_key_attachments`)).length, 1);
});

test("SQL label lookup uses only this site's supported owner keys and refuses ambiguous aliases", async t => {
  const db = new Database(":memory:"); t.after(() => db.close());
  const kernel = sqliteKernel<unknown>({ source: db });
  await siteKeyAttachments({ checksum: "label-step" }).up(kernel, { note() {} });
  // Only the selected inventory columns are needed; the real attachment join and JSON predicate run here.
  await kernel.execute(sql`CREATE TABLE secrets_vault (workspace_id TEXT, id TEXT, kind TEXT, label TEXT, meta TEXT)`);
  await kernel.execute(sql`INSERT INTO secrets_vault (workspace_id, id, kind, label, meta) VALUES
    ('project', 'key-a', 'custom', 'Production', '{"worksFor":["deploy"]}'),
    ('project', 'key-b', 'vendor', 'Staging', '{"credentialType":"custom","worksFor":["deploy"]}'),
    ('project', 'key-c', 'vendor', 'Mail', '{"credentialType":"oauth","worksFor":["mail"]}'),
    ('other-workspace', 'key-d', 'custom', 'Production', '{"worksFor":["deploy"]}')`);
  const attachments = attachmentsFor({ kernel });
  for (const keyId of ["key-a", "key-c", "key-d"]) {
    await attachments.attach({ siteId: "site-a", siteName: "A", keyId });
  }
  await attachments.attach({ siteId: "site-b", siteName: "B", keyId: "key-b" });

  assert.equal(await attachments.keyForLabel!({ siteId: "site-a", label: "Production" }), "key-a");
  assert.equal(await attachments.keyForLabel!({ siteId: "site-a", label: "deploy" }), "key-a");
  assert.equal(await attachments.keyForLabel!({ siteId: "site-a", label: "Staging" }), null);
  assert.equal(await attachments.keyForLabel!({ siteId: "site-a", label: "Mail" }), null);
  await attachments.attach({ siteId: "site-a", siteName: "A", keyId: "key-b" });
  await assert.rejects(attachments.keyForLabel!({ siteId: "site-a", label: "deploy" }), {
    name: "Error", message: "More than one granted key has this label. Revoke the extra site grant in Shared Keys and choose one key.",
  });
  assert.deepEqual(await attachments.keysFor({ siteId: "site-a" }), ["key-a", "key-b", "key-c", "key-d"]);
  assert.deepEqual(await attachments.usersOf({ keyId: "key-b" }), [
    { siteId: "site-a", siteName: "A" }, { siteId: "site-b", siteName: "B" },
  ]);
});
