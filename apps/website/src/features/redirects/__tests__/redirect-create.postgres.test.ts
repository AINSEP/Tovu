import assert from "node:assert/strict";
import { test } from "node:test";

import { createRedirect, updateRedirect, RedirectConflictError, redirectMatcher, type RedirectsWriteDeps } from "@jini-ai/cms/redirects";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import { InMemoryOriginSettingRepo, OriginRegistry } from "@jini-ai/core/contracts/server/verified-origin";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";

import { openPostgresContentionFixture, waitForPostgresLock } from "#src/platform/db/__tests__/postgres-contention";
import { SqliteRedirectRepo } from "../repo.sqlite.js";

function redirectDeps(repo: ReturnType<typeof SqliteRedirectRepo>, id: string): RedirectsWriteDeps {
  return {
    repo,
    db: repo,
    transaction: (fn) => repo.transaction(fn),
    reservedSegments: RESERVED_SEGMENTS,
    matcher: redirectMatcher,
    originRegistry: new OriginRegistry({ repo: new InMemoryOriginSettingRepo({ seeds: [] }) }),
    clock: { nowMs: () => Date.parse("2026-12-01T00:00:00.000Z") },
    idGen: { newId: () => id },
    outbox: new InMemoryOutbox(),
    remove: async () => assert.fail("Creating a redirect must not remove a rule"),
    isInTrash: async () => false,
    restore: async () => assert.fail("Creating a redirect must not restore a rule"),
  };
}

test("postgres: concurrent creation checks the active redirect again after the first writer commits", async (t) => {
  const { first, second, observer } = openPostgresContentionFixture({ database: "redirect_creation_contention_fixture", t });
  const repoA = SqliteRedirectRepo({ store: first });
  const repoB = SqliteRedirectRepo({ store: second });
  const input = { workspaceId: "workspace-1", matchType: "exact", fromPattern: "/old", statusCode: 301, actorId: "editor" } as const;

  const { record, refused } = await first.transaction(async () => {
    const { record } = await createRedirect({ deps: redirectDeps(repoA, "redirect-a"), input: { ...input, toTarget: "/first" } });
    const refused = assert.rejects(
      createRedirect({ deps: redirectDeps(repoB, "redirect-b"), input: { ...input, toTarget: "/second" } }),
      (error: unknown) => {
        assert.ok(error instanceof RedirectConflictError, 'the loser gets a redirect conflict');
        assert.equal(error.message, "an active exact rule for '/old' already exists");
        return true;
      },
    );
    // Observe rejection immediately, including when the competing create fails before acquiring the lock.
    void refused.catch(() => {});
    await waitForPostgresLock({ observer, event: "advisory" });
    return { record, refused };
  });
  await refused;

  assert.deepEqual(await repoB.list({ workspaceId: input.workspaceId }), [{
    ...record,
    sourceEntryId: undefined,
    fromPathAtCapture: undefined,
    toPathAtCapture: undefined,
  }]);
  const revisions = await repoB.listRevisionsForTests({ redirectId: record.id });
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0]?.state.toTarget, "/first");
  assert.deepEqual(await repoB.listRevisionsForTests({ redirectId: "redirect-b" }), []);
});

test("postgres: a waiting redirect edit compares its version after the first edit commits", async t => {
  const { first, second, observer } = openPostgresContentionFixture({ database: "redirect_edit_contention_fixture", t });
  const repo = SqliteRedirectRepo({ store: second });
  const deps = redirectDeps(SqliteRedirectRepo({ store: first }), "redirect");
  const input = { workspaceId: "ws", actorId: "editor" };
  const { record } = await createRedirect({ deps, input: {
    ...input, matchType: "exact", fromPattern: "/old", toTarget: "/original", statusCode: 301,
  } });
  const edit = { ...input, id: record.id, expectedVersion: record.version };
  const { refused } = await first.transaction(async () => {
    await updateRedirect({ deps, input: { ...edit, toTarget: "/first" } });
    const refused = assert.rejects(updateRedirect({ deps: redirectDeps(repo, record.id), input: { ...edit, toTarget: "/second" } }),
      (error: unknown) => error instanceof RedirectConflictError && error.currentVersion === record.version + 1);
    void refused.catch(() => {});
    await waitForPostgresLock({ observer, event: "advisory" });
    return { refused };
  });
  await refused;
  const saved = await repo.findById({ workspaceId: input.workspaceId, id: record.id });
  assert.deepEqual([saved?.toTarget, saved?.version], ["/first", record.version + 1]);
  assert.equal((await repo.listRevisionsForTests({ redirectId: record.id })).length, 2);
});
