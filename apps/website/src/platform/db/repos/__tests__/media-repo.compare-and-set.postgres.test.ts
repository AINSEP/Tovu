import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import type { MediaRecord } from "@jini-ai/cms/media";

import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";
import { freshPostgresContentDatabase } from "#src/platform/db/__tests__/postgres-database";
import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import type { ContentKernel } from "#src/platform/db/content-kernel";
import { SqlMediaRepo } from "../media-repo.js";

/**
 * @file Media's version check on a REAL Postgres server with two independent connections. Two people
 * (or a person and the assistant) can edit one asset from the same version; the second write must wait
 * for the first and then be refused, not overwrite it. One connection (PGlite) cannot show the wait.
 * Fails (never skips) when the local server is down.
 */

const DATABASE = "tovu_media_repo_pg_fixture";
const WS = "ws-pg";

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

function media(overrides: Partial<MediaRecord> = {}): MediaRecord {
  return {
    id: "m1", workspaceId: WS, kind: "media", originalFilename: null,
    title: "Interview", slug: "interview", alt: "An interview", caption: "Speaker", credit: "Reporter",
    source: { sha256: "a".repeat(64) }, status: "active",
    createdAt: "2026-09-28T00:00:00.000Z", updatedAt: "2026-09-28T00:00:00.000Z", version: 1,
    width: null, height: null, cssClass: null, htmlAttributes: null, captions: null,
    ...overrides,
  };
}

/** Resolves once some connection to this database is waiting on a lock. */
async function untilALockWaits(): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const [{ waiting }] = await observer.query(sql<{ waiting: boolean }>`SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock') AS waiting`);
    if (waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("no connection ever waited on a lock");
}

test("two connections: two edits from one version — B waits for A, then is refused and A's text stays", async () => {
  const repoA = new SqlMediaRepo(first);
  const repoB = new SqlMediaRepo(second);
  await repoA.save(media());

  let releaseA!: () => void;
  const aMayCommit = new Promise<void>((resolve) => (releaseA = resolve));
  let aUpdated!: () => void;
  const aHoldsLock = new Promise<void>((resolve) => (aUpdated = resolve));
  const writerA = first.transaction(async () => {
    const result = await repoA.saveIfVersion({ record: media({ title: "Writer A", version: 2 }), ifVersion: 1 });
    aUpdated();
    await aMayCommit;
    return result;
  });

  await aHoldsLock;
  const writerB = repoB.saveIfVersion({ record: media({ title: "Writer B", version: 2 }), ifVersion: 1 });
  writerB.catch(() => {});
  try {
    await untilALockWaits();
  } finally {
    releaseA(); // a failed wait must not leave A's transaction (and the pool) open forever
  }

  assert.deepEqual(await writerA, { applied: true });
  assert.deepEqual(await writerB, { applied: false });
  const stored = await repoB.findById({ workspaceId: WS, id: "m1" });
  assert.deepEqual([stored?.title, stored?.version], ["Writer A", 2]);
});
