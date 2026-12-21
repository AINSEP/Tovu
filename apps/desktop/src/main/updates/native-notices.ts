/**
 * Tovu's words for the native message boxes the updater and the desktop shell show: a plain notice,
 * the "Update ready" prompt and the "close the other copies" explanation. Parenting, button order
 * and answers are Jini's (`@jini-ai/desktop-host/electron/updates`, `native-notices.ts`); Electron's
 * `dialog` and `BrowserWindow` arrive as ports, so every rule here runs under plain node with fakes.
 */
import type { MacInstallFailure } from "./desktop-updater.ts";
import {
  explainOthersOpen as explainOthersOpenWith,
  promptUpdateReady as promptUpdateReadyWith,
  showNativeNotice,
} from "@jini-ai/desktop-host/electron/updates";
import type {
  NativeDialogPort, OthersOpenCopy, UpdateNotice, UpdateReadyPromptCopy, WindowListPort,
} from "@jini-ai/desktop-host/electron/updates";

const updateReadyCopy: UpdateReadyPromptCopy = {
  restartLabel: "Restart to update",
  laterLabel: "Later",
  message: "Update ready",
  detail: ({ version }) => `Tovu ${version} is downloaded. Restart now, or it installs when you quit Tovu.`,
};

const macUpdateReadyCopy: UpdateReadyPromptCopy = {
  ...updateReadyCopy,
  detail: ({ version }) => `Tovu ${version} is downloaded. If you restart now, Tovu will close and reopen by itself in about 2–3 minutes. Do not reopen it while the update installs.\n\nIf you choose Later, Tovu will update when you quit and stay closed.`,
};

/** A dialog owned by Tovu would itself keep an instance running and can make ShipIt cancel the swap. */
export function showFinishingUpdate({ spawn }: {
  spawn: (command: string, args: string[], options: { detached: true; stdio: "ignore" }) => {
    on(event: "error", listener: () => void): unknown; unref(): void;
  };
}, _optional = {}): void {
  const child = spawn("/usr/bin/osascript", ["-e",
    'display dialog "Tovu is finishing an update — this usually takes 2–3 minutes. Please leave Tovu closed. If you chose Restart and Tovu hasn’t reopened after 10 minutes, open it again for help." with title "Tovu" buttons {"OK"} default button "OK" giving up after 10',
  ], { detached: true, stdio: "ignore" });
  child.on("error", () => console.warn("[tovu-desktop] macOS did not open the update notice."));
  child.unref();
}

export function macInstallFailureNotice({ reason }: { reason: MacInstallFailure }, _optional = {}): UpdateNotice {
  const message = {
    staging: "The Mac installer didn’t start the Tovu update.",
    cancelled: "The Mac installer cancelled the update. Tovu is still on the previous version.",
    expired: "Tovu is still on the previous version after 10 minutes.",
    marker: "Tovu couldn’t save or read the update status on this Mac.",
  }[reason];
  return { type: "error", message,
    detail: "Check that your Mac has free disk space. Close all copies of Tovu, reopen one copy and choose Settings › Check for updates. Leave Tovu closed while it installs." };
}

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
}, { platform }: { platform?: NodeJS.Platform } = {}): Promise<boolean> {
  const copy = platform === "darwin" ? macUpdateReadyCopy : updateReadyCopy;
  return promptUpdateReadyWith({ dialog, windows, automaticUpdates, version, copy });
}

/** Restart to update was chosen while other copies of the app are open. Never parented. */
export function explainOthersOpen<W>({ dialog, count }: { dialog: NativeDialogPort<W>; count: number }, _optionalArgs = {}): void {
  explainOthersOpenWith({ dialog, count, copy: othersOpenCopy });
}
