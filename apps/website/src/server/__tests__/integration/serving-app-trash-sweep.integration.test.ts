import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { createRouteDeps } from "../../runtime/composition/app.js";
import { createSiteRouteDeps } from "../../runtime/composition/deps.js";
import { createServingApp } from "../../runtime/composition/serving-app.js";
import type { SiteStore } from "../../runtime/composition/open-site-store.js";
import { seededPosts, seededWorkspace } from "../../runtime/configuration/seed.js";
import { drainBootReadiness } from "../helpers/unrun-site-boot.js";
import type { TrashSweepReport } from "#src/features/trash/index";

/**
 * @file Wiring proof that the Trash auto-purge backstop actually RUNS in a serving app
 * (2026-09-20), against the real composed deps rather than a hand-built sweep.
 *
 * The defect class this exists for is the dominant one in this codebase: a correct primitive with
 * an unwired call site. Jini's `cms/src/trash/__tests__/sweeper.decision.test.ts` proves what a sweep decides;
 * nothing there would notice if `createServingApp` never started one, or started one over a
 * `sweepTrash` that some other composition root had left as a no-op. So this boots the app the two
 * site-serving paths boot, trashes a real post at a date long past its retention window, and waits
 * for the loop to claim it — through `routeDeps.sweepTrash`, the repo it was pre-bound to, and no
 * test double in between.
 *
 * The question here is only whether anything is sweeping at all, and a claim answers it. This file
 * first asserted a `version-changed` stand-down because `InMemoryPostRepo` had no row removal; since
 * 6ad41e743 (2026-09-20) `app.ts`'s post adapter passes `PostRepoPort.hardDelete`, so the claimed
 * row is purged for real and the outcome is `purged`.
 */

/** Trashed far enough in the past that `purge_after` (trash time + 60 days) is long expired. */
const LONG_EXPIRED = "2020-01-01T00:00:00.000Z";

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return predicate();
}

test("a post trashed past its retention window is claimed by the serving app's background sweeper", async (t) => {
  const deps = createRouteDeps();
  const post = seededPosts[0];
  assert.ok(post, "fixture: the hermetic root must seed at least one post to trash");

  const trashed = await deps.removePost({
    workspaceId: seededWorkspace.id,
    id: post.id,
    display: { title: post.title },
    at: LONG_EXPIRED,
    expectedVersion: null,
    actor: { principalId: "principal-1" },
  });
  assert.equal(trashed.ok, true, "fixture: the post must actually reach the Trash index");

  // Observe the REAL sweep rather than replace it: the spy delegates, so what is asserted below is
  // the outcome of the composed `sweepTrash`, not of the spy.
  const realSweep = deps.sweepTrash;
  const passes: TrashSweepReport[] = [];
  deps.sweepTrash = async (required) => {
    const report = await realSweep(required);
    passes.push(report);
    return report;
  };

  const { trashSweeper } = createServingApp(deps, { trashSweepIntervalMs: 20 });
  t.after(() => trashSweeper.stop({}));

  await waitFor(() => passes.some((pass) => pass.claimed > 0), 2_000);
  const claimedPass = passes.find((pass) => pass.claimed > 0);
  assert.ok(
    claimedPass,
    "an expired trashed_items row was never claimed: createServingApp is not starting the sweeper, or it is running over a sweepTrash bound to nothing"
  );
  assert.deepEqual(
    claimedPass.results.map((result) => result.outcome),
    ["purged"],
    // Since 6ad41e743 (2026-09-20) the hermetic post adapter passes `PostRepoPort.hardDelete`, so an
    // expired post is purged for real instead of standing down and being re-claimed on every pass.
    "the hermetic post adapter has hardDelete, so the sweep must purge the expired post"
  );
});

type ServingApp = ReturnType<typeof createServingApp>;

async function stopRetentionServing({ serving }: { serving: ServingApp }, _optional = {}) {
  const handles = [serving.outboxDrainer, { stop: () => serving.trashSweeper.stop({}) },
    serving.themeWatcher, serving.formPullTrigger, serving.postGoLiveSweep, serving.webhookDeliveryWorker,
    serving.domainBindingSweeper, serving.siteSearchMaintenance, serving.routines];
  const stopped = await Promise.allSettled(handles.map(handle => handle.stop()));
  const booted = await Promise.allSettled(serving.bootWork);
  serving.releaseOnShutdown();
  for (const result of [...stopped, ...booted]) {
    if (result.status === "rejected") throw result.reason;
  }
}

async function bootRetentionSite({ t }: { t: TestContext }, _optional = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "serving-trash-retention-"));
  let store: SiteStore | undefined;
  let serving: ServingApp | undefined;
  t.after(async () => {
    try { if (serving) await stopRetentionServing({ serving }); }
    finally {
      try { await store?.close(); }
      finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  });
  const deps = await createSiteRouteDeps({}, { dbPath: path.join(dir, "content.db"), overrides: {
    siteBinding: { dir, name: path.basename(dir), dirOverridden: true, switcherCompatible: false },
    onStoreOpened: ({ store: opened }, _optional = {}) => { store = opened; },
  } });
  await drainBootReadiness(deps);
  const kernel = deps.contentKernel;
  assert.ok(kernel, "the real site composition exposes its content kernel");
  const start = (_required: Record<string, never>, _optional = {}) => {
    serving = createServingApp(deps, { trashSweepIntervalMs: 20 });
  };
  return { deps, kernel, start };
}

