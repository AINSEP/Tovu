import assert from "node:assert/strict";
import test from "node:test";

import { buildMigrateForwardHooks } from "../../gated-hooks.js";
import type { MigrateForwardDbOpsPort } from "@jini-ai/db/recovery/migrate-forward-hooks";
import { InMemoryDbOpsAdapter, InMemoryRestorePointsRepo } from "@jini-ai/db/site/repo.memory";

/**
 * @file fix-plan-web-high-2026-09-24.md row 2: `buildMigrateForwardHooks`'s `executeMutation()`
 * captured a real restore point via `dbOps.captureRestorePoint()` but then persisted the row with a
 * hard-coded `costClass: "cheap"` / `kind: "file-snapshot"` and no `artifactRef` at all — so the
 * saved restore point could never be resolved back to the artifact it was actually captured to,
 * making the migrate-forward restore point unrestorable regardless of what `getCapabilities()`
 * actually reported. This suite is the RED/GREEN proof that `executeMutation()` reads
 * `getCapabilities()` fresh (not cached from `computePlan()`) and saves the real
 * `artifactRef`/`costClass`/`kind` it just captured.
 */

// The kernel Clock port (`nowMs`); gated-hooks formats it with nowIso().
const CLOCK = { nowMs: () => Date.parse("2026-09-24T00:00:00.000Z") };

function fakeIdGen(ids: string[]) {
  let i = 0;
  return { newId: () => ids[i++] ?? `id-${i}` };
}

function fakeDbOps(): MigrateForwardDbOpsPort {
  return {
    async getCapabilities() {
      return { restorePoint: { costClass: "expensive", kind: "provider-snapshot" } };
    },
    async captureRestorePoint() {
      return { artifactRef: "/snap/rp-1.db", watermarkAtCapture: 7 };
    },
  };
}

test("row 2: executeMutation() persists the restore point with the REAL artifactRef, costClass and kind it just captured", async () => {
  const saved: Array<Record<string, unknown>> = [];
  const ledgerRows: Array<Record<string, unknown>> = [];
  const hooks = buildMigrateForwardHooks({
    workspaceId: "ws-1",
    actor: { id: "actor-1", kind: "agent" },
    clock: CLOCK,
    idGen: fakeIdGen(["rp-1", "ledger-1"]),
    dbOps: fakeDbOps(),
    restorePointsRepo: {
      async save(row) {
        saved.push(row);
      },
    },
    databaseLedgerRepo: {
      async append(row) { ledgerRows.push(row); },
    },
  });

  assert.deepEqual(await hooks.executeMutation({ planHash: "hash-1", details: { costClass: "expensive", siteId: "ws-1" } }), { migrated: true });

  assert.equal(saved.length, 1, "exactly one restore point row must be saved");
  const row = saved[0]!;
  assert.equal(row.artifactRef, "/snap/rp-1.db", "the saved row must carry the REAL artifactRef captureRestorePoint returned, not omit it");
  assert.equal(row.costClass, "expensive", "costClass must come from getCapabilities(), not a hard-coded 'cheap'");
  assert.equal(row.kind, "provider-snapshot", "kind must come from getCapabilities()");
  assert.equal(row.watermarkAtCapture, 7);
  assert.deepEqual(row, {
    restorePointId: "rp-1", idempotencyKey: "rp-1", trigger: "migrate-forward",
    createdAt: "2026-09-24T00:00:00.000Z", createdBy: "actor-1",
    costClass: "expensive", kind: "provider-snapshot", watermarkAtCapture: 7, artifactRef: "/snap/rp-1.db",
  });
  assert.deepEqual(ledgerRows, [{
    id: "ledger-1", kind: "core.migration", restorePointId: "rp-1", outcome: "success",
    detailJson: JSON.stringify({ artifactRef: "/snap/rp-1.db", actor: { id: "actor-1", kind: "agent" } }), actorWorkspaceId: "ws-1",
    actorId: "actor-1", createdAt: "2026-09-24T00:00:00.000Z",
  }]);
});

