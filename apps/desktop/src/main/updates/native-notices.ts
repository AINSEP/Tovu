/**
 * Tovu's words for the native message boxes the updater and the desktop shell show: a plain notice,
 * the "Update ready" prompt, the "update did not install" offer and the "close the other copies"
 * explanation. Parenting, button order
 * and answers are Jini's (`@jini-ai/desktop-host/electron/updates`, `native-notices.ts`); Electron's
 * `dialog` and `BrowserWindow` arrive as ports, so every rule here runs under plain node with fakes.
 */
import {
  explainOthersOpen as explainOthersOpenWith,
  promptUpdateReady as promptUpdateReadyWith,
  showNativeNotice,
  showOnFocusedWindow,
} from "@jini-ai/desktop-host/electron/updates";
import type {
  NativeDialogPort, OthersOpenCopy, UpdateNotice, UpdateReadyPromptCopy, WindowListPort,
} from "@jini-ai/desktop-host/electron/updates";

const updateReadyCopy: UpdateReadyPromptCopy = {
  restartLabel: "Restart to update",
  laterLabel: "Later",
  message: "Update ready",
  // Opening Tovu mid-install cancels the install, so say so before anything closes.
  detail: ({ version }) => `Tovu ${version} is downloaded. To install it, Tovu closes and then reopens by itself. `
    + "This takes about a minute, or several on a slow or busy computer. Don’t open Tovu meanwhile, or the update is cancelled. "
    + "If you choose Later, it installs when you quit Tovu, so wait a few minutes before opening it again.",
};

const othersOpenCopy: OthersOpenCopy = {
  message: "Close the other copies of Tovu first",
  detail: ({ count }) => `${count} other ${count === 1 ? "copy is" : "copies are"} open. The update installs when the last one quits.`,
};

/** One native message box: the update check's notices and the legacy shared-key import notice. */
export function showDesktopNotice<W>({ dialog, windows, notice }: {
  dialog: NativeDialogPort<W>; windows: WindowListPort<W>; notice: UpdateNotice;
}, _optionalArgs = {}): void {
  showNativeNotice({ dialog, windows, notice, okLabel: "OK" });
}

/** The "Update ready" prompt, as a sheet on the focused window. Resolves `true` for Restart. */
export function promptUpdateReady<W>({ dialog, windows, automaticUpdates, version }: {
  dialog: NativeDialogPort<W>; windows: WindowListPort<W>; automaticUpdates: () => boolean; version: string;
}, _optionalArgs = {}): Promise<boolean> {
  return promptUpdateReadyWith({ dialog, windows, automaticUpdates, version, copy: updateReadyCopy });
}

/** The last update was handed to the installer but this is still the old version. Resolves `true` to try again. */
export async function offerUpdateRetry<W>({ dialog, windows, from, to }: {
  dialog: NativeDialogPort<W>; windows: WindowListPort<W>; from: string; to: string;
}, _optionalArgs = {}): Promise<boolean> {
  const { response } = await showOnFocusedWindow({ dialog, windows, options: {
    type: "warning",
    buttons: ["Try again", "Not now"],
    defaultId: 0,
    cancelId: 1,
    message: `Tovu didn’t update to ${to}`,
    detail: `You still have ${from}. Opening Tovu while an update is installing cancels it. `
      + "If you try again, choose Restart to update and let Tovu reopen by itself.",
  } });
  return response === 0;
}

/** Restart to update was chosen while other copies of the app are open. Never parented. */
export function explainOthersOpen<W>({ dialog, count }: { dialog: NativeDialogPort<W>; count: number }, _optionalArgs = {}): void {
  explainOthersOpenWith({ dialog, count, copy: othersOpenCopy });
}
