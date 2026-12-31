import assert from "node:assert/strict";
import test from "node:test";
import { reopenApp, type ReopenWindow } from "./reopen-recovery.ts";

test("Dock activation recovers when the last window closes while the icon appears", async () => {
  const calls: string[] = [];
  const windows: ReopenWindow[] = [{
    isDestroyed: () => false, isMinimized: () => false,
    restore: () => calls.push("restore"), show: () => calls.push("show"), focus: () => calls.push("focus"),
  }];
  let shown!: () => void;
  const dock = new Promise<void>(resolve => { shown = resolve; });
  const activation = reopenApp({ ports: {
    appWindows: () => windows, quitPhase: () => "drained",
    showDockIcon: () => dock, focusApp: () => calls.push("focusApp"), relaunch: () => calls.push("relaunch"),
  } });
  windows.pop();
  shown();
  await activation;
  assert.deepEqual(calls, ["relaunch"]);
});
