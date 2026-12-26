import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import type { RunnerInventoryBridge } from "../renderer/runner-api.ts";

type SitesRunner = Pick<RunnerInventoryBridge, "addSite" | "planNewDir" | "rescanSites">;

export function runEmittedPreload(electron: Record<string, unknown>): void {
  const preload = new URL("../../dist/preload/preload.cjs", import.meta.url);
  // Each test owns its Electron mock, so re-evaluate the preload for that test's bridge.
  runInNewContext(readFileSync(preload, "utf8"), {
    require(specifier: string) {
      assert.equal(specifier, "electron");
      return electron;
    },
  }, { filename: preload.pathname });
}

export function loadEmittedPreload({ invoke }: {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
}): { runner: SitesRunner; calls: unknown[][] } {
  const calls: unknown[][] = [];
  let runner: SitesRunner | undefined;
  runEmittedPreload({
    contextBridge: { exposeInMainWorld: (name: string, bridge: SitesRunner) => {
      if (name === "tovuRunner") runner = bridge;
    } },
    ipcRenderer: { invoke: async (channel: string, ...args: unknown[]) => {
      calls.push([channel, ...args]);
      return invoke(channel, ...args);
    } },
    webFrame: {},
    webUtils: {},
  });
  assert.ok(runner, "the emitted preload must expose tovuRunner");
  return { runner, calls };
}
