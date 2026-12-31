import { bindProcessIncidents } from "./server/runtime/composition/error-reporter.js";
import { bindProcessIncidentReporter } from "./platform/observability/process-incident-reporter.js";
import { processBuildConstants } from "./server/runtime/composition/build-constants.js";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { reportSitesSyncWarning } from "./platform/site-dir/sites-home.js";
import { pinDefaultSiteRoot, ValidationError } from "./platform/site-dir/index.js";
import { claimServingSite, claimSiteRunning } from "./platform/site-dir/site-running.js";
import { setTimeout as sleep } from "node:timers/promises";
import { resumeLocalSitesForHost, shutdownLocalSiteHosts } from "./server/runtime/lifecycle/local-site-host.js";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { resolve as resolvePath } from "node:path";
import { createRouteDeps } from "./server/runtime/composition/app.js";
import { seedMemoryMediaTransform } from "./server/runtime/composition/memory-deps/media-transform.js";
import { createServingApp } from "./server/runtime/composition/serving-app.js";
import { bootLocalOwnerSignIn } from "./server/runtime/boot/local-owner-signin.js";
import { ROUTINES_RELEASE_ENABLED } from "@tovu/contracts/routines";
import { deriveDevScheme, resolveDevTls, resolveDevTlsCertPaths } from "./platform/dev-host/dev-tls.js";
import { createSiteRouteDeps } from "./server/runtime/composition/deps.js";
import { defaultContentDbPath, siteDir } from "./server/runtime/composition/site-paths.js";
import type { SiteStore } from "./server/runtime/composition/open-site-store.js";
import { runProductionReadinessGateOrExit } from "./server/runtime/boot/boot-readiness-gate.js";
import { warnIfNoSiteKeyAtBoot } from "./server/runtime/boot/site-key-boot-notice.js";
import { ensureSiteKeyForBoot } from "./server/runtime/composition/site-key-write-bindings.js";
import { findSiteKeyDependentData } from "./platform/site-dir/site-key-dependent-data.js";
import { completeKeyOnlySiteMeta } from "./platform/site-dir/key-only-site-meta.js";
import { runBootLifecycle } from "./server/runtime/lifecycle/boot-lifecycle.js";
import { buildBootModules, logCriticalBootFailures } from "./server/runtime/boot/bootstrap.js";
import { warnOnStoredDefaultOwnerPassword } from "./server/runtime/boot/default-owner-password-warning.js";
import { agentDaemonWanted } from "./server/runtime/boot/agent-daemon-wanted.js";
import { recordSiteDeployment } from "./server/runtime/boot/site-deployment-history.js";
import { prepareSiteHttpServing } from "./server/runtime/boot/site-http-readiness.js";
import { awaitSiteBootReadiness } from "./server/runtime/boot/site-boot-readiness.js";
import { checkContentDbSchema } from "./server/runtime/boot/content-db-schema-guard.js";
import { setReadinessSnapshot } from "./server/runtime/lifecycle/readiness-state.js";
import { registerPluginSdkResolver } from "./features/plugin-runtime/sdk-resolver.js";
import { installProcessErrorReporting, reportFatalBootFailure } from "./server/runtime/boot/process-error-guards.js";
import { attachServerLogFile, installServerLogCapture, serverLogFilePaths } from "./platform/server-logs/index.js";
import { processBuildRelease, telemetryEnvironment } from './server/runtime/composition/build-release.js';
import { shutdownAssistantDaemon, startAssistantDaemon } from "./server/runtime/lifecycle/daemon-supervisor.js";
import { closeStoreOnShutdown, stopServingWithinGrace } from "@jini-ai/server/shutdown";
import { ensureAgentDaemonPortResolved } from "./server/runtime/lifecycle/agent-daemon-port.js";
import { ensureAgentDaemonToken, ensureToolExecToken } from "./assistant/index.js";
import { initializeStartupSecrets } from './platform/secrets/startup-secrets.js';
import { registerAdminDevProxyUpgrade } from "./server/inbound/admin-http/admin-dev-proxy.js";
import { resolveBindHost, reserveBootListener } from "@jini-ai/devops/local-dev";
import { bindSiteListener, pinSiteListenerOrigin, LOCAL_SITE_ADVERTISED_HOST } from "./server/runtime/boot/site-listener-origin.js";
import { startSiteDaemonListener } from "./server/runtime/boot/site-daemon-listener.js";
import { resolveCheckoutRoot } from "./platform/site-dir/product-root.js";
// The parent-watchdog doc (why, checks, escape hatch, platform posture) moved with the code.
import { startOwnParentWatchdog } from "@jini-ai/sidecar";
import { formatParentWatchdogEvent } from "./server/runtime/boot/parent-watchdog-report.js";
import { createServerLogger } from "#src/platform/observability/server-logger";
import { readTovuBootEnv, type TovuBootConfig } from "./server/runtime/configuration/env-schema.js";

