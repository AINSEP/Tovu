import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import type { RunnerInventoryBridge } from "../renderer/runner-api.ts";

type SitesRunner = Pick<RunnerInventoryBridge, "addSite" | "planNewDir" | "rescanSites">;

export const EMITTED_PRELOAD_PATH = fileURLToPath(new URL("../../dist/preload/preload.cjs", import.meta.url));

/** Runs the built preload as a sandboxed renderer does: CommonJS, with a `require` that resolves only
 *  `electron`. Evaluated afresh on every call, so each test owns the bridges it receives. */
export function evaluateEmittedPreload({ electron }: { electron: object }): void {
  const module = { exports: {} };
  const sandboxRequire = (specifier: string): object => {
    assert.equal(specifier, "electron", "a sandboxed preload can require only electron");
    return electron;
  };
  new Function("require", "module", "exports", fs.readFileSync(EMITTED_PRELOAD_PATH, "utf8"))(sandboxRequire, module, module.exports);
}

export async function loadEmittedPreload({ invoke }: {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
}): Promise<{ runner: SitesRunner; calls: unknown[][] }> {
  const calls: unknown[][] = [];
  let runner: SitesRunner | undefined;
  evaluateEmittedPreload({ electron: {
    contextBridge: { exposeInMainWorld: (name: string, bridge: SitesRunner) => {
      if (name === "tovuRunner") runner = bridge;
    } },
    ipcRenderer: { invoke: async (channel: string, ...args: unknown[]) => {
      calls.push([channel, ...args]);
      return invoke(channel, ...args);
    } },
    webFrame: {},
    webUtils: {},
  } });
  assert.ok(runner, "the emitted preload must expose tovuRunner");
  return { runner, calls };
}
