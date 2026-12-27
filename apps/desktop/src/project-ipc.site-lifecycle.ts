import type { SiteLifecycleStatus, SitePowerInput, SitePowerReceipt, SiteRecord } from "./contracts/project.ts";
import { DesktopIpcRefusal, RecordedDesktopIpcError, SitePowerRefusal } from "./desktop-ipc-failure.ts";
import { orFallback, orFallbackSync } from "@jini-ai/core/errors/idioms";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { ChildExit } from "@jini-ai/sidecar/supervisor";
import type { ProjectIpcDeps } from "./project-ipc.types.ts";
/**
 * @file The per-site respawn / idle-sleep / memory-cap engine behind `registerSiteIpcHandlers`
 * (`project-ipc.ts`), split out so that file stays under the size limits. Every function takes the
 * shared {@link SiteLifecycleCtx} instead of closing over `registerSiteIpcHandlers`' locals. The
 * parent's `handleStart`/`handleStop` arrive through {@link LifecyclePorts}, so this file never
 * imports `project-ipc.ts`.
 */
import { basename } from "node:path";
import type { TovuServerHandle } from "./tovu-server.ts";
import { maskDiagnosticPaths } from "@tovu/contracts/diagnostics-redaction";
import { redactSecrets } from "@jini-ai/core";
import { createRespawnPolicy } from "@jini-ai/sidecar/respawn-policy";
import { SITE_SLEEP_EXIT_CODE } from "@tovu/contracts/daemon-exit-codes";
import type { ResourcesSnapshot } from "./contracts/resources.ts";
import { readTrackedSites } from "./tracked-sites.ts";

/** One `openSites` entry. Every field is optional: a caller — `project-ipc.ts`'s own tests included — only
 *  ever fills in what the handler under test actually reads. The real production shape
 *  (`main.ts`'s `openSiteServer`) always sets `server.port`/`pid`/`stop` and `window` only for an
 *  own-server-mode entry. */
interface OpenSiteEntry {
  server: {
    port?: number;
    external?: boolean;
    pid?: number;
    origin?: string;
    stop?: () => Promise<unknown>;
    onExit?: (required: { listener: (exit: ChildExit) => void }) => void;
    inspectRuns?: TovuServerHandle["inspectRuns"];
    stopIfIdle?: TovuServerHandle["stopIfIdle"];
    outputTail?: (required?: {}, optional?: {}) => string;
  };
  window?: {
    isDestroyed?: () => boolean;
    destroy?: () => void;
    setTitle?: (title: string) => void;
  };
}

/** Per directory retry policy survives readiness. Only manual Start resets its rolling window. */
interface SiteRuntime {
  policy: ReturnType<typeof createRespawnPolicy>;
  failures: number;
  cancelled: boolean;
  cancelRetry?: () => void;
  starting?: Promise<unknown>;
  status?: "starting" | "sleeping" | "failed";
  detail?: string;
  /** Why the server last died, kept so failed restarts cannot replace the cause with their own. */
  crash?: string;
  lastPresentAt: number;
  keepAwake?: boolean;
  rss?: { pid: number; since: number };
  restartAfterExit?: OpenSiteEntry["server"];
}

interface SiteLifecycleOptions {
  now?: () => number;
  schedule?: (input: { delayMs: number; run: () => void }) => () => void;
  sleepMinutes?: () => number;
  /** Continuous run inactivity required for memory recycling. Defaults to five minutes. */
  rssQuietMs?: number;
}

/** The slice of the host's `deps` the engine reads. */
interface LifecycleDeps extends Pick<ProjectIpcDeps,
  "projectsPath" | "serializer" | "pendingTeardowns" | "onRestartStopped" | "onServerRestarted" | "projectReporter"
> {
  warn?: ProjectIpcDeps["warn"];
  openSites: Pick<ProjectIpcDeps["openSites"], "get" | "has">;
}

/** `project-ipc.ts`'s Start/Stop handlers, injected so there is no import back into it. */
interface LifecyclePorts<TDeps> {
  handleStart(input: { id: string; deps: TDeps & { siteRuntime: ReadonlyMap<string, SiteRuntime>; startAllowed: () => boolean } }): Promise<unknown>;
  handleStop(input: { id: string; deps: TDeps }): Promise<unknown>;
}

