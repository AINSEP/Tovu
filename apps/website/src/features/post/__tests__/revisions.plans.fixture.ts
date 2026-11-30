import assert from "node:assert/strict";
import { sql, type CompiledQuery } from "kysely";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import { postRepoFor } from "../repo.js";
import { expectedRevision, revision, type RevisionFixture } from "./revisions.parity.fixture.js";

/** A Kysely observer records executed SQL without replacing queries or their results. */
function observeReads({ kernel }: { kernel: ContentKernel }, _optional = {}) {
  const queries: CompiledQuery[] = [];
  const observed: ContentKernel = {
    ...kernel,
    run: fn => kernel.run(db => fn(db.withPlugin({
      transformQuery(args) {
        const compiled = db.getExecutor().compileQuery(args.node, args.queryId);
        if (/^select\b/i.test(compiled.sql)) queries.push(compiled);
        return args.node;
      },
      async transformResult(args) { return args.result; },
    }))),
  };
  return { queries, repo: postRepoFor({ kernel: observed, mediaAccessEvidence: createMediaAccessEvidence() }, {}) };
}

/** Same-workspace/different-post AND same-post/different-workspace noise exercises both index keys. */
async function populateHistory({ kernel, repo }: RevisionFixture, _optional = {}) {
  const first = await repo.appendRevision(revision({ seq: 1 }));
  const second = await repo.appendRevision(revision({ seq: 2 }));
  const json = JSON.stringify(revision({}).stateJson);
  const state = kernel.dialect === "sqlite" ? sql`${json}` : sql`CAST(${json} AS jsonb)`;
  // Direct bulk insertion is fixture setup only; both queries being explained run via the real repo.
  // Keep each key selective independently. Splitting all noise equally between the two keys makes
  // PG estimate their conjunction as a quarter of the table and reasonably prefer a sequential scan.
  await kernel.execute(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4096)
    INSERT INTO post_revisions (id, post_id, workspace_id, seq, op, state_json, content_hash, actor_id, recorded_at)
    SELECT 'noise-' || CAST(i AS text),
      CASE WHEN i % 32 = 0 THEN 'post-a' ELSE 'noise-' || CAST(i AS text) END,
      CASE WHEN i % 32 = 1 THEN 'ws-a' ELSE 'noise-' || CAST(i AS text) END,
      i, 'create', ${state}, 'fixture-noise', 'fixture-actor', '2026-11-29T00:00:00.000Z' FROM n`);
  await kernel.execute(sql`ANALYZE post_revisions`);
  return { first, second };
}

async function explainRead(
  { kernel, query }: { kernel: ContentKernel; query: CompiledQuery }, _optional = {},
): Promise<string> {
  const prefix = kernel.dialect === "sqlite" ? "EXPLAIN QUERY PLAN " : "EXPLAIN (COSTS OFF) ";
  const result = await kernel.run(db => db.executeQuery<Record<string, unknown>>({ ...query, sql: prefix + query.sql }));
  return result.rows.map(row => Object.values(row).join(" ")).join("\n");
}

/** Keep original SQL and parameters, and never force a planner choice with engine flags. */
export async function assertRevisionPlans(
  { kernel, repo, diagnostic }: RevisionFixture & { diagnostic: (message: string) => void }, _optional = {},
): Promise<void> {
  const { first, second } = await populateHistory({ kernel, repo });
  const observed = observeReads({ kernel });
  assert.deepEqual(await observed.repo.listRevisions({ workspaceId: "ws-a", postId: "post-a" }), [
    expectedRevision({ input: revision({ seq: 1 }), id: first.id }),
    expectedRevision({ input: revision({ seq: 2 }), id: second.id }),
  ]);
  const appended = await observed.repo.appendRevision(revision({ seq: 3 }));
  assert.equal(appended.previousId, second.id);
  assert.equal(observed.queries.length, 2, "observe precisely the feed and append's predecessor SELECTs");
  for (const [index, query] of observed.queries.entries()) {
    const label = index === 0 ? "revision feed" : "latest predecessor";
    const plan = await explainRead({ kernel, query });
    diagnostic(`${label}: ${plan}`);
    assert.match(plan, /idx_post_revisions_workspace_post/, `${label}: preserve the scoped sequence access path`);
    if (kernel.dialect === "sqlite") {
      assert.match(plan, /SEARCH post_revisions USING (?:COVERING )?INDEX/);
      assert.doesNotMatch(plan, /SCAN post_revisions|USE TEMP B-TREE/);
    } else {
      assert.match(plan, /Index Scan|Index Only Scan|Bitmap Index Scan/);
      assert.doesNotMatch(plan, /Seq Scan on post_revisions/);
    }
  }
}