const consoleLogger = createServerLogger({ event: "server.lifecycle" });

/**
 * @file Process entrypoint.
 *
 * Starts the HTTP server for the local runtime.
 *
 * Storage: SQLite content.db by default (persists across restarts). Set
 * `TOVU_DB=memory` for an ephemeral in-memory store (re-seeded every boot).
 * Override the db location with `TOVU_CONTENT_DB=/path/to/content.db`.
 *
 * SPIKE: on the SQLite runtime, the sample Tier-3 store plugin is activated at boot — it declares
 * its own table through the never-brick dataModule seam, seeds products, and surfaces them at /store.
 */
// Read once, at module load, before any listener, store or child process below is opened: a
// present-but-invalid PORT stops boot here (naming the variable, never its value) instead of
// reaching the listener as NaN. Unset values keep this entry's own defaults.
function readWebsiteBootEnv(): TovuBootConfig<"website"> {
  try { return readTovuBootEnv({ env: process.env, scope: "website" }); }
  catch (error) { reportFatalBootFailure({ error }); throw error; }
}
const bootEnv = readWebsiteBootEnv();
let port = bootEnv.PORT ?? 3000;
const autoStartPort = bootEnv.TOVU_START_AUTO_PORT === "1";
delete process.env.TOVU_START_AUTO_PORT;
const useMemory = bootEnv.TOVU_DB === "memory";
// LAN-bind plan (2026-09-23): `undefined` is this entry point's OWN existing default (Node's own
// all-interfaces bind) — unchanged, per the plan's Decision (a container has to listen on every
// interface; Docker, compose and every container host run this file). `TOVU_HOST` now lets an operator
// narrow it, the same resolver `tovu serve` uses (`cli/commands/serve.ts`) for its own, opposite,
// default.
const bindHost = resolveBindHost({ raw: bootEnv.TOVU_HOST, fallback: undefined, source: "--host/TOVU_HOST", invalidHost: ({ message }) => new ValidationError({ message }) });
// The dev launcher and its local site children open localhost in the browser. Parent calls connect
// to the bound IPv4 address but must name the advertised host.
const advertisedHost = bindHost === "127.0.0.1"
  && (process.env.TOVU_DEV_SUPERVISOR_PID || process.env.TOVU_LOCAL_SITE_OWNER_PID) ? LOCAL_SITE_ADVERTISED_HOST : bindHost;

// Same repo-root `.certs/` cert pair `apps/admin/vite.config.ts`'s gate reads — found by walking up
// from this module's own location (`resolveCheckoutRoot`), not `process.cwd()`, per the daemon-cwd
// trap already documented elsewhere in this codebase: a boot launched from a different working
// directory must still find the same cert pair. A fixed `../` count was right for tsx only; the
// compiled `dist/src/index.js` sits two levels shallower, so `npm start` silently served plain HTTP.
const devTls = resolveDevTls(resolveDevTlsCertPaths({ repoRoot: resolveCheckoutRoot({}) }));
const devScheme = deriveDevScheme({ tlsActive: devTls.active });

