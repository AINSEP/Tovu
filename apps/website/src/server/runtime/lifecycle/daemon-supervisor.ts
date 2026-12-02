import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
/**
 * Tovu daemon wiring over @jini-ai/sidecar/supervisor and its /node process adapter.
 * Tovu owns environment,
 * workspace identity, readiness, log wording and process signal handlers; Jini owns retries,
 * single-flight replacement, terminal shutdown and production process-tree cleanup.
 *
 * Keep this assembly separate from the entrypoint, whose module-load boot prevents direct
 * unit imports. Register signals once in the singleton wrapper: installing them per respawn
 * would accumulate process listeners. Terminal shutdown must refuse manual recovery, while
 * a tripped crash cap must permit it. On-demand recovery also covers missing-script spawn
 * failures and old trips; the host's 30s cooldown prevents request traffic from becoming a
 * respawn storm. The package publishes each child synchronously to keep recovery single-flight.
 *
 * Identity proof before killing: daemon argv carries --workspace so a future reconciler
 * can verify an instance from its live command line, without reading an environment dump
 * that might expose secrets. Registry ownership and production tree cleanup belong to the
 * Node adapter; this host supplies the site-scoped registry path and launch identity.
 */
import { createProcessControlPort, nodeCommandShell } from "@jini-ai/node-adapters/process";
import { listProcessSnapshots, stopProcesses, waitForProcessExit } from "@jini-ai/platform/process";
import { isDaemonLifecycleLogQuiet } from "./daemon-lifecycle-log.js";
import { currentAgentDaemonToken, currentToolExecToken, TOOL_EXEC_TOKEN_ENV_VAR, AGENT_DAEMON_TOKEN_ENV_VAR } from "#src/assistant/daemon-access";
import { STARTUP_SECRET_KEYS, DESKTOP_AGENT_SERVICE_ENV } from '@tovu/contracts/startup-secret-keys';
import { execFileSync } from "node:child_process";
import {
  createNodeDaemonProcessAdapter,
  createNodeSupervisorScheduler,
  type NodeDaemonProcessOptions,
  createNodeIpcChannel,
  type NodeIpcPeer,
  splitNodeStartupSecrets,
} from "@jini-ai/sidecar/supervisor/node";
import { daemonConnection, siteIdleStopReply, daemonControlRequest } from "@tovu/contracts/daemon-connection";
import { delegatedAssistantDaemonConnection, resetAssistantDaemonConnectionForTests, setAssistantDaemonConnection } from "./assistant-daemon-connection.js";
import { createDaemonSupervisor as createSidecarSupervisor } from "@jini-ai/sidecar/supervisor";
import type { DaemonSupervisorRequired, DaemonSupervisorState, SpawnedDaemonProcess as SidecarDaemonProcess, SupervisorScheduler } from "@jini-ai/sidecar/supervisor";
import path from "node:path";
import { redactTovuLocalText } from "@tovu/contracts/diagnostics-redaction";
import { createRedactedOutputSink } from "@jini-ai/diagnostics/console-tee";

import { clearAssistantDaemonFailure, recordAssistantDaemonFailure } from "./readiness-state.js";
import { getAgentDaemonPortForSpawnEnv, refreshAgentDaemonPort } from "./agent-daemon-port.js";
import { createAssistantDaemonRegistry, readPreviousAssistantDaemon } from "./assistant-daemon-registry.js";
import { AGENT_DAEMON_EXIT_CODE } from "@tovu/contracts/daemon-exit-codes";
import { createRespawnPolicy } from "#src/assistant/index";
import type { RespawnDecision, RespawnPolicy } from "@jini-ai/sidecar/respawn-policy";

/** Platform's process functions behind core's port (node-adapters takes them injected). */
const nodeProcessControl = createProcessControlPort({ functions: { listProcessSnapshots, stopProcesses, waitForProcessExit } });

/**
 * The minimal shape this module needs from a spawned daemon process. Node's real `ChildProcess`
 * satisfies this structurally with no adapter needed; tests pass a lightweight `EventEmitter`-based
 * double instead so no real OS process is ever spawned in a unit test (see this file's own test).
 */
