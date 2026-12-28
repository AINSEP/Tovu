/**
 * @file Behaviour tests for `updater-wiring.ts`: the auto-updater's ports, the on-demand check, the
 * retry offer and the Settings menu, bound to this profile's preferences file. The preference reads
 * and writes, the skip decision and the menu radio refresh are the real modules over a temporary
 * profile; the updater lifecycle, the check, the history and the native notices are captured.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import * as settingsMenu from "./settings-menu.ts";
import { SITE_VIEW_PREFERENCE_CHANNELS } from "../../contracts/site-view-preference.ts";
import { presenceDirPath } from "@jini-ai/desktop-host/shell/instance-presence";
import { desktopUpdaterSkipReason } from "./desktop-updater.ts";

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "updater-wiring-"));
process.on("exit", () => fs.rmSync(userData, { recursive: true, force: true }));
const preferencePath = path.join(userData, "desktop-preferences.json");

type Ports = Record<string, (...args: never[]) => unknown> & { history: unknown; quitIdle: unknown };
const captured: { history?: Record<string, () => unknown>; updater?: Ports; check?: Record<string, unknown>; menu?: Record<string, unknown> } = {};
const notices: { what: string; input: Record<string, unknown> }[] = [];
const quits: number[] = [];
const errorBoxes: [string, string][] = [];
const radios = new Map<string, { checked: boolean }>([1, 2, 3, 4, 5].map((n) => [`maximum-live-site-views-${n}`, { checked: false }]));
const autoUpdater = { name: "native-auto-updater" };
let retryAnswer: Promise<boolean> = Promise.resolve(true);
let checks = 0;
const electron = {
  app: { getPath: (name: string) => (name === "userData" ? userData : assert.fail(name)), getVersion: () => "0.1.46",
    isPackaged: false, getLocale: () => "en-US", quit: () => quits.push(1) },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showErrorBox: (title: string, content: string) => errorBoxes.push([title, content]) },
  Menu: { getApplicationMenu: () => ({ getMenuItemById: (id: string) => radios.get(id) }) },
};

mock.module("electron", { namedExports: electron });
mock.module("electron-updater", { defaultExport: { autoUpdater } });
mock.module(new URL("./update-history.ts", import.meta.url).href, { namedExports: {
  createUpdateHistory: (ports: Record<string, () => unknown>) => { captured.history = ports; return { history: true }; },
  reportUpdateOnWindow: () => {},
} });
mock.module(new URL("./desktop-updater.ts", import.meta.url).href, { namedExports: {
  desktopUpdaterSkipReason,
  createDesktopUpdater: ({ ports }: { ports: Ports }) => {
    captured.updater = ports;
    return { readyVersion: () => "0.1.47", loadUpdaterForCheck: async () => autoUpdater, showReadyPrompt: async () => {} };
  },
} });
mock.module("@jini-ai/desktop-host/electron/updates", { namedExports: {
  createUpdateCheckNow: (args: Record<string, unknown>) => { captured.check = args; return { checkNow: async () => { checks += 1; } }; },
} });
mock.module(new URL("./native-notices.ts", import.meta.url).href, { namedExports: {
  explainOthersOpen: (input: Record<string, unknown>) => { notices.push({ what: "explainOthersOpen", input }); return Promise.resolve(); },
  offerUpdateRetry: (input: Record<string, unknown>) => { notices.push({ what: "offerUpdateRetry", input }); return retryAnswer; },
  promptUpdateReady: (input: Record<string, unknown>) => { notices.push({ what: "promptUpdateReady", input }); return Promise.resolve(); },
  showDesktopNotice: (input: Record<string, unknown>) => { notices.push({ what: "showDesktopNotice", input }); },
} });
mock.module(new URL("./settings-menu.ts", import.meta.url).href, { namedExports: {
  ...settingsMenu,
  desktopSettingsMenu: (args: Record<string, unknown>) => { captured.menu = args; return { label: "Settings" }; },
} });

const { createDesktopUpdates, createDesktopSettings, desktopPreferencesPath, showDesktopNotice } = await import("./updater-wiring.ts");

/** One captured port by name, asserted to be a function, so a renamed or dropped port fails by name. */
const port = (ports: Record<string, unknown>, name: string) => {
  const found = ports[name];
  assert.equal(typeof found, "function", `${name} is a bound port`);
  return found as (...args: unknown[]) => unknown;
};

