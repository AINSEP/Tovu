/**
 * @file The auto-updater, Settings › Check for updates…, the update history and the Settings menu,
 * bound to this launch's profile, native dialogs and quit phase. Extracted from `main/index.ts`;
 * every decision lives in this directory's tested modules, this one only binds them.
 */
import path from "node:path";
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions } from "electron";
import electronUpdater from "electron-updater";
import { errorMessageOf } from "@jini-ai/core/primitives";
import { createUpdateCheckNow, type UpdateNotice as DesktopNotice } from "@jini-ai/desktop-host/electron/updates";
import { describeUpdateErrorForLog, updateCheckCopy } from "../../update-check-now.ts";
import { readAutomaticUpdates, writeAutomaticUpdates } from "../../desktop-update-preference.ts";
import { writeMaximumLiveSiteViews, refreshMaximumLiveSiteViewsMenu } from "../../site-view-preference.ts";
import { SITE_VIEW_PREFERENCE_CHANNELS } from "../../contracts/site-view-preference.ts";
import { presenceDirPath } from "@jini-ai/desktop-host/shell/instance-presence";
import { createDesktopUpdater, desktopUpdaterSkipReason } from "./desktop-updater.ts";
import { explainOthersOpen, offerUpdateRetry, promptUpdateReady, showDesktopNotice as showNativeNotice } from "./native-notices.ts";
import { createUpdateHistory, reportUpdateOnWindow, type UpdateRetryOffer } from "./update-history.ts";
import { installInProgress, quitForRunningInstall } from "./install-in-progress.ts";
import { desktopPreferencesPath as preferencesPathIn, desktopSettingsMenu } from "./settings-menu.ts";
import type { DesktopProductState } from "./product-telemetry-boot.ts";

export { reportUpdateOnWindow };

/** This profile's desktop preferences file, read at call time. */
export function desktopPreferencesPath(): string {
  return preferencesPathIn({ userData: app.getPath("userData") });
}

/** One native message box: the update check's notices and the legacy shared-key import notice. */
export function showDesktopNotice(notice: DesktopNotice): void { showNativeNotice({ dialog, windows: BrowserWindow, notice }); }

