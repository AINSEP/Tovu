/** @file Reopening an app whose quit hid everything and never finished. */
import test from "node:test";
import assert from "node:assert/strict";
import { createAppReopen, reopenApp, type ReopenWindow } from "./reopen-recovery.ts";
import type { QuitPhase } from "@jini-ai/desktop-host/shutdown";

function app({ phase, windows }: { phase: QuitPhase; windows: ReopenWindow[] }) {
  const calls: string[] = [];
  const run = () => reopenApp({ ports: {
    appWindows: () => windows, quitPhase: () => phase,
    showDockIcon: async () => { calls.push("dock"); }, focusApp: () => calls.push("focus"), relaunch: () => calls.push("relaunch"),
  } });
  return { calls, run };
}

function window(calls: string[], name: string, { minimized = false, destroyed = false } = {}): ReopenWindow {
  return { isDestroyed: () => destroyed, isMinimized: () => minimized, restore: () => calls.push(`${name}:restore`),
    show: () => calls.push(`${name}:show`), focus: () => calls.push(`${name}:focus`) };
}

test("windows a finished drain left hidden are shown and the app comes forward", async () => {
  for (const phase of ["idle", "drained"] as const) {
    const seen: string[] = [];
    const target = app({ phase, windows: [window(seen, "a", { minimized: true }), window(seen, "gone", { destroyed: true }), window(seen, "b")] });
    await target.run();
    assert.deepEqual(seen, ["a:restore", "a:show", "b:show", "b:focus"], phase);
    assert.deepEqual(target.calls, ["dock", "focus"], phase);
  }
});

test("a drained app with no window starts again; an idle one is only brought forward", async () => {
  const drained = app({ phase: "drained", windows: [] });
  await drained.run();
  assert.deepEqual(drained.calls, ["relaunch"]);
  const idle = app({ phase: "idle", windows: [] });
  await idle.run();
  assert.deepEqual(idle.calls, ["dock", "focus"]);
});

test("a reopen during the drain does nothing", async () => {
  const seen: string[] = [];
  const target = app({ phase: "draining", windows: [window(seen, "a")] });
  await target.run();
  assert.deepEqual([...seen, ...target.calls], []);
});

function host() {
  const seen: string[] = [];
  const listeners = new Map<string, (() => void)[]>();
  const app = {
    dock: { show: async () => {} }, focus: () => seen.push("focus"), relaunch: () => seen.push("relaunch"), exit: () => {},
    on: (event: string, listener: () => void) => listeners.set(event, [...listeners.get(event) ?? [], listener]),
  };
  const emit = async (event: string) => {
    for (const listener of listeners.get(event) ?? []) listener();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { seen, app, emit };
}

test("activate logs, shows the windows still open, and forgets one that closed", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const { seen, app, emit } = host();
  const closed: (() => void)[] = [];
  const reopen = createAppReopen({ app, quitPhase: () => "idle", windowCount: () => 1 });
  for (const name of ["a", "b"]) reopen.track({ window: { ...window(seen, name), once: (_event, listener) => closed.push(listener) } });
  closed[0]!();
  await emit("activate");
  assert.deepEqual(seen, ["b:show", "b:focus", "focus"]);
  assert.deepEqual(log.mock.calls.at(-1)?.arguments, ["[tovu-desktop] activate: 1 window(s), quit idle"]);
});

function deferDockShow() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test("activate leaves windows hidden if Quit starts while showing the Dock icon", async (t) => {
  t.mock.method(console, "log", () => {});
  const { seen, app, emit } = host();
  const dock = deferDockShow();
  const state: { phase: QuitPhase } = { phase: "idle" };
  app.dock.show = () => dock.promise;
  const reopen = createAppReopen({ app, quitPhase: () => state.phase, windowCount: () => 1 });
  reopen.track({ window: { ...window(seen, "a"), once: () => {} } });

  await emit("activate");
  state.phase = "draining";
  dock.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, []);
});

test("activate skips a window that closes while showing the Dock icon", async (t) => {
  t.mock.method(console, "log", () => {});
  const { seen, app, emit } = host();
  const dock = deferDockShow();
  app.dock.show = () => dock.promise;
  const reopen = createAppReopen({ app, quitPhase: () => "idle", windowCount: () => 2 });
  let close: () => void = () => {};
  reopen.track({ window: { ...window(seen, "a"), once: (_event, listener) => { close = listener; } } });
  reopen.track({ window: { ...window(seen, "b"), once: () => {} } });

  await emit("activate");
  close();
  dock.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, ["b:show", "b:focus", "focus"]);
});

test("the self-test's hidden windows stay hidden", async (t) => {
  t.mock.method(console, "log", () => {});
  const { seen, app, emit } = host();
  const reopen = createAppReopen({ app, quitPhase: () => "idle", windowCount: () => 0 }, { selftest: true });
  reopen.track({ window: { ...window(seen, "a"), once: () => {} } });
  await emit("activate");
  assert.deepEqual(seen, []);
});

test("activation during a stalled boot reports the missing window once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { app, emit, seen } = host();
  createAppReopen({ app, quitPhase: () => "idle", windowCount: () => 0 }, {
    reportError: ({ error }) => seen.push(String(error)),
  });
  await emit("activate");
  await emit("activate");
  t.mock.timers.tick(30_000);
  assert.deepEqual(seen.filter(value => value.includes("could not open a window")), ["Error: Tovu could not open a window. Quit Tovu and open it again."]);
});
