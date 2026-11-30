import assert from "node:assert/strict";
import test from "node:test";
import { sql } from "kysely";

import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { submissionIpRetentionMigration } from "../0006_submission_ip_retention.js";

const cases = [
  { title: "a missing source_ip column", columns: "", error: "form_submissions.source_ip is missing" },
  { title: "a missing non-IP column", columns: "source_ip TEXT NOT NULL,", drop: true, error: "form_submissions schema changed; revise this migration before applying it" },
  { title: "a renamed column at the original column count", columns: "source_ip TEXT NOT NULL,", rename: true, error: "form_submissions schema changed; revise this migration before applying it" },
  { title: "an incoming foreign key", columns: "source_ip TEXT NOT NULL,", references: true, error: "form_submissions acquired an incoming foreign key; revise this migration before applying it" },
] as const;

for (const scenario of cases) {
  test(`0006 refuses ${scenario.title} without discarding the submission or changing the schema`, async t => {
    const kernel = openMemorySqliteKernel<unknown>();
    t.after(() => kernel.close());
    await kernel.execute(sql`CREATE TABLE form_definitions (id TEXT PRIMARY KEY)`);
    await kernel.execute(sql`INSERT INTO form_definitions VALUES ('contact')`);
    await kernel.execute(sql`CREATE TABLE form_submissions (
      id TEXT PRIMARY KEY NOT NULL,
      workspace_id TEXT NOT NULL,
      form_definition_id TEXT NOT NULL REFERENCES form_definitions(id) ON DELETE RESTRICT,
      ${sql.raw(scenario.columns)}
      data_json TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      deleted_at TEXT,
      version INTEGER NOT NULL DEFAULT 1
    )`);
    if ("drop" in scenario) {
      await kernel.execute(sql`ALTER TABLE form_submissions DROP COLUMN deleted_at`);
    } else if ("rename" in scenario) {
      await kernel.execute(sql`ALTER TABLE form_submissions RENAME COLUMN deleted_at TO archived_at`);
    }
    const data = '{"message":"retain this submission"}';
    if (scenario.columns) {
      await kernel.execute(sql`INSERT INTO form_submissions
        (id, workspace_id, form_definition_id, source_ip, data_json, submitted_at)
        VALUES ('s1', 'w1', 'contact', '203.0.113.8', ${data}, '2026-01-01T00:00:00.000Z')`);
    } else {
      await kernel.execute(sql`INSERT INTO form_submissions
        (id, workspace_id, form_definition_id, data_json, submitted_at)
        VALUES ('s1', 'w1', 'contact', ${data}, '2026-01-01T00:00:00.000Z')`);
    }
    if ("references" in scenario) {
      // An empty child table is enough to make a rebuild unsafe. A seeded child would also make
      // DROP fail, masking a missing preflight guard.
      await kernel.execute(sql`CREATE TABLE submission_receipts (
        id TEXT PRIMARY KEY, submission_id TEXT NOT NULL REFERENCES form_submissions(id) ON DELETE CASCADE
      )`);
    }
    const schema = () => kernel.query(sql`SELECT type, name, sql FROM sqlite_schema ORDER BY type, name`);
    const before = await schema();
    const step = submissionIpRetentionMigration({ checksum: "a".repeat(64) });
    await assert.rejects(kernel.transaction(() => step.up(kernel, { note() {} })), { message: scenario.error });
    assert.deepEqual(await schema(), before);
    assert.deepEqual(await kernel.query(sql`SELECT id, data_json FROM form_submissions`), [{ id: "s1", data_json: data }]);
  });
}

