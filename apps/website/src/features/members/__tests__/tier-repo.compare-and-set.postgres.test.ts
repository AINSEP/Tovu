import assert from "node:assert/strict";
import { test } from "node:test";

import { RecordVersionConflictError } from "@jini-ai/core/optimistic-concurrency";
import { SqlMemberTierRepo } from "@jini-ai/user-management/members/repo";
import type { MemberTierRecord } from "@jini-ai/user-management/members/types";

import { openPostgresContentionFixture, waitForPostgresLock } from "#src/platform/db/__tests__/postgres-contention";
import { memberSqlDeps } from "../repo.sqlite.js";

test("postgres: concurrent tier editors cannot both save the same version", async (t) => {
  const { first, second, observer } = openPostgresContentionFixture({ database: "member_tier_contention_fixture", t });
  const repoA = new SqlMemberTierRepo(memberSqlDeps({ store: first }));
  const repoB = new SqlMemberTierRepo(memberSqlDeps({ store: second }));
  const original: MemberTierRecord = {
    id: "tier-1", workspaceId: "workspace-1", name: "Standard", slug: "standard", type: "paid", status: "active",
    visibleInPortal: true, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", version: 1,
  };
  await repoA.save(original);

  const expected = { expectedVersion: original.version };
  const { refused } = await first.transaction(async () => {
    await repoA.save({ ...original, name: "First edit", version: 2 }, expected);
    // Attach the rejection assertion before waiting, since the writer could reject early.
    const refused = assert.rejects(repoB.save({ ...original, name: "Second edit", version: 2 }, expected), {
      name: RecordVersionConflictError.name,
      expectedVersion: 1,
      currentVersion: 2,
    });
    void refused.catch(() => {});
    await waitForPostgresLock({ observer, event: "transactionid" });
    return { refused };
  });
  await refused;

  const stored = await repoB.findById({ workspaceId: original.workspaceId, id: original.id });
  assert.deepEqual([stored?.name, stored?.version], ["First edit", 2]);
});
