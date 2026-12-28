/**
 * @file P11 ST-18a.T / ST-18b.T — reading the bundled website CLI's `storage` JSON from main.
 *
 * `storage report <dir> --json` (wire authority: website `cli/commands/storage-report.ts`) and
 * `storage capabilities --json` (`{ operations: [...] }`, website `storage-maintenance.ts`). Both
 * are claim-free reads: no DB start, no lease. Only validated, safe numeric fields are projected —
 * the report's paths never leave this module. Anything unexpected is `unknown`, never a guess:
 * a missing capability hides its button, it never defaults to shown.
 */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import type { ChildProcess } from "node:child_process";

type CliRead = { readonly state: "exited"; readonly code: number; readonly stdout: string } | { readonly state: "failed" };
export type RunCli = (required: { cliArgs: readonly string[] }, optional?: { timeoutMs?: number }) => Promise<CliRead>;
export type SpawnCli = (required: { command: string; args: readonly string[] }) => ChildProcess;

interface SafeStorageClass { readonly bytes: number | null; readonly files: number }
interface SafeStorageReport {
  readonly totalBytes: number | null;
  readonly knownBytes: number;
  readonly classes: Readonly<Record<string, SafeStorageClass>>;
}
export type StorageReportRead = { readonly state: "ok"; readonly report: SafeStorageReport } | { readonly state: "unknown" };
/**
 * `compact` is the seam `main/boot/storage-idle-compaction.ts` is built against (kept, still
 * unbound). Its rules, for whoever binds that idle trigger:
 * P11 ST-7b.T (T4d) — the desktop idle trigger for stopped-site compaction.
 *
 * STAGED, NOT BOUND: `main/index.ts` does not construct this, and even when it does, the
 * factory returns `undefined` (no timer, no spawn) unless the bundled CLI's strict
 * `storage capabilities --json` lists `compact` (sheets-check T4d rule). When it was written the
 * website CLI bound `compactStoppedSite: undefined`, so `compact` was never listed; the CLI lists
 * it only when a compaction binding exists (`cli/commands/storage-program.ts`), and the shipped
 * `cli/program.ts` passes none.
 * Its test: P11 ST-7b.T (T4d) — the desktop idle compaction trigger stays inert unless every gate is positive.
 *
 * It never opens a database or takes a lease itself: it only spawns the SAME bundled CLI
 * (`storage compact <dir> --json`), whose own maintenance lease is the real admission. Every
 * precondition is re-read per tick and any unknown answer skips: AC power, ten minutes of system
 * idle, no open or transitioning window for the site, size ≤ 2 GiB, one child at a time, and a
 * 24-hour per-site cooldown.
 *
 * - Its tick-failure hook: Receives a scheduled tick's failure; the next tick is still armed. Defaults to a redacted log line.
 * - The power and idle gates were re-read after site selection: These synchronous gates can change while selection awaits the catalog or filesystem.
 * - The factory: @returns `undefined` — and registers nothing — unless `compact` is a listed capability.
 *   @complexity O(tracked sites) per tick.
 * - Reserve the one child slot before the async site selection, so an overlapping tick cannot
 *   pass the guard above while this one is still choosing a site.
 * - A failed spawn is only logged: the child reports its own refusal; the cooldown still applies.
 * - Idle time only grows while nobody touches the machine, so nothing can fall due before the
 *   threshold is reached. Sleeping until then keeps a machine in use from being polled every tick.
 * - Its tests held that a fired one-shot timer is spent; only the re-armed one may remain afterwards.
 */
export type StorageOperation = "report" | "move" | "clean" | "compact";
export type StorageCapabilities = { readonly state: "ok"; readonly operations: ReadonlySet<StorageOperation> } | { readonly state: "unknown" };

const KNOWN_OPERATIONS: ReadonlySet<string> = new Set(["report", "move", "clean", "compact"]);
const CLASS_NAME = /^[a-z][a-z-]{0,31}$/;

/**
 * Binds `runCli` to a real child: capped stdout, a hard timeout that kills the child, and no
 * stdin. A signal, spawn error, overflow or timeout is `failed`.
 * @param required.planFor the desktop's own spawn plan for a CLI argv (`buildCliSpawnPlan`).
 * @complexity O(stdout bytes), capped by `maxBytes`.
 */
