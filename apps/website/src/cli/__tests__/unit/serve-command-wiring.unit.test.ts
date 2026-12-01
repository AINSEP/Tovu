import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { resolveSiteDatabasePaths } from "../../../platform/site-dir/site-databases.js";
import { claimServingSite } from "../../../platform/site-dir/site-running.js";

/**
 * @file Closes the "correct primitive, unwired call site" gap for `pinServedSiteDirIntoEnv`
 * (2026-09-07 audit, claim #5 — see `serve.ts`'s own header on that function).
 *
 * `pinServedSiteDirIntoEnv` itself is fully proven by
 * `serve-site-dir-pin.unit.test.ts` (calls it directly, asserts the env mutation and every
 * downstream resolver that reads `TOVU_SITE_DIR`). What NONE of those tests prove is that
 * `runServeCommand` — the only production call site — actually calls it. Delete
 * `serve.ts`'s `pinServedSiteDirIntoEnv({ target: target });` line and every one of those tests still passes,
 * because they invoke the primitive directly; the API/daemon `TOVU_SITE_DIR` split-brain the audit
 * fixed comes back silently.
 *
 * The only suite that exercises `runServeCommand` itself is the
 * `serve-command*.integration.test.ts` family, which is a real-process-spawn, real-port-bind
 * integration tier currently BANNED from running (it hangs indefinitely and orphans live `tovu
 * serve` children). So this gap has no other net right now.
 *
 * Why this is a source-text check, not a behavioral one: `runServeCommand` takes no injectable
 * deps or env (`RunServeCommandInput` is just `{ dir, port?, workspaceId?, emitBootToken? }`), and
 * `pinServedSiteDirIntoEnv({ target: target })` is called with no env option, so it always mutates the real
 * `process.env`. Every step around it in `runServeCommand` (`bootSiteDir`, `runBootLifecycle`,
 * `app.listen(port)`) does real filesystem/DB/network work ending in an actual bound TCP listener
 * — precisely the boot-and-bind sequence this dispatch prohibits exercising here. A behavioral test
 * of the real call site would have to be the banned integration suite; there is no lighter seam.
 * Reading `runServeCommand`'s own source for the literal call is the only way left to prove it is
 * still wired, and it genuinely fails the moment that call is deleted, commented out, or moved
 * outside the function.
 */

const SERVE_TS_PATH = path.resolve(import.meta.dirname, "../../commands/serve.ts");
const RUN_SERVE_COMMAND_SIGNATURE = "export async function runServeCommand(";
const PIN_CALL = "pinServedSiteDirIntoEnv({ target: target })";

/**
 * `runServeCommand` is declared last in `serve.ts`, so everything from its signature to end of
 * file IS its body — no matching-brace parser needed, and no risk of accidentally reading into a
 * sibling function's body instead.
 */
function readRunServeCommandBody(source: string): string {
  const start = source.indexOf(RUN_SERVE_COMMAND_SIGNATURE);
  assert.notEqual(
    start,
    -1,
    `could not find "${RUN_SERVE_COMMAND_SIGNATURE}" in serve.ts -- has runServeCommand been renamed, ` +
      "moved, or had its export changed? Update RUN_SERVE_COMMAND_SIGNATURE above if so."
  );
  return source.slice(start);
}

test("runServeCommand's body actually CALLS pinServedSiteDirIntoEnv, not just imports/defines it", () => {
  const source = fs.readFileSync(SERVE_TS_PATH, "utf8");
  const body = readRunServeCommandBody(source);

  const callLine = body.split("\n").find((line) => line.includes(PIN_CALL));
  assert.ok(
    callLine,
    `runServeCommand no longer contains the literal call "${PIN_CALL}". Deleting or renaming that ` +
      "call site silently reintroduces the TOVU_SITE_DIR split-brain between this process and the " +
      "agent daemon it spawns (chat.db, the ops journal, skills/agent-plugin roots, and the chat-" +
      "attachment staging directory all diverge again) -- see serve.ts's own header on " +
      "pinServedSiteDirIntoEnv for the full incident. serve-site-dir-pin.unit.test.ts alone cannot " +
      "catch this: it calls the primitive directly and never goes through runServeCommand."
  );
  assert.doesNotMatch(
    callLine!.trim(),
    /^\/\//,
    `found "${PIN_CALL}" in runServeCommand's body, but the line is commented out -- it must ` +
      "actually execute, not merely be present as text."
  );
});

