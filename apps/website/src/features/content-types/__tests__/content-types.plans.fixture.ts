import assert from "node:assert/strict";
import { sql, type CompiledQuery } from "kysely";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import { contentTypeRepoFor } from "../content-type-repo.js";
import { definition, populateDefinitions, type DefinitionFixture } from "./content-types.parity.fixture.js";

/** Observe the real repository SELECT with its original SQL and bound values. */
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
  return { repo: contentTypeRepoFor({ store: observed }), queries };
}

/** Half the noise shares the target workspace, so a workspace-only index is insufficient. */
async function populatePlans(fixture: DefinitionFixture, _optional = {}): Promise<void> {
  await populateDefinitions(fixture);
  await fixture.kernel.execute(sql`WITH RECURSIVE n(i) AS
    (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4096)
    INSERT INTO content_types (id, workspace_id, key, label, fields_json, status, version)
    SELECT 'noise-' || CAST(i AS text), CASE WHEN i <= 2048 THEN 'ws-a' ELSE 'ws-noise' END,
      'noise-' || CAST(i AS text), 'noise', '[]', 'active', 1 FROM n`);
  await fixture.kernel.execute(sql`ANALYZE content_types`);
}

export async function assertDefinitionPlan(
  { diagnostic, ...fixture }: DefinitionFixture & { diagnostic: (message: string) => void }, _optional = {},
): Promise<void> {
  await populatePlans(fixture);
  const observed = recordQueries(fixture);
  assert.deepEqual(await observed.repo.findByKey({ workspaceId: "ws-a", key: "recipe" }), definition({}));
  assert.equal(observed.queries.length, 1, "capture exactly the repository SELECT");
  const query = observed.queries[0]!;
  const prefix = fixture.kernel.dialect === "sqlite" ? "EXPLAIN QUERY PLAN " : "EXPLAIN (COSTS OFF) ";
  const result = await fixture.kernel.run(db => db.executeQuery<Record<string, unknown>>({ ...query, sql: prefix + query.sql }));
  const plan = result.rows.map(row => Object.values(row).join(" ")).join("\n");
  diagnostic(`content_types key lookup: ${plan}`);
  assert.match(plan, /content_types_workspace_key_unique/);
  if (fixture.kernel.dialect === "sqlite") {
    assert.match(plan, /SEARCH content_types USING (?:COVERING )?INDEX/);
    assert.doesNotMatch(plan, /SCAN content_types/);
  } else {
    assert.match(plan, /Index Scan|Index Only Scan|Bitmap Index Scan/);
    assert.doesNotMatch(plan, /Seq Scan on content_types/);
  }
}
