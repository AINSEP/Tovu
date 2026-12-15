/**
 * Tovu's binding of Jini's desktop updater lifecycle (`createDesktopUpdater` in
 * `@jini-ai/desktop-host/electron/updates`): the release skip policy, the `[tovu-desktop]` log lines
 * and the DT-desktop-1 controller (`@jini-ai/desktop-host/shell/auto-update-controller`) bound to the
 * inputs `main.ts` supplies. The lifecycle rules themselves (start, OFF/ON, final quit, manual check)
 * live and are tested in Jini.
 */
import fs from "node:fs";
import { errorMessageOf } from "@jini-ai/core/primitives";
import { createAutoUpdateController } from "@jini-ai/desktop-host/shell/auto-update-controller";
import { createDesktopUpdater as createUpdaterLifecycle, createElectronUpdaterAdapter } from "@jini-ai/desktop-host/electron/updates";
import { readJsonFile, writeJsonFileAtomic } from "../../durable-json-file.ts";
import { updaterSkipReason } from "../../update-policy.ts";
import type { AutoUpdateControllerDeps } from "@jini-ai/desktop-host/shell/auto-update-controller";
import type { CheckableUpdater, DesktopUpdater } from "@jini-ai/desktop-host/electron/updates";

/** electron-updater's `autoUpdater`, as both the controller and a manual check use it. */
export type NativeUpdater = AutoUpdateControllerDeps["updater"] & CheckableUpdater;

export type MacInstallFailure = "staging" | "cancelled" | "expired" | "marker";

function logSize({ shipItLog }: { shipItLog: string }): number | undefined {
  try { return fs.statSync(shipItLog, { throwIfNoEntry: false })?.size ?? 0; }
  catch { return undefined; }
}

// ShipIt can cancel after Electron has exited. Only trust an explicit cancellation followed
// by exit in this handoff's new log bytes. A missing log or a resumed attempt proves nothing.
function shipItCancelled({ shipItLog, offset }: { shipItLog: string; offset: unknown }): boolean {
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) return false;
  try {
    const size = logSize({ shipItLog });
    if (size === undefined || size <= offset) return false;
    const tail = Buffer.alloc(Math.min(size - offset, 4096));
    const fd = fs.openSync(shipItLog, "r");
    try { fs.readSync(fd, tail, 0, tail.length, size - tail.length); }
    finally { fs.closeSync(fd); }
    const text = tail.toString("utf8").trimEnd();
    return text.endsWith("ShipIt quitting") && text.lastIndexOf("Installation cancelled:") >
      Math.max(text.lastIndexOf("Detected this as an install request"), text.lastIndexOf("Resuming installation attempt"));
  } catch { return false; }
}

const MAC_INSTALL_DEADLINE_MS = 10 * 60_000;

function readMarker({ value, now }: { value: unknown; now: () => number }): { fromVersion: string; startedAt: number; logOffset: unknown } | null {
  if (!value || typeof value !== "object") return null;
  const { fromVersion, startedAt, logOffset } = value as Record<string, unknown>;
  if (typeof fromVersion !== "string" || typeof startedAt !== "number" || startedAt > now()) return null;
  return { fromVersion, startedAt, logOffset };
}

/** ShipIt outlives Tovu. The diagnostic log is best-effort, so use a separate synchronous
 * marker for the actual handoff. A Dock launch must never refresh its deadline. */