export interface SpawnedDaemonProcess {
  // Optional, matching Node's own `ChildProcess.pid` shape exactly (not `pid: number | undefined`)
  // — a required property typed `T | undefined` and an optional `pid?: T` are NOT structurally
  // interchangeable to the type checker, and the real `spawn()` return value only satisfies the
  // optional form.
  readonly pid?: number;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface DaemonSupervisorDeps {
  /** Caller-owned Node child factory. The production singleton uses Jini's Node adapter instead. */
  spawnDaemonProcess: () => SpawnedDaemonProcess;
  readiness?: DaemonSupervisorRequired["readiness"];
  /** Defaults to a fresh {@link createRespawnPolicy} instance with production settings — pass an
   *  override in tests to shrink the backoff/cap thresholds so retries happen in milliseconds. */
  policy?: RespawnPolicy;
  /** Timer port for the package retry loop; defaults to the Node scheduler. */
  scheduler?: SupervisorScheduler;
  /** Only used to compose human-readable failure messages. Defaults to
   *  `JINI_AGENT_DAEMON_PORT ?? "4319"`, matching what the daemon itself resolves
   *  (`agent-daemon-server.ts`). */
  daemonPort?: string;
  /** Injectable clock for `ensureStarted()`'s cooldown — real `Date.now` in production, a
   *  controllable fake in tests. */
  now?: () => number;
  /** Minimum interval between two `ensureStarted()`-triggered re-arms when nothing is currently
   *  running or scheduled (see this file's own header). Defaults to 30s, matching the backoff
   *  ladder's own cap — traffic-driven and time-driven retries then share one worst-case ceiling. */
  onDemandCooldownMs?: number;
  /** Platform for the injected Node-child termination seam. */
  // The platform seam makes the Windows tree-kill branch assertable on any test host.
  platform?: NodeJS.Platform;
  /** win32-only tree-kill for the injected Node-child seam instead of the POSIX process-group signal
   *  (`process.kill(-pid, "SIGTERM")`), which Windows has no equivalent for. Defaults to
   *  {@link taskkillTree} (`taskkill /pid <pid> /T /F`); never called on POSIX. */
  killTree?: (required: { pid: number }, optional?: Record<string, never>) => void;
  /** When `true`, the ROUTINE lifecycle lines — the first spawn and a deliberate (shutdown/restart)
   *  exit — are not printed; an unexpected exit and every respawn still are, since those are what an
   *  operator correlates a dead chat against. Defaults to {@link isDaemonLifecycleLogQuiet} (`TOVU_DAEMON_LIFECYCLE_LOG=off`),
   *  which `npm start` (`development/scripts/start.mjs`) sets so its output is one URL line. */
  quietRoutineLifecycle?: boolean;
  /** Where lifecycle breadcrumbs go. Defaults to `console.log`; injected in tests. */
  log?: (line: string) => void;
}

/** Returned by both `restart()` and `ensureStarted()` — `reason` is present only when `ok` is
 *  `false`. */
export interface DaemonSupervisorActionResult {
  ok: boolean;
  reason?: string;
}

export interface DaemonSupervisor {
  getState(): DaemonSupervisorState;
  markParking(required: { pid: number }, optional?: Record<string, never>): void;
  /** Perform the first spawn attempt. Call exactly once per supervisor instance. */
  start(): void;
  isReady(): boolean;
  ensureReady(required: Record<string, never>, optional?: { signal?: AbortSignal }): Promise<void>;
  /**
   * The manual restart seam — the piece that answers "a human's not gonna know how to restart a
   * Node process": clears the respawn policy, cancels any pending scheduled retry, and spawns a
   * replacement daemon, regardless of whether the crash-loop cap had tripped. If a daemon process
   * is still alive, it is killed first and the replacement is spawned only after it actually
   * exits — spawning immediately alongside a still-live daemon would just collide on the same
   * port and fail with the exact EADDRINUSE this supervisor otherwise guards against.
   *
   * Refuses with `{ ok: false, reason: "shutting down" }` once `shutdown()` has run — a manual
   * restart racing the process's own SIGTERM-driven teardown must never resurrect a daemon the
   * process is actively trying to kill. See this file's own header for the terminating-vs-tripped
   * distinction.
   */
  restart(): DaemonSupervisorActionResult;
  /**
   * The on-demand/lazy-start seam — see this file's own header for why automatic respawn alone
   * does not cover every case this closes (a daemon that never started, or a cap that tripped long
   * before anyone showed up). Single-flight and cooldown-guarded; safe to call from a hot request
   * path. Refuses the same way `restart()` does once `shutdown()` has run.
   */
  ensureStarted(): DaemonSupervisorActionResult;
  /** Deliberate shutdown: stops any future automatic respawn AND any future `restart()`/
   *  `ensureStarted()` call, cancels a pending scheduled retry, and kills the currently-running
   *  daemon (process-group kill, falling back to the direct child). Safe to call even when no
   *  daemon is currently running. */
  shutdown(): void;
}

/**
 * Default Windows tree-kill for the caller-owned Node-child seam; production tree-stop is Jini's.
 * Windows has no POSIX process groups. Killing only the npx/tsx launcher would orphan the
 * daemon beneath it, so taskkill /T walks its descendants instead.
 *
 * @param pid the child's own pid (never negated — there is no process-group id to negate on win32).
 * @complexity One OS command; the OS walks the process tree.
 */
function taskkillTree({ pid }: { pid: number }, _optional = {}): void {
  const executable = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  execFileSync(executable, ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
}

/** Same reasoning `index.ts` used for EADDRINUSE specifically: naming the real cause here is what
 *  turns an unexplained "exited unexpectedly (code 1)" into something an operator can act on. */
function computeExitReasonCode({ code, signal, daemonPort }: { code: number | null; signal: NodeJS.Signals | null; daemonPort: string }, _optional = {}): string {
  if (code === AGENT_DAEMON_EXIT_CODE.PORT_IN_USE) {
    return `agent daemon could not bind 127.0.0.1:${daemonPort} — address already in use`;
  }
  return `agent daemon exited unexpectedly (code ${code}, signal ${signal ?? "none"})`;
}

/** Tovu's final readiness wording distinguishes repeated bind failures from general crash loops. */
function buildGiveUpReasonCode({ decision, lastReasonCode, daemonPort }: { decision: Extract<RespawnDecision, { action: "give-up" }>; lastReasonCode: string; daemonPort: string }, _optional = {}): string {
  if (decision.kind === "port-conflict") {
    return (
      `gave up after ${decision.attempts} attempts trying to bind 127.0.0.1:${daemonPort} — likely a zombie ` +
      `process still holding the port; find it with \`lsof -ti :${daemonPort} -sTCP:LISTEN\`, stop it, then use ` +
      `the manual restart to try again`
    );
  }
  return `gave up after ${decision.attempts} attempts in ${Math.round(decision.windowMs / 1000)}s: ${lastReasonCode}`;
}

/**
 * Translate a host Node child (including existing injected doubles) into Jini's process port.
 * @complexity O(1) wrapping; subscriptions and signals delegate directly to the child.
 */
function adaptDaemonProcess({ child }: { child: SpawnedDaemonProcess }): SidecarDaemonProcess {
  return {
    get pid() { return child.pid; },
    on(input) {
      if (input.event === "exit") child.on("exit", (code, signal) => input.listener({ code, signal }));
      else child.on("error", (error) => input.listener({ error }));
    },
    kill(_required, { signal } = {}) { return child.kill(signal); },
  };
}

/** Bind the package's spawn-failure wording to Tovu's existing readiness message. */
function formatFailureReason({ reason }: { reason: string }, _optional = {}): string {
  const prefix = "failed to start daemon: ";
  if (reason.startsWith(prefix)) {
    return `failed to start the agent daemon — the assistant will be unavailable: ${reason.slice(prefix.length)}`;
  }
  return reason;
}

type DaemonProcessPorts = Pick<DaemonSupervisorRequired, "spawnDaemonProcess" | "terminateProcess">;
interface DaemonHostLifecycle {
  readDaemonPort?: () => string | undefined;
  onParked?: () => void;
}
type DaemonHostOptions = Omit<DaemonSupervisorDeps, "spawnDaemonProcess"> & DaemonHostLifecycle;

/** Preparation follows the child's exit even when routine lifecycle logging is disabled. */
function daemonSpawnWithParking({ spawn, onParked }: {
  spawn: DaemonProcessPorts["spawnDaemonProcess"]; onParked?: () => void;
}, _optional = {}): DaemonProcessPorts["spawnDaemonProcess"] {
  return () => {
    const child = spawn();
    child.on({ event: "exit", listener: ({ code }) => {
      if (code === AGENT_DAEMON_EXIT_CODE.IDLE_PARK) onParked?.();
    } });
    return child;
  };
}

/**
 * Supply Tovu's readiness and wording ports to Jini's supervisor without reproducing its state.
 * @param ports Explicit spawn and termination effects, owned by the host assembly.
 * @param options Tovu clock, retry profile, cooldown, scheduler and log settings.
 * @returns Lifecycle methods with Tovu's existing action-result wording.
 * @throws RangeError for invalid retry/cooldown budgets.
 * @complexity O(1) assembly/event formatting, excluding the injected policy and process ports.
 */
function bindDaemonSupervisor(ports: DaemonProcessPorts, options: DaemonHostOptions = {}): DaemonSupervisor {
  const clock = options.now ?? Date.now;
  const daemonPort = () => options.readDaemonPort?.() ?? options.daemonPort ?? process.env.JINI_AGENT_DAEMON_PORT ?? "4319";
  const log = options.log ?? ((line: string) => console.log(line));
  const supervisor = createSidecarSupervisor({
    ...ports,
    spawnDaemonProcess: daemonSpawnWithParking({ spawn: ports.spawnDaemonProcess, onParked: options.onParked }),
    readiness: options.readiness,
    policy: options.policy ?? createRespawnPolicy({ now: clock }),
    now: clock,
    scheduler: options.scheduler ?? createNodeSupervisorScheduler({}),
    classifyExit: ({ code, signal }) => ({
      isPortConflict: code === AGENT_DAEMON_EXIT_CODE.PORT_IN_USE,
      reason: computeExitReasonCode({ code, signal, daemonPort: daemonPort() }),
    }),
    failureReporter: {
      clear: clearAssistantDaemonFailure,
      record: ({ reason }) => recordAssistantDaemonFailure({ reasonCode: formatFailureReason({ reason }) }),
    },
    logger: daemonSupervisorLogger(log),
  }, {
    parkedExitCodes: [AGENT_DAEMON_EXIT_CODE.IDLE_PARK],
    onDemandCooldownMs: options.onDemandCooldownMs ?? 30_000,
    quietRoutineLifecycle: options.quietRoutineLifecycle ?? isDaemonLifecycleLogQuiet(),
    formatGiveUp: ({ decision, lastReason }) => buildGiveUpReasonCode({ decision, lastReasonCode: lastReason, daemonPort: daemonPort() }),
  });
  return {
    ...supervisor,
    ensureStarted() {
      const result = supervisor.ensureStarted();
      if (result.reason === "cooling down before trying again") {
        return { ok: false, reason: "an on-demand restart was already attempted recently — cooling down before trying again" };
      }
      return result;
    },
  };
}

/**
 * Keep the existing injected Node-child seam for host callers and lifecycle tests.
 * Production uses Jini's complete Node process-tree adapter below; this seam keeps the caller's
 * platform/tree-kill port and translates subscriptions rather than owning any retry state.
 * @param deps Host child factory and optional policy/platform/log settings.
 * @returns A package supervisor bound to the existing host ports.
 * @complexity O(1) assembly, excluding injected ports and retry-window pruning.
 */
export function createDaemonSupervisor(deps: DaemonSupervisorDeps & DaemonHostLifecycle, _optional = {}): DaemonSupervisor {
  const platform = deps.platform ?? process.platform;
  const killTree = deps.killTree ?? taskkillTree;
  return bindDaemonSupervisor({
    spawnDaemonProcess: () => adaptDaemonProcess({ child: deps.spawnDaemonProcess() }),
    terminateProcess({ child }) {
      if (child.pid === undefined) return;
      try {
        if (platform === "win32") killTree({ pid: child.pid });
        else process.kill(-child.pid, "SIGTERM");
      } catch {
        try { child.kill({}, { signal: "SIGTERM" }); } catch { /* already gone */ }
      }
    },
  }, deps);
}

/**
 * Resolves the daemon's own script path the same way `index.ts`'s original code did — by
 * swapping this file's extension — so the same code path launches `agent-daemon-server.ts` under
 * `tsx` in dev and the compiled `agent-daemon-server.js` under plain `node` in a built `dist/`.
 *
 * NOT co-located any more: this file lives in `server/runtime/lifecycle/` (runtime-infrastructure
 * concern), while `agent-daemon-server.ts` moved to `server/inbound/assistant/` (inbound-HTTP-surface
 * concern) in the same `src/server/` split that separated them — a same-directory `path.join` here
 * silently resolved to a nonexistent file the moment that split landed (masked until something
 * actually spawned the daemon and hit `ERR_MODULE_NOT_FOUND`, since nothing type-checks a runtime
 * string path). The `../../inbound/assistant/` offset is symmetric in both trees: `tsc`'s `rootDir`
 * mirrors this whole `server/` subtree unchanged, so `runtime/lifecycle/` -> `inbound/assistant/` is
 * the same two-up-two-down hop under `tsx` and under compiled `dist/`.
 */
export function resolveDaemonScriptPath(): string {
  const isCompiled = import.meta.filename.endsWith(".js");
  return path.join(
    import.meta.dirname,
    "../../inbound/assistant",
    isCompiled ? "agent-daemon-server.js" : "agent-daemon-server.ts",
  );
}

/** Host-owned site/workspace identity supplied consistently across daemon respawns. */
export interface DaemonSpawnEnvInput {
  workspaceId: string;
  /** Actual bound site listener, including TLS and an OS-allocated port. */
  siteApiOrigin?: string;
  /** Authenticated internal loopback listener; separate from the public LAN origin. */
  siteCallbackOrigin?: string;
  /** This process's own already-resolved site root (`deps.ts`'s `siteDir()` for `index.ts`, or the
   *  CLI's `<dir>` argument for `cli/commands/serve.ts`) — see {@link buildDaemonSpawnEnvOverrides}. */
  siteDir: string;
  daemonPortOverride: string | undefined;
  /** A PGlite site's owner socket (`SiteStore.pgliteSocketPath`), passed as `TOVU_PG_SOCKET` so the
   *  daemon, a store client, connects to the socket this process serves. Absent on SQLite/Postgres. */
  pgSocketPath?: string;
}

/**
 * Builds the env overrides layered onto `process.env` for every daemon spawn. Pure — no `spawn()`
 * call — specifically so the "does the child agree with the parent" invariant can be asserted
 * directly against `resolveSiteRoot()` in a test, without spawning a real process.
 *
 * `TOVU_SITE_DIR` (2026-08-29 follow-up fix): the child previously inherited only `process.env`
 * unchanged, so it resolved its OWN site via `resolveSiteRoot()`'s cwd-relative fallback
 * (`<cwd>/sites/tovu-dev`) — agreeing with the parent only by the accident of sharing its cwd. Two
 * confirmed live failures: Tovu-Runner's cwd has no `sites/tovu-dev` at all (crash-loop), and this
 * repo's own root DOES have one as a fixture, so a `tovu serve <other-dir>` run from here bound its
 * port cleanly while silently attached to the WRONG site's database — the exact wrong-site-data
 * hazard the original port fix closed, just moved one layer down. Omitted (not overridden) whenever
 * the parent's own env already pins `TOVU_SITE_DIR`, same "explicit always wins" discipline as the
 * port override below; `TOVU_CONTENT_DB`/`TOVU_MEDIA_UPLOADS_DIR`/`TOVU_THEMES_DIR` are untouched by
 * this function, so each keeps overriding its own subpath independently regardless (`deps.ts`'s own
 * `?? join(siteDir(), ...)` precedence never even consults `siteDir()` once its own var is set).
 *
 * @complexity O(1).
 */
export function buildDaemonSpawnEnvOverrides(input: DaemonSpawnEnvInput): NodeJS.ProcessEnv {
  return {
    TOVU_WORKSPACE: input.workspaceId,
    TOVU_PARENT_PID: String(process.pid),
    ...(input.siteApiOrigin === undefined ? {} : { TOVU_SITE_LISTENER_ORIGIN: input.siteApiOrigin }),
    TOVU_SITE_CALLBACK_ORIGIN: input.siteCallbackOrigin ?? input.siteApiOrigin,
    // Self-allocation fix (2026-08-28): when neither `JINI_AGENT_DAEMON_URL` nor
    // `JINI_AGENT_DAEMON_PORT` was set, `agent-daemon-port.ts` picked a free port for THIS process
    // — the child would otherwise fall back to its own module-scope default (4319,
    // `agent-daemon-server.ts:133`) and bind somewhere the proxy above never asked it to listen.
    ...(input.daemonPortOverride !== undefined ? { JINI_AGENT_DAEMON_PORT: input.daemonPortOverride } : {}),
    ...(process.env.TOVU_SITE_DIR === undefined ? { TOVU_SITE_DIR: input.siteDir } : {}),
    ...(input.pgSocketPath !== undefined ? { TOVU_PG_SOCKET: input.pgSocketPath } : {}),
  };
}

/**
 * Builds the daemon child's own argv — split out of {@link createRealDaemonProcessPorts} so the
 * discriminating `--workspace <id>` token (see this file's own header, "identity proof before
 * killing") is directly assertable without spawning a real process.
 *
 * The token is inert to the daemon itself: `agent-daemon-server.ts` reads its workspace from
 * `TOVU_WORKSPACE` (`buildDaemonSpawnEnvOverrides`) and never inspects `process.argv` at all
 * (confirmed — no `process.argv` reference anywhere in that file), so appending it changes nothing
 * about how the daemon behaves. Its only job is to give a FUTURE reconciler something to prove
 * identity against, the same way `tovu-server.cjs` already proves a `tovu serve` child's identity
 * from its own `<siteDir> --port <n>` argv — before this token, the daemon's argv was byte-identical
 * across every instance (`[daemonPath]`/`["tsx", daemonPath]`), so an argv-substring proof like
 * Tovu-Runner's `isProjectSidecar` had nothing to match against.
 *
 * @complexity O(1).
 */
export function buildDaemonSpawnArgs(input: { daemonPath: string; workspaceId: string }): string[] {
  return ["--optimize-for-size", input.daemonPath, "--workspace", input.workspaceId];
}

/**
 * Proves a live process's argv still belongs to `workspaceId` — an argv-substring match, the same
 * technique as Tovu-Runner's `isProjectSidecar` (`project-provisioner.ts:701-716`), adapted to a seam
 * that has nowhere yet to persist a daemon pid across a restart (see this file's own header). Pure
 * and synchronous: the caller supplies the live command line (e.g. from `ps -o command=`), never an
 * env dump — reading a child's environment via `ps eww`/`pgrep -fl` is banned in this codebase
 * because both can leak another process's live secrets.
 *
 * Checks the token's trailing boundary, not a bare `.includes()`: `--workspace workspace-70` would
 * otherwise satisfy a look-up for `workspace-7` too (a plain substring match), misidentifying a pid
 * that legitimately belongs to a different, similarly-prefixed workspace id.
 *
 * @complexity O(1) — one indexOf plus one boundary check.
 */
export function isDaemonProcessForWorkspace({ commandLine, workspaceId }: { commandLine: string; workspaceId: string }, _optional = {}): boolean {
  const token = `--workspace ${workspaceId}`;
  const start = commandLine.indexOf(token);
  if (start === -1) return false;
  const boundaryIndex = start + token.length;
  return boundaryIndex === commandLine.length || /\s/.test(commandLine[boundaryIndex]);
}

/**
 * Bind current Tovu launch settings to the package Node adapter. Each spawn gets a fresh env
 * snapshot, while its registry stays scoped to the resolved site for the whole supervisor boot.
 * The daemon must write this record only after listening (r15 entrypoint wiring).
 * Jini's writer fsyncs the file and directory and preserves destination mode; a directory-sync
 * rejection can occur after replacement is visible. Publication errors belong to that child
 * boot path, rather than triggering a second write here before the daemon has bound its port.
 * @param input Workspace, resolved site, proxy port and optional PGlite socket.
 * @param optional Native spawn and output ports for direct tests; each child gets fresh redacting sinks.
 * @returns Process ports; construction never starts a process or writes a registry record.
 * @complexity O(e) environment copying per spawn for e variables; package tree-stop is O(p) processes.
 */
export function createRealDaemonProcessPorts(input: DaemonSpawnEnvInput, optional: Pick<NodeDaemonProcessOptions, "spawn" | "stdout" | "stderr"> = {}): DaemonProcessPorts {
  const daemonPath = resolveDaemonScriptPath();
  const args = buildDaemonSpawnArgs({ daemonPath, workspaceId: input.workspaceId });
  // The local host must prove a detached daemon still belongs to this API before reaping a cached PID.
  if (process.env.TOVU_LOCAL_SITE_OWNER_PID) args.push(`--local-site-api-pid=${process.pid}`);
  const { registryPath, registry } = createAssistantDaemonRegistry({ siteDir: input.siteDir }, {});
  function createProcessAdapter() {
    const isCompiled = daemonPath.endsWith(".js");
    const launch = splitNodeStartupSecrets({ env: {
      ...process.env, ...buildDaemonSpawnEnvOverrides(input),
      [AGENT_DAEMON_TOKEN_ENV_VAR]: currentAgentDaemonToken({}, {}),
      [TOOL_EXEC_TOKEN_ENV_VAR]: currentToolExecToken({}, {}),
    }, keys: STARTUP_SECRET_KEYS });
    // Native page capture belongs to site tools, which execute in the server (ADR-070).
    delete launch.secrets.JINI_DESKTOP_RENDER_TOKEN;
    return createNodeDaemonProcessAdapter({
      command: process.execPath,
      process: nodeProcessControl, commandShell: nodeCommandShell({ env: process.env }),
      // Preload awaits pruning before tsx starts; keep the supervisor's synchronous child contract.
      // `--import tsx` instead of `tsx/cli`: the CLI relaunches a second node, one more process per site.
      // Every --import is a file URL; a bare `C:\` path is read as a URL scheme on Windows.
      args: isCompiled ? args : ["--import",
        new URL("../../../../../../development/scripts/prune-tsx-cache.mjs?prune", import.meta.url).href,
        // tsx is a devDependency, so its loader is registered from a dev script, never resolved here.
        "--import", new URL("../../../../../../development/scripts/dev-tsx-loader.mjs", import.meta.url).href,
        "--import", new URL("../../../../../../development/scripts/dev-source-maps-off.mjs", import.meta.url).href,
        ...args],
      cwd: process.cwd(),
      // Every respawn binds the same workspace and parent pid (D10/watchdog contract),
      // while refreshing process.env so repaired launch configuration can take effect.
      env: {
        ...launch.env,
        TOVU_AGENT_DAEMON_STANDALONE: '1',
        TOVU_AGENT_DAEMON_REGISTRY_PATH: registryPath,
      },
      registry,
    }, { ...optional, startupSecrets: launch.secrets,
      stdout: createRedactedOutputSink({ sink: optional.stdout ?? process.stdout,
        redact: redactTovuLocalText }),
      stderr: createRedactedOutputSink({ sink: optional.stderr ?? process.stderr,
        redact: redactTovuLocalText }),
      platform: process.platform,
    });
  }
  // Termination uses the same registry identity; launch env is refreshed only when spawning.
  const cleanupAdapter = createProcessAdapter();
  return {
    spawnDaemonProcess: () => createProcessAdapter().spawnDaemonProcess(),
    terminateProcess: ({ child }) => {
      daemonStopWork = cleanupAdapter.terminateProcess({ child });
      return daemonStopWork;
    },
  };
}

// Module-singleton wrapper: the only place in this file that touches real process.on.
// Boot registers without spawning; restart and demand callers share the readiness-gated lifecycle.
let singleton: DaemonSupervisor | undefined;
let delegated: { ready(): Promise<void>; isReady(): boolean; parking(required: { pid: number }, optional?: Record<string, never>): void; stop(): Promise<void> } | undefined;
let idleStopHook: (() => Promise<{ idle: boolean }>) | undefined;

/** Serving composition alone registers idle authority. No hook (exports/local-only boots) is busy.
 * @complexity O(1); retains one process-owned callback, cleared by the lifecycle test reset.
 */
export function registerSiteIdleStopHook({ stopIfIdle }: { stopIfIdle: () => Promise<{ idle: boolean }> }, _options = {}): void {
  idleStopHook = stopIfIdle;
}

/** The serving hook is an adapter boundary: rejection and invalid replies must never stop a site. */
async function stopSiteIfIdle(): Promise<{ idle: boolean }> {
  try { return siteIdleStopReply.parse(await idleStopHook?.()); }
  catch { return { idle: false }; }
}

let prepareStart: (() => Promise<void>) | undefined;
// The package owns termination; this host only retains its completion for site-store teardown.
let daemonStopWork: Promise<void> = Promise.resolve();

/**
 * Latches shutdown even before the singleton exists. A pending readiness continuation
 * can otherwise start a daemon after shutdown ran, leaving a child no caller will reap.
 * The guard belongs to the shared lifecycle owner, protecting every start/shutdown caller.
 * Set once by shutdownAssistantDaemon and never cleared during a real process lifetime:
 * a process already asked to terminate must never start another daemon.
 */
let shutdownRequested = false;

/**
 * Test-only reset of this module's singleton state (mirrors `resetToolContributorsForTests` /
 * `resetFederatedMcpPresetsForTests` — same "process-wide module state must not leak between
 * `node:test` cases in the same file" convention). No production caller ever needs this: a real
 * process boots once and either starts the daemon or doesn't.
 */
export function resetAssistantDaemonSingletonForTests(): void {
  singleton = undefined;
  idleStopHook = undefined;
  prepareStart = undefined;
  shutdownRequested = false;
  daemonStopWork = Promise.resolve();
  delegated = undefined;
  resetAssistantDaemonConnectionForTests({}, {});
}

export interface StartAssistantDaemonOptions {
  /** Default: the inherited channel when present. False is the existing local fallback path. */
  parentIpc?: NodeIpcPeer | false;
  /** Await API-owned seeders and eligibility before the first demand starts a child. */
  beforeStart?: () => Promise<void>;
  readDiscovery?: () => Promise<{ pid: number; url: string } | null>;
  scheduler?: SupervisorScheduler;
  refreshPort?: () => Promise<void>;
  /**
   * Default `true`: this call registers its own
   * `process.on(SIGINT/SIGTERM/SIGHUP/"exit", ...)` handlers, and the signal handlers call
   * `process.exit(0)` themselves once the daemon is torn down.
   *
   * `cli/commands/serve.ts` passes `false`: that command already owns its own
   * BR-07 graceful-shutdown sequence, registered via `process.once(...)` on the SAME two signals.
   * Node invokes every registered listener for a signal, not just the first — a second listener
   * here calling `process.exit(0)` immediately would race `serve.ts`'s graceful drain (finish the
   * in-flight request, close the db, then exit) and could cut it short before it completes. A
   * caller that opts out this way must call {@link shutdownAssistantDaemon} itself from its own
   * shutdown sequence instead, or the daemon child is leaked as an orphan.
   */
  registerProcessSignalHandlers?: boolean;
  /**
   * Test seam only. Overrides the real {@link createRealDaemonProcessPorts} the module-singleton
   * wrapper otherwise builds internally, so a test can assert whether a spawn attempt happened at
   * all without ever touching `child_process` or spawning a real OS process (this repo's test
   * scripts do not pass `--experimental-test-module-mocks`, so `node:test`'s `mock.module()` is not
   * an available alternative here — see `resolve-test-agent-outcome.ts`'s header for the same
   * constraint). No production caller passes this; mirrors {@link DaemonSupervisorDeps.spawnDaemonProcess}
   * one layer up.
   */
  spawnDaemonProcess?: (input: DaemonSpawnEnvInput) => SpawnedDaemonProcess;
  /** Overrides only the native launch effect, retaining the production argv/env assembly. */
  nativeSpawn?: NodeDaemonProcessOptions["spawn"];
}

/** Bind one site's inherited parent channel; local supervision remains the fallback owner.
 * @complexity O(e) configuration snapshot and O(1) bounded/single-flight control work.
 */
function registerDelegatedDaemon({ input, parent }: {
  input: { workspaceId: string; siteDir: string; pgSocketPath?: string; siteApiOrigin?: string; siteCallbackOrigin?: string }; parent: NodeIpcPeer;
}, options: StartAssistantDaemonOptions = {}): void {
  let ready = false;
  const channel = createNodeIpcChannel({ peer: parent }, { handle: async payload => {
    const notice = daemonControlRequest.parse(payload);
    if (notice.operation === "stopIfIdle") return stopSiteIfIdle();
    if (notice.operation !== "unavailable") throw new Error("unexpected desktop notice");
    if (delegatedAssistantDaemonConnection({}, {})?.pid === notice.pid) ready = false;
    return {};
  } });
  let pending: Promise<void> | undefined;
  const config: { siteId: string; token: string | undefined; env: NodeJS.ProcessEnv } = delegatedDaemonConfig(input);
  // The private credential is a separate IPC field, never inherited by a later CLI child.
  delete config.env[TOOL_EXEC_TOKEN_ENV_VAR];
  delegated = {
    ready() {
      return pending ??= (async () => {
        await options.beforeStart?.();
        if (!config.token) throw new Error("site tool credential is unavailable");
        try {
          const connection = daemonConnection.parse(await channel.request({ payload: { operation: "register", ...config } }, {}));
          if (shutdownRequested) throw new Error("shutting down");
          setAssistantDaemonConnection({ connection }, {}); ready = true;
          clearAssistantDaemonFailure();
        } catch (error) {
          if (!(error instanceof Error) || !/^IPC (disconnected|request timed out|send failed)$/.test(error.message)) throw error;
          console.warn("[daemon-supervisor] desktop connection lost; using local agent supervision");
          channel.dispose({}); delegated = undefined;
          setAssistantDaemonConnection({ connection: undefined }, {});
          startAssistantDaemon(input, { ...options, parentIpc: false, registerProcessSignalHandlers: false });
          await ensureAssistantDaemonReady({}, {});
        }
      })().finally(() => { pending = undefined; });
    },
    isReady: () => ready && parent.connected === true,
    parking({ pid }, _optional = {}) {
      ready = false;
      void channel.request({ payload: { operation: "parking", pid } }, {}).catch((error: unknown) => console.error("[daemon-supervisor] Could not report daemon parking", describeErrorForLog({ err: error })));
    },
    async stop() {
      ready = false;
      try { await channel.request({ payload: { operation: "withdraw", siteId: input.workspaceId } }, {}); }
      finally { channel.dispose({}); setAssistantDaemonConnection({ connection: undefined }, {}); }
    },
  };
  if (options.registerProcessSignalHandlers !== false) {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => { void shutdownAssistantDaemon().finally(() => process.exit(0)); });
  }

}

/**
 * Register the assistant daemon supervisor without spawning for this process boot. Safe to call only once — a second
 * call is ignored (logged, not thrown) rather than silently spawning a second supervisor that
 * would fight the first one for the same port and the same `process.on(signal, ...)` slot.
 */
export function startAssistantDaemon(
  input: { workspaceId: string; siteDir: string; pgSocketPath?: string; siteApiOrigin?: string; siteCallbackOrigin?: string },
  options: StartAssistantDaemonOptions = {},
): void {
  if (shutdownRequested) {
    console.error("[daemon-supervisor] startAssistantDaemon called after shutdownAssistantDaemon() already ran this process boot — refusing to spawn a daemon the process is already tearing down");
    return;
  }

  if (singleton !== undefined || delegated !== undefined) {
    console.error("[daemon-supervisor] startAssistantDaemon called more than once this process boot — ignoring");
    return;
  }

  const parent = delegationParent({ parentIpc: options.parentIpc });
  if (parent) {
    registerDelegatedDaemon({ input, parent }, options);
    return;
  }

  // Both boot paths pre-resolve an origin before createApp. A lazy launch refreshes the released
  // reservation below: a boot-time free port may have been taken hours before first chat.
  // Keep a concrete port because daemon boot snapshots its MCP injection URL before listening.
  // The proxy and child still share this resolver; explicit URL/port precedence is unchanged.
  const daemonPortOverride = getAgentDaemonPortForSpawnEnv();
  const spawnEnv: DaemonSpawnEnvInput = {
    workspaceId: input.workspaceId,
    siteDir: input.siteDir,
    daemonPortOverride,
    pgSocketPath: input.pgSocketPath,
    siteApiOrigin: input.siteApiOrigin,
    siteCallbackOrigin: input.siteCallbackOrigin,
  };
  const preparation = daemonStartPreparation({ spawnEnv, options });
  prepareStart = preparation.prepare;
  const readiness = { isReady: async ({ pid }: { pid: number }): Promise<boolean> => {
    const record = await (options.readDiscovery ?? (() => readPreviousAssistantDaemon({ siteDir: input.siteDir }, {})))();
    return record !== null && record.pid === pid;
  } };
  const supervisor = spawningSupervisor({ spawnEnv, readiness, onParked: preparation.reset }, options);
  singleton = supervisor;
  // Registration is cold. Demand callers await seeders and discovery through ensureReady.

  if (options.registerProcessSignalHandlers === false) return;

  registerDaemonProcessSignals({ supervisor });
}

function registerDaemonProcessSignals({ supervisor }: { supervisor: DaemonSupervisor }, _optional = {}): void {
  // `"exit"` alone is not enough: it does not run when this process is terminated by a signal,
  // which is how a dev server actually dies (Ctrl-C, or `tsx watch` cycling on a file change).
  process.on("exit", () => supervisor.shutdown());
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      supervisor.shutdown();
      process.exit(0);
    });
  }
}

