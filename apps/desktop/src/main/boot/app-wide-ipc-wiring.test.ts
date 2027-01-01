/**
 * @file Behaviour tests for `app-wide-ipc-wiring.ts`: each app-wide channel group is registered on
 * Electron's `ipcMain` with its own sender check and target. The speech host choice, the storage
 * sheet's release flag and the channel contracts are the real modules; each registrar is captured so
 * its sender check can be driven with trusted and untrusted senders.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { IMPORT_HANDOFF_CHANNELS, IMPORT_HANDOFF_SENDER_REFUSED, importHandoffRequest } from "../../contracts/import-handoff.ts";
import { STORAGE_SHEET_ENABLED } from "../../contracts/storage-sheet.ts";
import * as siteViewPreference from "../../site-view-preference.ts";
import { speechHostFor } from "../speech-wiring.ts";
import type { AppWideIpcWiring } from "./app-wide-ipc-wiring.ts";

type Registered = Record<string, unknown> & { options?: unknown };
const registered = new Map<string, Registered>();
const capture = (name: string) => (args: Record<string, unknown>, options?: unknown) => {
  registered.set(name, options === undefined ? args : { ...args, options });
  return { registered: name };
};
const got = (name: string) => registered.get(name) ?? assert.fail(`${name} was not registered`);
const fn = (args: Record<string, unknown>, name: string) => {
  const found = args[name];
  assert.equal(typeof found, "function", `${name} is a bound port`);
  return found as (...input: unknown[]) => unknown;
};
const handlers = new Map<string, (...args: unknown[]) => unknown>();
const ipcMain = { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) };
const notifications: unknown[] = [];
class SilentNotification {
  static isSupported() { return true; }
  private close?: () => void;
  constructor(options: unknown) { notifications.push(options); }
  once(event: string, listener: () => void) { if (event === "close") this.close = listener; }
  show() { this.close?.(); }
}
const windows: { webContents: object; reload: () => void }[] = [];
const electron = {
  app: { isPackaged: false, getPath: (name: string) => `/profile/${name}` },
  BrowserWindow: {
    getAllWindows: () => windows,
    fromWebContents: () => ({ isDestroyed: () => false, isFocused: () => false }),
  },
  Notification: SilentNotification,
  ipcMain,
};
const storageRegister = () => {};
const speechPort = { port: true };

mock.module("electron", { namedExports: electron });
mock.module("@jini-ai/desktop-host/electron/handoff", { namedExports: { registerHandoffForwarding: capture("handoff") } });
mock.module("@jini-ai/voice/desktop", { namedExports: { registerNativeSpeechIpc: capture("speech") } });
mock.module("@jini-ai/voice/macos", { namedExports: { buildDefaultTranscriptionPort: (input: unknown) => { registered.set("speechPort", input as Registered); return speechPort; } } });
mock.module(new URL("../../find-in-page-ipc.ts", import.meta.url).href, { namedExports: { registerFindInPageIpc: capture("find") } });
mock.module(new URL("../../product-telemetry-ipc.ts", import.meta.url).href, { namedExports: { registerShellRecoveryIpc: capture("recovery") } });
mock.module(new URL("../../site-view-preference.ts", import.meta.url).href, { namedExports: { ...siteViewPreference, registerSiteViewPreferenceIpc: capture("siteViews") } });
mock.module(new URL("../../site-theme-preview-ipc.ts", import.meta.url).href, { namedExports: { registerSiteThemePreviewIpc: capture("themePreview") } });
mock.module(new URL("../../storage/storage-sheet-ipc.ts", import.meta.url).href, { namedExports: { registerStorageSheetIpc: storageRegister } });
mock.module(new URL("./storage-sheet-binding.ts", import.meta.url).href, { namedExports: { mountStorageSheet: capture("storage") } });
mock.module(new URL("../updates/updater-wiring.ts", import.meta.url).href, { namedExports: { desktopPreferencesPath: () => "/profile/missing/desktop-preferences.json" } });

const { registerAppWideIpc } = await import("./app-wide-ipc-wiring.ts");

const shellUrl = "file:///app/renderer/index.html";
const recoveries: unknown[] = [];
const screenIpc: unknown[] = [];
const trustedPages: string[] = [];
const sitesHome = [{ id: "home" }];
const wiring: AppWideIpcWiring = {
  shellUrl,
  desktopReporter: { record: () => undefined } as never,
  desktopSiteUi: { registerScreenIpc: (input: unknown) => screenIpc.push(input) } as never,
  recoverDesktopWindow: ((input: unknown) => { recoveries.push(input); return "recovering"; }) as never,
  isShellPage: ({ raw }) => { trustedPages.push(raw); return raw === shellUrl; },
  openSitesHomeWindows: () => sitesHome as never,
  saveMaximumLiveSiteViews: ({ maximumLiveSiteViews }) => maximumLiveSiteViews,
  siteThemePreviews: { previews: true } as never,
  storageSheetDeps: () => ({ deps: true }) as never,
};
registerAppWideIpc(wiring);

const liveSender = (url: string, destroyed = false) => ({ isDestroyed: () => destroyed, getURL: () => url });

test("the screen channels are registered on Electron's ipcMain", () => {
  assert.deepEqual(screenIpc, [{ ipcMain }]);
});

test("shell recovery trusts only the sites home page and reloads the window whose renderer failed", () => {
  const recovery = got("recovery");
  assert.equal(recovery.ipcMain, ipcMain);
  assert.equal(recovery.reporter, wiring.desktopReporter);
  assert.equal(fn(recovery, "isShellPage")({ url: shellUrl }), true);
  assert.equal(fn(recovery, "isShellPage")({ url: "http://127.0.0.1:4100/" }), false);
  let reloaded = 0;
  const failed = { webContents: { id: 1 }, reload: () => { reloaded += 1; } };
  windows.push({ webContents: { id: 0 }, reload: () => assert.fail("the wrong window reloaded") }, failed);
  const failure = { reason: "crashed" };
  assert.equal(fn(recovery, "recoverMount")({ sender: failed.webContents, failure }), "recovering");
  const request = recoveries.at(-1) as { reason: string; window: unknown; retry: () => void };
  assert.equal(request.reason, "crashed");
  assert.equal(request.window, failed);
  request.retry();
  assert.equal(reloaded, 1);
  assert.equal(fn(recovery, "recoverMount")({ sender: { id: 9 }, failure }), undefined, "a sender with no window has nothing to recover");
});

test("native speech uses this launch's speech host and trusts the same senders as the shell-page check", () => {
  const speech = got("speech");
  const host = speechHostFor({ isPackaged: false, userDataDir: "/profile/userData" });
  assert.deepEqual(speech.host, host);
  assert.deepEqual(got("speechPort"), { platform: process.platform, host });
  assert.equal(speech.port, speechPort);
  assert.equal(speech.ipcMain, ipcMain);
  assert.deepEqual(speech.options, { reporter: wiring.desktopReporter });
  assert.equal(fn(speech, "isTrustedSender")({ senderUrl: shellUrl }), true);
  assert.equal(fn(speech, "isTrustedSender")({ senderUrl: "https://evil.example/" }), false);
});

test("find-in-page resolves its target from Electron's own window class", () => {
  assert.deepEqual(got("find"), { ipcMain, browserWindow: electron.BrowserWindow });
});

test("the import handoff forwards only from trusted pages to the open sites home windows, over its fixed channels", () => {
  const handoff = got("handoff");
  assert.equal(handoff.channels, IMPORT_HANDOFF_CHANNELS);
  assert.equal(handoff.parse, importHandoffRequest);
  assert.equal(handoff.senderRefused, IMPORT_HANDOFF_SENDER_REFUSED);
  assert.equal(fn(handoff, "windows")(), sitesHome);
  const before = trustedPages.length;
  assert.equal(fn(handoff, "isTrustedSender")({ senderUrl: "http://127.0.0.1:4100/admin/" }), false);
  assert.deepEqual(trustedPages.slice(before), ["http://127.0.0.1:4100/admin/"]);
});

test("the loaded-sites preference answers only the live sites home page, reading this profile's saved choice", () => {
  const siteViews = got("siteViews");
  assert.equal(fn(siteViews, "allowed")({ sender: liveSender(shellUrl) }), true);
  assert.equal(fn(siteViews, "allowed")({ sender: liveSender(shellUrl, true) }), false, "a destroyed sender");
  assert.equal(fn(siteViews, "allowed")({ sender: liveSender("http://127.0.0.1:4100/") }), false, "another page");
  assert.equal(fn(siteViews, "read")(), siteViewPreference.readMaximumLiveSiteViews({ preferencePath: "/profile/missing/desktop-preferences.json" }));
  assert.equal(siteViews.write, wiring.saveMaximumLiveSiteViews);
});

test("theme preview IPC answers only the live sites home page and streams from the launch's subscriptions", () => {
  const theme = got("themePreview");
  assert.equal(theme.subscriptions, wiring.siteThemePreviews);
  assert.equal(theme.reporter, wiring.desktopReporter);
  assert.equal(fn(theme, "allowed")({ sender: liveSender(shellUrl) }), true);
  assert.equal(fn(theme, "allowed")({ sender: liveSender(shellUrl, true) }), false);
  assert.equal(fn(theme, "allowed")({ sender: liveSender("file:///other.html") }), false);
});

test("the storage sheet is mounted behind its release flag with the launch's lazily built deps", () => {
  assert.deepEqual(got("storage"), { enabled: STORAGE_SHEET_ENABLED, buildDeps: wiring.storageSheetDeps, register: storageRegister });
});

test("only the shell can request a silent run notification", async () => {
  const finish = handlers.get("assistant:run-finished") ?? assert.fail("missing completion handler");
  assert.equal(await finish({ sender: liveSender("https://example.org") }, false), false, "untrusted pages cannot notify");
  assert.equal(notifications.length, 0, "no notification is created for the untrusted sender");
  await finish({ sender: liveSender(shellUrl) }, true);
  assert.deepEqual(notifications, [{ title: "Assistant could not finish", silent: true }], "the shell requests one silent failure alert");
});
