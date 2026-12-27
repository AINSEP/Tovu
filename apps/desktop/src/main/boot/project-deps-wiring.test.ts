/**
 * @file Behaviour tests for `project-deps-wiring.ts`: the `project-ipc.ts` deps bag and the
 * sites-home boot discovery. The sender check, the restart bindings, the discovery order and the
 * boot preview sweep are the real modules; the stores, registries and folder owners they reach are
 * captured so each binding's target can be checked.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createChildEntries } from "@jini-ai/sidecar/supervisor";
import * as siteChildRegistryModule from "../../site-child-registry.ts";
import * as siteDirStore from "../../site-dir-store.ts";
import * as trackedSites from "../../tracked-sites.ts";
import * as previewStore from "../../site-preview-store.ts";
import { type OpenSite, type OpenSites } from "./open-site-types.ts";
import type { ProjectWiring, SitesHomeCtx } from "./project-deps-wiring.ts";

const calls: { what: string; input: unknown; options?: unknown }[] = [];
const record = (what: string) => (input: unknown, options?: unknown) => { calls.push(options === undefined ? { what, input } : { what, input, options }); };
const last = (what: string) => calls.filter((call) => call.what === what).at(-1) ?? assert.fail(`no ${what} call`);
const errorBoxes: [string, string][] = [];
const electron = {
  app: { getPath: (name: string) => `/profile/${name}` },
  dialog: { showErrorBox: (title: string, detail: string) => errorBoxes.push([title, detail]) },
  ipcMain: { handle: () => {} },
  shell: { openPath: () => {} },
};
let tracked: { siteDir: string; origin: string }[] = [];
let scan: () => Promise<unknown> = async () => undefined;
let sweepFailure: Error | undefined;

mock.module("electron", { namedExports: electron });
mock.module(new URL("../../site-child-registry.ts", import.meta.url).href, { namedExports: {
  ...siteChildRegistryModule,
  siteChildRegistry: { ...siteChildRegistryModule.siteChildRegistry, recordClosed: record("recordClosed") },
} });
mock.module(new URL("../../site-dir-store.ts", import.meta.url).href, { namedExports: {
  ...siteDirStore,
  adoptSiteDir: record("adoptSiteDir"),
  existingRecentSiteDirs: (input: unknown, options: unknown) => { record("existingRecentSiteDirs")(input, options); return ["/sites/recent"]; },
} });
mock.module(new URL("../../tracked-sites.ts", import.meta.url).href, { namedExports: {
  ...trackedSites,
  readTrackedSites: ({ projectsPath }: { projectsPath: string }) => { calls.push({ what: "readTrackedSites", input: projectsPath }); return tracked; },
} });
mock.module(new URL("../../site-preview-store.ts", import.meta.url).href, { namedExports: {
  ...previewStore,
  bindPreviewStore: ({ userDataDir }: { userDataDir: () => string }) => ({ readPreviewVersion: () => userDataDir() }),
  sweepOrphanedPreviews: (input: unknown) => { record("sweepOrphanedPreviews")(input); if (sweepFailure) throw sweepFailure; },
} });
mock.module(new URL("../../site-cache-trim.ts", import.meta.url).href, { namedExports: {
  trimRetiredSiteCacheIn: async (input: { heldSession: (partition: string) => unknown }) => { record("trimRetiredSiteCacheIn")(input); return input.heldSession("persist:site-x"); },
} });
mock.module(new URL("../../site-folders.ts", import.meta.url).href, { namedExports: {
  createSiteFolders: (input: unknown) => { record("createSiteFolders")(input); return { folders: true }; },
} });
mock.module(new URL("../../project-ipc.catalog.ts", import.meta.url).href, { namedExports: {
  rescanSites: (deps: unknown) => { record("rescanSites")(deps); return scan(); },
} });

const { buildProjectDeps, startSitesHomeDiscovery, readSiteName } = await import("./project-deps-wiring.ts");

const shellUrl = "file:///app/renderer/index.html";
const openSites: OpenSites = createChildEntries<OpenSite>({ onUnexpectedExit: () => {} });
const sitesCtx: SitesHomeCtx = { cliMode: "source" as never, statePath: "/profile/state.json", registryPath: "/profile/registry", projectsPath: "/profile/projects.json" };
const sharedSites = { workspace: true } as unknown as ProjectWiring["sharedSites"];
const heldSessions: string[] = [];
const wiring = {
  shellUrl, payloadRoot: "/payload", siteScanRoots: ["/Users/me/Sites"],
  desktopReporter: { record: () => undefined }, desktopOperations: { trackOperation: () => undefined },
  openSites, recoveringSiteWindows: new Map(), siteTransitions: { transitions: true }, pendingTeardowns: { tracker: true },
  serializer: { serializer: true }, routineWithdrawals: { withdrawals: true }, sharedSites,
  desktopPartitions: { beforeAddedRows: () => {}, heldSiteSession: ({ partition }: { partition: string }) => { heldSessions.push(partition); return { partition }; } },
  desktopRetirement: { port: { retirement: true } },
  cacheEvidence: { clearOps: { clearCache: "go" } },
  siteBackend: { openSiteServer: async () => ({}) },
  siteDiscovery: { discoverSites: async () => [] },
  sitePreviewScheduler: { cancel: record("previewCancel") },
  siteThemePreviews: { stop: record("themeStop") },
} as unknown as ProjectWiring;
const deps = buildProjectDeps(sitesCtx, wiring);

const sender = (url: string, type = "window") => ({ getURL: () => url, getType: () => type, isDestroyed: () => false });
const frame = (url: string, parent: unknown = null) => ({ url, parent }) as never;

test("project IPC is allowed only from the sites home page's own top frame", () => {
  assert.equal(deps.allowProjectIpc({ sender: sender(shellUrl), senderFrame: frame(shellUrl) } as never), true);
  assert.equal(deps.allowProjectIpc({ sender: sender(shellUrl), senderFrame: frame(shellUrl, { parent: true }) } as never), false, "a subframe");
  assert.equal(deps.allowProjectIpc({ sender: sender(shellUrl), senderFrame: frame("http://127.0.0.1:4100/") } as never), false, "a navigated frame");
  assert.equal(deps.allowProjectIpc({ sender: sender(shellUrl, "webview"), senderFrame: frame(shellUrl) } as never), false, "a guest");
  assert.equal(deps.allowProjectIpc({ sender: sender(shellUrl), senderFrame: null } as never), false, "no frame");
});

test("the bag hands project IPC the launch's own singletons and this boot's paths", () => {
  assert.equal(deps.projectReporter, wiring.desktopReporter);
  assert.equal(deps.ipcMain, electron.ipcMain);
  assert.equal(deps.dialog, electron.dialog);
  assert.equal(deps.shell, electron.shell);
  assert.equal(deps.openSites, openSites);
  assert.equal(deps.transitions, wiring.siteTransitions);
  assert.equal(deps.pendingTeardowns, wiring.pendingTeardowns);
  assert.equal(deps.serializer, wiring.serializer);
  assert.equal(deps.routineWithdrawals, wiring.routineWithdrawals);
  assert.equal(deps.beforeAddedRows, wiring.desktopPartitions.beforeAddedRows);
  assert.equal(deps.retirement, wiring.desktopRetirement.port);
  assert.equal(deps.identityOperations, wiring.desktopOperations);
  assert.equal(deps.openSiteServer, wiring.siteBackend.openSiteServer);
  assert.equal(deps.discoverSites, wiring.siteDiscovery.discoverSites);
  assert.deepEqual(deps.siteScanRoots, ["/Users/me/Sites"]);
  assert.deepEqual({ projectsPath: deps.projectsPath, registryPath: deps.registryPath, statePath: deps.statePath, cliMode: deps.cliMode, repoRoot: deps.repoRoot, ctx: deps.ctx },
    { ...sitesCtx, repoRoot: "/payload", ctx: sitesCtx });
  assert.equal(deps.readSiteName, readSiteName);
  assert.equal(typeof deps.externalSites.launcherOf, "function");
});

test("the preview store reads this launch's userData at call time", () => {
  assert.equal((deps as unknown as { readPreviewVersion: () => string }).readPreviewVersion(), "/profile/userData");
});

test("a removed site's cache trim uses its own held partition session and the packaged evidence", async () => {
  const held = await deps.trimRetiredSiteCache({ siteDir: "/sites/bakery" });
  const { input } = last("trimRetiredSiteCacheIn") as { input: { siteDir: string; evidence: unknown } };
  assert.equal(input.siteDir, "/sites/bakery");
  assert.equal(input.evidence, wiring.cacheEvidence);
  assert.deepEqual(held, { partition: "persist:site-x" });
  assert.deepEqual(heldSessions, ["persist:site-x"]);
});

test("cancelling a site's preview capture stops both its card capture and its theme preview", () => {
  deps.cancelPreviewCapture({ siteDir: "/sites/bakery" });
  assert.deepEqual(last("previewCancel"), { what: "previewCancel", input: { key: "/sites/bakery" }, options: {} });
  assert.deepEqual(last("themeStop"), { what: "themeStop", input: { siteDir: "/sites/bakery" }, options: {} });
});

test("adopting a folder and closing a site go through the shared workspace and the child registry", () => {
  deps.adoptSiteDir({ dir: "/sites/new" } as never);
  assert.deepEqual(last("adoptSiteDir").input, { dir: "/sites/new", sharedSites });
  deps.recordSiteClosed({ registryDir: "/profile/registry", siteDir: "/sites/bakery" }, { pid: 42 });
  assert.deepEqual(last("recordClosed"), { what: "recordClosed", input: { registryDir: "/profile/registry", key: "/sites/bakery" }, options: { pid: 42 } });
  deps.recordSiteClosed({ registryDir: "/profile/registry", siteDir: "/sites/florist" });
  assert.deepEqual(last("recordClosed").options, {});
});

test("site folders and recent sites read the tracked list and state file fresh on every call", () => {
  assert.deepEqual(deps.siteFolders, { folders: true });
  const { input } = last("createSiteFolders") as { input: { statePath: string; workspace: unknown; createdSiteDirs: () => string[] } };
  assert.equal(input.statePath, sitesCtx.statePath);
  assert.equal(input.workspace, sharedSites);
  tracked = [{ siteDir: "/sites/made", origin: "created" }, { siteDir: "/sites/adopted", origin: "adopted" }];
  assert.deepEqual(input.createdSiteDirs(), ["/sites/made"], "only folders this app created");
  assert.deepEqual(last("readTrackedSites").input, sitesCtx.projectsPath);
  assert.deepEqual(deps.recentSiteDirs(), ["/sites/recent"]);
  assert.deepEqual(last("existingRecentSiteDirs"), { what: "existingRecentSiteDirs", input: { statePath: sitesCtx.statePath }, options: { workspace: sharedSites } });
});

test("a restart that stops a recovering site shows the error box, the presence shell is the sites home page, and project warnings reach the log", (t) => {
  wiring.recoveringSiteWindows.set("/sites/bakery", {} as never);
  deps.onRestartStopped({ siteDir: "/sites/bakery", detail: "port in use" });
  assert.deepEqual(errorBoxes.at(-1), ["This site couldn’t stay running", "port in use"]);
  wiring.recoveringSiteWindows.clear();
  assert.equal(deps.isPresenceShell(sender(shellUrl)), true);
  const warn = t.mock.method(console, "warn", () => {});
  deps.warn({ message: "a preview warning" });
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["a preview warning"]]);
});

/** Discovery is fire-and-forget: wait for its scan, sweep and report to settle. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("boot discovery rescans, then sweeps previews of sites no longer tracked from this profile", async () => {
  scan = async () => undefined;
  tracked = [{ siteDir: "/sites/made", origin: "created" }];
  startSitesHomeDiscovery(deps);
  await settle();
  assert.equal(last("rescanSites").input, deps);
  assert.deepEqual(last("sweepOrphanedPreviews").input, { userDataDir: "/profile/userData", trackedSiteDirs: ["/sites/made"] });
});

test("a failed rescan is logged and the sweep still runs; a failed sweep is logged, never thrown", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  scan = async () => { throw new Error("scan broke"); };
  sweepFailure = new Error("disk gone");
  const before = calls.filter((call) => call.what === "sweepOrphanedPreviews").length;
  startSitesHomeDiscovery(deps);
  await settle();
  assert.equal(calls.filter((call) => call.what === "sweepOrphanedPreviews").length, before + 1);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [
    ["tovu desktop: scan broke"],
    ["tovu desktop: could not sweep orphaned site previews — disk gone"],
  ]);
  sweepFailure = undefined;
  scan = async () => { throw "not an error"; };
  startSitesHomeDiscovery(deps);
  await settle();
  assert.deepEqual(warn.mock.calls.at(-1)?.arguments, ["tovu desktop: not an error"]);
});
