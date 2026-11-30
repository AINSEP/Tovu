import assert from "node:assert/strict";
import { sql, type CompiledQuery } from "kysely";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import { SqliteSettingsRepo } from "../repo.sqlite.js";
import { definition, scopedValues, type SettingsFixture } from "./repo.parity.fixture.js";

/** Observe real queries without substituting repository methods or changing their results. */
function recordQueries({ kernel }: { kernel: ContentKernel }, _optional = {}) {
  const queries: CompiledQuery[] = [];
  const observed: ContentKernel = {
    ...kernel,
    run: fn => kernel.run(db => fn(db.withPlugin({
      transformQuery(args) {
        queries.push(db.getExecutor().compileQuery(args.node, args.queryId));
        return args.node;
      },
      async transformResult(args) { return args.result; },
    }))),
  };
  return { repo: new SqliteSettingsRepo({ store: observed }), queries };
}

/** Enough unrelated rows for a selective index to be useful; no planner flags force its choice. */
async function populateLookups({ kernel, repo }: SettingsFixture, _optional = {}): Promise<void> {
  await repo.saveDefinition(definition({}));
  const records = scopedValues({});
  await repo.saveGlobalValue(records.global);
  await repo.saveWorkspaceValue(records.workspace);
  await repo.saveUserValue(records.user);
  for (const { table, keys, values } of [
    { table: "setting_values_global", keys: sql`setting_id`, values: sql`'noise-' || CAST(i AS text)` },
    { table: "setting_values_workspace", keys: sql`setting_id, workspace_id`, values: sql`'noise-' || CAST(i AS text), 'ws-a'` },
    { table: "setting_values_user", keys: sql`setting_id, workspace_id, principal_id`, values: sql`'noise-' || CAST(i AS text), 'ws-a', 'reader'` },
  ]) {
    await kernel.execute(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2048)
      INSERT INTO ${sql.table(table)} (${keys}, value_json, state, def_version, seq, updated_by, updated_at)
      SELECT ${values}, NULL, 'cleared', 1, 1, 'actor', '2026-11-29T00:00:00.000Z' FROM n`);
  }
  await kernel.execute(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2048)
    INSERT INTO setting_definitions (setting_id, namespace, key, owner_kind, schema_json, scopes, status, created_at, updated_at)
    SELECT 'noise-' || CAST(i AS text), 'core.t19', 'noise-' || CAST(i AS text), 'core',
      ${kernel.dialect === "sqlite" ? sql`'{"type":"json"}'` : sql`CAST('{"type":"json"}' AS jsonb)`}, 7, 'active', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z' FROM n`);
  for (const table of ["setting_values_global", "setting_values_workspace", "setting_values_user", "setting_definitions"]) {
    await kernel.execute(sql`ANALYZE ${sql.table(table)}`);
  }
}

async function explainLookup(
  { kernel, query }: { kernel: ContentKernel; query: CompiledQuery }, _optional = {},
): Promise<string> {
  const prefix = kernel.dialect === "sqlite" ? "EXPLAIN QUERY PLAN " : "EXPLAIN (COSTS OFF) ";
  const result = await kernel.run(db => db.executeQuery<Record<string, unknown>>({ ...query, sql: prefix + query.sql }));
  return result.rows.map(row => Object.values(row).join(" ")).join("\n");
}

/** EXPLAIN the captured SELECT with its original parameters, so a rewritten repo query is what is checked. */
export async function assertLookupPlans(
  { kernel, repo, diagnostic }: SettingsFixture & { diagnostic: (message: string) => void }, _optional = {},
): Promise<void> {
  await populateLookups({ kernel, repo });
  const observed = recordQueries({ kernel });
  const records = scopedValues({});
  for (const { table, read, expected } of [
    { table: "setting_values_global", read: () => observed.repo.getGlobalValue("setting-1"), expected: records.global },
    { table: "setting_values_workspace", read: () => observed.repo.getWorkspaceValue({ workspaceId: "ws-a", settingId: "setting-1" }), expected: records.workspace },
    { table: "setting_values_user", read: () => observed.repo.getUserValue({ workspaceId: "ws-a", principalId: "reader", settingId: "setting-1" }), expected: records.user },
    { table: "setting_definitions", read: () => observed.repo.findActiveDefinition({ namespace: "core.t19", key: "layout", workspaceId: null }), expected: definition({}) },
  ]) {
    observed.queries.length = 0;
    assert.deepEqual(await read(), expected);
    assert.equal(observed.queries.length, 1, `${table}: observe exactly the actual repository lookup`);
    const plan = await explainLookup({ kernel, query: observed.queries[0]! });
    diagnostic(`${table}: ${plan}`);
    if (kernel.dialect === "sqlite") {
      assert.match(plan, new RegExp(`SEARCH ${table} USING (?:COVERING )?INDEX`));
      assert.doesNotMatch(plan, new RegExp(`SCAN ${table}`));
    } else {
      assert.match(plan, /Index Scan|Index Only Scan|Bitmap Index Scan/);
      assert.doesNotMatch(plan, new RegExp(`Seq Scan on ${table}`));
    }
  }
}