/** A parked child releases its port. Share preparation within a wake, then recheck on the next wake. */
function daemonStartPreparation({ spawnEnv, options }: {
  spawnEnv: DaemonSpawnEnvInput; options: StartAssistantDaemonOptions;
}, _optional = {}) {
  let prepared: Promise<void> | undefined;
  return {
    reset: () => { prepared = undefined; },
    prepare: () => prepared ??= (async () => {
      await options.beforeStart?.();
      await (options.refreshPort ?? refreshAgentDaemonPort)();
      spawnEnv.daemonPortOverride = getAgentDaemonPortForSpawnEnv();
    })().catch((error: unknown) => { prepared = undefined; throw error; }),
  };
}

/** The desktop agent service's inherited IPC parent when this process delegates; false keeps local supervision. */
function delegationParent({ parentIpc }: { parentIpc?: NodeIpcPeer | false }, _optional = {}): NodeIpcPeer | false {
  return parentIpc ?? (process.send && process.env[DESKTOP_AGENT_SERVICE_ENV] === '1' ? process : false);
}

/** The local supervisor over the test spawn seam when given, else over the real process ports. */
function spawningSupervisor(
  { spawnEnv, readiness, onParked }: { spawnEnv: DaemonSpawnEnvInput; readiness: DaemonSupervisorRequired["readiness"]; onParked: () => void },
  options: Pick<StartAssistantDaemonOptions, "spawnDaemonProcess" | "nativeSpawn" | "scheduler"> = {},
): DaemonSupervisor {
  if (options.spawnDaemonProcess !== undefined) {
    const spawnDaemonProcess = options.spawnDaemonProcess;
    return createDaemonSupervisor({
      spawnDaemonProcess: () => spawnDaemonProcess(spawnEnv),
      readDaemonPort: () => spawnEnv.daemonPortOverride,
      onParked,
      readiness,
      scheduler: options.scheduler,
    });
  }
  return bindDaemonSupervisor(createRealDaemonProcessPorts(spawnEnv, { spawn: options.nativeSpawn }), {
    readDaemonPort: () => spawnEnv.daemonPortOverride, onParked, readiness, scheduler: options.scheduler,
  });
}

