import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { migrateJiniRoutines } from "@jini-ai/daemon/routines/sqlite";
import { runMigrations } from "@jini-ai/db/migrate";
import { openNativeSqlite } from "#src/platform/db/kernel/drivers/sqlite";
import { closeRoutineHost, openRoutineSidecar } from "../routine-host.js";

/**
 * @file `routine-host`: the routine sidecar opens on its own tuned connection and is migrated before
 * the store sees it; an open failure degrades to `error` availability instead of taking the site
 * down; shutdown fences timers, drains, interrupts only this boot's runs, releases, and closes LAST.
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
  const opened = await openRoutineSidecar({ contentDbPath, openSqlite: openNativeSqlite, runMigrations, migrate: migrateJiniRoutines as never,
    scope: "ws-1", holderId: "boot-1", now: () => 1_000, newId: () => "r-1" });
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  t.after(() => opened.close());
  assert.equal(opened.handle.pragma("journal_mode", { simple: true }), "wal");
  assert.equal(opened.handle.pragma("busy_timeout", { simple: true }), 5000);
  assert.equal(opened.handle.pragma("foreign_keys", { simple: true }), 1);
  assert.equal(opened.handle.name, path.join(root, "data.nosync", "ops", "routines.db"));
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
  assert.deepEqual({ ok: failedOpen.ok, availability: !failedOpen.ok && failedOpen.availability }, { ok: false, availability: "error" });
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

test("close quiesces, drains, interrupts only this boot's runs, releases the lease, and closes the DB last", async () => {
  const h = closeHarness();
  await closeRoutineHost({ service: h.service as never, persistence: h.persistence as never, holderId: "boot-1", now: () => 77,
    close: () => { h.order.push("close"); } }, { log: quiet });
  assert.deepEqual(h.order, ["quiesce", "drain:2000", "interrupt:mine-1:boot-1:77", "stop:release=true", "close"]);
});

test("a drain that never settles is cut off by the injected timer at two seconds and the DB still closes", async () => {
  const h = closeHarness({ drain: () => new Promise(() => {}) });
  let fire: (() => void) | undefined;
  let delay = 0;
  const timers = { setTimeout: (cb: () => void, ms: number) => { fire = cb; delay = ms; return 1; }, clearTimeout: () => {} };
  const closing = closeRoutineHost({ service: h.service as never, persistence: h.persistence as never, holderId: "boot-1", now: () => 1,
    drainTimeoutMs: 60_000, close: () => { h.order.push("close"); } }, { timers, log: quiet });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(delay, 2000, "the drain is capped at two seconds");
  assert.deepEqual(h.order, ["quiesce", "drain:2000"]);
  fire?.();
  await closing;
  assert.deepEqual(h.order.slice(2), ["interrupt:mine-1:boot-1:1", "stop:release=true", "close"]);
});

test("a failing shutdown step is logged and the DB still closes", async () => {
  const h = closeHarness();
  const logs: unknown[] = [];
  const persistence = { ...h.persistence, markInterrupted: () => { throw new Error("SQLITE_BUSY"); } };
  await closeRoutineHost({ service: h.service as never, persistence: persistence as never, holderId: "boot-1", now: () => 1,
    close: () => { h.order.push("close"); } }, { log: (entry) => { logs.push(entry); } });
  assert.deepEqual(h.order.slice(-2), ["stop:release=true", "close"]);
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
  if (opened.ok) assert.fail("the sidecar should be unavailable");
  assert.equal(opened.availability, "error");
  assert.deepEqual(events, [
    { event: "routine-sidecar-open-failed", error: migrationError },
    { event: "routine-sidecar-close-failed", error: closeError },
  ]);
});
