/**
 * @file Behaviour tests for `app-windows-wiring.ts`: the sites home window's and own-server site
 * windows' Electron bindings. Partition naming is the real module; the two window owners, the bounds
 * store, the spellcheck menu, the child registry and the session end are captured so each port can
 * be driven.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createChildEntries } from "@jini-ai/sidecar/supervisor";
import * as desktopAuth from "../../desktop-auth.ts";
import * as siteChildRegistryModule from "../../site-child-registry.ts";
import { relayFindResults } from "../../find-in-page-ipc.ts";
import { SPELLCHECK_MENU_LABELS } from "../spellcheck-labels.ts";
import { type OpenSite, type OpenSites, type SiteOpenCtx } from "../boot/open-site-types.ts";
import type { SitesHomeWindowWiring, SiteWindowWiring } from "./app-windows-wiring.ts";

type Ports = Record<string, unknown>;
const calls: { what: string; input: unknown; options?: unknown }[] = [];
const last = (what: string) => calls.filter((call) => call.what === what).at(-1) ?? assert.fail(`no ${what}`);
const fn = (ports: Ports, name: string) => {
  const found = ports[name];
  assert.equal(typeof found, "function", `${name} is a bound port`);
  return found as (...input: unknown[]) => unknown;
};
const captured: { home?: { ports: Ports; options: Ports }; site?: { siteDir: string; ctx: SiteOpenCtx; ports: Ports; options: unknown } } = {};
let siteWindowResult: () => Promise<unknown> = async () => ({ window: true });
let openExternal: () => Promise<void> = async () => {};
const errorBoxes: [string, string][] = [];
const quits: number[] = [];
class FakeWindow { readonly options: unknown; constructor(options: unknown) { this.options = options; } }
const readSiteName = () => "Bakery";
const readWindowBounds = () => undefined;
const writeWindowBounds = () => {};
const electron = {
  app: { getPath: (name: string) => `/profile/${name}`, quit: () => quits.push(1) },
  BrowserWindow: FakeWindow,
  dialog: { showErrorBox: (title: string, message: string) => errorBoxes.push([title, message]) },
  Menu: { menu: true }, net: { net: true },
  screen: { getAllDisplays: () => [{ id: 1 }] },
  shell: { openExternal: (url: string) => { calls.push({ what: "openExternal", input: url }); return openExternal(); } },
};

mock.module("electron", { namedExports: electron });
mock.module(new URL("./sites-home-window.ts", import.meta.url).href, { namedExports: {
  openSitesHomeWindow: ({ ports }: { ports: Ports }, options: Ports) => { captured.home = { ports, options }; return { home: true }; },
} });
mock.module(new URL("./site-window.ts", import.meta.url).href, { namedExports: {
  openSiteWindow: ({ siteDir, ctx, ports }: { siteDir: string; ctx: SiteOpenCtx; ports: Ports }, options: unknown) => {
    captured.site = { siteDir, ctx, ports, options };
    return siteWindowResult();
  },
} });
mock.module(new URL("./window-bounds-json-store.ts", import.meta.url).href, { namedExports: { readWindowBounds, writeWindowBounds } });
mock.module(new URL("../boot/project-deps-wiring.ts", import.meta.url).href, { namedExports: { readSiteName } });
mock.module("@jini-ai/desktop-host/shell/spellcheck-menu", { namedExports: {
  registerSpellCheckContextMenu: (input: unknown) => calls.push({ what: "spellcheck", input }),
} });
mock.module(new URL("../../desktop-auth.ts", import.meta.url).href, { namedExports: {
  ...desktopAuth, endSiteSession: (input: unknown) => { calls.push({ what: "endSiteSession", input }); return Promise.resolve(); },
} });
mock.module(new URL("../../site-child-registry.ts", import.meta.url).href, { namedExports: {
  ...siteChildRegistryModule,
  siteChildRegistry: { ...siteChildRegistryModule.siteChildRegistry, recordClosed: (input: unknown, options: unknown) => calls.push({ what: "recordClosed", input, options }) },
} });

const { openSitesHomeWindow, openSiteWindow } = await import("./app-windows-wiring.ts");

const trackWindow = () => {};
const recoverDesktopWindow = (() => undefined) as never;
const homeWiring: SitesHomeWindowWiring = {
  rendererPath: "/app/renderer/index.html", sitesPreloadPath: "/app/preload/sites.cjs", guestPreloadPath: "/app/preload/guest.cjs", selftest: true,
  recoverDesktopWindow,
  desktopPartitions: { admitGuestPartition: ({ partition }: { partition: string }) => { calls.push({ what: "admit", input: partition }); return true; } } as never,
  isSupervisedGuestUrl: ({ raw }) => raw.startsWith("http://127.0.0.1:"),
  livePreviewGuests: { register: (input: unknown) => calls.push({ what: "registerPreviewGuest", input }) } as never,
  trackWindow,
};
const home = () => captured.home ?? assert.fail("the sites home window was not opened");

test("the sites home window opens with its bundled files, this profile and the selftest and tracking options", () => {
  assert.deepEqual(openSitesHomeWindow(homeWiring), { home: true });
  const { ports, options } = home();
  assert.deepEqual(options, { selftest: true, trackWindow });
  assert.equal(ports.recoverLoadFailure, recoverDesktopWindow);
  assert.deepEqual([ports.rendererPath, ports.sitesPreloadPath, ports.guestPreloadPath, ports.userDataDir],
    ["/app/renderer/index.html", "/app/preload/sites.cjs", "/app/preload/guest.cjs", "/profile/userData"]);
  assert.equal(ports.readWindowBounds, readWindowBounds);
  assert.equal(ports.writeWindowBounds, writeWindowBounds);
  assert.equal(ports.relayFindResults, relayFindResults);
});

test("the sites home window's Electron ports create real windows, read the displays and check files on disk", () => {
  const { ports } = home();
  const window = fn(ports, "createBrowserWindow")({ width: 800 });
  assert.ok(window instanceof FakeWindow);
  assert.deepEqual(fn(ports, "getAllDisplays")(), [{ id: 1 }]);
  assert.equal(fn(ports, "fileExists")({ filePath: new URL(import.meta.url).pathname }), true);
  assert.equal(fn(ports, "fileExists")({ filePath: "/no/such/renderer.html" }), false);
});

test("guests are admitted through the partition interlock, held to supervised urls and registered for previews", () => {
  const { ports } = home();
  assert.equal(fn(ports, "admitGuestPartition")({ partition: "persist:site-a" }), true);
  assert.equal(last("admit").input, "persist:site-a");
  assert.equal(fn(ports, "isSupervisedGuestUrl")({ url: "http://127.0.0.1:4100/admin/" }), true);
  assert.equal(fn(ports, "isSupervisedGuestUrl")({ url: "https://evil.example/" }), false);
  const owner = { owner: true };
  const contents = { contents: true };
  fn(ports, "registerPreviewGuest")({ window: owner, webContents: contents });
  assert.deepEqual(last("registerPreviewGuest").input, { owner, guest: contents });
  fn(ports, "registerSpellCheck")({ webContents: contents });
  assert.deepEqual(last("spellcheck").input, { labels: SPELLCHECK_MENU_LABELS, webContents: contents, menuBuilder: electron.Menu });
});

test("a link opens in the OS browser, and a refused open is logged without its url", async (t) => {
  const { ports } = home();
  fn(ports, "openExternal")({ url: "https://tovu.example/docs" });
  assert.equal(last("openExternal").input, "https://tovu.example/docs");
  const error = t.mock.method(console, "error", () => {});
  openExternal = async () => { throw new Error("no handler"); };
  fn(ports, "openExternal")({ url: "https://tovu.example/?token=secret" });
  await new Promise((resolve) => setImmediate(resolve));
  // Only this module's lines: node prints its own experimental-feature warnings through console.error too.
  const logged = () => error.mock.calls.map((call) => call.arguments).filter((args) => String(args[0]).startsWith("tovu desktop:"));
  assert.deepEqual(logged(), [["tovu desktop: could not open a link in the browser: no handler"]]);
  openExternal = async () => { throw "refused"; };
  fn(ports, "openExternal")({ url: "https://tovu.example/" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(logged().at(-1), ["tovu desktop: could not open a link in the browser: refused"]);
});

test("a failed sites home boot shows the error box, logs, sets the exit code and quits", (t) => {
  const { ports } = home();
  fn(ports, "showErrorBox")({ title: "Tovu could not start", message: "renderer missing" });
  assert.deepEqual(errorBoxes.at(-1), ["Tovu could not start", "renderer missing"]);
  const error = t.mock.method(console, "error", () => {});
  fn(ports, "logError")({ message: "boot failed" });
  assert.deepEqual(error.mock.calls.at(-1)?.arguments, ["boot failed"]);
  const previous = process.exitCode;
  fn(ports, "setExitCode")({ code: 3 });
  assert.equal(process.exitCode, 3);
  process.exitCode = previous;
  fn(ports, "quit")();
  assert.equal(quits.length, 1);
});

const openSites: OpenSites = createChildEntries<OpenSite>({ onUnexpectedExit: () => {} });
const lifecycleCalls: unknown[][] = [];
let lifecycleOpen = true;
const lifecycle = {
  manualStart: (...args: unknown[]) => lifecycleCalls.push(["manualStart", ...args]),
  cancel: (...args: unknown[]) => lifecycleCalls.push(["cancel", ...args]),
  onBootFailure: (...args: unknown[]) => lifecycleCalls.push(["onBootFailure", ...args]),
};
const tracked: unknown[] = [];
const recovering = new Map<string, never>();
const siteWiring: SiteWindowWiring = {
  siteLifecycle: () => (lifecycleOpen ? lifecycle as never : undefined),
  openSites,
  siteBackend: { startSiteBackend: async () => ({}) } as never,
  desktopPartitions: { acquireSiteWindow: ({ siteDir }: { siteDir: string }) => { calls.push({ what: "acquireSiteWindow", input: siteDir }); return { held: true }; },
    siteSession: ({ partition }: { partition: string }) => ({ partition }) } as never,
  createWindow: () => ({ window: true }) as never,
  siteThemePreviews: { previews: true } as never,
  sitePreviewScheduler: { cancel: (input: unknown, options: unknown) => calls.push({ what: "previewCancel", input, options }) } as never,
  pendingTeardowns: { track: (input: unknown) => tracked.push(input) } as never,
  recoveringSiteWindows: recovering,
  quitPhase: () => "running" as never,
};
const ctx: SiteOpenCtx = { cliMode: "source" as never, statePath: "/profile/state.json", registryPath: "/profile/registry" };
const site = () => captured.site ?? assert.fail("no site window was opened");

test("opening a site window records a manual start, then opens it with the launch's site owners and options", async () => {
  assert.deepEqual(await openSiteWindow({ siteDir: "/sites/bakery", ctx, wiring: siteWiring }, { port: 4100 }), { window: true });
  assert.deepEqual(lifecycleCalls.at(-1), ["manualStart", { siteDir: "/sites/bakery" }, {}]);
  const { siteDir, ctx: openedCtx, ports, options } = site();
  assert.equal(siteDir, "/sites/bakery");
  assert.equal(openedCtx, ctx);
  assert.deepEqual(options, { port: 4100 });
  assert.equal(ports.openSites, openSites);
  assert.equal(ports.startSiteBackend, siteWiring.siteBackend.startSiteBackend);
  assert.equal(ports.sitePartition, desktopAuth.sitePartition);
  assert.equal(ports.readSiteName, readSiteName);
  assert.equal(ports.createWindow, siteWiring.createWindow);
  assert.equal(ports.siteThemePreviews, siteWiring.siteThemePreviews);
  assert.equal(ports.platform, process.platform);
  assert.equal(ports.quitPhase, siteWiring.quitPhase);
});

test("a site window's ports take its window partition, record its close, end its session and track the teardown", () => {
  const { ports } = site();
  assert.deepEqual(fn(ports, "acquirePartition")({ siteDir: "/sites/bakery" }), { held: true });
  assert.equal(last("acquireSiteWindow").input, "/sites/bakery");
  fn(ports, "recordSiteClosed")({ registryPath: "/profile/registry", siteDir: "/sites/bakery", pid: 42 });
  assert.deepEqual(last("recordClosed"), { what: "recordClosed", input: { registryDir: "/profile/registry", key: "/sites/bakery" }, options: { pid: 42 } });
  fn(ports.sitePreviewScheduler as Ports, "cancel")({ siteDir: "/sites/bakery" });
  assert.deepEqual(last("previewCancel"), { what: "previewCancel", input: { key: "/sites/bakery" }, options: {} });
  fn(ports, "endSiteSession")({ partition: "persist:site-a", adminUrl: "http://127.0.0.1:4100/admin/" });
  assert.deepEqual(last("endSiteSession").input, { net: electron.net, session: { partition: "persist:site-a" }, adminUrl: "http://127.0.0.1:4100/admin/" });
  const promise = Promise.resolve();
  fn(ports, "trackTeardown")({ promise });
  assert.deepEqual(tracked.at(-1), { promise });
});

test("cancelling a restart cancels it in the lifecycle and forgets the recovering window", (t) => {
  const { ports } = site();
  recovering.set("/sites/bakery", {} as never);
  fn(ports, "cancelRestart")({ siteDir: "/sites/bakery" });
  assert.deepEqual(lifecycleCalls.at(-1), ["cancel", { siteDir: "/sites/bakery" }]);
  assert.equal(recovering.has("/sites/bakery"), false);
  lifecycleOpen = false;
  recovering.set("/sites/florist", {} as never);
  fn(ports, "cancelRestart")({ siteDir: "/sites/florist" });
  assert.equal(recovering.has("/sites/florist"), false, "still forgotten before Projects is open");
  lifecycleOpen = true;
  const error = t.mock.method(console, "error", () => {});
  fn(ports, "logError")({ message: "window failed" });
  assert.deepEqual(error.mock.calls.at(-1)?.arguments, ["window failed"]);
});

test("a failed first window boot stays stopped; a failed recovery boot hands the failure to the lifecycle; both rethrow", async () => {
  const failure = new Error("boot failed");
  siteWindowResult = async () => { throw failure; };
  const before = lifecycleCalls.length;
  await assert.rejects(openSiteWindow({ siteDir: "/sites/bakery", ctx, wiring: siteWiring }), failure);
  assert.deepEqual(lifecycleCalls.slice(before), [["manualStart", { siteDir: "/sites/bakery" }, {}]]);
  recovering.set("/sites/bakery", {} as never);
  await assert.rejects(openSiteWindow({ siteDir: "/sites/bakery", ctx, wiring: siteWiring }), failure);
  assert.deepEqual(lifecycleCalls.at(-1), ["onBootFailure", { siteDir: "/sites/bakery", error: failure }]);
  recovering.clear();
  siteWindowResult = async () => ({ window: true });
});