// Armed as early as possible, before any of the slower boot work in `main()` below — so a parent
// death during this process's own boot is caught too, not only once it has reached steady state.
// Same placement rationale as the daemon's own `startParentWatchdog()` call.
startOwnParentWatchdog({
  env: process.env,
  envNames: { disable: "TOVU_DISABLE_PARENT_WATCHDOG", devSupervisorPid: "TOVU_DEV_SUPERVISOR_PID" },
  ppid: () => process.ppid,
  signalZero: (pid) => { process.kill(pid, 0); },
  exit: (code) => { process.exit(code); },
  report: (event) => {
    const { stream, line } = formatParentWatchdogEvent({ event });
    if (stream === "log") console.log(line); else console.error(line);
  },
  setInterval: (callback, ms) => setInterval(callback, ms),
});

/**
 * Applies the same schema-version guard `tovu serve` gets for free from `boot-site-dir.ts` (see
 * `content-db-schema-guard.ts`'s own header for why the non-CLI boot path had no equivalent at
 * all): refuses to boot, rather than silently letting `createSiteRouteDeps()` -> `openContentDb()`
 * migrate forward, when `dbPath` is newer than or has diverged from this runtime's bundled
 * migrations. REFUSE (not warn-and-continue) — chosen for parity with `tovu serve`'s own
 * unconditional throw in this exact situation ("the two paths should not diverge on safety"), and
 * because a warning a developer can scroll past protects real on-disk data no better than doing
 * nothing. A no-op for `useMemory` boots (nothing on disk to guard) and for a brand-new/never-
 * migrated db (nothing to compare against yet — `openContentDb()`'s own first-boot path is correct).
 */
async function guardContentDbSchemaOrExit({ dbPath }: { dbPath: string }, _optional = {}): Promise<void> {
  const result = await checkContentDbSchema({ dbPath });
  if (result.status !== "refuse") return;

  console.error(`[content-db-schema-guard] ${result.message}`);
  console.error(
    `Refusing to boot against ${dbPath} — this is the same schema guard 'tovu serve' applies before opening a site's content.db.`
  );
  process.exit(1);
}

/**
 * `ensureSiteKeyForBoot` mints a key-only `.site-meta.json` for a dev site (it runs before the db is
 * opened, so it cannot know the schema stamp). Once the composition has migrated the db, complete it
 * — the same completion `bootSiteDir` runs — so this folder also starts through `tovu serve` and the
 * desktop. This boot never reads the meta, so a failure only warns.
 */
async function completeDevSiteMetaOrWarn({ dir }: { dir: string }, _optional = {}): Promise<void> {
  try {
    await completeKeyOnlySiteMeta({ dir });
  } catch (err) {
    console.warn(`[site-meta] could not complete the key-only .site-meta.json in ${dir}: ${(err as Error).message}`);
  }
}

