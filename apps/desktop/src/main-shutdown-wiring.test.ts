/**
 * @file Static-analysis tests for the Electron entry's (`src/main/index.ts`, formerly `main.ts`)
 * shutdown wiring (D-09) — that `before-quit` waits for every tracked teardown and holds a repeat
 * quit during its drain. The window side (a `closed` teardown is TRACKED, the crash-safety row
 * outlives the child, an old window's close cannot drop a replacement entry, a Stop that cannot
 * confirm exit keeps its row) is tested through the real module in
 * `src/main/windows/site-window.test.ts`. The `before-quit` handler has no module yet, so it is
 * still run here as a cut-out with injected fakes.
 *
 * Source text, for the reason `main-speech-wiring.test.ts` documents at length: `main.ts`
 * requires `"electron"` at module scope, so `require`-ing it under plain `node --test` crashes
 * before proving anything. The drain's own behaviour is covered where it lives
 * (`shutdown-tracker.test.ts`); what only this file can check is that `main.ts` uses it, and in
 * the one arrangement where the use is correct.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import os from "node:os";
import { stripTypeScriptTypes } from "node:module";
import { formatErrorForLog } from "@jini-ai/core";
import { createShutdownTracker, decideBeforeQuit } from "@jini-ai/desktop-host/shutdown";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { handleStop } from "./project-ipc.server.ts";
import { createKeyedSerializer } from "@jini-ai/sidecar/supervisor";
import { sitesFilePath, trackSite } from "./tracked-sites.ts";
import { sourceFunction } from "./renderer/source.test-support.ts";
import { disposeDesktopAgentRuntime } from "./main/boot/boot-sequence.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const source = fs.readFileSync(path.join(__dirname, "main", "index.ts"), "utf8");

test('the entry defines lifecycle cleanup that clears maintenance, retries and recovering windows', () => {
  const timer = {};
  const cleared: unknown[] = [];
  let disposals = 0;
  const recoveringSiteWindows = new Map([['/site', {}]]);
  const stop = sourceFunction({ source, name: 'stopSiteLifecycle' }, { bindings: {
    clearInterval: (value: unknown) => { cleared.push(value); }, siteMaintenanceTimer: timer,
    siteLifecycle: { dispose: () => { disposals++; } }, recoveringSiteWindows,
  } });
  stop();
  stop();
  assert.deepEqual(cleared, [timer, undefined]);
  assert.equal(disposals, 2);
  assert.equal(recoveringSiteWindows.size, 0);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => { resolve = res; });
  return { promise, resolve };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Just the `app.on("before-quit", ...)` handler, up to its closing `});`. Anchored at a line start:
 *  a doc comment earlier in main.ts mentions `app.on("before-quit")` in prose. */
function beforeQuitHandler() {
  const start = source.indexOf('\napp.on("before-quit", ');
  assert.notEqual(start, -1, 'expected an app.on("before-quit", ...) handler in main.ts');
  const end = source.indexOf("\n});", start);
  assert.notEqual(end, -1, "could not find the end of the before-quit handler");
  return source.slice(start, end);
}

/** The real handler and its adjacent helpers as JavaScript the VM can run with shared bindings. */
function runnableBeforeQuitHandler(): string {
  const handler = beforeQuitHandler();
  const helpersStart = source.indexOf("\nfunction hideAppWhileQuitting(");
  assert.notEqual(helpersStart, -1, "expected the quit helpers before the before-quit handler");
  return stripTypeScriptTypes(`${source.slice(helpersStart, source.indexOf(handler))}${handler}\n});`);
}

