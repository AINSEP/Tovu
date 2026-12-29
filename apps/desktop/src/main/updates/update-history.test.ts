/**
 * @file The update history in a real temp `userData`: one record per attempt across "launches" (a new
 * history object over the same file), how each attempt ends, its bound, and that a history that cannot
 * be read or saved never throws into the update or the launch.
 */
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUpdateHistory, reportUpdateOnWindow, UPDATE_HISTORY_LIMIT } from "./update-history.ts";
import type { UpdateAttempt } from "./update-history.ts";

function userData(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "update-history-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "update-history.json");
  const warnings: string[] = [];
  let clock = Date.parse("2026-01-01T00:00:00.000Z");
  let ids = 0;
  /** One launch of the app at `version`, with its own updater. */
  const launch = (version: string) => {
    const history = createUpdateHistory({ filePath: () => file, currentVersion: () => version }, {
      now: () => (clock += 1000), newId: () => `attempt-${++ids}`, report: ({ message }) => warnings.push(message),
    });
    const updater = new EventEmitter();
    history.observe({ updater });
    history.launched();
    return { history, updater };
  };
  const attempts = (): UpdateAttempt[] => JSON.parse(fs.readFileSync(file, "utf8")).attempts;
  return { dir, file, launch, attempts, warnings };
}

/** Found, downloaded and given to the installer. */
function handOff({ history, updater }: ReturnType<ReturnType<typeof userData>["launch"]>, version: string): void {
  updater.emit("checking-for-update");
  updater.emit("update-available", { version });
  updater.emit("update-downloaded", { version });
  history.handedOff();
}

test("an installed update keeps one record from the check to the first usable window", (t) => {
  const ud = userData(t);
  handOff(ud.launch("1.0.0"), "1.1.0");
  const next = ud.launch("1.1.0");
  assert.equal(next.history.windowUsable(), null);
  const [attempt, ...rest] = ud.attempts();
  assert.deepEqual(rest, []);
  assert.equal(attempt!.from, "1.0.0");
  assert.equal(attempt!.to, "1.1.0");
  assert.equal(attempt!.outcome, "installed");
  assert.equal(attempt!.installerTimings, "unknown");
  const times = [attempt!.checkedAt, attempt!.downloadedAt, attempt!.handedOffAt, attempt!.launchedAt, attempt!.usableAt];
  assert.ok(times.every((time) => time !== null), JSON.stringify(attempt));
  assert.deepEqual([...times].sort(), times);
});

test("update timings distinguish observed intervals from installer time across retries", (t) => {
  const ud = userData(t);
  const first = ud.launch("1.0.0");
  first.updater.emit("update-available", { version: "1.1.0" });
  first.history.cancelled({ reason: "download-cancelled" });
  handOff(first, "1.1.0");
  ud.launch("1.1.0").history.windowUsable();

  const [cancelled, installed] = ud.attempts();
  assert.equal(cancelled!.updateId, "1.0.0->1.1.0");
  assert.equal(cancelled!.updateId, installed!.updateId);
  assert.notEqual(cancelled!.id, installed!.id);
  assert.equal(cancelled!.durationsMs?.downloadToHandoff, "unknown");
  assert.deepEqual(installed!.durationsMs, {
    checkToDownload: 1000,
    downloadToHandoff: 1000,
    handoffToLaunch: 1000,
    launchToUsable: 1000,
    downloadToUsable: 3000,
  });
  assert.equal(installed!.installerTimings, "unknown");
});

test("a handed-off update that left the version unchanged is offered again exactly once", (t) => {
  const ud = userData(t);
  handOff(ud.launch("1.0.0"), "1.1.0");
  assert.deepEqual(ud.launch("1.0.0").history.windowUsable(), { from: "1.0.0", to: "1.1.0" });
  assert.equal(ud.launch("1.0.0").history.windowUsable(), null);
  assert.equal(ud.attempts()[0]!.outcome, "failed");
  assert.equal(ud.attempts()[0]!.reason, "version-unchanged");
  ud.launch("1.1.0");
  assert.equal(ud.attempts()[0]!.outcome, "installed", "an installer that finished late still counts");
});