export function bindRunCli(
  { planFor, spawn }: { planFor: (required: { cliArgs: readonly string[] }) => { command: string; args: readonly string[] }; spawn: SpawnCli },
  { maxBytes = 1_048_576 }: { maxBytes?: number } = {},
): RunCli {
  return ({ cliArgs }, { timeoutMs = 20_000 } = {}) => new Promise<CliRead>((resolve) => {
    let child: ChildProcess;
    try { child = spawn(planFor({ cliArgs })); }
    catch (error) {
      console.warn("Could not start the storage report process", describeErrorForLog({ err: error }));
      resolve({ state: "failed" });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (read: CliRead) => { if (settled) return; settled = true; clearTimeout(timer); resolve(read); };
    const kill = () => { child.kill("SIGKILL"); finish({ state: "failed" }); };
    const timer = setTimeout(kill, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => { size += chunk.length; if (size > maxBytes) kill(); else chunks.push(chunk); });
    child.on("error", () => finish({ state: "failed" }));
    child.on("close", (code: number | null) => finish(code === null ? { state: "failed" } : { state: "exited", code, stdout: Buffer.concat(chunks).toString("utf8") }));
  });
}

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isEstimate = (value: unknown): value is number | null => value === null || isCount(value);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function projectClasses(raw: unknown): Record<string, SafeStorageClass> | undefined {
  if (!isRecord(raw)) return undefined;
  const classes: Record<string, SafeStorageClass> = {};
  for (const [name, amount] of Object.entries(raw)) {
    if (!CLASS_NAME.test(name) || !isRecord(amount) || !isEstimate(amount.bytes) || !isCount(amount.files)) return undefined;
    classes[name] = { bytes: amount.bytes, files: amount.files };
  }
  return classes;
}

/**
 * Validates one report document and keeps only safe numbers (no paths, no symlink or unknown-path
 * lists). @complexity O(classes).
 */
export function projectStorageReport({ stdout }: { stdout: string }, _optional: Record<string, never> = {}): StorageReportRead {
  let raw: unknown;
  try { raw = JSON.parse(stdout); } catch { return { state: "unknown" }; }
  if (!isRecord(raw) || !isEstimate(raw.totalBytes) || !isCount(raw.knownBytes)) return { state: "unknown" };
  const classes = projectClasses(raw.classes);
  return classes ? { state: "ok", report: { totalBytes: raw.totalBytes, knownBytes: raw.knownBytes, classes } } : { state: "unknown" };
}

/** Strict `{ operations: [...] }` from `storage capabilities --json`; any other shape is unknown. */
export function parseStorageCapabilities({ stdout }: { stdout: string }, _optional: Record<string, never> = {}): StorageCapabilities {
  let raw: unknown;
  try { raw = JSON.parse(stdout); } catch { return { state: "unknown" }; }
  if (!isRecord(raw) || Object.keys(raw).length !== 1 || !Array.isArray(raw.operations)) return { state: "unknown" };
  if (!raw.operations.every((op): op is StorageOperation => typeof op === "string" && KNOWN_OPERATIONS.has(op))) return { state: "unknown" };
  return { state: "ok", operations: new Set(raw.operations) };
}

/**
 * At most `concurrency` report children at once; the rest wait in order. A timeout is `unknown`.
 * @complexity O(1) per call plus the queued wait.
 */
export function bindStorageReports(
  { runCli }: { runCli: RunCli },
  { concurrency = 2, timeoutMs = 20_000 }: { concurrency?: number; timeoutMs?: number } = {},
): (required: { dir: string }) => Promise<StorageReportRead> {
  let running = 0;
  const waiting: Array<() => void> = [];
  // The slot is taken synchronously, and a finishing report hands its slot straight to the next
  // waiter, so `running` can never be over-admitted between a check and an increment.
  const acquire = (): Promise<void> => {
    if (running < concurrency) { running += 1; return Promise.resolve(); }
    return new Promise<void>((resolve) => waiting.push(resolve));
  };
  const release = () => { const next = waiting.shift(); if (next) next(); else running -= 1; };
  return async ({ dir }) => {
    await acquire();
    try {
      const read = await runCli({ cliArgs: ["storage", "report", dir, "--json"] }, { timeoutMs });
      return read.state === "exited" && read.code === 0 ? projectStorageReport({ stdout: read.stdout }) : { state: "unknown" };
    } finally {
      release();
    }
  };
}

/** Reads the bundled CLI's connected storage operations; a failed or odd read is `unknown`. */
export async function readStorageCapabilities({ runCli }: { runCli: RunCli }, _optional: Record<string, never> = {}): Promise<StorageCapabilities> {
  const read = await runCli({ cliArgs: ["storage", "capabilities", "--json"] });
  return read.state === "exited" && read.code === 0 ? parseStorageCapabilities({ stdout: read.stdout }) : { state: "unknown" };
}