test("before-quit waits on in-flight teardowns, not only on openSites", async () => {
  // The defect: the `closed` handler empties `openSites` synchronously and only then begins
  // stopping the child, so closing the last window made this read "nothing to drain" while a
  // `detached` tovu serve was still alive — and it outlives the app.
  const quit = source.slice(source.indexOf('app.on("before-quit"'));
  assert.match(quit, /pendingTeardowns\.size === 0/, "before-quit must see that a teardown is still running");
  assert.match(quit, /pendingTeardowns\.drain\(\)/, "before-quit must actually wait for those teardowns");
  // P3-T1b.T: quit removes the routine resume listener and its debounce timer before the drain.
  assert.match(quit, /disposeDesktopRoutines\(\)/, "before-quit must dispose the routine wake relay");
  assert.doesNotMatch(
    quit.slice(0, quit.indexOf("\n}")),
    /if \(openSites\.size === 0 \|\| shuttingDown\) return;/,
    "openSites.size alone is the condition that let the app quit mid-teardown",
  );

  const teardown = deferred();
  const productDisposal = deferred();
  const shutdownOrder: string[] = [];
  const pendingTeardowns = createShutdownTracker({});
  pendingTeardowns.track({ promise: teardown.promise });
  let onQuit!: (event: { preventDefault: () => void }) => void;
  let prevented = 0;
  let finalQuits = 0;
  let lifecycleStops = 0;
  let quitNotifications = 0;
  vm.runInNewContext(runnableBeforeQuitHandler(), {
    lastWindowQuit: { onQuitStarted: () => { quitNotifications++; } },
    stopSiteLifecycle: () => { lifecycleStops++; },
    app: {
      on: (_event: string, listener: typeof onQuit) => { onQuit = listener; },
      quit: () => { shutdownOrder.push("quit"); finalQuits++; },
      exit: () => { assert.fail("the pending teardown must settle before the deadline"); },
    },
    productState: { disposers: [() => { shutdownOrder.push("product-listeners"); }, () => { shutdownOrder.push("product-memory"); }],
      product: { dispose: () => { shutdownOrder.push("product"); return productDisposal.promise; } } },
    siteThemePreviews: { dispose: () => { shutdownOrder.push("previews"); } },
    desktopAgentRuntime: { dispose: async () => { shutdownOrder.push("runtime"); } },
    desktopChatHost: undefined, disposeDesktopAgentRuntime,
    desktopMcpHttp: { close: async () => { shutdownOrder.push("mcp"); } },
    stopRunningImports: async () => { shutdownOrder.push("imports"); },
    desktopAgentService: { shutdown: async () => { shutdownOrder.push("agent-service"); } },
    siteDiscovery: { abortAll: () => {} },
    disposeDesktopRoutines: () => {},
    quitPhase: "idle", openSites: new Map(), pendingTeardowns,
    decideBeforeQuit, desktopUpdater: { finalQuitHeldForUpdate: () => false },
    setTimeout, clearTimeout, QUIT_DEADLINE_MS: 30_000,
  });
  onQuit({ preventDefault: () => { prevented++; } });
  try {
    await flush();
    assert.equal(prevented, 1);
    assert.equal(quitNotifications, 1);
    assert.equal(lifecycleStops, 1);
    assert.equal(finalQuits, 0, "app.quit() must await a tracked teardown even with no open windows");
    assert.deepEqual(shutdownOrder, ["product-listeners", "product-memory", "product", "runtime", "mcp", "imports", "previews", "agent-service"]);
    teardown.resolve();
    await flush();
    assert.equal(finalQuits, 0, "app.quit() must also await product telemetry after the site teardown finishes");
  } finally {
    teardown.resolve();
    productDisposal.resolve();
    await pendingTeardowns.drain();
    await flush();
  }
  assert.equal(finalQuits, 1);
  assert.deepEqual(shutdownOrder, ["product-listeners", "product-memory", "product", "runtime", "mcp", "imports", "previews", "agent-service", "quit"]);
});