test("sanity: the exact call-site text is not also the primitive's own declaration line (a regex that matched both would prove nothing)", () => {
  const source = fs.readFileSync(SERVE_TS_PATH, "utf8");
  const occurrences = source.split(PIN_CALL).length - 1;
  assert.equal(
    occurrences,
    1,
    `expected "${PIN_CALL}" to appear exactly once in serve.ts (the call site); found ${occurrences}. ` +
      "The primitive's own declaration destructures and types the target, so it does not also " +
      "match this literal call string."
  );
});

/**
 * LAN-bind plan (2026-09-23), Slice 1: same "correct primitive, unwired call site" gap as
 * `pinServedSiteDirIntoEnv` above, for `resolveBindHost`/`app.listen(port, host)`. The banned
 * `serve-command*.integration.test.ts` family is the only suite that would exercise a real bound
 * listener's actual interface, so a source-text check is the only net available here too.
 */
test("runServeCommand's body resolves --host/TOVU_HOST via resolveBindHost({ raw: input.host ?? bootEnv.TOVU_HOST, fallback: DEFAULT_LOCAL_BIND_HOST, source: \"--host/TOVU_HOST\", invalidHost: ({ message }) => new ValidationError({ message }) })", () => {
  const source = fs.readFileSync(SERVE_TS_PATH, "utf8");
  const body = readRunServeCommandBody(source);
  assert.ok(
    body.includes("resolveBindHost({ raw: input.host ?? bootEnv.TOVU_HOST, fallback: DEFAULT_LOCAL_BIND_HOST, source: \"--host/TOVU_HOST\", invalidHost: ({ message }) => new ValidationError({ message }) })"),
    "runServeCommand no longer resolves --host/TOVU_HOST with " +
      "resolveBindHost({ raw: input.host ?? bootEnv.TOVU_HOST, fallback: DEFAULT_LOCAL_BIND_HOST, source: \"--host/TOVU_HOST\", invalidHost: ({ message }) => new ValidationError({ message }) }) -- deleting or rewording " +
      "that call silently reintroduces the all-interfaces default for tovu serve, or drops --host's precedence " +
      "over TOVU_HOST (see ADS-memory/.local-artifacts/lan-bind-plan-2026-09-23.md)."
  );
});

/**
 * The bind itself moved out of `serve.ts` into `serve-listen.ts`'s `listenOnce` (reached via
 * `serveListening`), so the host now crosses two files: `runServeCommand` hands the resolved host to
 * `serveListening({ ..., listen: { host, port } })`, and `listenOnce` passes it to
 * `serving.app.listen(port, host)`. Both hops are pinned to their own function body so no edit elsewhere
 * in either file can satisfy the scan. The behavioural net for the same contract is the
 * "SIGTERM and SIGINT stop routines once before storage closes" scenarios below, which assert the exact
 * `app.listen` arguments for each TOVU_HOST/--host combination against an in-process app double.
 */
const SERVE_LISTEN_TS_PATH = path.resolve(import.meta.dirname, "../../commands/serve-listen.ts");
const LISTEN_ONCE_SIGNATURE = "function listenOnce(";

