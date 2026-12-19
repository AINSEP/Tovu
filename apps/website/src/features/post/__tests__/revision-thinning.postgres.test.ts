import { deferred } from "../../../contracts/core/deferred.js";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "kysely";
import { createCleanupPreviewStore } from "@jini-ai/platform/retention";

import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";
import { freshPostgresContentDatabase } from "#src/platform/db/__tests__/postgres-database";
import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import { schemaErasedKernel, type ContentKernel } from "#src/platform/db/content-kernel";
import type { PostRecord, PostRevisionInput } from "@jini-ai/cms/posts/post";
import { postRepoFor } from "../repo.js";
import { postRevisionLockKey } from "@jini-ai/core/contracts/site/post-revision-lock";
import { bindRevisionThinning } from "@jini-ai/cms/posts/sql/revision-thinning";
import { postRevisionRefProbes } from "@jini-ai/cms/posts/sql/revision-refs";
import { SqliteChangeSetRepo } from "#src/platform/db/sqlite/change-set-repo.sqlite";

/**
 * @file Revision thinning on a REAL Postgres server with two independent connections: an apply
 * waits on the post's revision fence while another connection's restore append is open, then sees
 * that append's `restored_from` and keeps its target. Without the fence, under READ COMMITTED the
 * apply reads the uncommitted append as absent and deletes the very row it restores from. Like
 * `repo.postgres.test.ts`, it fails (never skips) when the local server is down.
 */

const DATABASE = "tovu_post_revision_thinning_pg_fixture";
const WS = "ws-thin-pg";
const SCOPE = { workspaceId: WS, postId: "p1", kind: "post" } as const;

let first: ContentKernel;
let second: ContentKernel;
let observer: ContentKernel;

before(async () => {
  const url = freshPostgresContentDatabase(DATABASE);
  first = openPostgresKernel<ContentDatabase>({ connectionString: url });
  second = openPostgresKernel<ContentDatabase>({ connectionString: url });
  observer = openPostgresKernel<ContentDatabase>({ connectionString: url });
});

after(async () => {
  await first?.close();
  await second?.close();
  await observer?.close();
});

function revision(seq: number, restoredFrom?: string, ws = WS): PostRevisionInput {
  const recordedAt = `2026-0${seq}-01T00:00:00.000Z`;
  const state: PostRecord = {
    id: "p1", workspaceId: ws, title: `v${seq}`, slug: "p1", bodyJson: { type: "doc", content: [] }, bodyFormat: "doc",
    bodyHtml: null, status: "draft", kind: "post", updatedAt: recordedAt, version: seq,
  };
  return { postId: "p1", workspaceId: ws, seq, op: restoredFrom ? "restore" : "update", stateJson: state, actorId: "a", recordedAt, restoredFrom };
}