type RetentionSite = Awaited<ReturnType<typeof bootRetentionSite>>;
const RETENTION_AT = "2030-01-01T00:00:00.000Z";
const RETENTION_DAY_MS = 24 * 60 * 60 * 1000;
const CURRENT_DEADLINE_MS = Date.parse(RETENTION_AT) + 30 * RETENTION_DAY_MS;
const LEGACY_DEADLINE_MS = Date.parse(RETENTION_AT) + 60 * RETENTION_DAY_MS;

async function retentionRows({ deps, kernel }: Pick<RetentionSite, "deps" | "kernel">, _optional = {}) {
  return kernel.run(db => db.selectFrom("trashed_items")
    .select(["id", "entity_id", "trashed_at", "purge_after"])
    .where("workspace_id", "=", deps.workspaceId).orderBy("entity_id").execute());
}

async function seedMixedDeadlines({ deps, kernel }: Pick<RetentionSite, "deps" | "kernel">, _optional = {}) {
  const [legacy, current] = seededPosts;
  assert.ok(legacy && current, "fixture: the site must seed two posts");
  for (const post of [legacy, current]) {
    const removed = await deps.removePost({ workspaceId: deps.workspaceId, id: post.id,
      display: { title: post.title }, at: RETENTION_AT, expectedVersion: null,
      actor: { principalId: "principal-1" } });
    assert.equal(removed.ok, true, "fixture: both posts must reach the real Trash index");
  }
  // Only this fixture write simulates a row persisted under the former policy. The serving
  // app below uses its own composed sweep and real repositories throughout.
  await kernel.run(db => db.updateTable("trashed_items")
    .set({ purge_after: new Date(LEGACY_DEADLINE_MS).toISOString() })
    .where("workspace_id", "=", deps.workspaceId).where("entity_id", "=", legacy.id).execute());
  const rows = await retentionRows({ deps, kernel });
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.trashed_at === RETENTION_AT));
  assert.equal(rows.find(row => row.entity_id === legacy.id)?.purge_after, new Date(LEGACY_DEADLINE_MS).toISOString());
  assert.equal(rows.find(row => row.entity_id === current.id)?.purge_after, new Date(CURRENT_DEADLINE_MS).toISOString());
  return { rows, legacyId: legacy.id, currentId: current.id };
}

test("the serving-app sweep honors mixed 30-day and historical 60-day stamps at their exact UTC deadlines", { timeout: 60_000 }, async (t) => {
  const site = await bootRetentionSite({ t });
  const { rows, legacyId, currentId } = await seedMixedDeadlines(site);
  let nowMs = CURRENT_DEADLINE_MS - 1;
  // Keep scheduler time real; advance only the site's injected clock, which the serving
  // sweeper reads for each pass. This avoids timer and wall-clock boundary races.
  t.mock.method(site.deps.clock, "nowIso", () => new Date(nowMs).toISOString());
  t.mock.method(site.deps.clock, "nowMs", () => nowMs);
  const realSweep = site.deps.sweepTrash;
  const passes: Array<{ now: string; report: TrashSweepReport }> = [];
  site.deps.sweepTrash = async (required) => {
    const report = await realSweep(required);
    passes.push({ now: required.now, report });
    return report;
  };
  site.start({});

  const boundaries = [
    { at: CURRENT_DEADLINE_MS - 1, due: [], remaining: [legacyId, currentId] },
    { at: CURRENT_DEADLINE_MS, due: [currentId], remaining: [legacyId] },
    { at: LEGACY_DEADLINE_MS - 1, due: [], remaining: [legacyId] },
    { at: LEGACY_DEADLINE_MS, due: [legacyId], remaining: [] },
  ];
  for (const boundary of boundaries) {
    nowMs = boundary.at;
    const now = new Date(nowMs).toISOString();
    assert.equal(await waitFor(() => passes.some(pass => pass.now === now), 5_000), true, `no background sweep at ${now}`);
    const pass = passes.find(pass => pass.now === now)!.report;
    assert.equal(pass.claimed, boundary.due.length, `only stored deadlines due at ${now} may be claimed`);
    assert.equal(pass.purged, boundary.due.length);
    assert.deepEqual(pass.results, rows.filter(row => boundary.due.includes(row.entity_id))
      .map(row => ({ id: row.id, outcome: "purged" })));
    assert.deepEqual(await retentionRows(site), rows.filter(row => boundary.remaining.includes(row.entity_id)),
      `surviving rows must keep their original stamps at ${now}`);
  }
  const posts = await site.kernel.run(db => db.selectFrom("posts").select("id")
    .where("workspace_id", "=", site.deps.workspaceId).where("id", "in", [legacyId, currentId]).execute());
  assert.deepEqual(posts, [], "both posts are hard-deleted only after their respective stored deadlines");
});