test("a download that was never handed off is not reported, and keeps its id on the next launch", (t) => {
  const ud = userData(t);
  ud.launch("1.0.0").updater.emit("update-downloaded", { version: "1.1.0" });
  const next = ud.launch("1.0.0");
  assert.equal(next.history.windowUsable(), null);
  next.updater.emit("update-available", { version: "1.1.0" });
  assert.equal(ud.attempts().length, 1);
  next.updater.emit("update-available", { version: "1.2.0" });
  assert.deepEqual(ud.attempts().map((row) => row.outcome), ["replaced", null]);
});

test("failures and cancellations end the attempt with a code, never a message", (t) => {
  const ud = userData(t);
  const run = ud.launch("1.0.0");
  run.updater.emit("update-available", { version: "1.1.0" });
  run.updater.emit("error", Object.assign(new Error("ENOENT /Users/someone/x"), { code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" }));
  run.updater.emit("update-available", { version: "1.1.0" });
  run.history.cancelled({ reason: "automatic-updates-off" });
  handOff(run, "1.1.0");
  run.updater.emit("error", new Error("Could not get code signature for /Users/someone/x"));
  assert.deepEqual(ud.attempts().map((row) => [row.outcome, row.reason]), [
    ["failed", "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND"], ["cancelled", "automatic-updates-off"], ["failed", "install-error"],
  ]);
  assert.doesNotMatch(fs.readFileSync(ud.file, "utf8"), /Users/);
});

test("a later check error leaves a downloaded update waiting to install", (t) => {
  const ud = userData(t);
  const run = ud.launch("1.0.0");
  run.updater.emit("update-downloaded", { version: "1.1.0" });
  run.updater.emit("error", new Error("offline"));
  assert.equal(ud.attempts()[0]!.outcome, null);
});

test("a look-only check with downloads off records nothing", (t) => {
  const ud = userData(t);
  const run = ud.launch("1.0.0");
  Object.assign(run.updater, { autoDownload: false });
  run.updater.emit("update-available", { version: "1.1.0" });
  assert.equal(fs.existsSync(ud.file), false);
});

test(`only the last ${UPDATE_HISTORY_LIMIT} attempts are kept`, (t) => {
  const ud = userData(t);
  const run = ud.launch("1.0.0");
  for (let minor = 1; minor <= UPDATE_HISTORY_LIMIT + 5; minor += 1) run.updater.emit("update-available", { version: `1.${minor}.0` });
  assert.equal(ud.attempts().length, UPDATE_HISTORY_LIMIT);
  assert.equal(ud.attempts().at(-1)!.to, `1.${UPDATE_HISTORY_LIMIT + 5}.0`);
});

test("an unreadable or unsavable history never throws", (t) => {
  const ud = userData(t);
  fs.writeFileSync(ud.file, "{ not json");
  ud.launch("1.0.0").updater.emit("update-available", { version: "1.1.0" });
  assert.equal(ud.attempts().length, 1);
  fs.rmSync(ud.file);
  fs.mkdirSync(ud.file);
  const run = ud.launch("1.0.0");
  assert.doesNotThrow(() => handOff(run, "1.1.0"));
  assert.equal(run.history.windowUsable(), null);
  assert.ok(ud.warnings.length > 0);
});

test("the retry offer waits for a window to finish loading", () => {
  const webContents = new EventEmitter();
  const offered: unknown[] = [];
  reportUpdateOnWindow({ window: { webContents }, history: { windowUsable: () => ({ from: "1.0.0", to: "1.1.0" }) },
    offerRetry: (offer) => offered.push(offer) });
  assert.deepEqual(offered, []);
  webContents.emit("did-finish-load");
  webContents.emit("did-finish-load");
  assert.deepEqual(offered, [{ from: "1.0.0", to: "1.1.0" }]);
});
