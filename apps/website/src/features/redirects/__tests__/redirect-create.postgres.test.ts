import assert from "node:assert/strict";
import { test } from "node:test";

import { createRedirect, RedirectConflictError, redirectMatcher, type RedirectsWriteDeps } from "@jini-ai/cms/redirects";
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
