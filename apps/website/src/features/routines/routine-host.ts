import { mkdirSync } from "node:fs";

import { createSqliteRoutineStore } from "@jini-ai/daemon/routines/sqlite";
import type { RoutineDurablePersistence, RoutineService, RoutineStore } from "@jini-ai/daemon";
import { closeSqliteConnection, sqliteKernel, type NativeSqliteDatabase } from "#src/platform/db/kernel/drivers/sqlite";
import { openRoutinesDb, type OpenRoutinesSqlite } from "#src/platform/db/sqlite/routines-db";
import { routinesPaths } from "./routines-paths.js";

/**
 * @file The routine host's lifecycle edges: open the sidecar and close it in the safe order.
 * Composition (`assistant-routines.ts`) wires these; nothing here reads env or
 * a singleton, so every boot shape can be tested with fakes.
 */

type Log = (entry: { event: string; error: unknown }) => void;
const defaultLog: Log = (entry) => console.warn("[routines]", entry.event, entry.error);

type SqliteKernelOf = (required: { source: NativeSqliteDatabase }) => unknown;
type CreateStore = (required: { db: NativeSqliteDatabase; scope: string }, optional: { now: () => number; newId: () => string; holderId: string })
  => { store: RoutineStore; persistence: RoutineDurablePersistence };

interface OpenRoutineSidecarRequired {
  contentDbPath: string;
  openSqlite: OpenRoutinesSqlite;
  /** `@jini-ai/db/migrate`'s runner, injected into Jini's `migrateJiniRoutines` (the `migrate` port). */
  runMigrations: unknown;
  migrate: (required: { kernel: unknown; runMigrations: unknown }, optional: Record<string, never>) => Promise<unknown>;
  /** The mounted workspace: one site's routines never see another's rows. */
  scope: string;
  /** Distinct per boot, so a second window's scheduler is a different lease holder. */
  holderId: string;
  now: () => number;
  newId: () => string;
}

type OpenRoutineSidecarResult =
  | { ok: true; store: RoutineStore; persistence: RoutineDurablePersistence; close: () => void }
  | { ok: false };

/**
 * Opens `<dirname(contentDbPath)>/ops/routines.db` on its own connection and migrates it BEFORE the
 * store sees the handle (the store refuses an unmigrated ledger). A failure degrades routines to
 * `error` availability and leaves the site up: routines are optional, the site is not.
 */
export async function openRoutineSidecar(
  required: OpenRoutineSidecarRequired,
  { log = defaultLog, mkdir = (dir: string) => { mkdirSync(dir, { recursive: true }); }, kernelOf = sqliteKernel as SqliteKernelOf,
    createStore = createSqliteRoutineStore as unknown as CreateStore }:
  { log?: Log; mkdir?: (dir: string) => void; kernelOf?: SqliteKernelOf; createStore?: CreateStore } = {},
): Promise<OpenRoutineSidecarResult> {
  const { contentDbPath, openSqlite, runMigrations, migrate, scope, holderId, now, newId } = required;
  const paths = routinesPaths({ contentDbPath });
  let handle: NativeSqliteDatabase | undefined;
  try {
    // better-sqlite3 does not create the parent folder; `ops/` may not exist on a fresh site.
    mkdir(paths.dir);
    handle = openRoutinesDb({ filePath: paths.db, openSqlite });
    await migrate({ kernel: kernelOf({ source: handle }), runMigrations }, {});
    const { store, persistence } = createStore({ db: handle, scope }, { now, newId, holderId });
    const owned = handle;
    return { ok: true, store, persistence, close: () => closeSqliteConnection({ source: owned }) };
  } catch (error) {
    log({ event: "routine-sidecar-open-failed", error });
    if (handle) {
      try { handle.close(); } catch (closeError) { log({ event: "routine-sidecar-close-failed", error: closeError }); }
    }
    return { ok: false };
  }
}

interface DrainRoutineHostRequired {
  service: Pick<RoutineService, "quiesce" | "drainActive" | "stop">;
  persistence: Pick<RoutineDurablePersistence, "listInFlight" | "markInterrupted">;
  holderId: string;
  now: () => number;
}

export interface RoutineTimers {
  schedule(required: { readonly delayMs: number; readonly callback: () => void }): () => void;
}
const nodeTimers: RoutineTimers = {
  schedule: ({ delayMs, callback }) => {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  },
};
const MAX_DRAIN_MS = 2_000;

/** Races the service's own drain against an injected timer so a stuck run can never hold shutdown open. */
async function boundedDrain({ service, timers }: { service: DrainRoutineHostRequired["service"]; timers: RoutineTimers }, _optional = {}): Promise<void> {
  let cancel: (() => void) | undefined;
  const timeout = new Promise<void>((resolve) => { cancel = timers.schedule({ delayMs: MAX_DRAIN_MS, callback: resolve }); });
  try {
    await Promise.race([service.drainActive({}, { timeoutMs: MAX_DRAIN_MS }), timeout]);
  } finally {
    cancel?.();
  }
}

/**
 * Shutdown order matters: quiesce first so no new slot is claimed, drain active runs for at most two
 * seconds, interrupt only THIS boot's leftovers (a passive window must never interrupt the owner's
 * live run; `markInterrupted` also expires their waiting approvals), stop and release the lease so a
 * peer can take over at once. The store's close phase owns closing the connection.
 */
export async function drainRoutineHost(
  { service, persistence, holderId, now }: DrainRoutineHostRequired,
  { timers = nodeTimers, log = defaultLog }: { timers?: RoutineTimers; log?: Log } = {},
): Promise<void> {
  const step = async (event: string, run: () => unknown) => {
    try { await run(); } catch (error) { log({ event, error }); }
  };
  await step("routine-quiesce-failed", () => service.quiesce({}, {}));
  await step("routine-drain-failed", () => boundedDrain({ service, timers }));
  await step("routine-interrupt-failed", () => {
    const runIds = persistence.listInFlight({}, {}).filter((run) => run.holderId === holderId).map((run) => run.id);
    if (runIds.length > 0) persistence.markInterrupted({ runIds, now: now(), holderId }, {});
  });
  await step("routine-stop-failed", () => service.stop({}, { releaseLease: true }));
}
