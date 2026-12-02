import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { clearAssistantDaemonFailure, getAssistantDaemonFailureReasonCode, isAssistantDaemonKnownFailed, recordAssistantDaemonFailure } from "../readiness-state.js";
import { AGENT_DAEMON_EXIT_CODE } from "@tovu/contracts/daemon-exit-codes";
import * as lifecycle from "../daemon-supervisor.js";

// A namespace import keeps the suite loadable on a build without the demand gate, so a regression
// fails on behaviour (a boot-time spawn) rather than on module linking.
const {
  startAssistantDaemon, ensureAssistantDaemonReady, ensureAssistantDaemonStarted,
  restartAssistantDaemon, resetAssistantDaemonSingletonForTests, shutdownAssistantDaemon,
} = lifecycle;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test.afterEach(resetAssistantDaemonSingletonForTests);

// A failed assertion may trigger shutdown cleanup; this fake cannot identify a real process group.
const PARK_TEST_PID = 987_654_321;

test("concurrent wakes after idle parking refresh the port once, while warm demand keeps it", async () => {
  let refreshes = 0;
  const children: EventEmitter[] = [];
  startAssistantDaemon({ workspaceId: "wake-site", siteDir: "/unused" }, {
    parentIpc: false, registerProcessSignalHandlers: false,
    refreshPort: async () => { refreshes++; },
    readDiscovery: async () => ({ pid: PARK_TEST_PID, url: "http://127.0.0.1:9876" }),
    spawnDaemonProcess: () => {
      const child = Object.assign(new EventEmitter(), { pid: PARK_TEST_PID, kill: () => true });
      children.push(child); return child;
    },
  });
  await ensureAssistantDaemonReady({}, {});
  await ensureAssistantDaemonReady({}, {});
  assert.equal(refreshes, 1, "warm requests must keep the live daemon's origin");
  children[0]!.emit("exit", 88, null);
  await Promise.all([ensureAssistantDaemonReady({}, {}), ensureAssistantDaemonReady({}, {})]);
  assert.equal(refreshes, 2, "the released port must be checked again after parking");
  assert.equal(children.length, 2, "concurrent wakes share one preparation and spawn");
  children[1]!.emit("exit", 88, null);
});

test("bind failure diagnostics name the refreshed spawn port", async t => {
  const previousPort = process.env.JINI_AGENT_DAEMON_PORT;
  const previousUrl = process.env.JINI_AGENT_DAEMON_URL;
  t.after(async () => {
    await shutdownAssistantDaemon();
    if (previousPort === undefined) delete process.env.JINI_AGENT_DAEMON_PORT;
    else process.env.JINI_AGENT_DAEMON_PORT = previousPort;
    if (previousUrl === undefined) delete process.env.JINI_AGENT_DAEMON_URL;
    else process.env.JINI_AGENT_DAEMON_URL = previousUrl;
    clearAssistantDaemonFailure();
  });
  delete process.env.JINI_AGENT_DAEMON_URL;
  process.env.JINI_AGENT_DAEMON_PORT = "4511";
  const child = Object.assign(new EventEmitter(), { pid: PARK_TEST_PID, kill: () => true });
  startAssistantDaemon({ workspaceId: "port-site", siteDir: "/unused" }, {
    parentIpc: false, registerProcessSignalHandlers: false,
    refreshPort: async () => { process.env.JINI_AGENT_DAEMON_PORT = "4512"; },
    readDiscovery: async () => ({ pid: PARK_TEST_PID, url: "http://127.0.0.1:4512" }),
    spawnDaemonProcess: input => {
      assert.equal(input.daemonPortOverride, "4512"); return child;
    },
  });
  await ensureAssistantDaemonReady({}, {});
  child.emit("exit", AGENT_DAEMON_EXIT_CODE.PORT_IN_USE, null);
  assert.match(getAssistantDaemonFailureReasonCode() ?? "", /could not bind 127\.0\.0\.1:4512/);
  await shutdownAssistantDaemon();
});

