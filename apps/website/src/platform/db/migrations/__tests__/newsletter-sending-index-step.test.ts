import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { openMemorySqliteKernel } from "../../kernel/drivers/sqlite.js";
import { newsletterSendingIndex, newsletterSendingIndexSchema, NEWSLETTER_SENDING_INDEX_SQL } from "../0038_newsletter_sending_index.js";

for (const { name, apply } of [
  { name: "bootstrap", apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => kernel.execute(sql.raw(NEWSLETTER_SENDING_INDEX_SQL)) },
  { name: "builder", apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => kernel.run(db => newsletterSendingIndexSchema({ schema: db.schema }, {}).execute()) },
  { name: "migration", apply: ({ kernel }: { kernel: KyselyKernel<unknown> }, _options: Record<string, never> = {}) => newsletterSendingIndex({ checksum: "a".repeat(64) }, {}).up(kernel, { note: assert.fail }) },
]) {
  test(`0038 ${name} indexes the workspace/status probe without changing campaigns and is repeatable`, async t => {
    const kernel = openMemorySqliteKernel<unknown>();
    t.after(() => kernel.close());
    await kernel.execute(sql`CREATE TABLE newsletter_campaigns (id text PRIMARY KEY, workspace_id text, status text, payload text)`);
    await kernel.execute(sql`INSERT INTO newsletter_campaigns VALUES ('mine','w','sending','keep'), ('foreign','other','sending','private'), ('draft','w','draft','draft')`);
    await apply({ kernel });
    await apply({ kernel });
    assert.deepEqual(await kernel.query(sql`SELECT name FROM pragma_index_info('idx_newsletter_campaigns_status') ORDER BY seqno`), [
      { name: "workspace_id" }, { name: "status" },
    ]);
    const plan = await kernel.query<{ detail: string }>(sql`EXPLAIN QUERY PLAN SELECT 1 FROM newsletter_campaigns WHERE workspace_id = 'w' AND status = 'sending' LIMIT 1`);
    assert.equal(plan.length, 1);
    assert.match(plan[0]!.detail, /USING COVERING INDEX idx_newsletter_campaigns_status/);
    assert.deepEqual(await kernel.query(sql`SELECT * FROM newsletter_campaigns ORDER BY id`), [
      { id: "draft", workspace_id: "w", status: "draft", payload: "draft" },
      { id: "foreign", workspace_id: "other", status: "sending", payload: "private" },
      { id: "mine", workspace_id: "w", status: "sending", payload: "keep" },
    ]);
  });
}