test("row 2: getCapabilities() is read fresh inside executeMutation(), not reused from computePlan()", async () => {
  const capabilitiesCalls: string[] = [];
  let capabilityCallCount = 0;
  const saved: Array<Record<string, unknown>> = [];

  const dbOps: MigrateForwardDbOpsPort = {
    async getCapabilities() {
      capabilityCallCount += 1;
      capabilitiesCalls.push(`call-${capabilityCallCount}`);
      // Second call (inside executeMutation) reports a DIFFERENT costClass than the first (inside
      // computePlan) — CIC U-003: the plan/execute boundary must never cache this value.
      return { restorePoint: { costClass: capabilityCallCount === 1 ? "cheap" : "expensive", kind: "file-snapshot" } };
    },
    async captureRestorePoint() {
      return { artifactRef: "/snap/rp-2.db", watermarkAtCapture: 9 };
    },
  };

  const hooks = buildMigrateForwardHooks({
    workspaceId: "ws-1",
    actor: { id: "actor-1", kind: "agent" },
    clock: CLOCK,
    idGen: fakeIdGen(["rp-2", "ledger-2"]),
    dbOps,
    restorePointsRepo: {
      async save(row) {
        saved.push(row);
      },
    },
    databaseLedgerRepo: {
      async append() {},
    },
  });

  const initialPlan = await hooks.computePlan({});
  await hooks.executeMutation({ planHash: "hash-1", details: { costClass: "cheap", siteId: "ws-1" } });

  assert.equal(capabilityCallCount, 2, "computePlan() and executeMutation() must each call getCapabilities() fresh");
  assert.equal(saved[0]?.costClass, "expensive", "executeMutation() must save the value IT read, not the stale computePlan() value");
  const changedPlan = await hooks.computePlan({});
  assert.deepEqual(initialPlan.details, { costClass: "cheap", siteId: "ws-1" });
  assert.deepEqual(changedPlan.details, { costClass: "expensive", siteId: "ws-1" });
  assert.notEqual(initialPlan.planHash, changedPlan.planHash, "a changed cost class must invalidate the confirmed plan");
  assert.deepEqual(capabilitiesCalls, ["call-1", "call-2", "call-3"]);
});

test("successive migrations save distinct restore points and link each ledger row to its own capture", async () => {
  const restorePoints = new InMemoryRestorePointsRepo();
  const ledgerRows: Array<Record<string, unknown>> = [];
  const hooks = buildMigrateForwardHooks({
    workspaceId: "ws-repeat", actor: { id: "actor-repeat", kind: "agent" }, clock: CLOCK,
    idGen: fakeIdGen(["rp-first", "ledger-first"]), dbOps: new InMemoryDbOpsAdapter(),
    restorePointsRepo: restorePoints,
    databaseLedgerRepo: { append: async row => { ledgerRows.push(row); } },
  });
  const plan = await hooks.computePlan({});
  assert.deepEqual(await hooks.executeMutation(plan), { migrated: true });
  assert.deepEqual(await hooks.executeMutation(plan), { migrated: true });
  const byId = new Map((await restorePoints.list()).map(point => [point.id, point]));
  assert.equal(byId.size, 2);
  assert.deepEqual(byId.get("rp-first"), {
    id: "rp-first", trigger: "migrate-forward", costClass: "cheap", kind: "file-snapshot",
    watermarkAtCapture: 1, createdAt: "2026-09-24T00:00:00.000Z", artifactRef: "memory://restore-point/ws-repeat/1",
  });
  assert.deepEqual(byId.get("id-3"), {
    id: "id-3", trigger: "migrate-forward", costClass: "cheap", kind: "file-snapshot",
    watermarkAtCapture: 2, createdAt: "2026-09-24T00:00:00.000Z", artifactRef: "memory://restore-point/ws-repeat/2",
  });
  assert.deepEqual(await restorePoints.findByIdempotencyKey("id-3"), { restorePointId: "id-3", idempotencyKey: "id-3" });
  assert.deepEqual(ledgerRows.map(({ id, restorePointId, detailJson }) => ({ id, restorePointId, detailJson })), [
    { id: "ledger-first", restorePointId: "rp-first", detailJson: '{"artifactRef":"memory://restore-point/ws-repeat/1","actor":{"id":"actor-repeat","kind":"agent"}}' },
    { id: "id-4", restorePointId: "id-3", detailJson: '{"artifactRef":"memory://restore-point/ws-repeat/2","actor":{"id":"actor-repeat","kind":"agent"}}' },
  ]);
});
