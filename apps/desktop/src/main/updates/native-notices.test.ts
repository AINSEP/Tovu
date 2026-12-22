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
  offerUpdateRetry,
  promptUpdateReady,
  showDesktopNotice,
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

const readyDetail = (version: string) => `Tovu ${version} is downloaded. To install it, Tovu closes and then reopens by itself. `
  + "This takes about a minute, or several on a slow or busy computer. Don’t open Tovu meanwhile, or the update is cancelled. "
  + "If you choose Later, it installs when you quit Tovu, so wait a few minutes before opening it again.";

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
    detail: readyDetail("1.4.0"),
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
      message: "Update ready", detail: readyDetail("2.0.0") });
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

test("an update that did not install is explained on the window and retried only on Try again", async () => {
  for (const [response, expected] of [[0, true], [1, false]] as const) {
    const { dialog, shown } = fakeDialog({ response });
    assert.equal(await offerUpdateRetry({ dialog, windows: windowsOf({ focused: A, all: [A] }), from: "1.0.0", to: "1.1.0" }), expected);
    assert.equal(shown[0]!.parent, A);
    assert.deepEqual(shown[0]!.options.buttons, ["Try again", "Not now"]);
    assert.equal(shown[0]!.options.message, "Tovu didn’t update to 1.1.0");
    assert.match(shown[0]!.options.detail!, /You still have 1\.0\.0\./);
  }
});
