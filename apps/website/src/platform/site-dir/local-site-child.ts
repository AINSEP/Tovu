/** Full-site boot, shared with journeys: same static admin bundle + ordinary index entrypoint.
 * The watchdog runs before bundle work too; a killed host cannot strand a Vite build process.
 */
import { createProcessControlPort, nodeCommandShell } from "@jini-ai/node-adapters/process";
import { listProcessSnapshots, stopProcesses, waitForProcessExit } from "@jini-ai/platform/process";
import type { ProcessControlPort } from "@jini-ai/core/contracts/runtime";
import { realpathSync } from "node:fs";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { pathToFileURL } from "node:url";
import { journeyAdminBundle } from "./local-admin-bundle.js";
import { createNodeDaemonProcessAdapter, type NodeDaemonProcessOptions, type SupervisorRegistry } from "@jini-ai/sidecar/supervisor/node";
import type { SpawnedDaemonProcess } from "@jini-ai/sidecar/supervisor";

/** Platform's process functions behind core's port (node-adapters takes them injected). */
const nodeProcessControl = createProcessControlPort({ functions: { listProcessSnapshots, stopProcesses, waitForProcessExit } });

/** The slice of `process` this entry reads and signals; the real `process` in production. */
export interface LocalSiteChildProcess {
  readonly env: NodeJS.ProcessEnv;
  readonly pid: number;
  /** Read on every probe: a re-parented child sees a different value than it booted with. */
  readonly ppid: number;
  readonly execPath: string;
  cwd(): string;
  kill(pid: number, signal?: NodeJS.Signals | number): unknown;
  exit(code?: number): void;
}

/** A repeating timer whose handle can be unref'd so the watchdog never keeps the process alive. */
export interface WatchdogTimers {
  setInterval(run: () => void, ms: number): WatchdogHandle;
  clearInterval(required: { handle: WatchdogHandle }): void;
}
export interface WatchdogHandle { unref(): unknown }

interface LocalSiteChildOptional {
  proc?: LocalSiteChildProcess;
  /** Stops this process's own tree; resolves once the stop was requested (failures exit 1). */
  reapOwnTree?: () => Promise<void>;
  buildAdminBundle?: typeof journeyAdminBundle;
  /** Module specifier of the ordinary site entrypoint, resolved relative to this module. */
  siteEntry?: string;
  importEntry?: (required: { specifier: string }) => Promise<unknown>;
  timers?: WatchdogTimers;
}

const SITE_ENTRY = "../../index.js";
const WATCHDOG_MS = 1000;
const NODE_TIMERS: WatchdogTimers = { setInterval, clearInterval: ({ handle }, _optional = {}) => clearInterval(handle as NodeJS.Timeout) };

/** The owner pid the launcher passed, required before any other work.
 * @throws When the variable is absent, non-integer or below 1.
 * @complexity O(1).
 */
export function ownerPidFrom({ env }: { env: NodeJS.ProcessEnv }, _optional: Record<string, never> = {}): number {
  const parentPid = Number(env.TOVU_LOCAL_SITE_OWNER_PID);
  if (!Number.isInteger(parentPid) || parentPid < 1) throw new Error("Local site owner is required");
  return parentPid;
}

/** True once this child was re-parented away from its owner, or the owner pid no longer exists.
 * A permission error (EPERM) proves the pid is alive, so only ESRCH counts as gone.
 * @complexity O(1) — one liveness signal.
 */