export function createMacInstallGuard({ filePath, shipItLog, version, now, showFailure }: {
  filePath: string; shipItLog: string; version: string; now: () => number;
  showFailure: (args: { reason: MacInstallFailure }) => void;
}, _optional = {}) {
  function clear() {
    try { fs.rmSync(filePath, { force: true }); }
    catch { console.warn("[tovu-desktop] Could not remove the Mac update marker."); }
  }

  function isInstalling(): boolean {
    const read = readJsonFile({ filePath });
    if (read.state === "missing") return false;
    const marker = read.state === "ok" ? readMarker({ value: read.value, now }) : null;
    // A launch on the new version means ShipIt finished: the marker is spent, not a failure.
    const state = !marker ? "marker"
      : marker.fromVersion !== version ? null
      : now() - marker.startedAt >= MAC_INSTALL_DEADLINE_MS ? "expired"
      : shipItCancelled({ shipItLog, offset: marker.logOffset }) ? "cancelled"
      : "installing";
    if (state === "installing") return true;
    clear();
    if (state) showFailure({ reason: state });
    return false;
  }

  function bind(deps: AutoUpdateControllerDeps): AutoUpdateControllerDeps {
    const updater = createElectronUpdaterAdapter({ updater: deps.updater });
    let staging = false;
    function failStaging() {
      if (!staging) return;
      staging = false;
      clear();
      showFailure({ reason: "staging" });
    }
    updater.quitAndInstall = (silent, relaunch) => {
      try { writeJsonFileAtomic({ filePath, value: { fromVersion: version, startedAt: now(), logOffset: logSize({ shipItLog }) } }); }
      catch (error) {
        showFailure({ reason: "marker" });
        throw error;
      }
      staging = true;
      try { deps.updater.quitAndInstall(silent, relaunch); }
      catch (error) {
        failStaging();
        throw error;
      }
    };
    // After staging begins Jini calls this port only on error or timeout. On success
    // electron-updater quits Electron directly, leaving the marker for the next launch.
    return { ...deps, updater, quit: () => { failStaging(); deps.quit(); } };
  }
  return { isInstalling, bind };
}

export interface DesktopUpdaterPorts {
  macInstall?: ReturnType<typeof createMacInstallGuard>;
  /** The persisted Settings › Automatic updates choice, read fresh each time. */
  automaticUpdates: () => boolean;
  saveAutomaticUpdates: (args: { enabled: boolean }) => void;
  skipReason: () => string | null;
  /** Resolves `electron-updater`'s `autoUpdater` (the entry imports the package statically, as it is a
   *  declared dependency). Called only once the skip gate has passed, so a dev launch never reads it. */
  loadNativeUpdater: () => Promise<NativeUpdater>;
  /** `quitPhase === "idle"`: no quit drain has begun. */
  quitIdle: () => boolean;
  /** Controller inputs the host supplies (platform, pid, presence dir, clock, quit, log, explainOthersOpen).
   *  Read when a controller is created, not when this updater is: `userData` may still move before then. */
  controllerDeps: () => Omit<AutoUpdateControllerDeps, "updater" | "promptUpdateReady">;
  promptUpdateReady: (args: { version: string }) => Promise<boolean>;
  log: (required: { message: string }) => void;
  logError: (required: { message: string }) => void;
}

/** One gate shared by launch and Settings › Check for updates…, so the two can never disagree. */
export function desktopUpdaterSkipReason({ isPackaged, windowsStore, platform, env, selftest }: {
  isPackaged: boolean; windowsStore: boolean | undefined; platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv; selftest: boolean;
}, _optionalArgs = {}): string | null {
  return updaterSkipReason({
    isPackaged,
    windowsStore: windowsStore === true,
    platform,
    disabledByEnv: env.TOVU_DESKTOP_DISABLE_UPDATER === "1",
    selftest,
  });
}

/**
 * Jini's lifecycle with Tovu's log wording, bound to the DT-desktop-1 controller.
 * @complexity O(1) per call beyond the injected ports.
 */
export function createDesktopUpdater({ ports }: { ports: DesktopUpdaterPorts }, {
  createController = createAutoUpdateController,
}: { createController?: typeof createAutoUpdateController } = {}): DesktopUpdater<NativeUpdater> {
  const { controllerDeps, macInstall, log, logError, ...lifecycle } = ports;
  return createUpdaterLifecycle({ ports: {
    ...lifecycle,
    createController: ({ updater, promptUpdateReady }) => {
      const deps = { ...controllerDeps(), updater, promptUpdateReady };
      return createController(macInstall ? macInstall.bind(deps) : deps);
    },
    reporter: {
      skipped: ({ reason }) => log({ message: `auto-update off: ${reason}` }),
      startFailed: ({ error }) => logError({ message: `auto-update not started: ${errorMessageOf({ error })}` }),
    },
  } });
}