/**
 * The explicit teardown seam for a caller that opted out of this module's own signal handling (see
 * {@link StartAssistantDaemonOptions.registerProcessSignalHandlers}) — `cli/commands/serve.ts`'s
 * BR-07 shutdown calls this instead. A no-op if the daemon was never started this process boot.
 * @returns The package process-tree stop, including the daemon's graceful database close.
 * @complexity O(1) here; process-tree enumeration and bounded termination belong to Jini.
 */
export function shutdownAssistantDaemon(): Promise<void> {
  // Set unconditionally, BEFORE the `singleton?.shutdown()` no-op-when-absent check below — see
  // `shutdownRequested`'s own doc for why this must latch even when no supervisor exists yet.
  shutdownRequested = true;
  if (delegated) return delegated.stop().catch(error => console.warn(`[daemon-supervisor] desktop scope withdrawal unavailable: ${error instanceof Error ? error.message : String(error)}`));
  singleton?.shutdown();
  return daemonStopWork;
}

export type RestartAssistantDaemonResult = DaemonSupervisorActionResult;

/**
 * The manual restart seam an admin action calls. Returns a result rather than throwing so a route
 * handler can report it back to the caller directly (`{ ok: true }`, or `{ ok: false, reason }` —
 * either because the daemon was never started this boot, or because the process is currently
 * shutting down; see `DaemonSupervisor.restart()`'s own doc for why that second case must refuse).
 */
