/**
 * @file P11 ST-7b.T (T4d) — the desktop idle trigger for stopped-site compaction.
 *
 * STAGED, NOT BOUND: `main/index.ts` does not construct this yet, and even when it does, the
 * factory returns `undefined` (no timer, no spawn) unless the bundled CLI's strict
 * `storage capabilities --json` lists `compact` (sheets-check T4d rule). Today the website CLI
 * binds `compactStoppedSite: undefined`, so `compact` is never listed and nothing ever runs.
 *
 * It never opens a database or takes a lease itself: it only spawns the SAME bundled CLI
 * (`storage compact <dir> --json`), whose own maintenance lease is the real admission. Every
 * precondition is re-read per tick and any unknown answer skips: AC power, ten minutes of system
 * idle, no open or transitioning window for the site, size ≤ 2 GiB, one child at a time, and a
 * 24-hour per-site cooldown.
 */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import type { StorageCapabilities } from "../../storage/storage-report-cli.ts";

type Tri = boolean | "unknown";
export interface IdleCompactionRequired {
  readonly capabilities: StorageCapabilities;
  readonly onAcPower: () => Tri;
  readonly idleSeconds: () => number | "unknown";
  readonly trackedSites: () => Promise<readonly string[] | "unknown">;
  readonly windowOpenOrTransitioning: (required: { dir: string }) => Tri;
  readonly siteBytes: (required: { dir: string }) => Promise<number | null>;
  readonly spawnCompact: (required: { dir: string }) => Promise<void>;
  readonly lastAttempt: (required: { dir: string }) => number | undefined;
  readonly recordAttempt: (required: { dir: string; at: number }) => void;
  readonly now: () => number;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}
interface IdleCompactionOptional {
  readonly idleThresholdSeconds?: number;
  readonly maxBytes?: number;
  readonly cooldownMs?: number;
  readonly tickMs?: number;
  /** Receives a scheduled tick's failure; the next tick is still armed. Defaults to a redacted log line. */
  readonly onTickFailure?: (required: { error: unknown }) => void;
}
interface IdleCompactionTrigger { tick(): Promise<"ran" | "skipped">; dispose(): void }

const GiB = 2 ** 30;

function logTickFailure({ error }: { error: unknown }): void {
  console.error("[storage] Idle compaction tick failed", describeErrorForLog({ err: error }));
}

/** These synchronous gates can change while selection awaits the catalog or filesystem. */
function idleNow({ deps, threshold }: { deps: IdleCompactionRequired; threshold: number }, _optional = {}): boolean {
  if (deps.onAcPower() !== true) return false;
  const idle = deps.idleSeconds();
  return idle !== "unknown" && idle >= threshold;
}

function siteAvailableNow({ deps, dir, cooldownMs }: { deps: IdleCompactionRequired; dir: string; cooldownMs: number }, _optional = {}): boolean {
  const last = deps.lastAttempt({ dir });
  return deps.windowOpenOrTransitioning({ dir }) === false && (last === undefined || deps.now() - last >= cooldownMs);
}

async function pickSite(deps: IdleCompactionRequired, opts: Required<IdleCompactionOptional>): Promise<string | undefined> {
  const sites = await deps.trackedSites();
  if (sites === "unknown") return undefined;
  for (const dir of sites) {
    if (!siteAvailableNow({ deps, dir, cooldownMs: opts.cooldownMs })) continue;
    const bytes = await deps.siteBytes({ dir });
    if (bytes === null || bytes > opts.maxBytes) continue;
    return dir;
  }
  return undefined;
}

/**
 * @returns `undefined` — and registers nothing — unless `compact` is a listed capability.
 * @complexity O(tracked sites) per tick.
 */
export function createStorageIdleCompaction(
  deps: IdleCompactionRequired,
  { idleThresholdSeconds = 600, maxBytes = 2 * GiB, cooldownMs = 24 * 3_600_000, tickMs = 60_000, onTickFailure = logTickFailure }: IdleCompactionOptional = {},
): IdleCompactionTrigger | undefined {
  if (deps.capabilities.state !== "ok" || !deps.capabilities.operations.has("compact")) return undefined;
  const opts = { idleThresholdSeconds, maxBytes, cooldownMs, tickMs, onTickFailure };
  let child = false;
  let disposed = false;
  const tick = async (): Promise<"ran" | "skipped"> => {
    if (disposed || child || !idleNow({ deps, threshold: idleThresholdSeconds })) return "skipped";
    // Reserve the one child slot before the async site selection, so an overlapping tick cannot
    // pass the guard above while this one is still choosing a site.
    child = true;
    try {
      const dir = await pickSite(deps, opts);
      if (!dir || disposed) return "skipped";
      if (!idleNow({ deps, threshold: idleThresholdSeconds }) || !siteAvailableNow({ deps, dir, cooldownMs })) return "skipped";
      deps.recordAttempt({ dir, at: deps.now() });
      try { await deps.spawnCompact({ dir }); }
      catch (error) {
        // The child reports its own refusal; the cooldown still applies
        // Keep the failure type here as well because spawning the child can itself fail.
        console.debug("Could not complete idle compaction", describeErrorForLog({ err: error }));
      }
      return "ran";
    } finally { child = false; }
  };
  // Idle time only grows while nobody touches the machine, so nothing can fall due before the
  // threshold is reached. Sleeping until then keeps a machine in use from being polled every tick.
  const delayMs = (): number => {
    const idle = deps.idleSeconds();
    return idle === "unknown" ? tickMs : Math.max(tickMs, (idleThresholdSeconds - idle) * 1000);
  };
  let handle: unknown;
  const arm = (): void => {
    if (!disposed) handle = deps.setTimeout(() => { void tick().finally(arm).catch((error: unknown) => onTickFailure({ error })); }, delayMs());
  };
  arm();
  return { tick, dispose: () => { disposed = true; deps.clearTimeout(handle); } };
}
