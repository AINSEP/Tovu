import { createServingApp } from "../../server/runtime/composition/serving-app.js";
import { bootLocalOwnerSignIn } from "../../server/runtime/boot/local-owner-signin.js";
import { ROUTINES_RELEASE_ENABLED } from "@tovu/contracts/routines";
import type { createSiteRouteDeps } from "../../server/runtime/composition/deps.js";
import { bindSiteListener, type SiteListener } from "../../server/runtime/boot/site-listener-origin.js";
import { startSiteDaemonListener } from "../../server/runtime/boot/site-daemon-listener.js";
import { mintBootSessionToken } from "../../features/identity/boot-session-token-binding.js";
import { closeSiteDirBoot } from "../../platform/site-dir/boot-site-dir.js";
import { closeStoreOnShutdown, stopServingWithinGrace } from "@jini-ai/server/shutdown";
import { runtimeSchemaVersion } from "../../platform/site-dir/schema-guard.js";
import { PortInUseError } from "../errors.js";
import { startAssistantDaemon, shutdownAssistantDaemon } from "../../server/runtime/lifecycle/daemon-supervisor.js";
import { agentDaemonWanted } from "../../server/runtime/boot/agent-daemon-wanted.js";
import { recordSiteDeployment } from "../../server/runtime/boot/site-deployment-history.js";
import { prepareSiteHttpServing } from "../../server/runtime/boot/site-http-readiness.js";
import { awaitSiteBootReadiness } from "../../server/runtime/boot/site-boot-readiness.js";
import { isLoopbackHost } from "@jini-ai/devops/local-dev";
import { registerAdminDevProxyUpgrade } from "../../server/inbound/admin-http/admin-dev-proxy.js";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { createServerLogger } from "#src/platform/observability/server-logger";
import type { RunServeCommandInput, RunServeCommandOptional, ServeOwnership } from "./serve.types.js";

const consoleLogger = createServerLogger({ event: "server.listen" });
// Plain text, not a JSON record: the desktop app and other launchers parse the startup line verbatim.
const startupLineLogger = createConsoleLogger({ prefix: "" });

type ServeDeps = Awaited<ReturnType<typeof createSiteRouteDeps>>;
type ServingApp = ReturnType<typeof createServingApp>;
type DaemonCallback = Awaited<ReturnType<typeof startSiteDaemonListener>>;
type StopRef = { requestStop?: (input: { exitCode: number }) => void };
type ServeListenContext = { listener: SiteListener; input: RunServeCommandInput; target: string; owned: ServeOwnership; deps: ServeDeps; serving: ServingApp; stopRef: StopRef; listen: { host: string | undefined; port: number } };

/** Creates the serving app (and its background loops) and records every stoppable worker in `owned`. */
function startServing({ optional, deps, owned, stopRef, listener }: { listener: SiteListener; optional: RunServeCommandOptional; deps: ServeDeps; owned: ServeOwnership; stopRef: StopRef }): ServingApp {
  // `createServingApp`, not bare `createApp`: it also starts the background outbox drainer (after
  // `createApp` has attached every subscriber), Trash auto-purge sweeper, theme watcher, the
  // automatic form pull, the post go-live sweep, the webhook delivery loop, the due-bindings DNS
  // sweep and the site-search maintenance loop. All stop in `shutdown` below.
  const servingOptions = {
    siteListener: () => listener,
    stopForIdle: (input: { exitCode: number }) => {
      if (!stopRef.requestStop) throw new Error("site shutdown is not ready");
      // Reply on the inherited channel before its normal daemon-first teardown withdraws it.
      const stop = stopRef.requestStop;
      setImmediate(() => stop(input));
    },
    // Routines (P3-T1a.T): the verified desktop eligibility and the rollout flag, each bound once here.
    routines: { desktopEligible: bootLocalOwnerSignIn.routineDesktopEligible, releaseEnabled: ROUTINES_RELEASE_ENABLED },
    runningLease: owned.runningLease,
  };
  const serving = (optional.createServingApp ?? createServingApp)(deps, servingOptions);
  const { outboxDrainer, trashSweeper, themeWatcher, formPullTrigger, postGoLiveSweep, webhookDeliveryWorker, domainBindingSweeper, siteSearchMaintenance, siteRetention, bootWork, routines } = serving;
  owned.workers.push(routines, outboxDrainer, { stop: () => trashSweeper.stop({}) }, themeWatcher, formPullTrigger, postGoLiveSweep, webhookDeliveryWorker, domainBindingSweeper, siteSearchMaintenance);
  if (siteRetention) owned.workers.push(siteRetention);
  // Backup and update timers would otherwise keep a failed start alive.
  owned.workers.push({ stop: serving.releaseOnShutdown });
  owned.bootWork.push(...bootWork);
  return serving;
}

