import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { installCommentsDataModule } from "@jini-ai/cms/comments/site/data-module-install";
import { declareDataModule } from "@jini-ai/db/data-modules";
import { commentRepoFor } from "@jini-ai/cms/comments/sql";
import { sql } from "kysely";

import { freshPostgresContentDatabase } from "#src/platform/db/__tests__/postgres-database";
import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import { schemaErasedKernel, type ContentKernel } from "#src/platform/db/content-kernel";
import { COMMENTS_TABLES } from "#src/platform/db/content-tables";
import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";

import { COMMENTS_DATA_MODULE_PROVENANCE } from "#src/server/runtime/composition/data-modules";

const workspaceId = "moderation-workspace";
const id = "comment-1";
const createdAt = "2026-12-01T00:00:00.000Z";

async function waitForModerationLock(observer: ContentKernel): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [activity] = await observer.query(sql<{ waiting: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND wait_event = 'advisory'
          AND cardinality(pg_blocking_pids(pid)) > 0
      ) AS waiting
    `);
    // Only release the first transaction after the other connection reaches the advisory lock.
    if (activity?.waiting) return;
    await delay(25);
  }
  assert.fail("The second moderation did not wait for the advisory lock");
}

test("postgres: competing moderations serialize and only the winner writes an audit entry", async (t) => {
  const connectionString = freshPostgresContentDatabase("comment_moderation_pg_fixture");
  const first = openPostgresKernel<ContentDatabase>({ connectionString });
  const second = openPostgresKernel<ContentDatabase>({ connectionString });
  const observer = openPostgresKernel<ContentDatabase>({ connectionString });
  t.after(async () => {
    await Promise.all([first.close(), second.close(), observer.close()]);
  });

  await installCommentsDataModule({
    db: first, dbPath: "comment_moderation_pg_fixture",
    provenance: COMMENTS_DATA_MODULE_PROVENANCE, declareDataModule,
  });

  const repoA = commentRepoFor({ kernel: schemaErasedKernel({ store: first }), tables: COMMENTS_TABLES });
  const repoB = commentRepoFor({ kernel: schemaErasedKernel({ store: second }), tables: COMMENTS_TABLES });
  await repoA.create({ record: {
    id, workspaceId, entryId: "entry-1", parentId: null, threadRootId: id, depth: 0, status: "pending",
    authorPrincipalId: null, authorName: "Visitor", authorEmail: null, authorUrl: null, authorIpHash: null,
    bodyText: "Hello", spamScore: 0, spamProvider: null, createdAt, updatedAt: createdAt, version: 0,
  } });

  const basis = { workspaceId, id, expectedVersion: 0, note: null, at: "2026-12-01T01:00:00.000Z" };
  const { loser, winner } = await first.transaction(async () => {
    const winner = await repoA.applyModeration({
      ...basis, action: "approve", toStatus: "approved", actorPrincipalId: "moderator-a",
    });
    const loser = repoB.applyModeration({
      ...basis, action: "mark_spam", toStatus: "spam", actorPrincipalId: "moderator-b",
    });
    // Observe rejection immediately while the transaction holds the lock.
    void loser.catch(() => {});
    await waitForModerationLock(observer);
    return { loser, winner };
  });

  assert.equal(winner.ok, true);
  assert.deepEqual(await loser, { ok: false, reason: "conflict", currentVersion: 1 });
  const stored = await repoB.findById({ workspaceId, id });
  assert.deepEqual([stored?.status, stored?.version], ["approved", 1]);
  const log = await repoB.listModerationLog({ workspaceId, commentId: id });
  assert.deepEqual(log.map(({ action, actorPrincipalId }) => ({ action, actorPrincipalId })), [
    { action: "approve", actorPrincipalId: "moderator-a" },
  ]);
});