/** Everything one registration's lifecycle shares; `registerSiteIpcHandlers` creates exactly one. */
interface SiteLifecycleCtx<TDeps extends LifecycleDeps> {
  deps: TDeps;
  ports: LifecyclePorts<TDeps>;
  now: () => number;
  schedule: (input: { delayMs: number; run: () => void }) => () => void;
  sleepMinutes: () => number;
  rssQuietMs: number;
  states: Map<string, SiteRuntime>;
  disposed: boolean;
  maintenance: Promise<void> | undefined;
  /** With no window left nothing reports presence, so ten idle minutes would stop the sites the user kept. */
  keptAwake: boolean;
  /** Replaced by the real presence tracker right after it is built; the placeholder never sees a site. */
  presence: { has(required: { siteId: string }): boolean };
}

/** Retry timers are independent of the one fleet maintenance tick, and never keep Quit alive. */
function scheduleSiteRetry({ delayMs, run }: { delayMs: number; run: () => void }, _options = {}): () => void {
  const timer = setTimeout(run, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}

const SITE_RSS_LIMIT = 1_500_000_000;

/** Invalid samples cannot extend a high-RSS observation. */
function isHighSiteRss({ rssBytes }: { rssBytes: number | undefined }): boolean {
  return typeof rssBytes === "number" && Number.isFinite(rssBytes) && rssBytes >= SITE_RSS_LIMIT;
}

/** Use only the owned root's current OS RSS, independent of the cached footprint display. Totals include grandchildren and cannot enforce this cap.
 * @complexity O(p) for the snapshot's p processes; O(1) retained observation per site.
 */
async function siteRssOverTime({ state, server, snapshot, siteDir, at, quietMs, warn }: {
  quietMs: number; warn: LifecycleDeps["warn"];
  state: SiteRuntime; server: OpenSiteEntry["server"]; snapshot: ResourcesSnapshot; siteDir: string; at: number;
}, _options = {}): Promise<boolean> {
  const root = currentSiteRss({ snapshot, siteDir, pid: server.pid, at });
  const rssBytes = root?.rawRssBytes ?? root?.rssBytes;
  if (!root || !isHighSiteRss({ rssBytes })) {
    state.rss = undefined;
    return false;
  }
  if (state.rss?.pid !== root.pid) {
    state.rss = { pid: root.pid, since: snapshot.sampledAt };
    await warnHighSiteRss({ server, siteDir, rssBytes, warn });
    return false;
  }
  return snapshot.sampledAt - state.rss.since >= Math.max(120_000, quietMs);
}

/** One warning when a site's RSS first crosses the limit; names the active runs so the log explains the wait. O(1). */
async function warnHighSiteRss({ server, siteDir, rssBytes, warn }: {
  server: OpenSiteEntry["server"]; siteDir: string; rssBytes: number | undefined; warn: LifecycleDeps["warn"];
}, _options = {}): Promise<void> {
  const runs = await server.inspectRuns?.();
  const site = redactSecrets({ input: basename(siteDir) }).replace(/[\r\n]/g, " ");
  warn?.({ message: `Site ${site} is using too much memory (RSS ${rssBytes} bytes, limit ${SITE_RSS_LIMIT} bytes, active runs ${runs ?? "unknown"}). Waiting for a quiet period before restarting.` });
}

/** Cached or failed reads must not extend an RSS observation, nor can another boot's PID. */
function currentSiteRss({ snapshot, siteDir, pid, at }: {
  snapshot: ResourcesSnapshot; siteDir: string; pid: number | undefined; at: number;
}, _options = {}) {
  if (snapshot.status !== "available" || snapshot.sampledAt > at || at - snapshot.sampledAt > 30_000) return;
  return snapshot.sites.find(site => site.siteId === siteDir)?.processes
    .find(row => row.pid === pid && row.role === "site-server");
}

/** Exit reasons in an owner's words; the raw signal or code stays beside them for a bug report. */
const CRASH_CAUSES: Partial<Record<string, string>> = {
  SIGKILL: "the computer force-stopped it, which often means memory ran out",
  SIGABRT: "it crashed, which often means it ran out of memory",
  SIGSEGV: "it crashed inside the program itself",
  SIGBUS: "it crashed inside the program itself",
  SIGTERM: "something else told it to stop",
  SIGINT: "something else told it to stop",
  SIGHUP: "something else told it to stop",
};

/** The reference alone says nothing to an owner. The child's output stays out of the UI, so point
 * at the log that keeps it. O(1).
 */
function describeCrash({ exit, errorId }: { exit: ChildExit; errorId: string }, _options = {}): string {
  // Node reports its own out-of-memory abort as exit code 134 where there are no signals.
  const signal = exit.code === 134 ? "SIGABRT" : exit.signal ?? "";
  const cause = CRASH_CAUSES[signal] ?? (exit.code === 0 ? "it shut down without being asked" : "it hit an error and quit");
  const raw = exit.signal ? `signal ${exit.signal}` : `exit code ${exit.code ?? "none"}`;
  return `The site server stopped unexpectedly: ${cause} (${raw}). What it printed before stopping is saved in Tovu's log file (logs/main.log in the app's data folder). Reference ${errorId}.`;
}

/** Final error is selectable plain text. Redact again at this IPC boundary and retain only a tail. */
function siteFailureDetails({ exit, server, error }: {
  exit?: ChildExit; server?: OpenSiteEntry["server"]; error?: unknown;
}, _options = {}): string {
  const reason = exit ? `Exit code: ${exit.code ?? "none"}; signal: ${exit.signal ?? "none"}.` : String(error instanceof Error ? error.message : error);
  return maskDiagnosticPaths({ text: redactSecrets({ input: `${reason}\n${server?.outputTail?.({}, {}) ?? ""}` }, { redactPii: false }) }).slice(-16_384);
}

/** The context one `registerSiteIpcHandlers` call shares across the functions below. O(1). */
function createSiteLifecycleCtx<TDeps extends LifecycleDeps>(
  { deps, ports, options, sleepMinutes }: {
    deps: TDeps; ports: LifecyclePorts<TDeps>; options: SiteLifecycleOptions; sleepMinutes: () => number;
  },
  _optional = {},
): SiteLifecycleCtx<TDeps> {
  return {
    rssQuietMs: options.rssQuietMs ?? 300_000,
    deps, ports, sleepMinutes: options.sleepMinutes ?? sleepMinutes, now: options.now ?? Date.now,
    schedule: options.schedule ?? scheduleSiteRetry, states: new Map(), disposed: false, maintenance: undefined,
    keptAwake: false, presence: { has: () => false },
  };
}

/** One policy per directory, including quiet periods and successful automatic boots. O(1). */
function stateFor<TDeps extends LifecycleDeps>({ ctx, siteDir }: { ctx: SiteLifecycleCtx<TDeps>; siteDir: string }, _options = {}): SiteRuntime {
  let state = ctx.states.get(siteDir);
  if (!state) {
    state = { policy: createRespawnPolicy({ now: ctx.now }, { backoffScheduleMs: [1000, 5000, 30000],
      crashLoopWindowMs: 300000, crashLoopMaxFailures: 4 }), failures: 0, cancelled: false, lastPresentAt: ctx.now() };
    ctx.states.set(siteDir, state);
  }
  return state;
}

/** Stop/delete/quit revoke queued work before waiting on a serializer or a drain. */
function cancel<TDeps extends LifecycleDeps>(
  { ctx, siteDir, forget = false }: { ctx: SiteLifecycleCtx<TDeps>; siteDir: string; forget?: boolean }, _options = {},
): void {
  const state = ctx.states.get(siteDir);
  if (!state) return;
  state.cancelRetry?.(); state.cancelRetry = undefined; state.cancelled = true;
  state.keepAwake = false;
  state.restartAfterExit = undefined; state.status = undefined; state.detail = undefined; state.crash = undefined;
  if (forget) ctx.states.delete(siteDir);
}

/** Manual recovery clears the trip; automatic starts deliberately never call this. */
function manualStart<TDeps extends LifecycleDeps>({ ctx, siteDir }: { ctx: SiteLifecycleCtx<TDeps>; siteDir: string }, _options = {}): void {
  cancel({ ctx, siteDir });
  const state = stateFor({ ctx, siteDir });
  state.policy.reset();
  // Replacing the intent object revokes starts already queued before this manual action while
  // keeping exactly one policy for the directory. Cancellation alone must not be re-enabled.
  ctx.states.set(siteDir, { ...state, cancelled: false, status: undefined, detail: undefined,
    lastPresentAt: ctx.now(), rss: undefined, starting: undefined });
}

/** Recheck cancellation inside handleStart's serializer as well as before queueing it. */
function startSite<TDeps extends LifecycleDeps>(
  input: { ctx: SiteLifecycleCtx<TDeps>; siteDir: string; state: SiteRuntime }, optional: { manual?: boolean; lockedDeps?: TDeps } = {},
) {
  if (input.state.starting) return input.state.starting;
  const work = attemptStart(input, optional).finally(() => {
    if (input.state.starting === work) input.state.starting = undefined;
  });
  input.state.starting = work;
  input.ctx.deps.pendingTeardowns?.track({ promise: work });
  return work;
}

/** Quit waits for an already-started boot, then drains any child it adopted after cancellation. */
async function attemptStart<TDeps extends LifecycleDeps>(
  { ctx, siteDir, state }: { ctx: SiteLifecycleCtx<TDeps>; siteDir: string; state: SiteRuntime }, { manual = false, lockedDeps }: { manual?: boolean; lockedDeps?: TDeps } = {},
) {
  const allowed = () => !ctx.disposed && !state.cancelled && ctx.states.get(siteDir) === state;
  if (!allowed()) return;
  const failures = state.failures;
  state.cancelRetry = undefined;
  try {
    const record = await ctx.ports.handleStart({ id: siteDir, deps: { ...(lockedDeps ?? ctx.deps), siteRuntime: ctx.states, startAllowed: allowed } });
    await finishStart({ ctx, siteDir, state, failures, allowed }, { lockedDeps });
    return record;
  } catch (error) {
    handleStartFailure({ ctx, siteDir, state, error, failures, allowed }, { manual });
  }
}

function handleStartFailure<TDeps extends LifecycleDeps>(
  { ctx, siteDir, state, error, failures, allowed }: {
    ctx: SiteLifecycleCtx<TDeps>; siteDir: string; state: SiteRuntime; error: unknown; failures: number; allowed: () => boolean;
  },
  { manual = false }: { manual?: boolean } = {},
): void {
  // An already-observed post-ready exit counts once, even if adoption also rejects.
  const incident = allowed() && state.failures === failures ? reportSiteStartFailure({ ctx, siteDir, state, error }) : undefined;
  if (manual) throw incident ? new RecordedDesktopIpcError(incident) : error;
}

function reportSiteStartFailure<TDeps extends LifecycleDeps>(
  { ctx, siteDir, state, error }: { ctx: SiteLifecycleCtx<TDeps>; siteDir: string; state: SiteRuntime; error: unknown },
  _optional = {},
): { errorId: string } | undefined {
  const incident = error instanceof DesktopIpcRefusal ? undefined : ctx.deps.projectReporter?.record({
    error, operation: "desktop.project.lifecycle", step: "Start the website",
  });
  const reason = incident ? `Could not start the website. Reference ${incident.errorId}.` : siteFailureDetails({ error });
  const detail = state.crash ? `${reason}\nBefore that: ${state.crash}` : reason;
  recordFailure({ ctx, siteDir, state, detail });
  return incident;
}

/** Publish success only for the still-current intent. A new failure observed during boot owns
 * the status; readiness alone must not clear its scheduled retry or the policy's recent failures.
 */
async function finishStart<TDeps extends LifecycleDeps>({ ctx, siteDir, state, failures, allowed }: {
  ctx: SiteLifecycleCtx<TDeps>; siteDir: string; state: SiteRuntime; failures: number; allowed: () => boolean;
}, { lockedDeps }: { lockedDeps?: TDeps } = {}): Promise<void> {
  if (ctx.disposed) { await ctx.ports.handleStop({ id: siteDir, deps: lockedDeps ?? ctx.deps }); return; }
  if (!allowed() || state.failures !== failures) return;
  if (ctx.deps.openSites.has(siteDir)) await ctx.deps.onServerRestarted?.({ siteDir });
  state.status = undefined; state.detail = undefined; state.crash = undefined;
}

/** Jini owns the rolling policy; this owner schedules its decision and supplies site wording. */
function recordFailure<TDeps extends LifecycleDeps>(
  { ctx, siteDir, state, detail }: { ctx: SiteLifecycleCtx<TDeps>; siteDir: string; state: SiteRuntime; detail: string }, _options = {},
): void {
  if (ctx.disposed || state.cancelled) return;
  state.failures++;
  state.cancelRetry?.();
  const decision = state.policy.recordFailure({ isPortConflict: false });
  if (decision.action === "give-up") {
    state.cancelRetry = undefined; state.status = "failed";
    state.detail = "This site couldn’t stay running after three automatic restarts in five minutes. Automatic restart has stopped. Try starting it again.\n\nRedacted details (copy and paste):\n" + detail;
    ctx.deps.onRestartStopped?.({ siteDir, detail: state.detail });
    return;
  }
  state.status = "starting"; state.detail = undefined;
  const cancelScheduled = ctx.schedule({ delayMs: decision.delayMs, run: () => {
    if (state.cancelRetry !== cancelScheduled) return;
    state.cancelRetry = undefined;
    // A post-ready exit may arrive before session adoption settles. Wait for that boot's
    // single-flight result before retrying, without losing this policy decision.
    if (state.starting) {
      void state.starting.then(() => startSite({ ctx, siteDir, state }), () => startSite({ ctx, siteDir, state }));
    } else void startSite({ ctx, siteDir, state });
  } });
  state.cancelRetry = cancelScheduled;
}

/** Main has already removed the exited child and done PID-specific cleanup. Sleep isn't failure. */
function onServerExit<TDeps extends LifecycleDeps>({ ctx, siteDir, exit, server }: {
  ctx: SiteLifecycleCtx<TDeps>; siteDir: string; exit: ChildExit; server: OpenSiteEntry["server"];
}, { errorId }: { errorId?: string } = {}): void {
  if (ctx.disposed || server.external) return;
  const state = stateFor({ ctx, siteDir });
  if (state.cancelled) return;
  if (exit.code !== SITE_SLEEP_EXIT_CODE) {
    state.restartAfterExit = undefined;
    const detail = errorId ? describeCrash({ exit, errorId }) : siteFailureDetails({ exit, server });
    state.crash = detail;
    recordFailure({ ctx, siteDir, state, detail });
    return;
  }
  if (state.restartAfterExit === server) {
    state.restartAfterExit = undefined;
    void startSite({ ctx, siteDir, state });
    return;
  }
  state.status = "sleeping"; state.detail = undefined;
}

/** Server authority runs under the SAME key as Start/Stop. Accepted sleep waits for confirmed
 * exit in the server handle, so a reopen cannot reuse a fenced, still-draining child.
 */
async function parkSite<TDeps extends LifecycleDeps>({ ctx, siteDir, state, server, restart }: {
  ctx: SiteLifecycleCtx<TDeps>; siteDir: string; state: SiteRuntime; server: OpenSiteEntry["server"]; restart: boolean;
}, _options = {}): Promise<void> {
  const stopIfIdle = server.stopIfIdle;
  if (!stopIfIdle) return;
  await ctx.deps.serializer.run({ key: siteDir, fn: async () => {
    if (ctx.disposed || state.cancelled || ctx.deps.openSites.get(siteDir)?.server !== server) return;
    if (!restart && ctx.presence.has({ siteId: siteDir })) return;
    await requestIdleStop({ state, server, restart, stopIfIdle, quietMs: ctx.rssQuietMs });
  } });
}

/** Fence an RSS restart until confirmed exit; a refused sleep leaves it eligible next tick.
 * @complexity O(1) state, one existing bounded child IPC request; no additional I/O.
 */
async function requestIdleStop({ state, server, restart, stopIfIdle, quietMs }: {
  quietMs: number;
  state: SiteRuntime; server: OpenSiteEntry["server"]; restart: boolean;
  stopIfIdle: NonNullable<OpenSiteEntry["server"]["stopIfIdle"]>;
}, _options = {}): Promise<void> {
  // Root: The bounded stop wait discarded an accepted restart before the child actually exited.
  let accepted = false;
  if (restart) state.restartAfterExit = server;
  try {
    // Timeout, rejection and disposed channels are busy; the next tick may retry.
    const exited = await orFallback({ work: () => stopIfIdle(restart ? { rssQuietMs: quietMs } : {}, { onAccepted: () => { accepted = true; } }),
      fallback: false, step: "Stop idle site" });
    if (exited) accepted = true;
  } finally { if (!accepted && state.restartAfterExit === server) state.restartAfterExit = undefined; }
}

/** Presence events update the absence clock at tab closure, not one sampler tick earlier. */
function notePresence<TDeps extends LifecycleDeps>({ ctx }: { ctx: SiteLifecycleCtx<TDeps> }, _options = {}): void {
  const at = ctx.now();
  for (const [siteDir, state] of ctx.states) if (ctx.presence.has({ siteId: siteDir })) state.lastPresentAt = at;
}

/** One snapshot serves every owned site. Missing/stale samples reset only RSS observations;
 * no suspension-gap special case is needed because the server always rechecks active work.
 * @complexity O(s*p) snapshot lookups for s sites and p process rows, one bounded IPC probe per eligible site.
 */
async function maintainSites<TDeps extends LifecycleDeps>({ ctx, snapshot }: { ctx: SiteLifecycleCtx<TDeps>; snapshot: ResourcesSnapshot }): Promise<void> {
  const at = ctx.now();
  const minutes = ctx.sleepMinutes();
  const sites = readTrackedSites({ projectsPath: ctx.deps.projectsPath });
  for (const { siteDir } of sites) await maintainSite({ ctx, siteDir, snapshot, at, minutes });
}

/** Decide one site's timer/cap eligibility, then ask its own authority. O(p) snapshot lookup. */
async function maintainSite<TDeps extends LifecycleDeps>(
  { ctx, siteDir, snapshot, at, minutes }: { ctx: SiteLifecycleCtx<TDeps>; siteDir: string; snapshot: ResourcesSnapshot; at: number; minutes: number },
): Promise<void> {
  const entry = ctx.deps.openSites.get(siteDir);
  if (!entry || entry.server.external) return;
  const state = stateFor({ ctx, siteDir });
  if (ctx.presence.has({ siteId: siteDir })) state.lastPresentAt = at;
  if (state.restartAfterExit === entry.server) return;
  const restart = await siteRssOverTime({ state, server: entry.server, snapshot, siteDir, at,
    quietMs: ctx.rssQuietMs, warn: ctx.deps.warn });
  const idle = minutes > 0 && at - state.lastPresentAt >= minutes * 60_000;
  if (restart || idle) await parkSite({ ctx, siteDir, state, server: entry.server, restart });
}

/** The lifecycle surface `registerSiteIpcHandlers` hands to its caller (minus presence and dispose). O(1). */
function createLifecycleApi<TDeps extends LifecycleDeps>({ ctx }: { ctx: SiteLifecycleCtx<TDeps> }, _optional = {}) {
  return {
    keepAwake: () => { ctx.keptAwake = true; },
    onServerExit: (input: { siteDir: string; exit: ChildExit; server: OpenSiteEntry["server"] }, options: { errorId?: string } = {}) => onServerExit({ ctx, ...input }, options),
    manualStart: ({ siteDir }: { siteDir: string }, _options = {}) => manualStart({ ctx, siteDir }),
    cancel: ({ siteDir, forget }: { siteDir: string; forget?: boolean }, _options = {}) => cancel({ ctx, siteDir, forget }),
    onBootFailure({ siteDir, error }: { siteDir: string; error: unknown }, _options = {}): void {
      recordFailure({ ctx, siteDir, state: stateFor({ ctx, siteDir }), detail: siteFailureDetails({ error }) });
    },
    maintain({ snapshot }: { snapshot: ResourcesSnapshot }, _options = {}): Promise<void> {
      if (ctx.disposed) return Promise.resolve();
      if (!ctx.maintenance) ctx.maintenance = maintainSites({ ctx, snapshot }).finally(() => { ctx.maintenance = undefined; });
      return ctx.maintenance;
    },
    /** Revoke automatic starts and retry timers for every site. */
    cancelAll(): void {
      ctx.disposed = true;
      for (const siteDir of ctx.states.keys()) cancel({ ctx, siteDir });
    },
  };
}

export { cancel, createLifecycleApi, createSiteLifecycleCtx, notePresence, siteFailureDetails, stateFor, startSite, manualStart };
export type { LifecycleDeps, OpenSiteEntry, SiteLifecycleCtx, SiteLifecycleOptions, SiteRuntime };

/** Bind the production fleet pass without owning its interval or the site's retry policy. */
export function createSiteMaintenanceTick(
  { sample, maintain, reporter }: {
    sample: () => Promise<ResourcesSnapshot>;
    maintain: (required: { snapshot: ResourcesSnapshot }) => Promise<void> | undefined;
    reporter: Pick<ErrorReporter, "record">;
  },
  _optional = {},
): () => Promise<void> {
  return async () => {
    try { await maintain({ snapshot: await sample() }); }
    catch (error) {
      reporter.record({ error, operation: "desktop.site-maintenance", step: "Check running sites" });
    }
  };
}

/** The supervisor already removed the live entry. Clear its preview and persistent row first. */
export function bindDesktopSiteExit<E extends { server: { pid?: number } }>(
  { cancelPreview, stopPreview, removeRegistryRow, isQuitting, onExit, reporter, warn }: {
    cancelPreview: (required: { siteDir: string }) => void;
    stopPreview: (required: { siteDir: string }) => void;
    removeRegistryRow: (required: { siteDir: string; pid?: number }) => void;
    isQuitting: () => boolean;
    onExit: (required: { siteDir: string; exit: ChildExit; entry: E; errorId?: string }) => void;
    reporter: Pick<ErrorReporter, "record">;
    warn: (required: { errorId: string }) => void;
  },
  _optional = {},
): (required: { key: string; exit: ChildExit; entry: E }) => void {
  return ({ key: siteDir, exit, entry }) => {
    cancelPreview({ siteDir });
    stopPreview({ siteDir });
    // The PID protects a still-draining predecessor's row for the same site.
    removeRegistryRow({ siteDir, pid: entry.server.pid });
    if (isQuitting()) return;
    const incident = exit.code === SITE_SLEEP_EXIT_CODE ? undefined : recordSiteServerExit({ exit, reporter });
    onExit({ siteDir, exit, entry, errorId: incident?.errorId });
    if (incident) warn(incident);
  };
}

function recordSiteServerExit(
  { exit, reporter }: { exit: ChildExit; reporter: Pick<ErrorReporter, "record"> },
  _optional = {},
): { errorId: string } {
  return reporter.record({ error: new Error("Site server exited"), operation: "desktop.server_exit", step: "Observe site server exit" }, {
    attributes: {
      ...(exit.code === null ? {} : { exitCode: exit.code }),
      ...(exit.signal === null ? {} : { exitSignal: exit.signal }),
    },
  });
}

type PowerRecord = Pick<SiteRecord, "status"> & Partial<Pick<SiteRecord, "folderMissing" | "externalUrl">>;
type PowerPorts<RecordType extends PowerRecord> = {
  serializer: ProjectIpcDeps["serializer"];
  read(required: { id: string }): RecordType;
  retainRestartWindow?(required: { id: string }, optional?: {}): (() => void) | undefined;
  start(required: { id: string }): Promise<unknown>;
  stop(required: { id: string }, optional?: { externalStop: { confirmedUrl?: string } }): Promise<unknown>;
};
interface SitePowerOptions {
  assertCurrent?: () => void;
}
export interface DesktopSitePower<RecordType extends PowerRecord = SiteRecord> {
  act(required: SitePowerInput, optional?: SitePowerOptions): Promise<RecordType>;
  receipt(required: { id: string; operationId: string }, optional?: {}): SitePowerReceipt | undefined;
}

function assertPowerAllowed({ input, site }: {
  input: SitePowerInput; site: PowerRecord;
}, _optional = {}): void {
  if (input.expectedState !== undefined && input.expectedState !== site.status) {
    throw new SitePowerRefusal({ guidance: "The site changed state. Read its current state and choose the action again." });
  }
  if (requiresExternalConfirmation({ input, site })) {
    throw new SitePowerRefusal({ guidance: "Another process serves this site. Use the Stop confirmation in Projects." });
  }
  if (!isPowerActionAvailable({ action: input.action, site })) {
    throw new SitePowerRefusal({ guidance: "That power action is unavailable in the site's current state. Check the site in Projects." });
  }
}

function isPowerActionAvailable({ action, site }: {
  action: SitePowerInput["action"]; site: PowerRecord;
}, _optional = {}): boolean {
  if (site.folderMissing && action !== "stop") return false;
  return action === "start" ? ["stopped", "failed", "sleeping"].includes(site.status) : site.status === "running";
}

function requiresExternalConfirmation({ input, site }: {
  input: SitePowerInput; site: PowerRecord;
}, _optional = {}): boolean {
  if (!site.externalUrl || input.action === "start") return false;
  return input.action === "restart" || input.confirmedExternalUrl !== site.externalUrl;
}

async function executeSitePower<RecordType extends PowerRecord>(
  { input, ports }: { input: SitePowerInput; ports: PowerPorts<RecordType> },
  options: SitePowerOptions = {},
): Promise<RecordType> {
  return await ports.serializer.run({ key: input.id, fn: async () => {
    options.assertCurrent?.();
    assertPowerAllowed({ input, site: ports.read({ id: input.id }) });
    await applySitePower({ input, ports }, options);
    return ports.read({ id: input.id });
  } });
}

async function applySitePower<RecordType extends PowerRecord>(
  { input, ports }: { input: SitePowerInput; ports: PowerPorts<RecordType> },
  options: SitePowerOptions = {},
): Promise<void> {
  if (input.action === "restart") {
    const releaseWindow = ports.retainRestartWindow?.({ id: input.id });
    try {
      await ports.stop({ id: input.id }, { externalStop: {} });
      options.assertCurrent?.();
      assertPowerAllowed({ input: { id: input.id, action: "start" }, site: ports.read({ id: input.id }) });
      await ports.start({ id: input.id });
    } finally {
      releaseWindow?.();
    }
    return;
  }
  if (input.action === "stop") {
    await ports.stop({ id: input.id }, { externalStop: { confirmedUrl: input.confirmedExternalUrl } });
    return;
  }
  await ports.start({ id: input.id });
}

/** Keep receipts in main because the caller's own server can exit before it receives the reply.
 * The operation id is chosen by the caller so it can look up an interrupted result. */
export function createSitePower<RecordType extends PowerRecord>(ports: PowerPorts<RecordType>, _options = {}): DesktopSitePower<RecordType> {
  const receipts = new Map<string, SitePowerReceipt>();
  const keyFor = ({ id, operationId }: { id: string; operationId: string }) => JSON.stringify([id, operationId]);
  return {
    receipt: (input, _optional = {}) => receipts.get(keyFor(input)),
    async act(input, options = {}) {
      const { operationId, action } = input;
      if (operationId === undefined) return executeSitePower({ input, ports }, options);
      const key = keyFor({ id: input.id, operationId });
      if (receipts.has(key)) throw new SitePowerRefusal({ guidance: "This operation already has a receipt. Read it before issuing another power action." });
      // Completed receipts are expendable. A pending operation must remain reconcilable.
      if (receipts.size >= 128) {
        const settled = [...receipts].find(([, receipt]) => receipt.outcome !== "pending");
        if (!settled) throw new SitePowerRefusal({ guidance: "Wait for a desktop power operation to settle before issuing another." });
        receipts.delete(settled[0]);
      }
      receipts.set(key, { operationId, action, outcome: "pending" });
      try {
        const record = await executeSitePower({ input, ports }, options);
        receipts.set(key, { operationId, action, outcome: "completed", observedState: record.status });
        return record;
      } catch (error) {
        const observedState = readFailedPowerState({ input, ports });
        receipts.set(key, { operationId, action, outcome: "failed", observedState,
          guidance: error instanceof SitePowerRefusal ? error.guidance : "Check the site in Projects before retrying the power action." });
        throw error;
      }
    },
  };
}

function readFailedPowerState({ input, ports }: {
  input: SitePowerInput; ports: Pick<PowerPorts<PowerRecord>, "read">;
}, _optional = {}): SiteLifecycleStatus | undefined {
  return orFallbackSync<SiteLifecycleStatus | undefined>({
    work: () => ports.read({ id: input.id }).status, fallback: undefined, step: "Read failed site power state",
  });
}