/** The documented startup line, preceded by the boot token and followed by the LAN-bind warning when they apply. */
function announceStartup({ input, target, workspaceId, host, port }: { input: RunServeCommandInput; target: string; workspaceId: string; host: string | undefined; port: number }): void {
  const runtime = runtimeSchemaVersion();
      // BEFORE the documented startup line below, on purpose. A launcher treats that line as the
      // ready signal and stops waiting the moment it sees it, so a token printed after it would
      // race the parent's own resolve. Printed first, it is already in the parent's buffer by the
      // time the line it is waiting for arrives — no extra handshake, no timing window.
      //
      // A SEPARATE line, deliberately not a fifth field on the startup line: that line is a
      // documented contract (api.spec.md §5) other readers parse, and widening it would put a
      // secret in front of every consumer of it. Emitted only when explicitly asked for, and only
      // once the listener is bound, so a token can never outlive a boot that failed.
      // Written straight to stdout so the console log tee never stores the token.
      if (input.emitBootToken === true) {
    process.stdout.write(`tovu serve: bootToken=${mintBootSessionToken()}\n`);
  }
  // api.spec.md §5: "one startup line including: dir, resolved port, schemaVersion, workspace id".
  startupLineLogger.info({ message: `tovu serve: dir=${target} port=${port} schemaVersion=${runtime.index} workspaceId=${workspaceId}` });
      // AFTER the documented startup line, same ordering reason as the boot token above — a parser
      // treating that line as the ready signal must see it exactly as documented, unwidened by a
      // second line ahead of it. LAN-bind plan (2026-09-23): this is the one place `--host`/
      // `TOVU_HOST` widening a `tovu serve` instance beyond loopback becomes visible to whoever
      // started it.
      if (!isLoopbackHost({ host })) {
    process.stderr.write(
      `tovu serve: warning: listening on ${host ?? "all interfaces"}; this site is reachable from other machines on your network (--host/TOVU_HOST)\n`
    );
  }
}

/** Starts the assistant daemon once the listener is bound. */
function launchAssistantDaemon({ context, siteApiOrigin, daemonCallback }: { context: ServeListenContext; siteApiOrigin: string; daemonCallback: DaemonCallback }): void {
  const { deps, target, owned } = context;
      // Register cold, retaining the readiness-before-spawn gate shared with index.ts, and
      // for the identical reason (see `server/runtime/boot/site-boot-readiness.ts`, the list both
      // boot paths now share): spawning before these settle raced this process's own first-boot identity/settings seeding and
      // shipped a real duplicate-`core.execution.mode`-row defect. `registerProcessSignalHandlers:
      // false` because this command already owns SIGINT/SIGTERM below (BR-07) — see
      // `startAssistantDaemon`'s own option doc for why a second listener here would race it.
  startAssistantDaemon(
    { workspaceId: deps.workspaceId, siteDir: target, pgSocketPath: owned.bootResult.store?.pgliteSocketPath,
      siteApiOrigin, siteCallbackOrigin: daemonCallback.origin },
    { registerProcessSignalHandlers: false, beforeStart: async () => {
      await awaitSiteBootReadiness({ deps });
      if (!(await agentDaemonWanted(deps))) throw new Error("the assistant daemon is disabled for this site");
    } }
  );
}

/** BR-07 shutdown: stop serving within a grace window, then close the store and the daemon. */
function installShutdown({ context, server, daemonCallback }: { context: ServeListenContext; server: import("node:http").Server; daemonCallback: DaemonCallback }): void {
  const { owned, serving, stopRef } = context;
  const { outboxDrainer, trashSweeper, themeWatcher, formPullTrigger, postGoLiveSweep, webhookDeliveryWorker, domainBindingSweeper, siteSearchMaintenance, siteRetention, routines } = serving;
      // BR-07: on SIGINT/SIGTERM, stop accepting new connections, let the current request finish,
      // then close the db handle and exit 0.
      // First, so no new outbox drain or trash sweep starts while the grace window below runs
      // toward the db close. A sweep caught mid-batch leaves its rows leased, and the next boot
      // re-claims them once the lease expires.
      // Awaits the store close (PGlite flushes, removes its socket and releases its owner lock),
      // bounded like the default boot's (`closeWithinBound`, 4 s) so a hung close still exits.
      // The close itself first waits (2 s of that) for boot work still reading the store.
      // Idle keep-alive sockets don't block in-flight requests, but a client-pooled connection
      // that never sends another request WOULD block `server.close()`'s callback indefinitely
      // otherwise — better-sqlite3 is synchronous, so any genuinely in-flight request completes
      // within milliseconds, not seconds; a short grace window is more than enough before the
      // shared helper force-closes anything still lingering (BR-07 only promises the current
      // request finishes, not that an idle keep-alive socket outlives shutdown).
  const stopOutbox = () => outboxDrainer.stop();
  const stopTrash = () => trashSweeper.stop({});
  closeStoreOnShutdown({
    store: { storage: owned.bootResult.storage, close: () => closeSiteDirBoot(owned.bootResult, { composed: owned.composedStore }) },
    onShutdown: shutdownAssistantDaemon,
    logger: consoleLogger,
  }, {
    registerStop: ({ stop }, _optional = {}) => { stopRef.requestStop = stop; },
    bootWork: () => owned.bootWork,
    // First: a parked AG-UI approval is denied and its held call ended, never left to its expiry.
    stopServing: async () => {
      await siteRetention?.stop();
      await stopServingWithinGrace({ server, workers: [
      { stop: async () => serving.releaseOnShutdown() }, routines, { stop: () => daemonCallback.close() }, { stop: stopOutbox }, { stop: stopTrash }, themeWatcher, formPullTrigger, postGoLiveSweep, webhookDeliveryWorker, domainBindingSweeper, siteSearchMaintenance,
    ] });
    },
    // Opt-in (the desktop on Windows): an ignored or terminal stdin must never stop the site.
    stopOnEnd: process.env.TOVU_STOP_ON_STDIN_EOF === "1" ? process.stdin : undefined,
  });
}