export function parentGone({ proc, ownerPid }: { proc: LocalSiteChildProcess; ownerPid: number }, _optional: Record<string, never> = {}): boolean {
  if (proc.ppid !== ownerPid && proc.env.TOVU_LOCAL_SITE_WATCH !== "1") return true;
  try { proc.kill(ownerPid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

/** The reaper's registry: it only stops its own tree, so it has no record to read, write or remove. */
export const NO_REGISTRY: SupervisorRegistry = Object.freeze({
  readLive: async () => null,
  write: async () => {},
  removeIfCurrent: async () => {},
});

/** Exit subscriptions are irrelevant to a process stopping itself. */
function ignoreSubscription(): void {}

/** This process presented as the supervisor's child handle, so the tree stop can target it.
 * @complexity O(1).
 */
export function selfAsDaemonProcess({ proc }: { proc: LocalSiteChildProcess }, _optional: Record<string, never> = {}): SpawnedDaemonProcess {
  return {
    pid: proc.pid,
    on: ignoreSubscription,
    kill(_required, optional) { proc.kill(proc.pid, optional?.signal ?? "SIGTERM"); return true; },
  };
}

/** Reaps this process's own tree through Jini's tree stop; a failed stop exits 1.
 * This adapter is used only to reap this process's own tree; it never launches another child.
 * @param optional.adapter - Native effect options for the tree stop (tests pass fakes).
 * @param optional.processes - The process control port (default the Node binding; tests pass fakes).
 * @complexity O(p) process snapshots, as the adapter's tree stop.
 */
export function createOwnTreeReaper(
  { proc }: { proc: LocalSiteChildProcess },
  { adapter = {}, processes = nodeProcessControl }: { adapter?: NodeDaemonProcessOptions; processes?: ProcessControlPort } = {},
): () => Promise<void> {
  const reaper = createNodeDaemonProcessAdapter({ command: proc.execPath, args: [], cwd: proc.cwd(), env: proc.env,
    registry: NO_REGISTRY, process: processes, commandShell: nodeCommandShell({ env: proc.env }) }, adapter);
  return () => reaper.terminateProcess({ child: selfAsDaemonProcess({ proc }) }).catch(() => proc.exit(1));
}

async function importModule({ specifier }: { specifier: string }, _optional = {}): Promise<unknown> { return import(specifier); }

/** Boots one local site as the owner's child: a watchdog reaps this tree once the owner is gone
 * (checked first, then every second), then the shared admin bundle is built when none was supplied,
 * then the ordinary site entrypoint is imported.
 * @throws When the owner pid is invalid, or a required admin build directory is missing.
 * @complexity O(1) besides the bundle build and the site boot.
 */
export async function runLocalSiteChild(
  _required: Record<string, never>,
  { proc = process, reapOwnTree, buildAdminBundle = journeyAdminBundle, siteEntry = SITE_ENTRY,
    importEntry = importModule, timers = NODE_TIMERS }: LocalSiteChildOptional = {},
): Promise<void> {
  const ownerPid = ownerPidFrom({ env: proc.env });
  const reap = reapOwnTree ?? createOwnTreeReaper({ proc });
  // Latched by the watchdog: a tree stop can settle before the OS ends this process, so a bundle
  // build that finishes after the owner is gone must not go on to boot the site.
  let ownerLost = false;
  const watchdog = timers.setInterval(() => {
    if (!parentGone({ proc, ownerPid })) return;
    ownerLost = true;
    timers.clearInterval({ handle: watchdog }); void reap();
  }, WATCHDOG_MS);
  watchdog.unref();
  if (parentGone({ proc, ownerPid })) { timers.clearInterval({ handle: watchdog }); await reap(); return; }
  await ensureAdminBundle({ proc, timers, watchdog, buildAdminBundle });
  if (ownerLost) return;
  await importEntry({ specifier: siteEntry });
}

/** Build the shared admin bundle when the launcher supplied none. */
async function ensureAdminBundle({ proc, timers, watchdog, buildAdminBundle }: {
  proc: LocalSiteChildProcess; timers: WatchdogTimers; watchdog: WatchdogHandle; buildAdminBundle: NonNullable<LocalSiteChildOptional["buildAdminBundle"]>;
}): Promise<void> {
  if (proc.env.TOVU_ADMIN_DIST) return;
  const { runtimeDir, repoRoot } = requireLocalAdminBuildPaths(proc, timers, watchdog);
  proc.env.TOVU_ADMIN_DIST = await buildAdminBundle({
    runtimeDir, repoRoot,
  }, { env: proc.env });
}

function requireLocalAdminBuildPaths(proc: LocalSiteChildProcess, timers: WatchdogTimers, watchdog: WatchdogHandle) {
  const runtimeDir = proc.env.TOVU_LOCAL_ADMIN_BUILD_ROOT;
  const repoRoot = proc.env.TOVU_REPO_ROOT;
  if (runtimeDir === undefined || repoRoot === undefined) {
    timers.clearInterval({ handle: watchdog });
    throw new Error(runtimeDir === undefined ? "local site child has no admin build root" : "local site child has no repository root");
  }
  return { runtimeDir, repoRoot };
}

/** A failed boot reports and exits 1, as the uncaught rejection it replaces did, while still running
 * exit hooks (an uncaught rejection skips them). */
function failBoot(error: unknown): void {
  console.error(error);
  process.exit(1);
}

interface EntrypointOptional {
  /** Resolves symlinks the way the ESM loader does for the main module; throws when the path is gone. */
  realpath?: (file: string) => string;
}

/** Whether this module is the launched script. `import.meta.main` needs Node >=24.2 but the engines floor is
 * 24.0, where it is undefined and the child would exit without booting the site or its watchdog. */
export function isEntrypoint({ moduleUrl, argv }: { moduleUrl: string; argv: readonly string[] },
  { realpath = realpathSync }: EntrypointOptional = {}): boolean {
  const script = argv[1];
  if (!script) return false;
  return orFallbackSync({ work: () => pathToFileURL(realpath(script)).href === moduleUrl, fallback: false, step: "Recognize local site entrypoint" });
}

if (isEntrypoint({ moduleUrl: import.meta.url, argv: process.argv })) await runLocalSiteChild({}).catch(failBoot);
