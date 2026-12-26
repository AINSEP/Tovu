import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import type { RunnerInventoryBridge } from "../renderer/runner-api.ts";

type SitesRunner = Pick<RunnerInventoryBridge, "addSite" | "planNewDir" | "rescanSites">;

export const EMITTED_PRELOAD_PATH = fileURLToPath(new URL("../../dist/preload/preload.cjs", import.meta.url));

/** Evaluate a fresh copy for each Electron mock, with only Electron available to the sandbox. */
export function runEmittedPreload(electron: Record<string, unknown>): void {
  // Each test owns its Electron mock, so re-evaluate the preload for that test's bridge.
  const module = { exports: {} };
  runInNewContext(readFileSync(EMITTED_PRELOAD_PATH, "utf8"), {
    module, exports: module.exports,
    require(specifier: string) {
      assert.equal(specifier, "electron", "a sandboxed preload can require only electron");
      return electron;
    },
  }, { filename: EMITTED_PRELOAD_PATH });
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
