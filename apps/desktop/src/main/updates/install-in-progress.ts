/**
 * @file A launch that lands while the installer is still replacing the app. Opening the old version at
 * that moment cancels the install, and settling the update history then would report it as failed and
 * offer to start a second one. So before anything else starts, say what is happening and let the person
 * choose: quit and let it finish (the default), or open the old version anyway.
 */
import { installerCancelled, macInstallerLog } from "./installer-log.ts";
import { readJsonFile } from "../../durable-json-file.ts";
import { desktopLaunchMode } from "./product-telemetry-boot.ts";
import type { UpdateAttempt } from "./update-history.ts";

/** How long after the hand-off an install can still be running; the slowest one seen took about 7 minutes. */
export const INSTALL_WINDOW_MS = 10 * 60_000;

/** The last recorded attempt, if the file holds one. */
function lastAttempt({ filePath }: { filePath: string }): Partial<UpdateAttempt> | null {
  const read = readJsonFile({ filePath });
  const attempts = read.state === "ok" ? (read.value as { attempts?: unknown } | null)?.attempts : null;
  return (Array.isArray(attempts) ? attempts.at(-1) as Partial<UpdateAttempt> | null | undefined : null) ?? null;
}

/** The open attempt that is replacing the version now launching, with when it reached the installer. */
function replacing({ attempt, version }: { attempt: Partial<UpdateAttempt> | null; version: string }): { to: string; handedOffAt: string } | null {
  if (!attempt || attempt.outcome !== null || attempt.from !== version || typeof attempt.to !== "string") return null;
  return { to: attempt.to, handedOffAt: attempt.handedOffAt ?? "" };
}

/** The version still being installed, or `null` when this launch is an ordinary one. */
export function installInProgress({ filePath, currentVersion, argv }: {
  filePath: string; currentVersion: string; argv: readonly string[];
}, { now = Date.now, shipItLog = macInstallerLog() }: { now?: () => number; shipItLog?: string } = {}): string | null {
  // The installer's own relaunch means it has finished, however it ended.
  if (desktopLaunchMode({ argv }) === "update") return null;
  const attempt = lastAttempt({ filePath });
  const running = replacing({ attempt, version: currentVersion });
  if (!running) return null;
  if (!withinInstallWindow({ age: now() - Date.parse(running.handedOffAt) })) return null;
  return installerCancelled({ file: shipItLog, offset: attempt?.installerLogOffset }) ? null : running.to;
}

function withinInstallWindow({ age }: { age: number }): boolean {
  // A missing hand-off or a clock set backwards gives no usable age, so the launch goes ahead.
  return age >= 0 && age < INSTALL_WINDOW_MS;
}

/** The native dialog, reduced to the one call used here; Electron's `dialog` satisfies it. */
export interface InstallNoticeDialog {
  showMessageBox: (options: {
    type: "info"; buttons: string[]; defaultId: number; cancelId: number; message: string; detail: string;
  }) => Promise<{ response: number }>;
}

/** Resolves `true` when this launch should stop, so the install can finish. */
export async function quitForRunningInstall({ dialog, version }: { dialog: InstallNoticeDialog; version: string }, _optional = {}): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: "info",
    buttons: ["Quit and let it finish", "Open anyway"],
    defaultId: 0,
    cancelId: 0,
    message: `Tovu is still installing version ${version}`,
    detail: "Opening Tovu now cancels the update. If you quit, Tovu reopens by itself when the install "
      + "finishes. That can take several minutes.",
  });
  return response === 0;
}
