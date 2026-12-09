import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { openPgliteKernel } from "../../kernel/drivers/pglite.js";
import { mediaSourceMetadata } from "../0037_media_source_metadata.js";

for (const { name, open } of [
  { name: "sqlite", open: () => openMemorySqliteKernel<unknown>() },
  { name: "postgres", open: () => openPgliteKernel<unknown>() },
]) {
  test(`[${name}] 0037 preserves legacy media and stores source metadata in the dialect's JSON type`, async t => {
    const kernel = open();
    t.after(() => kernel.close());
    await kernel.execute(sql`CREATE TABLE media (id text PRIMARY KEY, label text NOT NULL)`);
    await kernel.execute(sql`INSERT INTO media VALUES ('legacy', 'Original asset')`);
    const step = mediaSourceMetadata({ checksum: "f".repeat(64) }, {});
    assert.equal(step.id, "0037_media_source_metadata");
    assert.equal(step.checksum, "f".repeat(64));
    await step.up(kernel, { note: assert.fail });
    assert.deepEqual(await kernel.query(sql`SELECT * FROM media`), [{ id: "legacy", label: "Original asset", source_metadata_json: null }]);
    const metadata = JSON.stringify({ provider: "archive", tags: ["é", "video"], source: { width: 1920 } });
    await kernel.execute(sql`INSERT INTO media VALUES ('imported', 'Imported asset', ${metadata})`);
    const rows = await kernel.query<{ source_metadata_json: unknown }>(sql`SELECT source_metadata_json FROM media WHERE id = 'imported'`);
    const stored = rows[0]!.source_metadata_json;
    assert.deepEqual(typeof stored === "string" ? JSON.parse(stored) : stored,
      { provider: "archive", tags: ["é", "video"], source: { width: 1920 } });
    const types = name === "postgres"
      ? await kernel.query(sql`SELECT data_type AS type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'media' AND column_name = 'source_metadata_json'`)
      : await kernel.query(sql`SELECT lower(type) AS type FROM pragma_table_info('media') WHERE name = 'source_metadata_json'`);
    assert.deepEqual(types, [{ type: name === "postgres" ? "jsonb" : "text" }]);
  });
}
