import assert from "node:assert/strict";
import test from "node:test";
import { DESKTOP_SITE_CHANNELS, type DesktopSiteOpen, type DesktopSiteScreen } from "../contracts/project.ts";
import { SitePowerRefusal } from "../desktop-ipc-failure.ts";
import { createDesktopSiteUi, retainSiteRestartWindow } from "./desktop-site-ui.ts";

type Ports = Parameters<typeof createDesktopSiteUi>[0];
type SiteWindow = NonNullable<ReturnType<Ports["getFocusedWindow"]>>;
type SiteContents = SiteWindow["webContents"];
type ScreenIpc = Parameters<ReturnType<typeof createDesktopSiteUi>["registerScreenIpc"]>[0]["ipcMain"];
type ScreenHandler = Parameters<ScreenIpc["handle"]>[1];

const SHELL_URL = "file:///tovu/renderer/index.html";
const ORIGIN = "http://localhost:4321";
const ROW = { siteDir: "/sites/alpha", createdAt: "2026-12-01T00:00:00.000Z", siteId: "alpha" };
const MAIN_FRAME = { parent: null, url: SHELL_URL };

function contents(overrides: Partial<SiteContents> = {}): SiteContents {
  return {
    getURL: () => SHELL_URL, getType: () => "window", isDestroyed: () => false, isCrashed: () => false,
    session: {}, send: () => assert.fail("unexpected IPC send"), ...overrides,
  };
}

function windowWith({ id, webContents = contents(), focused = false }: {
  id: number; webContents?: SiteContents; focused?: boolean;
}) {
  const calls: string[] = [];
  const window: SiteWindow = { id, webContents, isFocused: () => focused,
    show: () => { calls.push("show"); }, focus: () => { calls.push("focus"); } };
  return { window, calls };
}

function harness() {
  const state: { window: SiteWindow | null; focused: SiteContents | null; shells: SiteWindow[];
    open: ReturnType<Ports["readOpenSite"]> } = { window: null, focused: null, shells: [], open: undefined };
  const partitionSession = {};
  const ui = createDesktopSiteUi({
    shellUrl: SHELL_URL, siteRefKey: Buffer.alloc(32, 1),
    getFocusedWindow: () => state.window, getFocusedContents: () => state.focused,
    listShellWindows: () => state.shells, readTrackedSites: () => [ROW],
    readOpenSite: ({ siteDir }) => siteDir === ROW.siteDir ? state.open : undefined,
    readPartitionSession: ({ siteDir }) => siteDir === ROW.siteDir ? partitionSession : undefined,
    readSiteState: () => "running",
  });
  const handlers = new Map<string, ScreenHandler>();
  ui.registerScreenIpc({ ipcMain: { handle: (channel, handler) => { handlers.set(channel, handler); } } });
  const report = handlers.get(DESKTOP_SITE_CHANNELS.context);
  assert.ok(report);
  return { ui, state, partitionSession, report };
}

