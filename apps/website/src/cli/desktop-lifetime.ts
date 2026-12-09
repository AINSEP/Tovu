import { startOwnParentWatchdog } from "@jini-ai/sidecar";

const PARENT_PID_ENV = "TOVU_DESKTOP_CLI_PARENT_PID";

function exitAfterDesktopClosed(): never {
  process.stderr.write("tovu: DESKTOP_EXITED: Tovu Desktop closed before this command finished. The desktop launcher is no longer connected.\n");
  process.exit(1);
}

/** Bind commands started by Desktop to the real launcher, even if it dies during CLI startup. */
function bindDesktopLifetime(): void {
  const parentPid = process.env[PARENT_PID_ENV];
  if (parentPid === undefined) return; // A standalone `tovu serve` can intentionally stay running.
  delete process.env[PARENT_PID_ENV]; // Never enlist grandchildren in their grandparent's watchdog.
  if (String(process.ppid) !== parentPid || process.connected === false) exitAfterDesktopClosed();

  // Detached serve children already have a private IPC pipe. EOF also arrives after a SIGKILL,
  // unlike the parent's before-quit handler. A listening site keeps its own event loop alive.
  if (process.connected) {
    // After the startup check, the disconnect event covers the rest of this process's lifetime.
    process.once("disconnect", exitAfterDesktopClosed);
    process.channel?.unref();
  }
  // One-shot commands have no IPC. Poll the actual parent, with a PID liveness probe for Windows.
  startOwnParentWatchdog({
    env: { [PARENT_PID_ENV]: parentPid },
    envNames: { disable: "", devSupervisorPid: PARENT_PID_ENV },
    ppid: () => process.ppid,
    signalZero: (pid) => { process.kill(pid, 0); },
    setInterval: (poll, ms) => setInterval(poll, ms).unref(),
    report: () => {},
    exit: exitAfterDesktopClosed,
  });
}

bindDesktopLifetime();
