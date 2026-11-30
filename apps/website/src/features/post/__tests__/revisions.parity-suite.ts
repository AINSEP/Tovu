import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { sql } from "kysely";

import type { ContentKernel } from "#src/platform/db/content-kernel";
import {
  expectedRevision, fixtureOn, populateStreams, resetRevisions, revision, snapshot,
  type RevisionFixture,
} from "./revisions.parity.fixture.js";
import { assertRevisionPlans } from "./revisions.plans.fixture.js";

type Current = () => RevisionFixture;

/** One literal acceptance contract on the shipped schemas, including a real PG entry point. */
export function registerRevisionParity(
  { name, open, dispose }: { name: string; open: () => ContentKernel; dispose?: () => void }, _optional = {},
): void {
  describe(`populated post revision parity [${name}]`, { concurrency: false }, () => {
    let kernel: ContentKernel | undefined;
    let fixture: RevisionFixture;
    before(async () => { kernel = open(); fixture = await fixtureOn({ kernel }); });
    after(async () => { try { await kernel?.close(); } finally { dispose?.(); } });
    beforeEach(async () => { await resetRevisions({ kernel: fixture.kernel }); });
    const current = () => fixture;
    registerSnapshotCase({ current });
    registerOrderingCase({ current });
    registerConstraintCases({ current });
    registerRollbackCases({ current });
    registerDeletionCase({ current });
    test("revision feed and latest-predecessor queries use the scoped sequence index on populated history", async t => {
      await assertRevisionPlans({ ...current(), diagnostic: message => t.diagnostic(message) });
    });
  });
}

function registerSnapshotCase({ current }: { current: Current }, _optional = {}): void {
  test("all four revision operations retain complete immutable Unicode snapshots, hashes and delegation", async () => {
    const { repo } = current();
    const first = revision({ seq: 1, op: "create" });
    const initial = structuredClone(first);
    const a = await repo.appendRevision(first);
    assert.equal(a.previousId, null);
    // Mutating the caller's object must not rewrite a persisted historical snapshot.
    first.stateJson.title = "mutated after append";
    first.stateJson.bodyJson = { type: "doc", content: [] };
    const update = revision({ seq: 2, op: "update", actorId: "agent-2", delegatedByWorkspaceId: "ws-delegator", delegatedById: "owner-2" });
    const b = await repo.appendRevision(update);
    const removed = revision({ seq: 3, op: "delete" });
    const c = await repo.appendRevision(removed);
    const restored = revision({ seq: 4, op: "restore", restoredFrom: a.id });
    const d = await repo.appendRevision(restored);
    assert.deepEqual([b.previousId, c.previousId, d.previousId], [a.id, b.id, c.id]);
    assert.equal(new Set([a.id, b.id, c.id, d.id]).size, 4);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-a", postId: "post-a" }), [
      expectedRevision({ input: initial, id: a.id }), expectedRevision({ input: update, id: b.id }),
      expectedRevision({ input: removed, id: c.id }), expectedRevision({ input: restored, id: d.id }),
    ]);
  });
}

function registerOrderingCase({ current }: { current: Current }, _optional = {}): void {
  test("feed order and predecessor follow numeric sequence within one workspace and post, independent of insertion and time", async () => {
    const { repo } = current();
    const foreign = revision({ workspaceId: "ws-b", seq: 90 });
    const sibling = revision({ postId: "post-b", seq: 99 });
    const otherWorkspace = await repo.appendRevision(foreign);
    const otherPost = await repo.appendRevision(sibling);
    const inputs = [revision({ seq: 10 }), revision({ seq: 2 }), revision({ seq: 7 })];
    const a = await repo.appendRevision(inputs[0]!);
    const b = await repo.appendRevision(inputs[1]!);
    const c = await repo.appendRevision(inputs[2]!);
    assert.deepEqual([a.previousId, b.previousId, c.previousId], [null, a.id, a.id]);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-a", postId: "post-a" }), [
      expectedRevision({ input: inputs[1]!, id: b.id }), expectedRevision({ input: inputs[2]!, id: c.id }),
      expectedRevision({ input: inputs[0]!, id: a.id }),
    ]);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-b", postId: "post-a" }),
      [expectedRevision({ input: foreign, id: otherWorkspace.id })]);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-a", postId: "post-b" }),
      [expectedRevision({ input: sibling, id: otherPost.id })]);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-missing", postId: "post-a" }), []);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-a", postId: "missing" }), []);
  });
}

