import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("the real automatic and manual updater wiring logs the reason and cause with the credential redacted", async t => {
  const userData = await mkdtemp(join(tmpdir(), "tovu-updater-log-"));
  t.after(() => rm(userData, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const logs: string[] = [];
  t.mock.method(console, "log", (message: string) => { logs.push(message); });
  const marker = randomUUID();
  const failure = Object.assign(new Error(`Could not read the update manifest. Authorization: Bearer ${marker}`, {
    cause: new Error("The release feed returned a truncated response"),
  }), { code: "ERR_UPDATER_FEED" });
  const native = Object.assign(new EventEmitter(), {
    autoDownload: true, autoInstallOnAppQuit: true, autoRunAppAfterInstall: true,
    checkForUpdates: async () => { throw failure; }, quitAndInstall() {},
  });
  t.mock.module("electron", { namedExports: {
    app: { getPath: () => userData, getVersion: () => "0.1.46", isPackaged: true, quit() {} },
    BrowserWindow: { getAllWindows: () => [] },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    Menu: {},
  } });
  t.mock.module("electron-updater", { defaultExport: { autoUpdater: native } });
  const { createDesktopUpdates } = await import("./updater-wiring.ts");
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  assert.ok(platform, "the Node platform property is available to simulate an eligible desktop launch");
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  t.after(() => { Object.defineProperty(process, "platform", platform); });
  const { desktopUpdater, updateCheck } = createDesktopUpdates({ selftest: false, quitIdle: () => true });
  t.after(() => desktopUpdater.willQuit());
  await desktopUpdater.start();
  native.emit("error", failure);
  assert.equal((await updateCheck.checkNow()).kind, "error");
  for (const prefix of ["[tovu-desktop] auto-update:", "[tovu-desktop] update check failed:"]) {
    const line = logs.find(message => message.startsWith(prefix));
    assert.ok(line, `${prefix} writes a log line`);
    assert.equal(line.includes(marker), false, `${prefix} redacts the credential`);
    assert.match(line, /Could not read the update manifest/u);
    assert.match(line, /The release feed returned a truncated response/u);
    assert.match(line, /ERR_UPDATER_FEED/u);
  }
});