test("Quit during a card Stop waits for its tracked teardown after openSites becomes empty", async (t) => {
  // `project-ipc.ts`'s deps bag is built by `buildProjectDeps` (5bf4fd314 moved it out of an inline
  // `const projectDeps = {`); its body runs to the first top-level `}`. A missing anchor fails here
  // rather than matching against an empty slice.
  const depsStart = source.indexOf("\nfunction buildProjectDeps(");
  assert.ok(depsStart >= 0, "src/main/index.ts must build project-ipc's deps in buildProjectDeps");
  assert.match(source.slice(depsStart, source.indexOf("\n}\n", depsStart)), /\n\s*pendingTeardowns,/,
    "card Stop must receive the same tracker before-quit drains");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tovu-card-stop-quit-"));
  const projectsPath = sitesFilePath({ userDataDir: root });
  trackSite({ beforeAddedRows: () => {}, projectsPath, siteDir: root });
  const stop = deferred();
  const pendingTeardowns = createShutdownTracker({});
  const openSites = new Map([[root, { server: { port: 4321, pid: 123, stop: () => stop.promise } }]]);
  let closedRows = 0;
  const stopping = handleStop({ id: root, deps: {
    projectsPath, registryPath: root, repoRoot: root, serializer: createKeyedSerializer({}),
    openSites, pendingTeardowns, readSiteName: () => "alpha", readPreviewVersion: () => null,
    recordSiteClosed: () => { closedRows++; },
  } });
  let onQuit!: (event: { preventDefault: () => void }) => void;
  let finalQuits = 0;
  let prevented = 0;
  let lifecycleStops = 0;
  let quitNotifications = 0;
  let imports = 0;
  const shutdownOrder: string[] = [];
  vm.runInNewContext(runnableBeforeQuitHandler(), {
    lastWindowQuit: { onQuitStarted: () => { quitNotifications++; } },
    stopSiteLifecycle: () => { lifecycleStops++; },
    app: {
      on: (_event: string, listener: typeof onQuit) => { onQuit = listener; },
      quit: () => { shutdownOrder.push("quit"); finalQuits++; },
      exit: () => assert.fail("Stop must settle before the quit deadline"),
    },
    siteThemePreviews: { dispose: () => {} }, desktopAgentRuntime: { dispose: async () => {} },
    desktopChatHost: undefined, disposeDesktopAgentRuntime,
    desktopMcpHttp: { close: async () => {} }, desktopAgentService: { shutdown: async () => {} },
    stopRunningImports: async () => { imports++; },
    productState: { disposers: [() => { shutdownOrder.push("product-listeners"); }],
      product: { dispose: async () => { shutdownOrder.push("product"); } } },
    siteDiscovery: { abortAll: () => {} },
    disposeDesktopRoutines: () => {},
    quitPhase: "idle", openSites, pendingTeardowns, decideBeforeQuit,
    desktopUpdater: { finalQuitHeldForUpdate: () => false }, setTimeout, clearTimeout, QUIT_DEADLINE_MS: 30_000,
  });
  try {
    await flush();
    assert.equal(openSites.size, 0);
    assert.equal(pendingTeardowns.size, 1);
    onQuit({ preventDefault: () => { prevented++; } });
    await flush();
    onQuit({ preventDefault: () => { prevented++; } });
    assert.equal(prevented, 2);
    assert.equal(quitNotifications, 2);
    assert.equal(lifecycleStops, 2);
    assert.equal(finalQuits, 0, "Quit must not outrun the card's pending Stop");
    assert.equal(closedRows, 0, "the recovery row must outlive the child");
    assert.deepEqual(shutdownOrder, ["product-listeners", "product"], "repeated quits dispose product telemetry once");
    assert.equal(imports, 1, "repeated quits stop running imports once");
  } finally {
    stop.resolve();
    await stopping;
    await pendingTeardowns.drain();
    await flush();
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.equal(finalQuits, 1);
  assert.equal(closedRows, 1);
  assert.deepEqual(shutdownOrder, ["product-listeners", "product", "quit"]);
});

test("a quit attempt during the drain is held until the drain completes, not let through", () => {
  // The second Cmd+Q: it re-entered before-quit with the drain already running, and the old
  // `|| shuttingDown) return;` let it through without preventDefault(), so Electron exited before the
  // parallel server.stop() calls finished and stranded detached tovu serve children.
  const handler = beforeQuitHandler();
  assert.doesNotMatch(handler, /\|\| shuttingDown\) return;/, "a guard that returns mid-drain lets a second quit exit Electron");
  const decide = handler.indexOf("decideBeforeQuit({ phase: quitPhase,");
  // The proceed branch may itself hold the final quit for an update install (main-updater-wiring.test.ts);
  // the preventDefault this test is about is the unconditional one after it.
  const proceed = handler.indexOf('if (action === "proceed") {');
  const prevent = handler.indexOf("\n  event.preventDefault();");
  const hold = handler.indexOf('if (action === "hold") return;');
  assert.notEqual(decide, -1, "before-quit must ask decideBeforeQuit with the current quitPhase");
  assert.ok(decide < proceed && proceed < prevent && prevent < hold, "a held attempt must be preventDefault()ed before it returns");
  assert.match(handler, /quitPhase = "draining";/);
  assert.match(
    handler,
    /\.finally\(\(\) => \{\s*clearTimeout\(drainDeadline\);\s*quitPhase = "drained";\s*app\.quit\(\);\s*\}\)/,
    "the drain's own closing app.quit() must be the one decideBeforeQuit lets through",
  );
});

test("signal and menu quits use the same shutdown deadline", () => {
  assert.match(source, /deadlineMs: QUIT_DEADLINE_MS,/, "a signal and a Cmd+Q must get the same bound");
});

