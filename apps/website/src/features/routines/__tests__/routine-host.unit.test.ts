import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { migrateJiniRoutines } from "@jini-ai/daemon/routines/sqlite";
import { runMigrations } from "@jini-ai/db/migrate";
import { openNativeSqlite, type NativeSqliteDatabase } from "#src/platform/db/kernel/drivers/sqlite";
import { drainRoutineHost, openRoutineSidecar } from "../routine-host.js";

/**
 * @file `routine-host`: the routine sidecar opens on its own tuned connection and is migrated before
 * the store sees it; an open failure degrades to `error` availability instead of taking the site
 * down; the drain fences timers, interrupts only this boot's runs, then releases the lease.
 */

const quiet = () => {};

function tempSite(t: { after: (fn: () => void) => void }): string {
  const root = mkdtempSync(path.join(tmpdir(), "routine-host-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("sidecar opens ops/routines.db with WAL, busy timeout and foreign keys, migrated, on its own connection", async (t) => {
  const root = tempSite(t);
  const contentDbPath = path.join(root, "data.nosync", "content.db");
  let handle: NativeSqliteDatabase | undefined;
  const opened = await openRoutineSidecar({ contentDbPath, openSqlite: (file) => (handle = openNativeSqlite(file)), runMigrations, migrate: migrateJiniRoutines as never,
    scope: "ws-1", holderId: "boot-1", now: () => 1_000, newId: () => "r-1" });
  assert.ok(opened.ok);
  assert.ok(handle);
  t.after(() => opened.close());
  assert.equal(handle.pragma("journal_mode", { simple: true }), "wal");
  assert.equal(handle.pragma("busy_timeout", { simple: true }), 5000);
  assert.equal(handle.pragma("foreign_keys", { simple: true }), 1);
  assert.equal(handle.name, path.join(root, "data.nosync", "ops", "routines.db"));
  const routine = await opened.store.create({ name: "Daily", prompt: "p", schedule: { kind: "hourly", minute: 5 }, target: { mode: "create_each_run" } }, { creatorId: "owner-1" });
  assert.equal((await opened.store.get({ id: routine.id }))?.creatorId, "owner-1", "the store reads back its own write");
  assert.equal(existsSync(path.join(root, "data.nosync", "content.db")), false, "never opens the content database");
});

test("migration runs before the borrowed handle reaches the store", async () => {
  const order: string[] = [];
  const handle = { pragma: (text: string) => { order.push(`pragma:${text}`); }, close: () => { order.push("close"); } };
  const opened = await openRoutineSidecar({ contentDbPath: "/s/content.db", openSqlite: () => handle as never, runMigrations: (() => {}) as never,
    migrate: (async ({ runMigrations: runner }: { runMigrations: unknown }) => { assert.equal(typeof runner, "function"); order.push("migrate"); }) as never,
    scope: "ws-1", holderId: "boot-1", now: () => 1, newId: () => "x" },
  { mkdir: () => {}, kernelOf: () => ({}) as never, createStore: (({ db }: { db: unknown }) => { assert.equal(db, handle); order.push("store"); return { store: {}, persistence: {} }; }) as never });
  assert.equal(opened.ok, true);
  assert.deepEqual(order, ["pragma:journal_mode = WAL", "pragma:busy_timeout = 5000", "pragma:foreign_keys = ON", "migrate", "store"]);
});

test("an open or migration failure returns error availability, closes the handle, and does not throw", async () => {
  const logs: unknown[] = [];
  const failedOpen = await openRoutineSidecar({ contentDbPath: "/s/content.db", openSqlite: () => { throw new Error("SQLITE_CANTOPEN"); },
    runMigrations: (() => {}) as never, migrate: (async () => {}) as never, scope: "ws", holderId: "h", now: () => 1, newId: () => "x" },
  { mkdir: () => {}, log: (entry) => { logs.push(entry); } });
  assert.equal(failedOpen.ok, false);
  let closed = 0;
  const failedMigrate = await openRoutineSidecar({ contentDbPath: "/s/content.db", openSqlite: () => ({ pragma: () => {}, close: () => { closed += 1; } }) as never,
    runMigrations: (() => {}) as never, migrate: (async () => { throw new Error("history mismatch"); }) as never, scope: "ws", holderId: "h", now: () => 1, newId: () => "x" },
  { mkdir: () => {}, kernelOf: () => ({}) as never, log: (entry) => { logs.push(entry); } });
  assert.equal(failedMigrate.ok, false);
  assert.equal(closed, 1);
  assert.equal(logs.length, 2);
});

function closeHarness(options: { drain?: () => Promise<{ drained: boolean; pendingRunIds: string[] }> } = {}) {
  const order: string[] = [];
  const service = {
    quiesce: () => { order.push("quiesce"); },
    drainActive: (_r: unknown, { timeoutMs }: { timeoutMs: number }) => { order.push(`drain:${timeoutMs}`); return options.drain?.() ?? Promise.resolve({ drained: false, pendingRunIds: ["mine-1"] }); },
    stop: (_r: unknown, { releaseLease }: { releaseLease: boolean }) => { order.push(`stop:release=${releaseLease}`); },
  };
  const persistence = {
    listInFlight: () => [{ id: "mine-1", holderId: "boot-1" }, { id: "theirs-1", holderId: "boot-other" }],
    markInterrupted: ({ runIds, holderId, now }: { runIds: string[]; holderId: string; now: number }) => { order.push(`interrupt:${runIds.join(",")}:${holderId}:${now}`); },
  };
  return { order, service, persistence };
}

test("shutdown quiesces, drains, interrupts only this boot's runs, and releases the lease", async () => {
  const h = closeHarness();
  await drainRoutineHost({ service: h.service as never, persistence: h.persistence as never, holderId: "boot-1", now: () => 77 }, { log: quiet });
  assert.deepEqual(h.order, ["quiesce", "drain:2000", "interrupt:mine-1:boot-1:77", "stop:release=true"]);
});

test("a drain that never settles is cut off by the injected timer at two seconds", async () => {
  const h = closeHarness({ drain: () => new Promise(() => {}) });
  let fire: (() => void) | undefined;
  let delay = 0;
  let cancelled = false;
  const timers = { schedule: ({ callback, delayMs }: { callback: () => void; delayMs: number }) => {
    fire = callback; delay = delayMs;
    return () => { cancelled = true; };
  } };
  const closing = drainRoutineHost({ service: h.service as never, persistence: h.persistence as never, holderId: "boot-1", now: () => 1 }, { timers, log: quiet });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(delay, 2000, "the drain is capped at two seconds");
  assert.deepEqual(h.order, ["quiesce", "drain:2000"]);
  fire?.();
  await closing;
  assert.equal(cancelled, true);
  assert.deepEqual(h.order.slice(2), ["interrupt:mine-1:boot-1:1", "stop:release=true"]);
});

test("a failing shutdown step is logged and the lease is still released", async () => {
  const h = closeHarness();
  const logs: unknown[] = [];
  const persistence = { ...h.persistence, markInterrupted: () => { throw new Error("SQLITE_BUSY"); } };
  await drainRoutineHost({ service: h.service as never, persistence: persistence as never, holderId: "boot-1", now: () => 1 }, { log: (entry) => { logs.push(entry); } });
  assert.equal(h.order.at(-1), "stop:release=true");
  assert.equal(logs.length, 1);
});

test("a sidecar close failure after failed migration preserves degraded availability and diagnoses both failures", async () => {
  const migrationError = new Error("schema history mismatch");
  const closeError = new Error("connection could not close");
  const events: unknown[] = [];
  const opened = await openRoutineSidecar({
    contentDbPath: "/site/content.db",
    openSqlite: () => ({ pragma: () => {}, close: () => { throw closeError; } }) as never,
    runMigrations: {},
    migrate: async () => { throw migrationError; },
    scope: "ws-1", holderId: "boot-1", now: () => 1000, newId: () => "r1",
  }, {
    mkdir: () => {},
    kernelOf: () => ({}),
    createStore: () => assert.fail("an unmigrated sidecar must not leave a usable store"),
    log: entry => { events.push(entry); },
  });

  assert.equal(opened.ok, false);
  assert.deepEqual(events, [
    { event: "routine-sidecar-open-failed", error: migrationError },
    { event: "routine-sidecar-close-failed", error: closeError },
  ]);
});
