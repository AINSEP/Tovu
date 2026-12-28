/** @file Reopening an app whose quit hid everything and never finished. */
import test from "node:test";
import assert from "node:assert/strict";
import { reopenApp, type ReopenWindow } from "./reopen-recovery.ts";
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