test("macOS Quit hides all windows and the Dock icon before cleanup can stall", async () => {
  const events: string[] = [];
  const stuck = deferred();
  let onQuit!: (event: { preventDefault: () => void }) => void;
  let deadline!: () => void;
  vm.runInNewContext(runnableBeforeQuitHandler(), {
    app: {
      on: (_event: string, listener: typeof onQuit) => { onQuit = listener; },
      dock: { hide: () => { events.push("dock hidden"); } },
      quit: () => assert.fail("the pending cleanup did not finish"),
      exit: (code: number) => { events.push(`exit ${code}`); },
    },
    BrowserWindow: { getAllWindows: () => [1, 2].map(id => ({ hide: () => { events.push(`window ${id} hidden`); } })) },
    lastWindowQuit: { onQuitStarted: () => {} }, stopSiteLifecycle: () => {},
    disposeDesktopRoutines: () => {}, siteDiscovery: { abortAll: () => {} },
    productState: { disposers: [], product: { dispose: () => { events.push("cleanup started"); return stuck.promise; } } },
    desktopChatHost: undefined, desktopAgentRuntime: { dispose: async () => {} }, disposeDesktopAgentRuntime,
    desktopMcpHttp: { close: async () => {} }, stopRunningImports: async () => {},
    siteThemePreviews: { dispose: () => {} }, desktopAgentService: { shutdown: async () => {} },
    quitPhase: "idle", openSites: new Map(), pendingTeardowns: createShutdownTracker({}),
    decideBeforeQuit, desktopUpdater: { finalQuitHeldForUpdate: () => false },
    setTimeout: (callback: () => void, ms: number) => {
      assert.equal(ms, 15_000);
      deadline = callback;
      return { unref: () => {} };
    },
    QUIT_DEADLINE_MS: 15_000, console: { error: () => {} },
  });
  onQuit({ preventDefault: () => {} });
  const hidden = ["dock hidden", "window 1 hidden", "window 2 hidden"];
  assert.deepEqual(events.slice(0, hidden.length), hidden, "the UI must disappear synchronously, before waiting on cleanup");
  await flush();
  assert.deepEqual(events, [...hidden, "cleanup started"]);
  onQuit({ preventDefault: () => {} });
  deadline();
  assert.deepEqual(events, [...hidden, "cleanup started", "exit 1"], "a stalled drain must still exit at the deadline");
});

test("a failed agent-service shutdown still waits for every tracked teardown before quitting", async () => {
  // REGRESSION: a rejected `desktopAgentService.shutdown` skipped `pendingTeardowns.drain()`, so the
  // app quit without waiting for logouts and site stops.
  const teardown = deferred();
  const pendingTeardowns = createShutdownTracker({});
  pendingTeardowns.track({ promise: teardown.promise });
  let onQuit!: (event: { preventDefault: () => void }) => void;
  let finalQuits = 0;
  const logged: string[] = [];
  vm.runInNewContext(runnableBeforeQuitHandler(), {
    console: { error: (line: string) => { logged.push(line); } },
    formatErrorForLog, TOVU_ERROR_REDACTION_OPTIONS,
    lastWindowQuit: { onQuitStarted: () => {} },
    stopSiteLifecycle: () => {},
    app: {
      on: (_event: string, listener: typeof onQuit) => { onQuit = listener; },
      quit: () => { finalQuits++; },
      exit: () => { assert.fail("the pending teardown must settle before the deadline"); },
    },
    productState: { disposers: [], product: { dispose: async () => {} } },
    siteThemePreviews: { dispose: () => {} },
    desktopAgentRuntime: { dispose: async () => {} },
    desktopChatHost: undefined, disposeDesktopAgentRuntime,
    desktopMcpHttp: { close: async () => {} },
    stopRunningImports: async () => {},
    desktopAgentService: { shutdown: async () => { throw new Error("agent service stuck"); } },
    siteDiscovery: { abortAll: () => {} },
    disposeDesktopRoutines: () => {},
    quitPhase: "idle", openSites: new Map(), pendingTeardowns,
    decideBeforeQuit, desktopUpdater: { finalQuitHeldForUpdate: () => false },
    setTimeout, clearTimeout, QUIT_DEADLINE_MS: 30_000,
  });
  onQuit({ preventDefault: () => {} });
  try {
    await flush();
    assert.equal(finalQuits, 0, "the drain must still wait for the tracked teardown");
  } finally {
    teardown.resolve();
    await pendingTeardowns.drain();
    await flush();
  }
  assert.equal(finalQuits, 1);
  assert.equal(logged.length, 1);
  assert.match((logged[0] ?? ""), /Could not stop the agent service during Quit/);
  assert.match((logged[0] ?? ""), /agent service stuck/);
});