async function prepareSiteBoot(
  { useMemory }: { useMemory: boolean },
  _options: Record<string, never> = {},
): Promise<ReturnType<typeof claimSiteRunning> | undefined> {
  if (!useMemory) pinDefaultSiteRoot({}, {});
  // Server log capture (gap A-04): keeps recent console output in memory, redacted, so the admin
  // server-logs route and the `system_read_server_logs` chat tool can show recent errors. Installed
  // right after the rejection guard so boot-time failures are captured too.
  installServerLogCapture({ release: processBuildRelease({}), environment: telemetryEnvironment({ env: process.env }) });

  // SPEC-005 (ADR-005-ARCH, CIC U-002, ESCALATE_SECURITY): must run synchronously, before any
  // other boot step, and unconditionally before `createApp(deps)` wires any route or before any
  // code path could reach `loadPlugin()`'s dynamic `import()`. Placed first in `main()` — even
  // before `runProductionReadinessGateOrExit()` — so no `await` point exists between process start
  // and this registration where a plugin import could theoretically become reachable first. Mirrors
  // this file's own placement rationale for that gate: `index.ts` is the one real top-level boot
  // path (never imported by a test), so it is the safe place to enforce this ordering without
  // touching `app.ts`/`deps.ts`'s synchronous, widely-tested call signatures (W-001).
  registerPluginSdkResolver();

  // Keep resolver registration ahead of the first await. Credentials arrive over startup IPC
  // and remain in memory, so plugin hosts and coding-agent shells cannot inherit them.
  await initializeStartupSecrets({}, {});
  ensureAgentDaemonToken({}, {});
  ensureToolExecToken({}, {});

  await runProductionReadinessGateOrExit();

  // Claim before the schema guard, which already opens the site's database.
  const runningLease = useMemory ? undefined : await claimServingSite({ dir: siteDir(), app: "Web", scheme: devTls.active ? "https" : "http", claim: claimSiteRunning, sleep, mono: () => performance.now() });
  if (runningLease?.attached) return runningLease;
  if (!useMemory) {
    // Only the serving owner can rotate this log. Persist buffered boot lines on attachment so
    // failures survive a restart. Readers also see the daemon's separate log. Memory boots keep
    // their logs in memory because they do not own a site directory.
    const logFiles = serverLogFilePaths({ siteDir: siteDir() });
    attachServerLogFile({ filePath: logFiles.server }, { alsoRead: [logFiles.daemon] });
    reportSitesSyncWarning({});
    await guardContentDbSchemaOrExit({ dbPath: defaultContentDbPath() });
    // site-key plan §A3a: gated identically to the schema guard right above — a `:memory:` boot has
    // no site directory at all, so there is nowhere for `ensureSiteKeyForBoot` to look. Must precede
    // `createSiteRouteDeps` below, which is what actually resolves the site key this may have just
    // adopted or minted.
    await ensureSiteKeyForBoot({ siteDir: siteDir(), findSiteKeyDependentData });
  }

  // The LOCAL-mode counterpart to the production readiness gate, which returns immediately outside
  // production. "Do not refuse to boot without a site key" was implemented as "do not mention it",
  // and that silence cost an afternoon on 2026-09-18 — see `site-key-boot-notice.ts`'s own header.
  // Warns and carries on; never refuses, never throws. After the ensure above and given the site,
  // so a fresh site's just-minted per-site key counts (2026-10-22: it warned "no key file at .").
  warnIfNoSiteKeyAtBoot(useMemory ? {} : { siteDir: siteDir() });

  return runningLease;
}

async function reserveSiteBootListener(
  { server, runningLease }: {
    server: ReturnType<typeof createHttpServer>;
    runningLease: ReturnType<typeof claimSiteRunning> | undefined;
  },
  _options: Record<string, never> = {},
): Promise<void> {
  // WHY THIS EXISTS: without it, a listen failure is an unhandled `'error'` event on the Server,
  // which Node re-throws — so the process dies with a raw stack trace and no statement of what is
  // wrong. Measured 2026-08-15: `tsx watch` restarted this process on a source edit, force-killed
  // the previous one after its 5s grace period ("Process didn't exit in 5s"), and the replacement
  // hit the still-held port. What the operator saw was a dead server and a login page that would
  // not authenticate; what they needed to see was "port 3000 is already in use".
  //
  // EADDRINUSE gets a named, actionable message because it is the one failure here with an obvious
  // operator fix. Everything else re-raises rather than being swallowed into a generic line — an
  // unknown listen failure should still surface its own error, just not as an unhandled event.
  //
  // Pinned/dev entrypoints use `exit(1)` rather than a retry loop: a port collision in dev means
  // another Tovu is already serving, and silently retrying would make two processes race for the port on every restart.
  // `dev.mjs` already preflights ports and names the holder; `dev:server` alone does not, which is
  // exactly the path this was hit on. Only npm start opts into direct-bind retries.
  try {
    port = await reserveBootListener({ server, port, bindHost }, { autoStartPort });
    process.env.PORT = String(port);
    pinSiteListenerOrigin({ scheme: devScheme, host: advertisedHost, port });
    runningLease?.ready({ port });
  } catch (caught) {
    const error = caught as NodeJS.ErrnoException;
    if (error.code === "EADDRINUSE") {
      console.error(
        `Refusing to start: port ${port} is already in use.\n` +
          `  Another Tovu (or an orphan from a previous run) is still holding it.\n` +
          `  Find it with:  lsof -ti :${port} -sTCP:LISTEN\n` +
          `  Then stop that process, or set PORT to a free port.`,
      );
      process.exit(1);
    }
    throw error;
  }
}