/** Everything that happens once the listener is bound; `resolve` fires after the startup line is printed. */
async function onListening({ context, server, resolve, reject }: { context: ServeListenContext; server: import("node:http").Server; resolve: () => void; reject: (error: unknown) => void }): Promise<void> {
  const { input, target, owned, serving, listen } = context;
  const { host, port } = listen;
  const { origin: siteApiOrigin, address } = Object.assign(context.listener, bindSiteListener({ server, host, scheme: "http" }));
  const daemonCallback = await startSiteDaemonListener({ publicOrigin: siteApiOrigin, address, handler: serving.app });
  owned.workers.push({ stop: () => daemonCallback.close() });
  server.once("close", () => { void daemonCallback.close(); });
  try { owned.runningLease.ready({ port }); }
  catch (error) { server.close(); reject(error); return; }
  await recordSiteDeployment({ deps: context.deps });
  serving.siteRetention?.listenerReady();
  announceStartup({ input, target, workspaceId: owned.bootResult.workspaceId, host, port });
  resolve();
  launchAssistantDaemon({ context, siteApiOrigin, daemonCallback });
  installShutdown({ context, server, daemonCallback });
}

/** Binds the listener and resolves once the startup line has been printed; rejects on a bind or startup failure. */
function listenOnce({ context }: { context: ServeListenContext }): Promise<void> {
  const { serving, listen } = context;
  const { host, port } = listen;
  return new Promise<void>((resolve, reject) => {
    // Express's own `.listen()` overloads type `hostname` as a required `string`, not
    // `string | undefined` (`@types/express-serve-static-core`) — so `host === undefined` (the
    // "no TOVU_HOST override, use Node's own all-interfaces default" case) is routed to the
    // callback-only overload explicitly, rather than widening the type with a cast.
    const server = host !== undefined ? serving.app.listen(port, host) : serving.app.listen(port);
    server.once("close", () => { void serving.themeWatcher.stop(); });

    // Forwards Vite's HMR WebSocket when `TOVU_ADMIN_DEV_PROXY_URL` is set. `registerAdminStatic`
    // (reached via `createApp` above) already proxies ordinary `/admin/*` REQUESTS on this path, but
    // an `upgrade` is a raw `http.Server` event Express's request pipeline never sees — so without
    // this, a dev-proxied `tovu serve` served current admin source that could never hot-reload.
    // Measured before the fix, same handshake against the same Vite: `index.ts`'s server answered
    // `101 Switching Protocols`; this one answered nothing at all.
    //
    // The FIFTH instance of this file's own recurring defect class — see the header above for the
    // other four (agent daemon, daemon token, plugin SDK resolver, readiness gate + boot lifecycle),
    // each of them "`src/index.ts` was the only boot path that did it". `apps/desktop` spawns this
    // command, so every desktop site window was on the wrong side of all five.
    //
    // Self-gating, so production and packaged builds are unaffected: the function returns
    // immediately when `TOVU_ADMIN_DEV_PROXY_URL` is unset or the runtime is a SEA single-binary.
    // Registered on `server`, not `app`, for the same reason `index.ts` does it that way.

    registerAdminDevProxyUpgrade(server, { listener: () => context.listener });

    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        reject(new PortInUseError({ message: `Port ${port} is already in use.` }));
      } else {
        reject(err);
      }
    });

    server.once("listening", () => {
      void onListening({ context, server, resolve, reject }).catch(error => { server.close(); reject(error); });
    });
  });
}

/** Creates the serving app, binds it and installs the shutdown; resolves once the site is listening. */
export async function serveListening({ input, target, owned, optional, deps, listen }: { input: RunServeCommandInput; target: string; owned: ServeOwnership; optional: RunServeCommandOptional; deps: ServeDeps; listen: ServeListenContext["listen"] }): Promise<void> {
  await (optional.prepareSiteHttpServing ?? prepareSiteHttpServing)({ deps });
  const stopRef: StopRef = {};
  // Express is composed before listen. Publish its TCP bind synchronously on listening.
  const listener = { address: "", origin: "" };
  const serving = startServing({ optional, deps, owned, stopRef, listener });
  await listenOnce({ context: { input, target, owned, deps, serving, stopRef, listen, listener } });
}
