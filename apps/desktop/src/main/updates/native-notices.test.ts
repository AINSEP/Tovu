/**
 * @file Tovu's native boxes through fake `dialog`/`BrowserWindow` ports: the wording and OK label,
 * what the "Update ready" prompt answers, and that the OFF preference suppresses a queued prompt.
 * Which window parents a box is tested in Jini's `electron/updates/__tests__/native-notices.test.ts`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { MessageBoxOptions } from "electron";
import {
  explainOthersOpen,
  macInstallFailureNotice,
  promptUpdateReady,
  showDesktopNotice,
  showFinishingUpdate,
} from "./native-notices.ts";

interface FakeWindow { name: string }

/** Records every box: `parent` is the window it was parented to, or null when app-modal. */
function fakeDialog({ response = 0 }: { response?: number } = {}) {
  const shown: { parent: FakeWindow | null; options: MessageBoxOptions }[] = [];
  const dialog = {
    showMessageBox(first: FakeWindow | MessageBoxOptions, second?: MessageBoxOptions) {
      if (second) shown.push({ parent: first as FakeWindow, options: second });
      else shown.push({ parent: null, options: first as MessageBoxOptions });
      return Promise.resolve({ response });
    },
  };
  return { dialog, shown };
}

function windowsOf({ focused, all }: { focused: FakeWindow | null; all: FakeWindow[] }) {
  return { getFocusedWindow: () => focused, getAllWindows: () => all };
}

const A = { name: "a" };

test("a desktop notice is one OK box carrying the notice's type, message and detail", () => {
  const { dialog, shown } = fakeDialog();
  showDesktopNotice({ dialog, windows: windowsOf({ focused: A, all: [A] }),
    notice: { type: "error", message: "Couldn’t check", detail: "Try again" } });
  assert.deepEqual(shown, [{ parent: A,
    options: { type: "error", message: "Couldn’t check", detail: "Try again", buttons: ["OK"] } }]);
});

test("a notice with no open window is app-modal rather than lost", () => {
  const { dialog, shown } = fakeDialog();
  showDesktopNotice({ dialog, windows: windowsOf({ focused: null, all: [] }),
    notice: { type: "info", message: "m", detail: "d" } });
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.parent, null);
});

test("Update ready names the version, defaults to Restart and cancels to Later", async () => {
  const { dialog, shown } = fakeDialog();
  await promptUpdateReady({ dialog, windows: windowsOf({ focused: A, all: [A] }), automaticUpdates: () => true, version: "1.4.0" });
  assert.equal(shown[0]!.parent, A);
  assert.deepEqual(shown[0]!.options, {
    type: "info",
    buttons: ["Restart to update", "Later"],
    defaultId: 0,
    cancelId: 1,
    message: "Update ready",
    detail: "Tovu 1.4.0 is downloaded. Restart now, or it installs when you quit Tovu.",
  });
});

test("the prompt resolves true only for Restart (button 0)", async () => {
  for (const [response, expected] of [[0, true], [1, false], [-1, false]] as const) {
    const { dialog, shown } = fakeDialog({ response });
    const restart = await promptUpdateReady({ dialog, windows: windowsOf({ focused: A, all: [A] }),
      automaticUpdates: () => true, version: "2.0.0" });
    assert.equal(restart, expected);
    assert.equal(shown[0]!.parent, A);
    assert.deepEqual(shown[0]!.options, { type: "info", buttons: ["Restart to update", "Later"], defaultId: 0, cancelId: 1,
      message: "Update ready", detail: "Tovu 2.0.0 is downloaded. Restart now, or it installs when you quit Tovu." });
  }
});

test("the Mac prompt distinguishes Restart from Later and explains the wait before closing", async () => {
  const { dialog, shown } = fakeDialog();
  await promptUpdateReady({ dialog, windows: windowsOf({ focused: A, all: [A] }),
    automaticUpdates: () => true, version: "1.4.0" }, { platform: "darwin" });
  const detail = shown[0]!.options.detail!;
  assert.match(detail, /Tovu 1\.4\.0/);
  assert.match(detail, /close.*reopen by itself.*2–3 minutes/);
  assert.match(detail, /do not reopen/i);
  assert.match(detail, /Later.*quit.*stay closed/);
});

test("the finishing dialog stays up independently of Tovu and dismisses itself", () => {
  let released = false;
  showFinishingUpdate({ spawn: (command, args, options) => {
    assert.equal(command, "/usr/bin/osascript");
    assert.deepEqual(options, { detached: true, stdio: "ignore" });
    assert.match(args.join(" "), /Tovu is finishing an update — this usually takes 2–3 minutes/);
    assert.match(args.join(" "), /giving up after 10/);
    return { on() {}, unref() { released = true; } };
  } });
  assert.equal(released, true);
});

test("Mac recovery explains the failure and names the retry command", () => {
  for (const [reason, message] of [["staging", /installer didn’t start/], ["cancelled", /cancelled/],
    ["expired", /previous version after 10 minutes/], ["marker", /update status/]] as const) {
    const notice = macInstallFailureNotice({ reason });
    assert.equal(notice.type, "error");
    assert.match(notice.message, message);
    assert.match(notice.detail, /Settings › Check for updates/);
  }
});

test("a prompt queued before the checkbox turned OFF shows nothing and declines the restart", async () => {
  const { dialog, shown } = fakeDialog({ response: 0 });
  const restart = await promptUpdateReady({ dialog, windows: windowsOf({ focused: A, all: [A] }),
    automaticUpdates: () => false, version: "2.0.0" });
  assert.equal(restart, false);
  assert.deepEqual(shown, []);
});

// Regression: the plural used to read "3 other copys are open" (bug found in the 2026-11 main.ts split).
test("the others-open explanation is app-modal and pluralizes the count", () => {
  const { dialog, shown } = fakeDialog();
  explainOthersOpen({ dialog, count: 1 });
  explainOthersOpen({ dialog, count: 3 });
  assert.deepEqual(shown.map(box => [box.parent, box.options.detail]), [
    [null, "1 other copy is open. The update installs when the last one quits."],
    [null, "3 other copies are open. The update installs when the last one quits."],
  ]);
  explainOthersOpen({ dialog, count: 2 });
  assert.equal(shown[2]!.parent, null);
  assert.deepEqual(shown[2]!.options, { type: "info", message: "Close the other copies of Tovu first",
    detail: "2 other copies are open. The update installs when the last one quits." });
});