export function restartAssistantDaemon(): RestartAssistantDaemonResult {
  if (delegated) return ensureAssistantDaemonStarted();
  if (singleton === undefined) {
    return { ok: false, reason: "the assistant daemon was never started this process boot" };
  }
  if (shutdownRequested) return { ok: false, reason: "shutting down" };
  const supervisor = singleton;
  void prepareStart?.().then(async () => { supervisor.restart(); await supervisor.ensureReady({}, {}); }).catch((error: unknown) => recordAssistantDaemonFailure({ reasonCode: String(error) }));
  return { ok: true };
}

export type EnsureAssistantDaemonStartedResult = DaemonSupervisorActionResult;

/**
 * The on-demand/lazy-start seam — see this file's own header for the full rationale. Intended
 * caller: `apps/website/src/server/runtime/composition/modules/assistant.ts`'s daemon-proxy code, at the point it discovers the daemon
 * is unreachable, so a request that needs the assistant can trigger recovery itself instead of the
 * assistant staying down until an operator notices and either restarts Tovu or presses the manual
 * restart action. Single-flight and cooldown-guarded — safe to call on every such request, not
 * just the first one.
 */
export function ensureAssistantDaemonStarted(): EnsureAssistantDaemonStartedResult {
  if (delegated && !shutdownRequested) {
    void delegated.ready().catch((error: unknown) => recordAssistantDaemonFailure({ reasonCode: String(error) }));
    return { ok: true };
  }
  if (singleton === undefined) {
    return { ok: false, reason: "the assistant daemon was never started this process boot" };
  }
  if (shutdownRequested) return { ok: false, reason: "shutting down" };
  const supervisor = singleton;
  void prepareStart?.().then(() => supervisor.ensureReady({}, {})).catch((error: unknown) => recordAssistantDaemonFailure({ reasonCode: String(error) }));
  return { ok: true };
}