/** Uses the configured TLS pair when present; creating the server does not bind its listener. */
function createBootHttpServer({ handler }: { handler: import("node:http").RequestListener }, _options = {}) {
  return devTls.active && devTls.credentials ? createHttpsServer(devTls.credentials, handler) : createHttpServer(handler);
}

/** A request listener that answers 503 until {@link attach} swaps the real app in, keeping one socket bound. */
function createSwappableRequestHandler(_optional = {}): { handler: import("node:http").RequestListener; attach: (next: import("node:http").RequestListener) => void } {
  let requestHandler: import("node:http").RequestListener = (_request, response) => {
    response.writeHead(503, { "Retry-After": "1" });
    response.end("Server is starting");
  };
  return {
    handler: (request, response) => requestHandler(request, response),
    attach: (next) => { requestHandler = next; },
  };
}

/** Opens the route deps; `opened.store` is the store the composition opens (a PGlite owner's socket goes to the agent daemon). */
async function openSiteDeps(_optional = {}) {
  const opened: { store: SiteStore | undefined } = { store: undefined };
  // The in-memory root scans no plugin folder unless one is named: an explicit TOVU_PLUGINS_DIR
  // (journeys, local opt-in installs) gets the same installer the SQLite root always has.
  const memoryOptions = useMemory && bootEnv.TOVU_PLUGINS_DIR ? { installDir: resolvePath(bootEnv.TOVU_PLUGINS_DIR) } : {};
  const deps = useMemory
    ? createRouteDeps(memoryOptions)
    : await createSiteRouteDeps({}, { dbPath: defaultContentDbPath(), overrides: { onStoreOpened: ({ store }, _optional = {}) => (opened.store = store) } });
  if (useMemory) await seedMemoryMediaTransform({ deps });
  return { deps, opened };
}

/** Runs the boot modules and publishes the readiness snapshot; a failed critical module ends the process. */
async function runBootModulesOrExit(deps: Awaited<ReturnType<typeof openSiteDeps>>["deps"], _optional = {}): Promise<void> {
  const bootResult = await runBootLifecycle({ modules: buildBootModules(deps, { useMemory, defaultContentDbPath }) });
  setReadinessSnapshot(bootResult);
  if (!bootResult.ok) {
    logCriticalBootFailures(bootResult);
    console.error("Refusing to boot — a critical module failed. See failures above.");
    process.exit(1);
  }
  await warnOnStoredDefaultOwnerPassword({ deps });
}

async function prepareSiteApp({ deps }: Pick<Awaited<ReturnType<typeof openSiteDeps>>, "deps">): Promise<void> {
  // ADR-046 Phase 3 (SPEC-031): the boot-module composition itself now lives in
  // `server/runtime/boot/bootstrap.ts` (unit-testable, unlike this file — see the note above on why
  // boot-only enforcement stays here while the composable logic does not).
  await runBootModulesOrExit(deps);
  await prepareSiteHttpServing({ deps }, {});

  // Self-allocation fix (2026-08-28): must resolve — and, when neither `JINI_AGENT_DAEMON_URL` nor
  // `JINI_AGENT_DAEMON_PORT` is set, allocate — the daemon's origin BEFORE `createApp()` wires the
  // assistant proxy's routes, so no inbound request can ever reach `getAgentDaemonUrl()` before it
  // has something to return. See `agent-daemon-port.ts`'s own header for the full contract.
  await ensureAgentDaemonPortResolved();
}

