/**
 * @file Behaviour tests for `product-telemetry-wiring.ts`: the one incident owner's versions,
 * tracker and operations, which follow the product handle as boot swaps it, and the product
 * telemetry boot's Electron ports. The Jini version lookup and the no-op tracker are the real
 * modules; the product boot, the reporter factory and the crash-dump wrapper are captured.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { mock, test } from "node:test";
import { NOOP_OPERATION_TRACKER } from "@jini-ai/core/errors/reporter";
import { resolveJiniVersion } from "../../../../website/src/server/runtime/composition/build-constants.ts";

type Ports = Record<string, unknown>;
const fn = (ports: Ports, name: string) => {
  const found = ports[name];
  assert.equal(typeof found, "function", `${name} is a bound port`);
  return found as (...input: unknown[]) => unknown;
};
const captured: { reporterPorts?: Ports; armed?: Ports; boot?: Ports; consent?: Ports; crashDumps?: Ports } = {};
const productState = { product: { tracker: { error: (...args: unknown[]) => ["first", ...args] } } as Record<string, unknown> };
const reporter = { record: () => undefined };
const windows: { webContents: object; isDestroyed: () => boolean; reload: () => void }[] = [];
const crashReporter = { start: () => {} };
const electron = {
  app: { getVersion: () => "0.1.46", getPath: (name: string) => `/profile/${name}` },
  BrowserWindow: { getAllWindows: () => windows }, crashReporter,
  dialog: { dialog: true }, ipcMain: { ipcMain: true }, Menu: { menu: true }, webContents: { webContents: true },
};

mock.module("electron", { namedExports: electron });
mock.module(new URL("./product-telemetry-boot.ts", import.meta.url).href, { namedExports: {
  createDesktopProductState: () => productState,
  armDesktopProcessReporting: (input: Ports) => { captured.armed = input; },
  initializeDesktopProductTelemetry: async (input: Ports) => { captured.boot = input; },
  armFirstProductConsent: (input: Ports) => { captured.consent = input; return "consent-armed"; },
} });
mock.module(new URL("../../../../website/src/server/runtime/composition/error-reporter.ts", import.meta.url).href, { namedExports: {
  createTovuErrorReporter: (ports: Ports) => { captured.reporterPorts = ports; return reporter; },
} });
mock.module(new URL("../../local-crash-dumps.ts", import.meta.url).href, { namedExports: {
  keepCrashDumpsLocally: async (input: { crashReporter: unknown; boot: (input: { crashReporter: unknown }) => Promise<void> }) => {
    captured.crashDumps = input;
    await input.boot({ crashReporter: input.crashReporter });
  },
} });
mock.module(new URL("./updater-wiring.ts", import.meta.url).href, { namedExports: { desktopPreferencesPath: () => "/profile/userData/desktop-preferences.json" } });

const { createDesktopIncidents, initializeDesktopProductTelemetry } = await import("./product-telemetry-wiring.ts");

const incidents = createDesktopIncidents();

test("the incident owner reports the shell's own app and Jini versions", () => {
  assert.equal(incidents.productState, productState);
  assert.equal(incidents.desktopReporter, reporter);
  const jini = resolveJiniVersion({ coreEntry: fileURLToPath(import.meta.resolve("@jini-ai/core/errors/reporter")) }, { read: fs.readFileSync });
  assert.deepEqual(incidents.desktopVersions, { app: "0.1.46", jini });
  assert.deepEqual(captured.reporterPorts?.versions, incidents.desktopVersions);
});

test("process reporting is armed on the same state and reporter", () => {
  assert.deepEqual(captured.armed, { state: productState, reporter });
});

test("tracked errors go to whichever product handle is current, so the boot's swap needs no rewiring", () => {
  const tracker = captured.reporterPorts?.tracker as Ports;
  assert.deepEqual(fn(tracker, "error")({ id: "e1" }, { extra: 1 }), ["first", { id: "e1" }, { extra: 1 }]);
  productState.product = { tracker: { error: (...args: unknown[]) => ["booted", ...args] } };
  assert.deepEqual(fn(tracker, "error")({ id: "e2" }), ["booted", { id: "e2" }, undefined]);
});

test("operations are tracked by the current product, and are a no-op until it provides a tracker", () => {
  productState.product = { tracker: { error: () => {} } };
  assert.equal(incidents.desktopOperations.trackOperation({ name: "desktop.op" } as never), NOOP_OPERATION_TRACKER);
  const span = { span: true };
  const seen: unknown[] = [];
  productState.product = { tracker: { error: () => {} }, operations: { trackOperation: (input: unknown) => { seen.push(input); return span; } } };
  assert.equal(incidents.desktopOperations.trackOperation({ name: "desktop.op" } as never), span);
  assert.deepEqual(seen, [{ name: "desktop.op" }]);
});

const recoveries: unknown[] = [];
const monitor = { monitor: true };
const isShellPage = () => true;
await initializeDesktopProductTelemetry({ state: productState as never, reporter: reporter as never, monitor: monitor as never, isShellPage: isShellPage as never,
  recoverDesktopWindow: ((input: unknown, options: unknown) => { recoveries.push([input, options]); }) as never });
const boot = () => captured.boot ?? assert.fail("product telemetry did not boot");

test("product telemetry boots inside the local crash-dump wrapper with Electron's main-process objects", () => {
  assert.equal(captured.crashDumps?.crashReporter, crashReporter);
  const ports = boot();
  assert.equal(ports.app, electron.app);
  assert.equal(ports.processInfo, process);
  assert.equal(ports.crashReporter, crashReporter);
  assert.equal(ports.ipcMain, electron.ipcMain);
  assert.equal(ports.webContents, electron.webContents);
  assert.equal(ports.windows, electron.BrowserWindow);
  assert.equal(ports.preferencePath, "/profile/userData/desktop-preferences.json");
  assert.equal(ports.isShellPage, isShellPage);
  assert.equal(ports.monitor, monitor);
  assert.equal(ports.state, productState);
  assert.equal(ports.reporter, reporter);
});

test("a failed renderer is recovered only in its own live window", () => {
  let reloaded = 0;
  const contents = { id: 1 };
  const destroyed = { id: 2 };
  windows.push({ webContents: contents, isDestroyed: () => false, reload: () => { reloaded += 1; } },
    { webContents: destroyed, isDestroyed: () => true, reload: () => assert.fail("a destroyed window reloaded") });
  const failure = { reason: "oom" };
  assert.equal(fn(boot(), "recoverRenderer")({ contents, failure, attributes: { a: 1 } }), true);
  const [request, options] = recoveries.at(-1) as [{ reason: string; window: unknown; retry: () => void }, unknown];
  assert.equal(request.reason, "oom");
  assert.equal(request.window, windows[0]);
  assert.deepEqual(options, { attributes: { a: 1 } });
  request.retry();
  assert.equal(reloaded, 1);
  assert.equal(fn(boot(), "recoverRenderer")({ contents: destroyed, failure }), false, "a destroyed window");
  assert.equal(fn(boot(), "recoverRenderer")({ contents: { id: 9 }, failure }), false, "no window");
  assert.equal(recoveries.length, 1);
});

test("first-run consent is asked through the native dialog and menu, saved to this profile's preferences", () => {
  assert.equal(fn(boot(), "armConsent")(), "consent-armed");
  assert.deepEqual(captured.consent, { app: electron.app, dialog: electron.dialog, menu: electron.Menu,
    preferencePath: "/profile/userData/desktop-preferences.json", state: productState });
});