test("wake racing park starts one replacement after exit", async () => {
  const children: EventEmitter[] = [];
  const supervisor = lifecycle.createDaemonSupervisor({
    spawnDaemonProcess: () => {
      const child = Object.assign(new EventEmitter(), { pid: 800 + children.length, kill: () => true });
      children.push(child); return child;
    },
    readiness: { isReady: async () => true },
    scheduler: { schedule: ({ run, delayMs }) => {
      const timer = setTimeout(run, delayMs); return () => clearTimeout(timer);
    } },
  });
  await supervisor.ensureReady({}, {});
  supervisor.markParking({ pid: 800 }, {});
  assert.equal(supervisor.isReady(), false);
  const first = supervisor.ensureReady({}, {});
  const second = supervisor.ensureReady({}, {});
  assert.equal(children.length, 1);
  children[0]!.emit("exit", 88, null);
  await Promise.all([first, second]);
  assert.equal(children.length, 2);
  children[1]!.emit("exit", 88, null);
  assert.equal(supervisor.getState(), "parked");
  supervisor.shutdown();
});

test("boot registers a cold lifecycle; first concurrent chat requests wait and spawn exactly once", async () => {
  const boot = deferred(); const discovery = deferred(); const spawned = deferred(); let spawns = 0;
  startAssistantDaemon({ workspaceId: "site-a", siteDir: "/fake-site" }, {
    registerProcessSignalHandlers: false, refreshPort: async () => {}, beforeStart: () => boot.promise,
    readDiscovery: async () => { await discovery.promise; return { pid: 321, url: "http://127.0.0.1:9876" }; },
    spawnDaemonProcess: () => { spawns += 1; spawned.resolve(); return Object.assign(new EventEmitter(), { pid: 321, kill: () => true }); },
  });
  assert.equal(spawns, 0);
  const first = ensureAssistantDaemonReady({}, {});
  const second = ensureAssistantDaemonReady({}, {});
  assert.equal(spawns, 0, "seeders finish before spawn");
  boot.resolve(); await spawned.promise;
  assert.equal(spawns, 1);
  let done = false; void first.then(() => { done = true; });
  assert.equal(done, false, "a live child alone is not ready");
  discovery.resolve(); await Promise.all([first, second]);
  assert.equal(spawns, 1);
});

test("ensureStarted and restart work before the first spawn", async () => {
  let spawns = 0;
  startAssistantDaemon({ workspaceId: "site-a", siteDir: "/fake-site" }, {
    registerProcessSignalHandlers: false, refreshPort: async () => {},
    readDiscovery: async () => ({ pid: 321, url: "http://127.0.0.1:9876" }),
    spawnDaemonProcess: () => { spawns += 1; return Object.assign(new EventEmitter(), { pid: 321, kill: () => true }); },
  });
  assert.equal(spawns, 0);
  assert.deepEqual(restartAssistantDaemon(), { ok: true });
  await ensureAssistantDaemonReady({}, {});
  assert.deepEqual(ensureAssistantDaemonStarted(), { ok: true });
  assert.equal(spawns, 1);
});