test("0006 leaves an already-nullable site schema and its incoming references intact while indexing retained IPs", async t => {
  const kernel = openMemorySqliteKernel<unknown>();
  t.after(() => kernel.close());
  await kernel.execute(sql`CREATE TABLE form_submissions (
    id TEXT PRIMARY KEY NOT NULL, workspace_id TEXT NOT NULL, form_definition_id TEXT NOT NULL,
    data_json TEXT NOT NULL, source_ip TEXT, submitted_at TEXT NOT NULL, deleted_at TEXT,
    version INTEGER NOT NULL DEFAULT 1, site_label TEXT NOT NULL
  )`);
  await kernel.execute(sql`CREATE TABLE submission_receipts (
    id TEXT PRIMARY KEY, submission_id TEXT NOT NULL REFERENCES form_submissions(id) ON DELETE RESTRICT
  )`);
  await kernel.execute(sql`INSERT INTO form_submissions VALUES
    ('retained', 'w1', 'contact', '{"message":"keep"}', '203.0.113.9', '2026-01-02', NULL, 7, 'custom'),
    ('cleared', 'w1', 'contact', '{}', NULL, '2026-01-01', NULL, 3, 'private')`);
  await kernel.execute(sql`INSERT INTO submission_receipts VALUES ('receipt', 'retained')`);
  const before = await kernel.query(sql`SELECT * FROM form_submissions ORDER BY id`);
  const step = submissionIpRetentionMigration({ checksum: "d".repeat(64) });

  await kernel.transaction(() => step.up(kernel, { note() {} }));

  assert.deepEqual(await kernel.query(sql`SELECT * FROM form_submissions ORDER BY id`), before);
  assert.deepEqual(await kernel.query(sql`SELECT * FROM submission_receipts`), [{ id: "receipt", submission_id: "retained" }]);
  assert.deepEqual(await kernel.query(sql`SELECT name FROM pragma_index_info('idx_form_submissions_ip_retention') ORDER BY seqno`),
    [{ name: "submitted_at" }, { name: "id" }]);
  assert.deepEqual(await kernel.query(sql`SELECT id FROM form_submissions INDEXED BY idx_form_submissions_ip_retention
    WHERE source_ip IS NOT NULL ORDER BY submitted_at, id`), [{ id: "retained" }]);
  await kernel.execute(sql`UPDATE form_submissions SET source_ip = NULL WHERE id = 'retained'`);
  await step.up(kernel, { note() {} });
  assert.deepEqual(await kernel.query(sql`SELECT id, source_ip, version, site_label FROM form_submissions ORDER BY id`), [
    { id: "cleared", source_ip: null, version: 3, site_label: "private" },
    { id: "retained", source_ip: null, version: 7, site_label: "custom" },
  ]);
});

for (const siteObjects of [false, true]) {
  test(`0006 rebuilds a NOT NULL source_ip table ${siteObjects ? "re-creating its site-added index and trigger" : "that has no indexes or triggers"}`, async t => {
    const kernel = openMemorySqliteKernel<unknown>();
    t.after(() => kernel.close());
    await kernel.execute(sql`CREATE TABLE form_definitions (id TEXT PRIMARY KEY)`);
    await kernel.execute(sql`INSERT INTO form_definitions VALUES ('contact')`);
    await kernel.execute(sql`CREATE TABLE form_submissions (
      id TEXT PRIMARY KEY NOT NULL, workspace_id TEXT NOT NULL,
      form_definition_id TEXT NOT NULL REFERENCES form_definitions(id) ON DELETE RESTRICT,
      data_json TEXT NOT NULL, source_ip TEXT NOT NULL, submitted_at TEXT NOT NULL, deleted_at TEXT, version INTEGER NOT NULL DEFAULT 1
    )`);
    if (siteObjects) {
      await kernel.execute(sql`CREATE INDEX site_submissions_by_ws ON form_submissions(workspace_id)`);
      await kernel.execute(sql`CREATE TRIGGER site_submissions_touch AFTER UPDATE ON form_submissions BEGIN SELECT 1; END`);
    }
    await kernel.execute(sql`INSERT INTO form_submissions (id, workspace_id, form_definition_id, data_json, source_ip, submitted_at)
      VALUES ('s1', 'w1', 'contact', '{}', '203.0.113.8', '2026-01-01T00:00:00.000Z')`);
    const step = submissionIpRetentionMigration({ checksum: "a".repeat(64) });
    await kernel.transaction(() => step.up(kernel, { note() {} }));
    const ip = (await kernel.query<{ name: string; notnull: number }>(sql`PRAGMA table_info(form_submissions)`)).find(c => c.name === "source_ip");
    assert.equal(ip?.notnull, 0);
    const objects = await kernel.query<{ type: string; name: string }>(sql`SELECT type, name FROM sqlite_schema WHERE tbl_name = 'form_submissions' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY name`);
    assert.deepEqual(objects, [
      { type: "index", name: "idx_form_submissions_ip_retention" },
      ...(siteObjects ? [{ type: "index", name: "site_submissions_by_ws" }, { type: "trigger", name: "site_submissions_touch" }] : []),
    ]);
    assert.deepEqual(await kernel.query(sql`SELECT id, source_ip, version FROM form_submissions`), [{ id: "s1", source_ip: "203.0.113.8", version: 1 }]);
  });
}
