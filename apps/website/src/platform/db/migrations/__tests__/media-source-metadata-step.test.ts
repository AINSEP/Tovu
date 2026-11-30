import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";

import { eachDialect } from "../../kernel/__tests__/dialect-matrix.js";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { mediaSourceMetadata } from "../0037_media_source_metadata.js";
import { runMigrations } from "../runner.js";

for (const adapter of eachDialect({ tables: ["media"], make: kernel => kernel as KyselyKernel<unknown> })) {
  test(`[${adapter.name}] 0037 preserves existing media and stores nullable source metadata in the native type`, async t => {
    const kernel = adapter.make();
    if (adapter.dialect === "sqlite") t.after(() => kernel.close());
    await kernel.execute(sql`ALTER TABLE media DROP COLUMN source_metadata_json`);
    await kernel.execute(sql`INSERT INTO media
      (id, workspace_id, title, slug, alt, caption, credit, source_sha256, status, created_at, updated_at, version)
      VALUES ('legacy-source', 'w', 'Café', 'cafe', 'Cup', 'Morning', 'Ana', ${"b".repeat(64)}, 'active', '2026-11-28', '2026-11-28', 7)`);
    const step = mediaSourceMetadata({ checksum: "c".repeat(64) }, {});
    const options = { ledgerTable: "source_metadata_test_migrations" };
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, ["0037_media_source_metadata"]);
    assert.deepEqual(await kernel.query(sql`SELECT id, title, version, source_metadata_json FROM media`),
      [{ id: "legacy-source", title: "Café", version: 7, source_metadata_json: null }]);
    const types = adapter.dialect === "sqlite"
      ? await kernel.query(sql`SELECT lower(type) AS type FROM pragma_table_info('media') WHERE name = 'source_metadata_json'`)
      : await kernel.query(sql`SELECT udt_name AS type FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'media' AND column_name = 'source_metadata_json'`);
    assert.deepEqual(types, [{ type: adapter.dialect === "sqlite" ? "text" : "jsonb" }]);
    const metadata = { contentType: "image/jpeg", bytes: 321, nested: { credit: "Ana's café" } };
    await kernel.execute(sql`UPDATE media SET source_metadata_json = ${JSON.stringify(metadata)} WHERE id = 'legacy-source'`);
    assert.deepEqual((await runMigrations({ kernel, steps: [step] }, options)).applied, []);
    const [row] = await kernel.query<{ id: string; source_metadata_json: unknown }>(sql`SELECT id, source_metadata_json FROM media`);
    assert.equal(row!.id, "legacy-source");
    const stored = row!.source_metadata_json;
    assert.deepEqual(typeof stored === "string" ? JSON.parse(stored) : stored, metadata);
    assert.deepEqual(await kernel.query(sql`SELECT id, checksum FROM source_metadata_test_migrations`),
      [{ id: "0037_media_source_metadata", checksum: "c".repeat(64) }]);
  });
}