/** `listenOnce`'s body: from its signature to the first top-level closing brace after it. */
function readListenOnceBody(source: string): string {
  const start = source.indexOf(LISTEN_ONCE_SIGNATURE);
  assert.notEqual(
    start,
    -1,
    `could not find "${LISTEN_ONCE_SIGNATURE}" in serve-listen.ts -- has listenOnce been renamed or moved? ` +
      "Update LISTEN_ONCE_SIGNATURE above if so."
  );
  const end = source.indexOf("\n}\n", start);
  assert.notEqual(end, -1, "listenOnce's body has no top-level closing brace in serve-listen.ts");
  return source.slice(start, end);
}

test("runServeCommand's body passes the resolved host into app.listen(port, host)", () => {
  const body = readRunServeCommandBody(fs.readFileSync(SERVE_TS_PATH, "utf8"));
  assert.ok(
    body.includes("serveListening({ input, target, owned, optional, deps, listen: { host, port } })"),
    "runServeCommand no longer hands the resolved host to serveListening's listen context -- the listener " +
      "would bind without it and silently revert to Node's own all-interfaces default, undoing the loopback default."
  );
  const listenOnce = readListenOnceBody(fs.readFileSync(SERVE_LISTEN_TS_PATH, "utf8"));
  assert.ok(
    listenOnce.includes("serving.app.listen(port, host)"),
    "serve-listen.ts's listenOnce no longer calls app.listen(port, host) -- a bare app.listen(port) silently reverts " +
      "to Node's own all-interfaces default, undoing the loopback default."
  );
});

test("program.ts registers --host and threads it into runServeCommand's input", () => {
  const programSource = fs.readFileSync(path.resolve(import.meta.dirname, "../../program.ts"), "utf8");
  assert.ok(
    programSource.includes('.option("--host <ip>"'),
    'program.ts no longer registers a --host <ip> option on the serve command -- an operator has no CLI flag ' +
      'to widen or narrow the bind host without exporting TOVU_HOST (see ADS-memory/.local-artifacts/lan-bind-plan-2026-09-23.md).'
  );
  assert.ok(
    programSource.includes("host: options.host"),
    "program.ts's serve action no longer threads options.host into runServeCommand's input -- the --host flag " +
      "would be parsed but silently ignored."
  );
});

test("the BR-07 shutdown uses the shared bounded store close with the composition and boot work", () => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, "../../commands/serve-listen.ts"), "utf8");
  const body = source.slice(source.indexOf("function installShutdown("), source.indexOf("async function onListening("));
  assert.ok(body.includes("closeStoreOnShutdown({"));
  assert.ok(body.includes("close: () => closeSiteDirBoot(owned.bootResult, { composed: owned.composedStore })"), "the shared close must close the composition and the CLI's borrowed content handle");
  assert.ok(body.includes("bootWork: () => owned.bootWork"), "boot work must settle before the store closes");
  assert.ok(body.includes("await stopServingWithinGrace({ server, workers:"));
  assert.ok(body.includes("onShutdown: shutdownAssistantDaemon"));
});