function registerConstraintCases({ current }: { current: Current }, _optional = {}): void {
  test("detached revisions and repeated sequences retain distinct ids under the shipped non-unique stream index", async () => {
    const { repo, kernel } = current();
    const input = revision({ seq: 7 });
    const a = await repo.appendRevision(input);
    const b = await repo.appendRevision(input);
    assert.equal(a.previousId, null);
    assert.equal(b.previousId, a.id);
    assert.notEqual(a.id, b.id);
    assert.equal(await repo.findById({ workspaceId: "ws-a", id: "post-a" }), null);
    // The existing schema has neither a parent FK nor a unique stream/seq constraint. A merge
    // must explicitly review changes to either; this test does not prescribe future constraints.
    const rows = await repo.listRevisions({ workspaceId: "ws-a", postId: "post-a" });
    assert.deepEqual(rows.sort((x, y) => x.id.localeCompare(y.id)), [
      expectedRevision({ input, id: a.id }), expectedRevision({ input, id: b.id }),
    ].sort((x, y) => x.id.localeCompare(y.id)));
    assert.deepEqual(await kernel.query(sql`SELECT id FROM posts WHERE id = 'post-a'`), []);
    await repo.hardDelete({ workspaceId: "ws-a", id: "post-a" });
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-a", postId: "post-a" }), [],
      "explicit purge must also erase history whose parent is already absent");
  });
}

function registerRollbackCases({ current }: { current: Current }, _optional = {}): void {
  test("a real revision primary-key refusal rolls back earlier post and ledger writes before a successful retry", async () => {
    const fixture = current();
    const { repo, kernel } = fixture;
    const seeded = await populateStreams(fixture);
    const before = await snapshot({ kernel });
    const next = revision({ seq: 2 });
    let reachedDuplicate = false;
    await assert.rejects(repo.transaction({ fn: async () => {
      await repo.save(next.stateJson);
      await repo.appendRevision(next);
      reachedDuplicate = true;
      await kernel.execute(sql`INSERT INTO post_revisions SELECT * FROM post_revisions WHERE id = ${seeded.target.id}`);
    } }), /unique|duplicate|constraint/i);
    assert.equal(reachedDuplicate, true, "the engine must refuse the duplicate after both earlier writes");
    assert.deepEqual(await snapshot({ kernel }), before);
    const result = await repo.transaction({ fn: async () => {
      await repo.save(next.stateJson);
      return repo.appendRevision(next);
    } });
    assert.equal(result.previousId, seeded.target.id);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-a", postId: "post-a" }), [
      expectedRevision({ input: revision({}), id: seeded.target.id }), expectedRevision({ input: next, id: result.id }),
    ]);
    assert.equal((await repo.findById({ workspaceId: "ws-a", id: "post-a" }))?.version, 2);
  });
  registerNestedRollbackCase({ current });
}

function registerNestedRollbackCase({ current }: { current: Current }, _optional = {}): void {
  test("nested caller transactions restore populated posts and every revision stream when the outer caller fails", async () => {
    const fixture = current();
    const { repo, kernel } = fixture;
    await populateStreams(fixture);
    const before = await snapshot({ kernel });
    const refusal = new Error("post revision parity: outer caller refused the staged update");
    await assert.rejects(repo.transaction({ fn: async () => {
      await repo.save(revision({ seq: 2 }).stateJson);
      await repo.transaction({ fn: async () => {
        await repo.appendRevision(revision({ seq: 2 }));
        await repo.appendRevision(revision({ workspaceId: "ws-b", seq: 2 }));
      } });
      throw refusal;
    } }), error => error === refusal);
    assert.deepEqual(await snapshot({ kernel }), before);
  });
}

function registerDeletionCase({ current }: { current: Current }, _optional = {}): void {
  test("hard delete explicitly erases only its scoped history and keeps sibling and foreign workspace revisions", async () => {
    const fixture = current();
    const { repo, kernel } = fixture;
    const seeded = await populateStreams(fixture);
    const before = await snapshot({ kernel });
    await repo.hardDelete({ workspaceId: "ws-missing", id: "post-a" });
    await repo.hardDelete({ workspaceId: "ws-a", id: "missing" });
    assert.deepEqual(await snapshot({ kernel }), before);
    await repo.hardDelete({ workspaceId: "ws-a", id: "post-a" });
    assert.equal(await repo.findById({ workspaceId: "ws-a", id: "post-a" }), null);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-a", postId: "post-a" }), []);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-b", postId: "post-a" }),
      [expectedRevision({ input: revision({ workspaceId: "ws-b" }), id: seeded.foreign.id })]);
    assert.deepEqual(await repo.listRevisions({ workspaceId: "ws-a", postId: "post-b" }),
      [expectedRevision({ input: revision({ postId: "post-b" }), id: seeded.sibling.id })]);
    assert.deepEqual(await kernel.query(sql`SELECT post_id FROM post_search_document ORDER BY post_id`), [{ post_id: "post-b" }]);
    const after = await snapshot({ kernel });
    assert.deepEqual(after, {
      posts: before.posts.filter(row => row.id !== "post-a"),
      revisions: before.revisions.filter(row => row.workspace_id !== "ws-a" || row.post_id !== "post-a"),
      projection: before.projection.filter(row => row.post_id !== "post-a"),
    });
    await repo.hardDelete({ workspaceId: "ws-a", id: "post-a" });
    assert.deepEqual(await snapshot({ kernel }), after, "repeated purge leaves remaining streams unchanged");
  });
}