test("site references are stable within a launch and bind to the tracked row incarnation", () => {
  const { ui } = harness();
  const ref = ui.siteRef(ROW);
  assert.match(ref, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(ui.siteRef({ ...ROW }), ref);
  assert.notEqual(ui.siteRef({ ...ROW, createdAt: "2026-12-02T00:00:00.000Z" }), ref);
  assert.notEqual(ui.siteRef({ ...ROW, siteId: "copied" }), ref);
  assert.notEqual(ui.siteRef({ ...ROW, siteDir: "/sites/beta" }), ref);
});

test("screen reports require a live Projects main frame and valid screen fields", () => {
  const { ui, state, report } = harness();
  const shell = windowWith({ id: 1 }).window;
  state.window = shell;
  state.shells = [shell];
  const event = { sender: shell.webContents, senderFrame: MAIN_FRAME };
  const valid = { id: null, surface: "projects" };
  report({ ...event, senderFrame: null }, valid);
  report({ ...event, senderFrame: { ...MAIN_FRAME, parent: {} } }, valid);
  report({ ...event, senderFrame: { ...MAIN_FRAME, url: ORIGIN } }, valid);
  report(event, { ...valid, surface: "s".repeat(51) });
  report(event, { ...valid, id: 3 } as unknown as DesktopSiteScreen);
  assert.deepEqual(ui.readScreen({}), { surface: "unavailable" });

  for (const sender of [contents({ getURL: () => ORIGIN }), contents({ getType: () => "webview" }), contents({ isDestroyed: () => true })]) {
    const window = windowWith({ id: 2, webContents: sender }).window;
    state.window = window;
    state.shells = [window];
    report({ ...event, sender }, valid);
    assert.deepEqual(ui.readScreen({}), { surface: "unavailable" });
  }

  state.window = shell;
  state.shells = [shell];
  report(event, valid);
  assert.deepEqual(ui.readScreen({}), { windowId: 1, surface: "projects" });
  report(event, { id: "/removed", surface: "site" });
  assert.deepEqual(ui.readScreen({}), { windowId: 1, surface: "site" });
});

test("tab-open requests use the focused ready Projects window or fall back to the first ready one", async () => {
  const { ui, state, report } = harness();
  const deliveries: Array<{ id: number; channel: string; input: DesktopSiteOpen }> = [];
  const first = windowWith({ id: 1, webContents: contents({ send: (channel, input) => { deliveries.push({ id: 1, channel, input }); } }) });
  const focused = windowWith({ id: 2, focused: true, webContents: contents({ send: (channel, input) => { deliveries.push({ id: 2, channel, input }); } }) });
  const crashed = windowWith({ id: 3, webContents: contents({ isCrashed: () => true }) });
  const unreported = windowWith({ id: 4, focused: true });
  const input = { id: ROW.siteDir, view: "admin" } as const;
  state.shells = [crashed.window, unreported.window, first.window, focused.window];
  report({ sender: crashed.window.webContents, senderFrame: MAIN_FRAME }, { id: null, surface: "projects" });
  assert.throws(() => ui.openSiteTab(input), SitePowerRefusal);

  report({ sender: first.window.webContents, senderFrame: MAIN_FRAME }, { id: null, surface: "projects" });
  await ui.openSiteTab(input);
  report({ sender: focused.window.webContents, senderFrame: MAIN_FRAME }, { id: null, surface: "projects" });
  await ui.openSiteTab(input);
  assert.deepEqual(deliveries, [1, 2].map(id => ({ id, channel: DESKTOP_SITE_CHANNELS.open, input })));
  assert.deepEqual(first.calls, ["show", "focus"]);
  assert.deepEqual(focused.calls, ["show", "focus"]);
  assert.deepEqual(crashed.calls, []);
  assert.deepEqual(unreported.calls, []);
});

test("a Projects guest contributes a route only for its own host, partition and origin", () => {
  const { ui, state, report, partitionSession } = harness();
  const shell = windowWith({ id: 7 }).window;
  state.window = shell;
  state.shells = [shell];
  report({ sender: shell.webContents, senderFrame: MAIN_FRAME }, { id: ROW.siteDir, surface: "site" });
  const guest = contents({ hostWebContents: shell.webContents, session: partitionSession,
    getType: () => "webview", getURL: () => `${ORIGIN}/admin/posts?secret=value#fragment` });
  const result = { windowId: 7, surface: "site", id: ui.siteRef(ROW), lifecycle: "running", route: undefined };
  state.focused = guest;
  assert.deepEqual(ui.readScreen({}), result, "the server has yet to open");
  state.open = { server: { origin: ORIGIN } };
  assert.deepEqual(ui.readScreen({}), { ...result, surface: "admin", route: "/admin/posts" });

  for (const focused of [null, { ...guest, isDestroyed: () => true }, { ...guest, hostWebContents: contents() },
    { ...guest, getType: () => "window" }, { ...guest, session: {} }, { ...guest, getURL: () => "invalid" },
    { ...guest, getURL: () => "https://other.test/admin/posts" }]) {
    state.focused = focused;
    assert.deepEqual(ui.readScreen({}), result);
  }
});

test("a standalone site window admits its own contents and caps the public path", () => {
  const { ui, state } = harness();
  const longPath = `/${"x".repeat(400)}`;
  const site = windowWith({ id: 8, webContents: contents({ getURL: () => `${ORIGIN}${longPath}` }) }).window;
  assert.deepEqual(ui.readScreen({}), { surface: "unavailable" });
  state.window = windowWith({ id: 9, webContents: contents({ isCrashed: () => true }) }).window;
  assert.deepEqual(ui.readScreen({}), { surface: "unavailable" });
  state.window = site;
  state.open = { server: { origin: ORIGIN }, window: site };
  const result = { windowId: 8, id: ui.siteRef(ROW), lifecycle: "running" };
  assert.deepEqual(ui.readScreen({}), { ...result, surface: "site-window", route: undefined });
  state.focused = site.webContents;
  assert.deepEqual(ui.readScreen({}), { ...result, surface: "site", route: longPath.slice(0, 300) });
});

test("a site restart releases only the window it handed off", () => {
  const id = ROW.siteDir;
  const recoveringWindows = new Map<string, SiteWindow>();
  assert.equal(retainSiteRestartWindow({ id, recoveringWindows, window: undefined }), undefined);
  const first = windowWith({ id: 1 }).window;
  const releaseFirst = retainSiteRestartWindow({ id, recoveringWindows, window: first });
  assert.ok(releaseFirst);
  assert.equal(recoveringWindows.get(id), first);

  const next = windowWith({ id: 2 }).window;
  const releaseNext = retainSiteRestartWindow({ id, recoveringWindows, window: next });
  assert.ok(releaseNext);
  releaseFirst();
  assert.equal(recoveringWindows.get(id), next);
  releaseNext();
  assert.equal(recoveringWindows.has(id), false);
});