/** The shared demand gate: seeders first, then Jini's single-flight 30s discovery deadline.
 * @returns Resolves only for our live child; rejects on shutdown, ineligibility or readiness failure.
 * @complexity O(1) host work; Jini bounds and schedules discovery polling.
 */
export async function ensureAssistantDaemonReady(
  _required: Record<string, never>, { signal }: { signal?: AbortSignal } = {},
): Promise<void> {
  signal?.throwIfAborted();
  if (shutdownRequested) throw new Error("shutting down");
  if (delegated) { await delegated.ready(); return; }
  if (!singleton) throw new Error("the assistant daemon lifecycle is not configured");
  await prepareStart?.();
  signal?.throwIfAborted();
  await singleton.ensureReady({}, { signal });
  // Our identity-matched child is live, so a latch from an earlier slow readiness wait is stale.
  clearAssistantDaemonFailure();
}

/** Passive observers never call ensureStarted: cold page streams and saved roster changes stay cold. */
export function isAssistantDaemonReady(): boolean {
  return delegated?.isReady() ?? singleton?.isReady() ?? false;
}

/** A pre-dispatch park refusal fences stale readiness. Jini waits for the old child's exit;
 * concurrent demand shares its one replacement instead of colliding with the retiring listener.
 * @complexity O(1). No signal or process kill; graceful teardown is already running in the child. */