test("both boot adapters register the readiness and eligibility gates without spawning", () => {
  for (const file of ["../../../../index.ts", "../../../../cli/commands/serve-listen.ts"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(source, /beforeStart: async/);
    assert.match(source, /await awaitSiteBootReadiness/);
    assert.match(source, /await agentDaemonWanted/);
  }
});


test("discovery from a different PID cannot satisfy the first request", async () => {
  const read = deferred(); const pendingPoll = deferred();
  let pid = 999; let poll!: () => void; let spawns = 0;
  startAssistantDaemon({ workspaceId: "site-a", siteDir: "/fake-site" }, {
    registerProcessSignalHandlers: false, refreshPort: async () => {},
    scheduler: { schedule: ({ delayMs, run }) => { if (delayMs === 250) { poll = run; pendingPoll.resolve(); } return () => {}; } },
    readDiscovery: async () => { read.resolve(); return { pid, url: "http://127.0.0.1:9876" }; },
    spawnDaemonProcess: () => { spawns += 1; return Object.assign(new EventEmitter(), { pid: 321, kill: () => true }); },
  });
  assert.equal(spawns, 0, "registration is cold");
  let done = false;
  const pending = ensureAssistantDaemonReady({}, {}).then(() => { done = true; });
  await read.promise; await pendingPoll.promise;
  assert.equal(done, false);
  pid = 321; poll(); await pending;
  assert.equal(done, true);
});

test("an ineligible site never spawns on demand", async () => {
  let spawns = 0;
  startAssistantDaemon({ workspaceId: "site-a", siteDir: "/fake-site" }, {
    registerProcessSignalHandlers: false, refreshPort: async () => {},
    beforeStart: async () => { throw new Error("disabled"); },
    spawnDaemonProcess: () => { spawns++; return Object.assign(new EventEmitter(), { pid: 321, kill: () => true }); },
  });
  assert.equal(spawns, 0, "registration is cold");
  await assert.rejects(ensureAssistantDaemonReady({}, {}), /disabled/);
  assert.equal(spawns, 0);
});

test("shutdown while demand awaits seeders prevents the first spawn", async () => {
  const boot = deferred(); let spawns = 0;
  startAssistantDaemon({ workspaceId: "site-a", siteDir: "/fake-site" }, {
    registerProcessSignalHandlers: false, refreshPort: async () => {}, beforeStart: () => boot.promise,
    spawnDaemonProcess: () => { spawns++; return Object.assign(new EventEmitter(), { pid: 321, kill: () => true }); },
  });
  assert.equal(spawns, 0, "registration is cold");
  const pending = ensureAssistantDaemonReady({}, {});
  await shutdownAssistantDaemon(); boot.resolve();
  await assert.rejects(pending, /shutting down/);
  assert.equal(spawns, 0);
});

test("a verified-ready daemon clears a stale latch, so /api/agents does not stay failed after a slow restart", async () => {
  startAssistantDaemon({ workspaceId: "site-a", siteDir: "/fake-site" }, {
    registerProcessSignalHandlers: false, refreshPort: async () => {},
    readDiscovery: async () => ({ pid: 321, url: "http://127.0.0.1:9876" }),
    spawnDaemonProcess: () => Object.assign(new EventEmitter(), { pid: 321, kill: () => true }),
  });
  await ensureAssistantDaemonReady({}, {});
  // What restartAssistantDaemon latches when its readiness wait outlives the 30s deadline.
  recordAssistantDaemonFailure({ reasonCode: "Error: daemon readiness timed out" });
  try {
    await ensureAssistantDaemonReady({}, {});
    assert.equal(isAssistantDaemonKnownFailed(), false);
  } finally { clearAssistantDaemonFailure(); }
});

test("a failed port refresh is retried on the next demand without spawning from the failed attempt", { timeout: 2000 }, async () => {
  const events: string[] = [];
  let refreshes = 0;
  const child = Object.assign(new EventEmitter(), { pid: 372, kill: () => true });
  startAssistantDaemon({ workspaceId: "retry-site", siteDir: "/unused" }, {
    parentIpc: false, registerProcessSignalHandlers: false,
    beforeStart: async () => { events.push("eligible"); },
    refreshPort: async () => {
      events.push("refresh");
      if (++refreshes === 1) throw new Error("local port probe failed");
    },
    readDiscovery: async () => { events.push("discover"); return { pid: 372, url: "http://127.0.0.1:4513" }; },
    spawnDaemonProcess: () => { events.push("spawn"); return child; },
  });
  await assert.rejects(ensureAssistantDaemonReady({}, {}), { message: "local port probe failed" });
  assert.deepEqual(events, ["eligible", "refresh"]);
  await ensureAssistantDaemonReady({}, {});
  assert.deepEqual(events, ["eligible", "refresh", "eligible", "refresh", "spawn", "discover"]);
  assert.equal(lifecycle.isAssistantDaemonReady(), true);
  child.emit("exit", 88, null);
});

test("an aborted demand cannot spawn after its asynchronous readiness prerequisite releases", { timeout: 2000 }, async () => {
  const boot = deferred();
  const gateEntered = deferred();
  const abort = new AbortController();
  let spawns = 0;
  const child = Object.assign(new EventEmitter(), { pid: 374, kill: () => true });
  startAssistantDaemon({ workspaceId: "abort-site", siteDir: "/unused" }, {
    parentIpc: false, registerProcessSignalHandlers: false,
    beforeStart: () => { gateEntered.resolve(); return boot.promise; },
    refreshPort: async () => {},
    readDiscovery: async () => ({ pid: 374, url: "http://127.0.0.1:4513" }),
    spawnDaemonProcess: () => { spawns++; return child; },
  });
  const demand = ensureAssistantDaemonReady({}, { signal: abort.signal });
  await gateEntered.promise;
  const rejection = assert.rejects(demand, { message: "caller disconnected" });
  abort.abort(new Error("caller disconnected"));
  boot.resolve();
  await rejection;
  assert.equal(spawns, 0);
  await ensureAssistantDaemonReady({}, {});
  assert.equal(spawns, 1);
  child.emit("exit", 88, null);
});
