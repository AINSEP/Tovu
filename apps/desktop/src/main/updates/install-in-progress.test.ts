/**
 * @file Reopening the app while its update is installing, over a real update history file written by
 * the same history the app uses.
 */
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUpdateHistory } from "./update-history.ts";
import { INSTALL_WINDOW_MS, installInProgress, quitForRunningInstall } from "./install-in-progress.ts";

const HANDED_OFF = Date.parse("2026-01-01T00:00:00.000Z");

/** A history in which 1.0.0 downloaded 1.1.0 and gave it to the installer. */
function handedOff(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-in-progress-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "update-history.json");
  const history = createUpdateHistory({ filePath: () => filePath, currentVersion: () => "1.0.0" }, { now: () => HANDED_OFF });
  const updater = new EventEmitter();
  history.observe({ updater });
  updater.emit("update-downloaded", { version: "1.1.0" });
  history.handedOff();
  return filePath;
}

const reopen = (filePath: string, { version = "1.0.0", argv = ["Tovu"], after = 60_000 } = {}) =>
  installInProgress({ filePath, currentVersion: version, argv }, { now: () => HANDED_OFF + after });

test("the old version reopened minutes after the hand-off is told the install is still running", (t) => {
  assert.equal(reopen(handedOff(t)), "1.1.0");
});

test("a new version, the installer's own relaunch, a late launch and a clock set back all open normally", (t) => {
  const filePath = handedOff(t);
  assert.equal(reopen(filePath, { version: "1.1.0" }), null);
  assert.equal(reopen(filePath, { argv: ["Tovu", "--updated"] }), null);
  assert.equal(reopen(filePath, { after: INSTALL_WINDOW_MS }), null);
  assert.equal(reopen(filePath, { after: -1 }), null);
});

test("no history, or an attempt the launch already settled, opens normally", (t) => {
  const filePath = handedOff(t);
  assert.equal(reopen(`${filePath}.missing`), null);
  createUpdateHistory({ filePath: () => filePath, currentVersion: () => "1.0.0" }, { now: () => HANDED_OFF }).launched();
  assert.equal(reopen(filePath), null);
});

test("quitting is the default and the dismiss answer; opening anyway is the other button", async () => {
  const shown: { buttons: string[]; defaultId: number; cancelId: number }[] = [];
  const answer = (response: number) => quitForRunningInstall({ version: "1.1.0", dialog: {
    showMessageBox: async (options) => { shown.push(options); return { response }; },
  } });
  assert.equal(await answer(0), true);
  assert.equal(await answer(1), false);
  assert.deepEqual([shown[0]!.defaultId, shown[0]!.cancelId, shown[0]!.buttons[0]], [0, 0, "Quit and let it finish"]);
});