export function noteAssistantDaemonParking(required: { pid: number }, _optional = {}): void {
  delegated?.parking({ pid: required.pid });
  singleton?.markParking(required, {});
}

function daemonSupervisorLogger(log: (line: string) => void): NonNullable<Parameters<typeof createSidecarSupervisor>[0]["logger"]> {
  return {
      emit(event) {
        if (event.type === "failure") {
          console.error(`[daemon-supervisor] ${formatFailureReason({ reason: event.reason })}`);
          return;
        }
        const at = new Date(event.at).toISOString();
        if (event.type === "spawn") {
          log(`[daemon-supervisor] ${at} spawned agent daemon pid=${event.pid ?? "unknown"}`);
          return;
        }
        if (event.code === AGENT_DAEMON_EXIT_CODE.IDLE_PARK) {
          log(`[daemon-supervisor] ${at} agent daemon pid=${event.pid ?? "unknown"} parked after idle`);
          return;
        }
        log(`[daemon-supervisor] ${at} agent daemon pid=${event.pid ?? "unknown"} exited (code=${String(event.code)}, signal=${String(event.signal)}, deliberate=${event.deliberate}) — any run in flight died with it`);
      },
    };
}

function delegatedDaemonConfig(input: Parameters<typeof registerDelegatedDaemon>[0]["input"]): { siteId: string; token: string | undefined; env: NodeJS.ProcessEnv } {
  return { siteId: input.workspaceId, token: currentToolExecToken(), env: {
    ...process.env, TOVU_SITE_DIR: input.siteDir, TOVU_WORKSPACE: input.workspaceId,
    TOVU_SITE_CALLBACK_ORIGIN: input.siteCallbackOrigin ?? input.siteApiOrigin,
    TOVU_SITE_LISTENER_ORIGIN: input.siteApiOrigin, TOVU_SITE_PROCESS_CWD: process.cwd(),
    ...(input.pgSocketPath ? { TOVU_PG_SOCKET: input.pgSocketPath } : {}),
  } };
}
