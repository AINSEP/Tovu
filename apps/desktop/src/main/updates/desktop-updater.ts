/**
 * Tovu's binding of Jini's desktop updater lifecycle (`createDesktopUpdater` in
 * `@jini-ai/desktop-host/electron/updates`): the release skip policy, the `[tovu-desktop]` log lines
 * and the DT-desktop-1 controller bound to the
 * inputs `main.ts` supplies. The lifecycle rules themselves (start, OFF/ON, final quit, manual check)
 * live and are tested in Jini.
 */
import { createAutoUpdateController, createDesktopUpdater as createUpdaterLifecycle } from "@jini-ai/desktop-host/electron/updates";
import { createInstancePresence } from "@jini-ai/desktop-host/shell/instance-presence";
import { updaterSkipReason } from "../../update-policy.ts";
import { describeUpdateErrorForLog } from "../../update-check-now.ts";
import type { AutoUpdateController, AutoUpdateControllerDeps } from "@jini-ai/desktop-host/shell/auto-update-controller";
import type { CheckableUpdater, DesktopUpdater } from "@jini-ai/desktop-host/electron/updates";
import type { UpdateHistory } from "./update-history.ts";

/** electron-updater's `autoUpdater`, as both the controller and a manual check use it. */
export type NativeUpdater = AutoUpdateControllerDeps["updater"] & CheckableUpdater;

export interface DesktopUpdaterPorts {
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
  history: UpdateHistory;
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
 * The controller reports no handoff of its own: a held final quit is one, and so is a Windows quit
 * left to install on exit.
 */
function recordHandoff({ controller, updater, platform, history }: {
  controller: AutoUpdateController; updater: NativeUpdater; platform: NodeJS.Platform; history: UpdateHistory;
}): AutoUpdateController {
  return {
    ...controller,
    beforeFinalQuit: () => {
      const held = controller.beforeFinalQuit();
      if (held || (platform === "win32" && updater.autoInstallOnAppQuit)) history.handedOff();
      return held;
    },
  };
}

/** Bind presence locally so the controller can use the same redacting formatter as manual checks. */
function createTovuUpdateController({ presenceDir, isAlive, stageTimeoutMs, ...deps }: AutoUpdateControllerDeps, _optional = {}): AutoUpdateController {
  return createAutoUpdateController({ ...deps, presence: createInstancePresence({ directory: presenceDir }, { isAlive }) }, {
    describeErrorForLog: describeUpdateErrorForLog,
    ...(stageTimeoutMs === undefined ? {} : { timing: { stageTimeoutMs } }),
  });
}

/**
 * Jini's lifecycle with Tovu's log wording, bound to the DT-desktop-1 controller.
 * @complexity O(1) per call beyond the injected ports.
 */
export function createDesktopUpdater({ ports }: { ports: DesktopUpdaterPorts }, {
  createController = createTovuUpdateController,
}: { createController?: typeof createTovuUpdateController } = {}): DesktopUpdater<NativeUpdater> {
  const { controllerDeps, log, logError, history, ...lifecycle } = ports;
  const updaterLifecycle = createUpdaterLifecycle({ ports: {
    ...lifecycle,
    createController: ({ updater, promptUpdateReady }) => {
      history.observe({ updater });
      const deps = controllerDeps();
      const controller = createController({ ...deps, updater, promptUpdateReady });
      return recordHandoff({ controller, updater, platform: deps.platform, history });
    },
    reporter: {
      skipped: ({ reason }) => log({ message: `auto-update off: ${reason}` }),
      startFailed: ({ error }) => logError({ message: `auto-update not started: ${describeUpdateErrorForLog({ error })}` }),
    },
  } });
  return {
    ...updaterLifecycle,
    setAutomaticUpdates: ({ enabled }) => {
      updaterLifecycle.setAutomaticUpdates({ enabled });
      if (!enabled) history.cancelled({ reason: "automatic-updates-off" });
    },
  };
}