/** The updater's lifecycle, its local history and the on-demand check, bound once per launch. */
export function createDesktopUpdates({ selftest, quitIdle }: { selftest: boolean; quitIdle: () => boolean }, _optional = {}) {
  /** The local record of each update attempt (`src/main/updates/update-history.ts`). */
  const historyFile = (): string => path.join(app.getPath("userData"), "update-history.json");
  const updateHistory = createUpdateHistory({ filePath: historyFile, currentVersion: () => app.getVersion() });
  /** Asked before anything else starts. `true` once this launch has quit to let a running install finish. */
  const leftForRunningInstall = async (): Promise<boolean> => {
    // Only the Mac installer replaces the app behind a closed window; packaged builds are the only ones it updates.
    if (selftest || process.platform !== "darwin" || !app.isPackaged) return false;
    const version = installInProgress({ filePath: historyFile(), currentVersion: app.getVersion(), argv: process.argv });
    if (version === null || !await quitForRunningInstall({ dialog, version })) return false;
    // `exit`, not `quit`: nothing has started yet, and a quit would run the updater's install-on-quit.
    app.exit(0);
    return true;
  };
  const currentUpdaterSkipReason = (): string | null =>
    desktopUpdaterSkipReason({ isPackaged: app.isPackaged, windowsStore: process.windowsStore, platform: process.platform, env: process.env, selftest });
  /** The auto-updater's lifecycle (`src/main/updates/desktop-updater.ts`). `before-quit` asks it whether
   *  the final quit installs an update. */
  const desktopUpdater = createDesktopUpdater({ ports: {
    automaticUpdates: () => readAutomaticUpdates({ preferencePath: desktopPreferencesPath() }),
    saveAutomaticUpdates: ({ enabled }) => writeAutomaticUpdates({ preferencePath: desktopPreferencesPath(), enabled }),
    skipReason: currentUpdaterSkipReason,
    // A declared dependency, imported statically at the top; the port stays async so the updater's skip gate
    // (dev launches, updates off) decides whether anything reads the autoUpdater at all.
    loadNativeUpdater: async () => electronUpdater.autoUpdater,
    quitIdle,
    controllerDeps: () => ({ platform: process.platform, pid: process.pid, presenceDir: presenceDirPath({ userDataDir: app.getPath("userData") }),
      now: Date.now, explainOthersOpen: ({ count }: { count: number }) => explainOthersOpen({ dialog, count }), quit: () => app.quit(),
      log: ({ message }: { message: string }) => console.log(`[tovu-desktop] ${message}`) }),
    promptUpdateReady: ({ version }) => promptUpdateReady({ dialog, windows: BrowserWindow,
      automaticUpdates: () => readAutomaticUpdates({ preferencePath: desktopPreferencesPath() }), version }),
    log: ({ message }) => console.log(`[tovu-desktop] ${message}`),
    logError: ({ message }) => console.error(`[tovu-desktop] ${message}`),
    history: updateHistory,
  } });
  /**
   * Settings › Check for updates…, from any open copy: the check runs in this process, through the
   * native updater the controller listens to — Jini's `createUpdateCheckNow`, with copy from `update-check-now.ts`.
   */
  const updateCheck = createUpdateCheckNow({
    isPackaged: app.isPackaged,
    currentVersion: () => app.getVersion(),
    skipReason: currentUpdaterSkipReason,
    automaticUpdates: () => readAutomaticUpdates({ preferencePath: desktopPreferencesPath() }),
    readyVersion: desktopUpdater.readyVersion,
    loadUpdater: desktopUpdater.loadUpdaterForCheck,
    showReadyPrompt: desktopUpdater.showReadyPrompt,
    notify: showDesktopNotice,
    log: ({ message }) => console.log(`[tovu-desktop] ${message}`),
    copy: updateCheckCopy, describeErrorForLog: describeUpdateErrorForLog, describeErrorMessage: errorMessageOf,
  });
  /** "Try again" runs the same check as Settings › Check for updates…. */
  const offerFailedUpdateAgain = (offer: UpdateRetryOffer): void => {
    offerUpdateRetry({ dialog, windows: BrowserWindow, ...offer })
      .then(async (retry) => { if (retry) await updateCheck.checkNow(); })
      .catch((error: unknown) => console.error("Could not retry the update.", describeUpdateErrorForLog({ error })));
  };
  return { updateHistory, desktopUpdater, updateCheck, offerFailedUpdateAgain, leftForRunningInstall };
}

/** The Settings menu and the loaded-sites preference it shares with every sites home window. */
export function createDesktopSettings(
  { productState, setAutomaticUpdates, openSitesHomeWindows }: {
    productState: DesktopProductState; setAutomaticUpdates: (required: { enabled: boolean }) => void; openSitesHomeWindows: () => BrowserWindow[];
  },
  _optional = {},
) {
  /** Loaded sites, from the native menu or the shell's stepper: persist (clamped 1–5), push the saved
   *  value to every shell, and check the matching native radio. Answers with the saved value. */
  const saveMaximumLiveSiteViews = ({ maximumLiveSiteViews }: { maximumLiveSiteViews: number }): number => {
    const saved = writeMaximumLiveSiteViews({ preferencePath: desktopPreferencesPath(), maximumLiveSiteViews });
    for (const window of openSitesHomeWindows()) {
      window.webContents.send(SITE_VIEW_PREFERENCE_CHANNELS.changed, saved);
    }
    refreshMaximumLiveSiteViewsMenu({ menu: Menu, maximumLiveSiteViews: saved });
    return saved;
  };
  /** Settings: Automatic updates, plus the sharing checkboxes once product telemetry booted. */
  const desktopUpdateSettingsMenu = (): MenuItemConstructorOptions =>
    desktopSettingsMenu({ locale: app.getLocale(), preferencePath: desktopPreferencesPath(), product: productState.product,
      setAutomaticUpdates,
      setMaximumLiveSiteViews: saveMaximumLiveSiteViews,
      showErrorBox: ({ title, content }) => dialog.showErrorBox(title, content) });
  return { saveMaximumLiveSiteViews, desktopUpdateSettingsMenu };
}