async function startBootListener({ runningLease }: { runningLease: Awaited<ReturnType<typeof prepareSiteBoot>> }) {
  // Reserve the actual HTTP(S) listener before composition derives origins or spawns daemons.
  // During boot it answers 503; attaching the app later keeps this SAME socket bound throughout.
  const startingHandler = createSwappableRequestHandler();
  const server = createBootHttpServer({ handler: startingHandler.handler });
  await reserveSiteBootListener({ server, runningLease }, {});

  server.on("error", (error: Error) => { throw error; });

  return { startingHandler, server };
}

// Only a boot that reached the site tracker has a local recording to drain.
let bootIncidents: ReturnType<typeof bindProcessIncidents> | undefined;

async function main(): Promise<void> {
  const incidents = bindProcessIncidents({ logger: consoleLogger, clock: { nowMs: Date.now }, versions: processBuildConstants() });
  installProcessErrorReporting({ tracker: incidents.tracker, processRole: "server" }, { reporter: incidents.reporter, flush: incidents.flush });
  bindProcessIncidentReporter({ reporter: incidents.reporter });
  const runningLease = await prepareSiteBoot({ useMemory }, {});
  if (runningLease?.attached) return;

  const { startingHandler, server } = await startBootListener({ runningLease });

  const { deps, opened } = await openSiteDeps();
  incidents.admit({ tracker: deps.tracker, flush: deps.flushTelemetry });
  bootIncidents = incidents;
  if (!useMemory) await completeDevSiteMetaOrWarn({ dir: siteDir() });
  // Boot passes the composition starts and never awaits, which read the store: the legacy
  // publish-credential tail here, `createServingApp`'s BYOK pass below. The store close waits for
  // them (bounded), or a site stopped seconds after boot closes under them (see `await-boot-work.ts`).
  const bootWork: Promise<unknown>[] = [];
  if (deps.legacyPublishCredentialsReady) bootWork.push(deps.legacyPublishCredentialsReady);
  // Set once `createServingApp` below has started the background loops: stops them and the listener
  // before the store closes, so a drain awaiting a subscriber is not cut off mid-delivery.
  let stopServing: () => Promise<void> = async () => {};
  let requestStop: ((input: { exitCode: number }) => void) | undefined;
  // Every store closes on shutdown; SQLite close checkpoints and removes its WAL/SHM sidecars.
  const storeOwnsShutdown =
    closeStoreOnShutdown(
      { store: opened.store, onShutdown: shutdownAssistantDaemon, logger: consoleLogger },
      { bootWork: () => bootWork, registerStop: ({ stop }, _optional = {}) => { requestStop = stop; }, stopServing: () => stopServing() }
    );

  await prepareSiteApp({ deps });

  // `createServingApp`, not bare `createApp`: it also starts the background outbox drainer, after
  // `createApp` has attached every subscriber. The drainer's timer is unref'd, so it never holds this
  // process open.
  const listener = bindSiteListener({ server, host: advertisedHost, scheme: devScheme });
  const servingOptions = {
    siteListener: () => listener,
    stopForIdle: (input: { exitCode: number }) => {
      if (!requestStop) throw new Error("site shutdown is not ready");
      const stop = requestStop;
      setImmediate(() => stop(input));
    },
    // Routines (P3-T1a.T): the boot policy is read once, here; the module never rereads the scrubbed env.
    routines: { desktopEligible: bootLocalOwnerSignIn.routineDesktopEligible, releaseEnabled: ROUTINES_RELEASE_ENABLED },
    runningLease,
  };
  const { app, routines, outboxDrainer, trashSweeper, themeWatcher, formPullTrigger, postGoLiveSweep, webhookDeliveryWorker, domainBindingSweeper, siteSearchMaintenance, siteRetention, bootWork: servingBootWork, releaseOnShutdown } = createServingApp(deps, servingOptions);
  bootWork.push(...servingBootWork);
  const daemonCallback = await startSiteDaemonListener({
    publicOrigin: listener.origin, address: listener.address, handler: app,
  });
  server.once("close", () => { void daemonCallback.close(); });
  // First worker: a parked AG-UI approval is denied and its held call ended, never left to its expiry.
  stopServing = async () => {
    await siteRetention?.stop();
    await stopServingWithinGrace({ server, workers: [{ stop: async () => releaseOnShutdown() }, routines, { stop: () => daemonCallback.close() }, outboxDrainer, { stop: () => trashSweeper.stop({}) }, themeWatcher, formPullTrigger, postGoLiveSweep, webhookDeliveryWorker, domainBindingSweeper, siteSearchMaintenance] });
  };
  // TLS-gated the same way `apps/admin/vite.config.ts` gates Vite's own dev server: cert pair
  // present -> HTTPS, absent -> plain HTTP/1.1 (`devTls`/`devScheme`, computed above at module
  // load). Express 4 has no native HTTP/2 support (no `spdy`/`http2` compat shim added here), so
  // this is TLS-only, not HTTP/2, unlike Vite's dev server which gets HTTP/2 for free from the same
  // cert pair.
  //
  // TRIED AND REVERTED (2026-09-06): `http2.createSecureServer({ ...devTls.credentials, allowHTTP1:
  // true }, app)` was attempted here, specifically to close the connection-exhaustion risk
  // `apps/admin/vite.config.ts`'s own HTTP/2 gate exists for, now that `/admin/*` is proxied through
  // this same server (`admin-dev-proxy.ts`) instead of served directly by Vite. It crashed the
  // ENTIRE process, reproducibly, three separate boots in a row, always within ~15s of steady state
  // with an admin tab open — not from any exotic client, just ordinary ambient traffic (this repo's
  // own SSE endpoints reconnecting, e.g. `settings/events`, `frontend-sessions/stream`):
  //
  //   TypeError: Cannot read properties of undefined (reading 'readable')
  //       at IncomingMessage._read (node:_http_incoming:211:19)
  //       at Readable.read (node:internal/streams/readable:737:12)
  //       at resume_ (node:internal/streams/readable:1260:12)
  //
  // Every frame is inside Node core (`node:_http_incoming`, `node:internal/streams/readable`) — none
  // of this repo's own code appears anywhere in the trace — on Node v24.2.0. A/B-confirmed: reverting
  // to plain `createHttpsServer` under the identical ambient conditions (same open admin tab, same
  // reconnecting SSE clients) ran stable for 15s+ with no crash; restoring the http2 line crashed it
  // again on the next boot. This reads as a Node-core bug/incompatibility in the `allowHTTP1`
  // fallback's interaction with a long-lived HTTP/1.1 stream (most likely an SSE `EventSource`
  // reconnect), not something fixable from application code — per this task's own instruction, a
  // half-migrated server that dies under ordinary load is worse than the HTTP/1.1 status quo it
  // would replace, so this was reverted rather than shipped. The two adjustments this attempt made to
  // get past HTTP/2's *header*-level incompatibilities (`admin-dev-proxy.ts`'s hop-by-hop header
  // stripping, and the SSE routes' conditional `Connection` header) are harmless under HTTP/1.1 and
  // were kept — see each site's own comment — but they alone do not make this server HTTP/2-safe;
  // the crash above is a transport-level fault, not a header-level one. Revisiting this needs either
  // a newer/older Node where this is fixed, or a non-`allowHTTP1`-compat approach (e.g. a real
  // HTTP/2-native framework in front, or `spdy`), verified under the same SSE-reconnect load before
  // it ships.
  // The listener above uses Node's options overload and omits an undefined hostname, preserving
  // the all-interfaces container default without Express's required-hostname overload ambiguity.
  server.once("close", () => {
    void themeWatcher.stop();
    void shutdownLocalSiteHosts({}).catch((error: unknown) => console.error("[local-sites] Could not shut down local site hosts", describeErrorForLog({ err: error })));
  });
  startingHandler.attach(app);
  await recordSiteDeployment({ deps });
  siteRetention?.listenerReady();

  // Forwards Vite's HMR WebSocket through this server's own `upgrade` event when
  // `TOVU_ADMIN_DEV_PROXY_URL` is set — the one thing `admin-static.ts`'s ordinary Express routing
  // cannot carry (an `upgrade` request never reaches Express's request pipeline; it is a raw
  // `http.Server`/`https.Server` event). No-ops in production/SEA builds — see that function's own
  // doc for the precedence this mirrors. Registered on `server` directly rather than `app`, so it
  // works identically whether TLS is active or not.
  registerAdminDevProxyUpgrade(server, { listener: servingOptions.siteListener });
  onSiteListening({ server, deps, opened, daemonCallback, storeOwnsShutdown });

}

