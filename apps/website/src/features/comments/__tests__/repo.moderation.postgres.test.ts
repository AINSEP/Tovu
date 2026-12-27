import assert from "node:assert/strict";
import { test } from "node:test";

import { installCommentsDataModule } from "@jini-ai/cms/comments/site/data-module-install";
import { commentRepoFor } from "@jini-ai/cms/comments/sql";
import { declareDataModule } from "@jini-ai/db/data-modules";

import { openPostgresContentionFixture, waitForPostgresLock } from "#src/platform/db/__tests__/postgres-contention";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import { COMMENTS_TABLES } from "#src/platform/db/content-tables";
import { COMMENTS_DATA_MODULE_PROVENANCE } from "#src/server/runtime/composition/data-modules";

const workspaceId = "moderation-workspace";
const id = "comment-1";
const createdAt = "2026-12-01T00:00:00.000Z";

test("postgres: competing moderations serialize and only the winner writes an audit entry", async (t) => {
  const database = "comment_moderation_pg_fixture";
  const { first, second, observer } = openPostgresContentionFixture({ database, t });
  await installCommentsDataModule({
    db: first, dbPath: database,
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
    await waitForPostgresLock({ observer, event: "advisory" });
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
