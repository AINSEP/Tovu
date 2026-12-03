import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { RunnerInventoryBridge } from "../renderer/runner-api.ts";

type SitesRunner = Pick<RunnerInventoryBridge, "addSite" | "planNewDir" | "rescanSites">;

let loads = 0;

export async function loadEmittedPreload({ t, invoke }: {
  t: TestContext;
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
}): Promise<{ runner: SitesRunner; calls: unknown[][] }> {
  const calls: unknown[][] = [];
  let runner: SitesRunner | undefined;
  t.mock.module("electron", {
    namedExports: {
      contextBridge: { exposeInMainWorld: (name: string, bridge: SitesRunner) => {
        if (name === "tovuRunner") runner = bridge;
      } },
      ipcRenderer: { invoke: async (channel: string, ...args: unknown[]) => {
        calls.push([channel, ...args]);
        return invoke(channel, ...args);
      } },
      webFrame: {},
      webUtils: {},
    },
  });
  const preload = new URL("../../dist/preload/preload.mjs", import.meta.url);
  // Each test owns its Electron mock, so re-evaluate the preload for that test's bridge.
  preload.searchParams.set("test", String(++loads));
  await import(preload.href);
  assert.ok(runner, "the emitted preload must expose tovuRunner");
  return { runner, calls };
}