test("SIGTERM and SIGINT stop routines once before storage closes", async (t) => {
  const { EventEmitter } = await import("node:events");
  const envBefore = { ...process.env };
  const signals = new Map<string, () => void>();
  const listens: unknown[][] = [];
  const composedStore = { fixture: "composed" };
  let closeStarted = false;
  let releaseClose!: () => void;
  let closed: Promise<void>;
  let exitCode: number | undefined;
  let observeExit: ((code: number) => void) | undefined;
  const stopped: string[] = [];
  const bootResult: { config: { port: number }; workspaceId: string; storage: { kind: string }; db: object; store?: { pgliteSocketPath: string } } = { config: { port: 3456 }, workspaceId: "wiring-workspace", storage: { kind: "sqlite" }, db: {} };
  const deps: { workspaceId: string; legacyPublishCredentialsReady?: Promise<void>; identityReady?: Promise<unknown> } = { workspaceId: bootResult.workspaceId };
  // Per-scenario switches for the steps around the listener (see the scenarios below).
  let daemonWanted = false;
  const daemonStarts: unknown[][] = [];
  let lifecycle: { ok: boolean; modules: unknown[] } = { ok: true, modules: [] };
  const criticalFailureLogs: unknown[] = [];
  let leaseReadyError: Error | undefined;
  let callbackFailure: Error | undefined;
  let attached = false;
  let bootCalls = 0;
  let serverCloses = 0;
  /** Off by default: the BR-07 shutdown's worker-stop order is asserted without the listener's own "close" hook. */
  let emitCloseEvent = false;
  const leaseClaims: unknown[] = [];
  // Boot work the composition starts and returns before it finishes: the detached legacy
  // publish-credential tail (on `deps`) and `createApp`'s BYOK pass (`createServingApp`'s `bootWork`).
  // The store close must wait for both, or they log "The database connection is not open".
  function deferred(): { promise: Promise<void>; resolve: () => void } {
    // Promise's executor assigns the resolver synchronously, before this helper returns.
    let resolve!: () => void;
    return { promise: new Promise<void>((res) => (resolve = res)), resolve };
  }
  let legacyWork = deferred();
  let byokWork = deferred();
  const moduleStubs = new Map<string, Record<string, unknown>>();
  function module(relative: string, namedExports: Record<string, unknown>): void {
    moduleStubs.set(new URL(relative, import.meta.url).href, namedExports);
  }
  module("../../../server/runtime/composition/site-dir.ts", {
    bootSiteDir: async ({ dir }: { dir: string }) => {
      bootCalls++;
      assert.equal(process.env.TOVU_SITE_DIR, dir, "site must be pinned before boot reads it");
      return bootResult;
    },
  });
  module("../../../platform/site-dir/boot-site-dir.ts", {
    closeSiteDirBoot: async (boot: unknown, { composed: store }: { composed?: unknown }) => {
      assert.equal(boot, bootResult);
      assert.equal(store, composedStore);
      closeStarted = true;
      await closed;
    },
  });
  module("../../../server/runtime/composition/deps.ts", {
    createSiteRouteDeps: async (_required: Record<string, never>, { dbPath, overrides }: { dbPath: string; overrides: { onStoreOpened(required: { store: unknown }, optional?: Record<string, never>): void; siteBinding: { dir: string } } }) => {
      // The site's resolved placement (data.nosync on a sites-home site since 1cffdf3cf), not a fixed root file.
      assert.equal(dbPath, resolveSiteDatabasePaths({ dir: process.env.TOVU_SITE_DIR! }).contentDbPath);
      assert.equal(overrides.siteBinding.dir, process.env.TOVU_SITE_DIR);
      overrides.onStoreOpened({ store: composedStore });
      return deps;
    },
  });
  module("../../../server/runtime/composition/serving-app.ts", {
    createServingApp: () => ({
      app: { listen: (...args: unknown[]) => {
        listens.push(args);
        const server = new EventEmitter() as InstanceType<typeof EventEmitter> & { close(done?: () => void): void; address(): { port: number } };
        server.address = () => ({ port: 4567 });
        server.close = done => {
          serverCloses += 1;
          if (emitCloseEvent) server.emit("close");
          done?.();
        };
        queueMicrotask(() => server.emit("listening"));
        return server;
      } },
      // P3-T1a.T: createServingApp always returns the routines handle, and serve records it as the first worker.
      routines: { stop: async () => { stopped.push("routines"); } },
      releaseOnShutdown: async () => {},
      outboxDrainer: { stop: async () => { stopped.push("outbox"); } },
      trashSweeper: { stop: async () => { stopped.push("trash"); } },
      themeWatcher: { stop: async () => { stopped.push("themes"); } },
      formPullTrigger: { stop: async () => { stopped.push("form-pull"); } },
      postGoLiveSweep: { stop: async () => { stopped.push("go-live"); } },
      webhookDeliveryWorker: { stop: async () => { stopped.push("webhooks"); } },
      domainBindingSweeper: { stop: async () => { stopped.push("dns-sweep"); } },
      siteSearchMaintenance: { stop: async () => { stopped.push("site-search"); } },
      bootWork: [byokWork.promise],
    }),
  });
  // The running lease (1cffdf3cf) releases on a real process exit, which this test mocks away; each
  // scenario would otherwise find the previous one still "Running in Web".
  module("../../../platform/site-dir/site-running.ts", { claimServingSite, claimSiteRunning: (claim: unknown) => (leaseClaims.push(claim), { attached: attached ? { port: 4320 } : null, ready: () => { if (leaseReadyError) throw leaseReadyError; }, release: () => {} }) });
  module("../../../features/plugin-runtime/sdk-resolver.ts", { registerPluginSdkResolver: () => {} });
  module("../../../server/runtime/boot/process-error-guards.ts", { installUnhandledRejectionGuard: () => {} });
  module("../../../server/runtime/boot/boot-readiness-gate.ts", { runProductionReadinessGateOrExit: async () => {} });
  // Startup IPC and the private callback listener are approved boot steps. Keep this
  // wiring test entirely in-process; the listener's implementation has its own tests.
  module("../../../platform/secrets/startup-secrets.ts", { initializeStartupSecrets: async () => {} });
  module("../../../server/runtime/boot/site-daemon-listener.ts", { startSiteDaemonListener: async () => {
    if (callbackFailure) throw callbackFailure;
    return { origin: "http://127.0.0.1:4568", close: async () => {} };
  } });
  module("../../../server/runtime/boot/site-key-boot-notice.ts", { warnIfNoSiteKeyAtBoot: () => {} });
  module("../../../server/runtime/composition/site-key-write-bindings.ts", { ensureSiteKeyForBoot: async () => {} });
  module("../../../server/runtime/boot/bootstrap.ts", { buildBootModules: () => [], logCriticalBootFailures: (result: unknown) => { criticalFailureLogs.push(result); } });
  module("../../../server/runtime/lifecycle/boot-lifecycle.ts", { runBootLifecycle: async () => lifecycle });
  module("../../../server/runtime/lifecycle/readiness-state.ts", { setReadinessSnapshot: () => {} });
  module("../../../server/runtime/lifecycle/agent-daemon-port.ts", { ensureAgentDaemonPortResolved: async () => {} });
  module("../../../server/runtime/boot/agent-daemon-wanted.ts", { agentDaemonWanted: async () => daemonWanted });
  module("../../../server/inbound/assistant/index.ts", { startAssistantDaemon: (...args: unknown[]) => { daemonStarts.push(args); }, shutdownAssistantDaemon: () => {} });
  module("../../../assistant/index.ts", { ensureAgentDaemonToken: () => {} });
  module("../../../server/inbound/admin-http/admin-dev-proxy.ts", { registerAdminDevProxyUpgrade: () => {} });
  // Preserve other exports used by transitive imports while observing only the command's dependencies.
  const originals = await Promise.all([...moduleStubs.keys()].map(url => import(url)));
  let index = 0;
  for (const [url, stub] of moduleStubs) t.mock.module(url, { namedExports: { ...originals[index++], ...stub } });
  // Node emits module-mocking warnings asynchronously; finish harness setup before observing boot errors.
  await new Promise(resolve => setImmediate(resolve));
  const once = process.once.bind(process);
  t.mock.method(process, "once", ((event: string, listener: () => void) => {
    if (event === "SIGINT" || event === "SIGTERM") { signals.set(event, listener); return process; }
    return once(event, listener);
  }) as typeof process.once);
  t.mock.method(process, "exit", ((code: number) => { exitCode = code; observeExit?.(code); }) as typeof process.exit);
  const logged: string[] = [];
  let sequence = 0;
  const loggedSequence: number[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => { logged.push(args.map(String).join(" ")); loggedSequence.push(sequence++); });
  const errors: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });
  const stderr: string[] = [];
  const writeStderr = process.stderr.write.bind(process.stderr);
  t.mock.method(process.stderr, "write", ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    stderr.push(String(chunk));
    return (writeStderr as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write);
  const stdout: string[] = [];
  const stdoutSequence: number[] = [];
  t.mock.method(process.stdout, "write", (chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    stdoutSequence.push(sequence++);
    return true;
  });
  const readinessFailure = new Error("identity seeding failed");
  const { runServeCommand } = await import("../../commands/serve.js");
  // The boot-session route's default redeem: serve's emitted token must be redeemable through it.
  const { redeemBootSessionToken } = await import("../../../features/identity/boot-session-token-binding.js");
  try {
    for (const scenario of [
      { env: undefined, host: undefined, expected: "127.0.0.1", daemonWanted: true },
      { env: "0.0.0.0", host: undefined, expected: "0.0.0.0", identityFails: true },
      // A PGlite owner hands the daemon its socket; the desktop shell's run is recorded as Desktop.
      { env: "0.0.0.0", host: "127.0.0.1", expected: "127.0.0.1", daemonWanted: true, pgliteSocketPath: "/tmp/wiring-pglite.sock", runningApp: "Desktop" },
      // `::` is Node's own all-interfaces default: the listener gets no host argument at all.
      { env: "::", host: undefined, expected: undefined, emitBootToken: true },
    ]) {
      daemonWanted = scenario.daemonWanted === true;
      if (scenario.pgliteSocketPath === undefined) delete bootResult.store;
      else bootResult.store = { pgliteSocketPath: scenario.pgliteSocketPath };
      if (scenario.runningApp === undefined) delete process.env.TOVU_RUNNING_APP;
      else process.env.TOVU_RUNNING_APP = scenario.runningApp;
      leaseClaims.length = 0;
      daemonStarts.length = 0;
      errors.length = 0;
      logged.length = 0;
      loggedSequence.length = 0;
      stdout.length = 0;
      stdoutSequence.length = 0;
      sequence = 0;
      stderr.length = 0;
      if (scenario.identityFails === true) {
        const failing = Promise.reject(readinessFailure);
        failing.catch(() => {});
        deps.identityReady = failing;
      } else delete deps.identityReady;
      if (scenario.env === undefined) delete process.env.TOVU_HOST;
      else process.env.TOVU_HOST = scenario.env;
      const target = path.resolve("/tmp/tovu-serve-wiring-fixture");
      closed = new Promise<void>(resolve => { releaseClose = resolve; });
      closeStarted = false;
      exitCode = undefined;
      stopped.length = 0;
      legacyWork = deferred();
      byokWork = deferred();
      deps.legacyPublishCredentialsReady = legacyWork.promise;
      await runServeCommand({ dir: target, port: "4567", host: scenario.host, emitBootToken: scenario.emitBootToken });
      assert.deepEqual(listens.at(-1), scenario.expected === undefined ? [4567] : [4567, scenario.expected]);
      await new Promise(resolve => setImmediate(resolve));
      const startup = `tovu serve: dir=${target} port=4567 schemaVersion=`;
      const startupIndex = logged.findIndex(line => line.startsWith(startup));
      assert.ok(startupIndex >= 0, "the documented startup line is printed once the listener is bound");
      assert.equal(logged.some(line => line.includes("bootToken")), false);
      if (scenario.emitBootToken === true) {
        assert.equal(stdout.length, 1);
        assert.match(stdout[0], /^tovu serve: bootToken=\S+\n$/);
        assert.ok(stdoutSequence[0] < loggedSequence[startupIndex], "the boot token is written before the startup line");
        const emitted = stdout[0].slice("tovu serve: bootToken=".length, -1);
        assert.equal(redeemBootSessionToken({ rawToken: emitted }), true, "serve mints into the same store the boot-session route redeems from");
      } else assert.deepEqual(stdout, []);
      const widened = stderr.filter(line => line.includes("this site is reachable from other machines"));
      if (scenario.expected === "127.0.0.1") assert.deepEqual(widened, []);
      else assert.deepEqual(widened, [`tovu serve: warning: listening on ${scenario.expected ?? "all interfaces"}; this site is reachable from other machines on your network (--host/TOVU_HOST)\n`]);
      // Boot registers the daemon cold, exactly once; eligibility and seeding gate the first demand.
      assert.equal(daemonStarts.length, 1);
      const [spawnInput, startOptions] = daemonStarts[0] as [unknown, { registerProcessSignalHandlers: boolean; beforeStart: () => Promise<void> }];
      assert.deepEqual(spawnInput, { workspaceId: "wiring-workspace", siteDir: target, pgSocketPath: scenario.pgliteSocketPath,
        siteApiOrigin: `http://${scenario.expected === "127.0.0.1" ? "127.0.0.1" : "localhost"}:4567`, siteCallbackOrigin: "http://127.0.0.1:4568" });
      assert.equal(startOptions.registerProcessSignalHandlers, false);
      assert.equal(typeof startOptions.beforeStart, "function");
      if (scenario.identityFails === true) await assert.rejects(startOptions.beforeStart(), readinessFailure);
      else if (scenario.daemonWanted === true) await startOptions.beforeStart();
      else await assert.rejects(startOptions.beforeStart(), /the assistant daemon is disabled for this site/);
      // A failed seeder no longer logs at boot: the refusal surfaces on the demand that awaited it.
      assert.deepEqual(errors, []);
      assert.equal(process.env.TOVU_SITE_DIR, target);
      assert.ok(signals.has("SIGTERM"));
      assert.ok(signals.has("SIGINT"));
      signals.get(scenario.host ? "SIGINT" : "SIGTERM")!();
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(stopped, ["routines", "outbox", "trash", "themes", "form-pull", "go-live", "webhooks", "dns-sweep", "site-search"], "shutdown must stop all workers before closing storage");
      assert.equal(closeStarted, false, "the store close must wait for the boot work still running");
      legacyWork.resolve();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(closeStarted, false, "the BYOK tool-registration pass is still running");
      byokWork.resolve();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(closeStarted, true);
      assert.equal(exitCode, undefined, "storage close is still pending; exit must wait");
      releaseClose();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(exitCode, 0);
      assert.deepEqual(stopped, ["routines", "outbox", "trash", "themes", "form-pull", "go-live", "webhooks", "dns-sweep", "site-search"], "each worker stops exactly once");
    }

    // The serving app's idle-stop port must defer teardown until its HTTP reply can be sent.
    const servingModule = await import("../../../server/runtime/composition/serving-app.js");
    const idlePorts: { stopForIdle?: (input: { exitCode: number }) => void } = {};
    const idleEvents: string[] = [];
    closed = Promise.resolve();
    legacyWork.resolve();
    byokWork.resolve();
    delete deps.identityReady;
    delete process.env.TOVU_HOST;
    await runServeCommand({ dir: "/tmp/tovu-idle-stop-fixture", port: "4567" }, {
      createServingApp: (routeDeps, options = {}) => {
        idlePorts.stopForIdle = options.stopForIdle;
        assert.ok(idlePorts.stopForIdle);
        assert.throws(() => idlePorts.stopForIdle!({ exitCode: 0 }), { message: "site shutdown is not ready" });
        return { ...servingModule.createServingApp(routeDeps, options),
          siteRetention: {
            listenerReady: () => { idleEvents.push("ready"); },
            stop: async () => { idleEvents.push("retention-stop"); },
            runOnce: async () => assert.fail("this command does not trigger retention passes"),
            lastReport: () => assert.fail("this command does not read retention reports"),
          },
          releaseOnShutdown: () => { idleEvents.push("release"); },
        };
      },
    });
    assert.deepEqual(idleEvents, ["ready"]);
    const idleExit = new Promise<number>(resolve => { observeExit = resolve; });
    assert.ok(idlePorts.stopForIdle);
    idlePorts.stopForIdle({ exitCode: 7 });
    assert.deepEqual(idleEvents, ["ready"], "teardown is deferred beyond the reply's current stack");
    assert.equal(await idleExit, 7);
    observeExit = undefined;
    assert.deepEqual(idleEvents, ["ready", "retention-stop", "release"]);

    attached = true;
    const priorBootCalls = bootCalls;
    const priorListens = listens.length;
    await runServeCommand({ dir: "/tmp/already-running-site", port: "4567" });
    assert.equal(bootCalls, priorBootCalls, "an attachment never opens the database");
    assert.equal(listens.length, priorListens, "an attachment never binds a second listener");
    attached = false;

    // Refusals after the boot: nothing keeps serving, and what the boot opened is closed again.
    const refusalTarget = path.resolve("/tmp/tovu-serve-wiring-fixture");
    delete process.env.TOVU_HOST;
    delete deps.identityReady;
    closed = Promise.resolve();
    legacyWork = deferred();
    legacyWork.resolve();
    deps.legacyPublishCredentialsReady = legacyWork.promise;
    byokWork = deferred();
    byokWork.resolve();

    // A critical boot module failing refuses to serve: failures logged, no listener, store closed.
    lifecycle = { ok: false, modules: [{ name: "settings", status: "failed" }] };
    const listensBeforeRefusal = listens.length;
    closeStarted = false;
    stopped.length = 0;
    await assert.rejects(runServeCommand({ dir: refusalTarget, port: "4567" }), (error: unknown) => {
      assert.equal((error as Error).message, "Refusing to boot — a critical module failed. See failures above.");
      return true;
    });
    assert.deepEqual(criticalFailureLogs, [lifecycle]);
    assert.equal(listens.length, listensBeforeRefusal, "a refused boot never listens");
    assert.deepEqual(stopped, [], "no worker was started yet");
    assert.equal(closeStarted, true);
    lifecycle = { ok: true, modules: [] };

    // The running-site record failing to take the bound port closes the listener and the workers.
    leaseReadyError = new Error("site registry unwritable");
    delete process.env.TOVU_RUNNING_APP;
    delete bootResult.store;
    emitCloseEvent = true;
    const closesBefore = serverCloses;
    closeStarted = false;
    stopped.length = 0;
    await assert.rejects(runServeCommand({ dir: refusalTarget, port: "4567" }), (error: unknown) => error === leaseReadyError);
    assert.equal(serverCloses, closesBefore + 1, "the just-bound listener is closed again");
    // The closed listener's own "close" hook stops the theme watcher first; the release then stops every worker.
    assert.deepEqual(stopped, ["themes", "routines", "outbox", "trash", "themes", "form-pull", "go-live", "webhooks", "dns-sweep", "site-search"]);
    assert.equal(closeStarted, true);
    leaseReadyError = undefined;

    callbackFailure = new Error("private daemon listener failed");
    const closesBeforeCallbackFailure = serverCloses;
    closeStarted = false;
    stopped.length = 0;
    await assert.rejects(runServeCommand({ dir: refusalTarget, port: "4567" }), error => error === callbackFailure);
    assert.equal(serverCloses, closesBeforeCallbackFailure + 1);
    assert.deepEqual(stopped, ["themes", "routines", "outbox", "trash", "themes", "form-pull", "go-live", "webhooks", "dns-sweep", "site-search"]);
    assert.equal(closeStarted, true, "a private listener failure releases the already opened store");
    callbackFailure = undefined;
  } finally {
    releaseClose();
    for (const key of Object.keys(process.env)) if (!(key in envBefore)) delete process.env[key];
    Object.assign(process.env, envBefore);
  }
});