let idle = true;
const updates = createDesktopUpdates({ selftest: false, quitIdle: () => idle });
const updater = () => captured.updater ?? assert.fail("the updater was not created");
const check = () => captured.check ?? assert.fail("the update check was not created");
const lastNotice = (what: string) => notices.filter((notice) => notice.what === what).at(-1)?.input ?? assert.fail(`no ${what}`);

test("the preferences file is this profile's, and a notice is a native message box over the app's windows", () => {
  assert.equal(desktopPreferencesPath(), preferencePath);
  const notice = { type: "info", message: "Up to date" } as const;
  showDesktopNotice(notice as never);
  assert.deepEqual(lastNotice("showDesktopNotice"), { dialog: electron.dialog, windows: electron.BrowserWindow, notice });
});

test("the update history lives in this profile and records the running version", () => {
  assert.deepEqual(updates.updateHistory, { history: true });
  assert.equal(captured.history?.filePath?.(), path.join(userData, "update-history.json"));
  assert.equal(captured.history?.currentVersion?.(), "0.1.46");
  assert.equal(updater().history, updates.updateHistory);
});

test("automatic updates default on, and the updater's save is read back from this profile's preferences", () => {
  assert.equal(port(updater(), "automaticUpdates")(), true);
  port(updater(), "saveAutomaticUpdates")({ enabled: false } as never);
  assert.equal(JSON.parse(fs.readFileSync(preferencePath, "utf8")).automaticUpdates, false);
  assert.equal(port(updater(), "automaticUpdates")(), false);
  assert.equal((check().automaticUpdates as () => boolean)(), false, "the on-demand check reads the same saved choice");
  port(updater(), "saveAutomaticUpdates")({ enabled: true } as never);
});

test("an unpackaged launch is skipped by both the updater and the on-demand check, for the same reason", () => {
  const expected = desktopUpdaterSkipReason({ isPackaged: false, windowsStore: process.windowsStore, platform: process.platform, env: process.env, selftest: false });
  assert.notEqual(expected, null);
  assert.equal(port(updater(), "skipReason")(), expected);
  assert.equal((check().skipReason as () => unknown)(), expected);
});

test("the native updater is electron-updater's, and the quit-idle question is the launch's own", async () => {
  assert.equal(await port(updater(), "loadNativeUpdater")(), autoUpdater);
  assert.equal((updater().quitIdle as () => boolean)(), true);
  idle = false;
  assert.equal((updater().quitIdle as () => boolean)(), false);
});

test("the controller reads this process and profile, explains other open copies and quits the app", (t) => {
  const deps = port(updater(), "controllerDeps")() as Record<string, (...args: never[]) => unknown> & { platform: string; pid: number; presenceDir: string };
  assert.equal(deps.platform, process.platform);
  assert.equal(deps.pid, process.pid);
  assert.equal(deps.presenceDir, presenceDirPath({ userDataDir: userData }));
  assert.equal(typeof port(deps, "now")(), "number");
  port(deps, "explainOthersOpen")({ count: 2 } as never);
  assert.deepEqual(lastNotice("explainOthersOpen"), { dialog: electron.dialog, count: 2 });
  port(deps, "quit")();
  assert.equal(quits.length, 1);
  const log = t.mock.method(console, "log", () => {});
  port(deps, "log")({ message: "waiting for others" } as never);
  assert.deepEqual(log.mock.calls.at(-1)?.arguments, ["[tovu-desktop] waiting for others"]);
});

test("the ready prompt reads the current automatic-updates choice over the app's windows", () => {
  port(updater(), "promptUpdateReady")({ version: "0.1.47" } as never);
  const prompt = lastNotice("promptUpdateReady") as { dialog: unknown; windows: unknown; version: string; automaticUpdates: () => boolean };
  assert.equal(prompt.dialog, electron.dialog);
  assert.equal(prompt.windows, electron.BrowserWindow);
  assert.equal(prompt.version, "0.1.47");
  assert.equal(prompt.automaticUpdates(), true);
});

test("updater and check messages go to the desktop log with its prefix", (t) => {
  const log = t.mock.method(console, "log", () => {});
  const error = t.mock.method(console, "error", () => {});
  port(updater(), "log")({ message: "checking" } as never);
  port(updater(), "logError")({ message: "failed" } as never);
  (check().log as (input: { message: string }) => void)({ message: "manual check" });
  assert.deepEqual(log.mock.calls.map((call) => call.arguments), [["[tovu-desktop] checking"], ["[tovu-desktop] manual check"]]);
  assert.deepEqual(error.mock.calls.map((call) => call.arguments), [["[tovu-desktop] failed"]]);
});