test("two connections: thinning apply waits for an open restore append and keeps its target", async () => {
  const repoA = postRepoFor({ kernel: first, mediaAccessEvidence: createMediaAccessEvidence() }, {});
  const ids: string[] = [];
  for (let seq = 1; seq <= 4; seq++) ids.push((await repoA.appendRevision(revision(seq))).id);
  const never = async () => false;
  const binding = bindRevisionThinning({
    kernel: schemaErasedKernel({ store: second }), postRevisionLockKey, publishedRefs: never, restoreRefs: never, undoRefs: never, clock: () => Date.parse("2026-11-25T00:00:00.000Z"),
    previewStore: createCleanupPreviewStore({ randomToken: () => "pg-token", mono: () => 0 }), authorize: async () => {},
  }, {});
  const preview = await binding.preview({ principal: "owner", scope: SCOPE, before: "2026-11-01" }, {});

  let holding!: () => void, release!: () => void;
  const held = new Promise<void>((resolve) => { holding = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const writer = first.transaction(async () => {
    await first.lockKey(postRevisionLockKey(SCOPE, {}));
    holding();
    await gate;
    await repoA.appendRevision(revision(5, ids[1]));
  });
  await held;
  let settled = false;
  const applying = binding.apply({ principal: "owner", scope: SCOPE, previewToken: preview.previewToken, confirm: true }, {}).finally(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 200));
  // Released in `finally` so a failed wait assertion ends the open transaction instead of hanging.
  try { assert.equal(settled, false, "apply waits on the fence while the append is open"); } finally { release(); }
  await writer;
  const result = await applying;
  assert.deepEqual(result.deleted, [ids[0]]);
  assert.deepEqual(result.kept, [{ id: ids[1], reason: "isRestoredFrom" }]);
  assert.deepEqual((await repoA.listRevisions({ workspaceId: WS, postId: "p1" })).map((row) => row.id).slice(0, 3), ids.slice(1));
});

test("undo reference written during apply keeps its target", async () => {
  const ws = "ws-thin-pg-undo";
  const scope = { workspaceId: ws, postId: "p1", kind: "post" } as const;
  const repoA = postRepoFor({ kernel: first, mediaAccessEvidence: createMediaAccessEvidence() }, {});
  const ids: string[] = [];
  for (let seq = 1; seq <= 4; seq++) ids.push((await repoA.appendRevision(revision(seq, undefined, ws))).id);
  const never = async () => false;
  const binding = bindRevisionThinning({
    kernel: schemaErasedKernel({ store: second }), postRevisionLockKey, publishedRefs: never, restoreRefs: never, undoRefs: postRevisionRefProbes({ kernel: schemaErasedKernel({ store: second }) }, {}).undoRefs,
    clock: () => Date.parse("2026-11-25T00:00:00.000Z"),
    previewStore: createCleanupPreviewStore({ randomToken: () => "pg-undo-token", mono: () => 0 }), authorize: async () => {},
  }, {});
  const preview = await binding.preview({ principal: "owner", scope, before: "2026-11-01" }, {});

  // The change-set insert joins this open transaction; its fence is held until the commit.
  const changeSets = new SqliteChangeSetRepo({ store: first });
  const { promise: held, resolve: holding } = deferred<number>();
  const { promise: gate, resolve: release } = deferred<void>();
  const writer = first.transaction(async () => {
    const [{ pid }] = await first.query(sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`);
    await changeSets.insert({
      record: { id: "cs-undo", workspaceId: ws, actorId: "a", actor: { id: "a", kind: "user" }, status: "applied", summary: "edit", createdAt: "2026-05-01T00:00:00.000Z" },
      items: [{ id: "csi-undo", changeSetId: "cs-undo", entityType: "post", entityId: "p1", operation: "update", position: 0, beforeRevisionId: ids[1] }],
    });
    holding(pid);
    await gate;
  });
  const timer = new AbortController();
  const deadline = delay(5_000, undefined, { signal: timer.signal })
    .then(() => { throw new Error("Postgres did not report thinning blocked by the undo writer before the deadline"); });
  let applying: ReturnType<typeof binding.apply> | undefined;
  try {
    const writerPid = await Promise.race([held, deadline, writer.then(() => { throw new Error("undo writer completed before releasing the fence"); })]);
    const { promise: readerReady, resolve: identifyReader } = deferred<number>();
    applying = second.transaction(async () => {
      const [{ pid }] = await second.query(sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`);
      identifyReader(pid);
      return binding.apply({ principal: "owner", scope, previewToken: preview.previewToken, confirm: true }, {});
    });
    const finished = applying.then(() => { throw new Error("thinning completed before Postgres showed it waiting on the undo writer"); });
    const readerPid = await Promise.race([readerReady, deadline, finished]);
    const blocking = sql<{ blocked: boolean }>`SELECT ${writerPid} = ANY(pg_blocking_pids(${readerPid})) AS blocked`;
    while (!(await Promise.race([observer.query(blocking), deadline, finished]))[0].blocked) await delay(10);
  } finally {
    release();
    timer.abort();
    await Promise.allSettled([deadline, writer, applying]);
  }
  await writer;
  const result = await applying;
  assert.deepEqual(result.deleted, [ids[0]]);
  assert.deepEqual(result.kept, [{ id: ids[1], reason: "isUndoReferenced" }]);
  assert.deepEqual((await repoA.listRevisions({ workspaceId: ws, postId: "p1" })).map((row) => row.id).sort(), ids.slice(1).sort());
});
