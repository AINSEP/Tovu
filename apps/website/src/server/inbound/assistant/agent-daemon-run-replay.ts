import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { isNonArrayRecord } from "@jini-ai/core/records";
import type { RunLifecycle } from "@jini-ai/daemon";
import { openSqliteEventLog } from "@jini-ai/daemon/store/event-log/sqlite";
import { isInMemoryDbPath } from "@jini-ai/db/data-modules";
import { createSystemClock } from "@jini-ai/platform/system";
import type { RunOwnerRegistry } from "#src/assistant/index";
import { parseRunStartContextRef } from "#src/assistant/run-start-context";
import { openNativeSqlite } from "#src/platform/db/kernel/drivers/sqlite";
import type { AgentDaemonResource } from "../../runtime/composition/agent-daemon-core-deps.js";

/** The replay window is owned by the site's run lifecycle, including eviction after a reboot. */
export function openScopeRunReplay({ env, contentDbPath, owners }: {
  env: NodeJS.ProcessEnv; contentDbPath: string; owners: RunOwnerRegistry;
}, _optional = {}) {
  if (env.TOVU_DB === "memory" || isInMemoryDbPath({ dbPath: contentDbPath })) return undefined;
  // Raw assistant events belong beside the private chat database, outside served content and exports.
  const dir = join(dirname(contentDbPath), "ops", "assistant-replay");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const eventLog = openSqliteEventLog({ file: join(dir, "events.db"), open: openNativeSqlite, clock: createSystemClock() }, {
    // Keep the in-memory log's effective absence of a per-run entry cap. Lifecycle eviction still drops the whole run.
    maxEntriesPerRun: Number.MAX_SAFE_INTEGER,
  });
  let closed = false;
  return { ...eventLog,
    replay: (required: Parameters<typeof eventLog.replay>[0], options?: Parameters<typeof eventLog.replay>[1]) =>
      replayFromCursor({ eventLog, ...required }, options),
    async drop(required: Parameters<typeof eventLog.drop>[0]) {
      owners.forget({ runId: required.runId });
      // A retired scope's lifecycle timers can fire after close. The next scope evicts expired rows on rehydrate.
      if (!closed) await eventLog.drop(required);
    },
    async close() {
      closed = true;
      await eventLog.close({});
    },
  };
}

/** Keep the existing numeric cursor and typed-refusal contract at the SQLite adapter boundary. */
async function replayFromCursor({ eventLog, runId, afterCursor }: {
  eventLog: ReturnType<typeof openSqliteEventLog>; runId: string; afterCursor: string | null;
}, options: Parameters<ReturnType<typeof openSqliteEventLog>["replay"]>[1] = {}): ReturnType<ReturnType<typeof openSqliteEventLog>["replay"]> {
  if (afterCursor === null) return eventLog.replay({ runId, afterCursor }, options);
  const position = Number(afterCursor);
  if (!Number.isFinite(position)) return { kind: "invalid-cursor", requestedCursor: afterCursor };
  if (position < 0) {
    const start = await eventLog.replay({ runId, afterCursor: null }, { limit: 1 });
    if (start.kind !== "ok") return start;
    return { kind: "replay-gap", requestedCursor: afterCursor, oldestAvailableCursor: start.entries[0]?.id ?? null };
  }
  const cursor = String(Math.min(Number.MAX_SAFE_INTEGER, Math.floor(position)));
  const result = await eventLog.replay({ runId, afterCursor: cursor }, options);
  return result.kind === "replay-gap" ? { ...result, requestedCursor: afterCursor } : result;
}

export type ScopeRunReplay = NonNullable<ReturnType<typeof openScopeRunReplay>>;

/** Restore the same owner from the trusted start record. Replayed runs receive no live tool credentials. */
export async function restoreReplayOwners({ lifecycle, replay, owners }: {
  lifecycle: RunLifecycle; replay: ScopeRunReplay; owners: RunOwnerRegistry;
}, _optional = {}): Promise<void> {
  for (const run of await lifecycle.list({})) {
    const events = await replay.replay({ runId: run.id, afterCursor: null }, { limit: 1 });
    if (events.kind !== "ok") continue;
    const [start] = events.entries;
    if (start?.event !== "start") continue;
    const owner = readReplayOwner({ value: start.data });
    if (owner !== undefined) owners.record({ runId: run.id, principalId: owner });
  }
}

function readReplayOwner(data: { value: unknown }, _optional = {}): string | undefined {
  if (!isNonArrayRecord(data) || typeof data.value.contextRef !== "string") return undefined;
  const contextRef = data.value.contextRef;
  // A malformed start record restores no owner; the run stays unowned rather than failing the boot.
  return orFallbackSync<string | undefined>({ work: () => parseRunStartContextRef({ contextRef }).principalId,
    fallback: undefined, step: "Read the replayed run owner" });
}

/** Share the existing resource lifetime on both startup failure and normal shutdown. */
export function withScopeRunReplay({ replay, store }: { replay: ScopeRunReplay; store: AgentDaemonResource | undefined }, _optional = {}): AgentDaemonResource {
  return { async close() {
    try { await replay.close(); }
    finally { await store?.close(); }
  } };
}