test("the on-demand check reuses the updater's ready version, loader and prompt, and notifies through native notices", () => {
  assert.equal(check().isPackaged, false);
  assert.equal((check().currentVersion as () => string)(), "0.1.46");
  assert.equal((check().readyVersion as () => string)(), "0.1.47");
  assert.equal(check().loadUpdater, updates.desktopUpdater.loadUpdaterForCheck);
  assert.equal(check().showReadyPrompt, updates.desktopUpdater.showReadyPrompt);
  assert.equal(check().notify, showDesktopNotice);
  assert.equal(typeof updates.updateCheck.checkNow, "function");
});

test("Try again after a failed update runs the same check; declining runs nothing; a failed offer is logged", async (t) => {
  const offer = { version: "0.1.47", error: "network" } as never;
  retryAnswer = Promise.resolve(true);
  updates.offerFailedUpdateAgain(offer);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(checks, 1);
  assert.deepEqual(lastNotice("offerUpdateRetry"), { dialog: electron.dialog, windows: electron.BrowserWindow, version: "0.1.47", error: "network" });
  retryAnswer = Promise.resolve(false);
  updates.offerFailedUpdateAgain(offer);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(checks, 1);
  const error = t.mock.method(console, "error", () => {});
  retryAnswer = Promise.reject(new Error("dialog gone"));
  updates.offerFailedUpdateAgain(offer);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(error.mock.calls.length, 1);
  assert.equal(error.mock.calls[0]?.arguments[0], "Could not retry the update.");
});

test("a loaded-sites choice is saved clamped, pushed to every sites home window and checked in the native menu", () => {
  const sent: unknown[][] = [];
  const windows = [{ webContents: { send: (...args: unknown[]) => sent.push(args) } }, { webContents: { send: (...args: unknown[]) => sent.push(args) } }];
  const product = { product: true };
  const setAutomaticUpdates = () => {};
  const settings = createDesktopSettings({ productState: { product } as never, setAutomaticUpdates, openSitesHomeWindows: () => windows as never });
  assert.equal(settings.saveMaximumLiveSiteViews({ maximumLiveSiteViews: 9 }), 5);
  assert.equal(JSON.parse(fs.readFileSync(preferencePath, "utf8")).maximumLiveSiteViews, 5);
  assert.deepEqual(sent, [[SITE_VIEW_PREFERENCE_CHANNELS.changed, 5], [SITE_VIEW_PREFERENCE_CHANNELS.changed, 5]]);
  assert.deepEqual([...radios.entries()].filter(([, radio]) => radio.checked).map(([id]) => id), ["maximum-live-site-views-5"]);

  assert.deepEqual(settings.desktopUpdateSettingsMenu(), { label: "Settings" });
  const menu = captured.menu ?? assert.fail("the settings menu was not built");
  assert.equal(menu.locale, "en-US");
  assert.equal(menu.preferencePath, preferencePath);
  assert.equal(menu.product, product);
  assert.equal(menu.setAutomaticUpdates, setAutomaticUpdates);
  assert.equal(menu.setMaximumLiveSiteViews, settings.saveMaximumLiveSiteViews);
  (menu.showErrorBox as (input: { title: string; content: string }) => void)({ title: "Could not save", content: "disk full" });
  assert.deepEqual(errorBoxes.at(-1), ["Could not save", "disk full"]);
});

test("a packaged Mac launch during an install quits without settling or starting anything, unless opened anyway", async (t) => {
  const historyPath = path.join(userData, "update-history.json");
  fs.writeFileSync(historyPath, JSON.stringify({ attempts: [{ from: "0.1.46", to: "0.1.47", outcome: null, handedOffAt: new Date().toISOString() }] }));
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  const exits: number[] = [];
  let response = 0;
  Object.assign(electron.app, { isPackaged: true, exit: (code: number) => exits.push(code) });
  Object.assign(electron.dialog, { showMessageBox: async () => ({ response }) });
  t.after(() => {
    Object.defineProperty(process, "platform", platform);
    Object.assign(electron.app, { isPackaged: false });
    fs.rmSync(historyPath, { force: true });
  });
  assert.equal(await updates.leftForRunningInstall(), true);
  assert.deepEqual(exits, [0]);
  response = 1;
  assert.equal(await updates.leftForRunningInstall(), false);
  assert.deepEqual(exits, [0]);
});