/** Logs the bound listener, resumes local sites and starts the assistant daemon once the socket is listening. */
function onSiteListening(
  required: {
    server: ReturnType<typeof createBootHttpServer>;
    deps: Awaited<ReturnType<typeof openSiteDeps>>["deps"];
    opened: Awaited<ReturnType<typeof openSiteDeps>>["opened"];
    daemonCallback: Awaited<ReturnType<typeof startSiteDaemonListener>>;
    storeOwnsShutdown: boolean;
  },
  _optional = {}
): void {
  const { server, deps, opened, daemonCallback, storeOwnsShutdown } = required;
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the site listener has no TCP address");
  const siteApiOrigin = pinSiteListenerOrigin({ scheme: devScheme, host: advertisedHost, port: address.port });
  const store = useMemory ? "in-memory" : `sqlite (${defaultContentDbPath()})`;
  console.log(`tovu server running on ${siteApiOrigin} — store: ${store}`);
  // Watch restarts keep dev.mjs's session; boot must not wait for a Sites request to recover.
  const cancelSiteResume = resumeLocalSitesForHost({ binding: deps.siteBinding });
  server.once("close", cancelSiteResume);

  // Cold registration retains readiness before spawn: listening says nothing about whether the
  // boot-time seeders have settled, and spawning the daemon early raced them (duplicate identity
  // and `core.execution.mode` rows). The list and the full why live in
  // `server/runtime/boot/site-boot-readiness.ts`, shared with `cli/commands/serve.ts`.
  startAssistantDaemon(
    { workspaceId: deps.workspaceId, siteDir: siteDir(), pgSocketPath: opened.store?.pgliteSocketPath, siteApiOrigin, siteCallbackOrigin: daemonCallback.origin },
    { registerProcessSignalHandlers: !storeOwnsShutdown, beforeStart: async () => {
      await awaitSiteBootReadiness({ deps });
      if (!(await agentDaemonWanted(deps))) throw new Error("the assistant daemon is disabled for this site");
    } }
  );
}

// ADR-049 (process-shape correction) — Tovu never spawns a coding-agent CLI itself; that lives
// entirely in `apps/website/src/server/inbound/assistant/agent-daemon-server.ts`, a separate OS process. `startAssistantDaemon`
// (registered above inside `app.listen()`'s callback; demand awaits boot-readiness) now
// owns the full spawn-and-supervise lifecycle — including automatic respawn with backoff, a
// crash-loop cap, and the manual restart seam a future admin action can call — in
// `apps/website/src/server/runtime/lifecycle/daemon-supervisor.ts`. Moved out of this file because `index.ts` self-invokes
// `main()` at module load (see this file's own header), so it can never be imported by a test;
// `daemon-supervisor.ts` carries the same env-propagation (`TOVU_WORKSPACE`, `TOVU_PARENT_PID`),
// process-group-detachment, and stdio-piping behavior this function used to, unchanged — see that
// file's own header for the full rationale on each.

void main().catch((error: unknown) => reportFatalBootFailure({ error }, { incidents: bootIncidents }));
