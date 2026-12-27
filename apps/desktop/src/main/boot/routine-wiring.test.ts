/**
 * @file Behaviour tests for `routine-wiring.ts`: what desktop routines read on ready — the
 * registered sites, which of them run, which this process owns — and how a background start and a
 * beacon read are bound to the shared-sites inventory. `armDesktopRoutines`, the background start
 * and the beacon reader are captured so their ports can be driven directly.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { ROUTINES_RELEASE_ENABLED } from "@tovu/contracts/routines";
import { createChildEntries } from "@jini-ai/sidecar/supervisor";
import { type OpenSite, type OpenSites } from "./open-site-types.ts";
import type { RoutineWiring } from "./routine-wiring.ts";

type ArmArgs = {
  releaseEnabled: boolean; registeredSites: () => Promise<{ siteDir: string }[]>; readBeacon: unknown;
  backgroundStart: (input: { siteDir: string }) => unknown; isRunning: (input: { siteDir: string }) => boolean;
  isWithdrawn: unknown; powerMonitor: unknown;
  ownedRunningSites: () => { siteDir: string; owned: boolean; sendRoutineReconcile?: () => unknown }[];
  timers: { setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (handle: unknown) => void };
  log: (entry: unknown) => void;
};
type BeaconArgs = { fs: { open: (filePath: string, flags: string) => Promise<{ close(): Promise<void> }> }; resolveContentDbPath: (input: { siteDir: string }) => Promise<string> };
let armArgs: ArmArgs | undefined;
let beaconArgs: BeaconArgs | undefined;
const starts: unknown[] = [];
const disposeRoutines = () => {};
let booted: Promise<unknown> = Promise.resolve();
const powerMonitor = { on: () => {} };

mock.module("electron", { namedExports: { powerMonitor } });
mock.module(new URL("./routine-desktop.ts", import.meta.url).href, { namedExports: {
  armDesktopRoutines: (args: ArmArgs) => { armArgs = args; return { booted, dispose: disposeRoutines }; },
} });
mock.module(new URL("./routine-sites.ts", import.meta.url).href, { namedExports: {
  createRoutineBeaconReader: (args: BeaconArgs) => { beaconArgs = args; return "beacon-reader"; },
} });
mock.module(new URL("../../project-ipc.server.ts", import.meta.url).href, { namedExports: {
  startRoutineSiteInBackground: (input: unknown) => { starts.push(input); return Promise.resolve(); },
} });

const { armRoutinesOnReady } = await import("./routine-wiring.ts");

const registered = [{ path: "/sites/bakery", id: "site-bakery" }, { path: "/sites/florist", id: "site-florist" }];
const runningElsewhere = new Set(["/sites/florist"]);
const sharedSites = {
  registry: () => ({ list: () => registered }),
  databasePath: ({ dir, id, filename }: { dir: string; id: string; filename: string }) => `${dir}/.data/${id}/${filename}`,
  running: ({ path }: { path: string }) => ({ read: () => (runningElsewhere.has(path) ? { pid: 7 } : undefined) }),
} as unknown as RoutineWiring["sharedSites"];
const openSites: OpenSites = createChildEntries<OpenSite>({ onUnexpectedExit: () => {} });
const ctx = { cliMode: "source", statePath: "/state.json", registryPath: "/registry", projectsPath: "/projects.json" } as const;
const withdrawals = { isWithdrawn: () => false } as unknown as RoutineWiring["routineWithdrawals"];
const serializer = { run: () => Promise.resolve() } as unknown as RoutineWiring["serializer"];
const siteBackend = { openSiteServer: async () => ({}) } as unknown as RoutineWiring["siteBackend"];
const wiring: RoutineWiring = { sharedSites, openSites, serializer, routineWithdrawals: withdrawals, siteBackend, sitesHomeCtx: () => ctx as never };
const dispose = armRoutinesOnReady(wiring);
const armed = () => armArgs ?? assert.fail("routines were not armed");
const beacon = () => beaconArgs ?? assert.fail("the beacon reader was not created");

test("routines arm with the release flag, the power monitor and the withdrawals, and answer their own disposer", () => {
  assert.equal(dispose, disposeRoutines);
  assert.equal(armed().releaseEnabled, ROUTINES_RELEASE_ENABLED);
  assert.equal(armed().powerMonitor, powerMonitor);
  assert.equal(armed().isWithdrawn, withdrawals.isWithdrawn);
  assert.equal(armed().readBeacon, "beacon-reader");
});

test("the registered sites are the shared-sites inventory's paths", async () => {
  assert.deepEqual(await armed().registeredSites(), [{ siteDir: "/sites/bakery" }, { siteDir: "/sites/florist" }]);
});

test("a beacon is read from the registered site's content database; an unregistered site is refused", async () => {
  assert.equal(await beacon().resolveContentDbPath({ siteDir: "/sites/florist" }), "/sites/florist/.data/site-florist/content.db");
  await assert.rejects(beacon().resolveContentDbPath({ siteDir: "/sites/gone" }), { message: "site is no longer registered: /sites/gone" });
  const handle = await beacon().fs.open(new URL(import.meta.url).pathname, "r");
  await handle.close();
});

test("a background start runs under the launch's serializer, open sites, withdrawals and current sites-home ctx", () => {
  armed().backgroundStart({ siteDir: "/sites/bakery" });
  assert.deepEqual(starts.at(-1), { siteDir: "/sites/bakery", deps: { serializer, openSites, routineWithdrawals: withdrawals, ctx, openSiteServer: siteBackend.openSiteServer } });
});

test("a site runs when this process has it open or another instance serves it", () => {
  openSites.set("/sites/bakery", { siteDir: "/sites/bakery", server: { onExit: () => {} } as never });
  assert.equal(armed().isRunning({ siteDir: "/sites/bakery" }), true);
  assert.equal(armed().isRunning({ siteDir: "/sites/florist" }), true);
  assert.equal(armed().isRunning({ siteDir: "/sites/idle" }), false);
  openSites.delete("/sites/bakery");
});

test("owned running sites are this process's open sites; an attached one is not owned, and reconcile stays bound to its server", () => {
  const owned = { onExit: () => {}, sendRoutineReconcile(this: unknown) { return this; } };
  openSites.set("/sites/bakery", { siteDir: "/sites/bakery", server: owned as never });
  openSites.set("/sites/florist", { siteDir: "/sites/florist", server: { onExit: () => {}, external: true } as never });
  const rows = armed().ownedRunningSites();
  assert.deepEqual(rows.map(({ siteDir, owned: isOwned }) => ({ siteDir, owned: isOwned })),
    [{ siteDir: "/sites/bakery", owned: true }, { siteDir: "/sites/florist", owned: false }]);
  assert.equal(rows[0]?.sendRoutineReconcile?.(), owned, "the reconcile call keeps its server as `this`");
  assert.equal("sendRoutineReconcile" in (rows[1] ?? {}), false);
});

test("the routine timers are real timeouts and the log is the desktop routines warning", async (t) => {
  let ran = false;
  armed().timers.setTimeout(() => { ran = true; }, 1);
  armed().timers.clearTimeout(armed().timers.setTimeout(() => assert.fail("a cleared timer must not run"), 1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ran, true);
  const warn = t.mock.method(console, "warn", () => {});
  armed().log({ event: "armed" });
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["[tovu-desktop] routines:", { event: "armed" }]]);
});

test("a failed boot start is logged, never left floating", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const failure = new Error("start failed");
  booted = Promise.reject(failure);
  armRoutinesOnReady(wiring);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["[tovu-desktop] routines: background start failed", failure]]);
});
