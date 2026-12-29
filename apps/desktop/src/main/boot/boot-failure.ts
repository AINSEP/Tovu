/**
 * @file How a failed launch ends, and how a `TOVU_DESKTOP_SELFTEST=1` launch reports and exits —
 * the process/dialog effects `main.ts` used to apply inline, extracted so each decision runs against
 * fakes. Electron's `app`/`dialog`, `console` and `process.exitCode` arrive as ports.
 */
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createSelftestTracker, type SelftestTracker } from "@jini-ai/desktop-host/electron/selftest";

/** The process and dialog effects a boot failure may apply. */
export interface BootFailurePorts {
  /** `TOVU_DESKTOP_SELFTEST === "1"` for this launch. */
  selftest: boolean;
  /** `startup-env.ts`'s `isUnattendedSiteLaunch` over this launch's env; read only when needed. */
  isUnattended: () => boolean;
  /** `dialog.showErrorBox`. */
  showError: (required: { title: string; content: string }) => void;
  reporter: Pick<ErrorReporter, "record">;
  setExitCode: (required: { code: number }) => void;
  /** `openSites.size`. */
  openSiteCount: () => number;
  quit: () => void;
  closeFailureRecords?: (() => Promise<void>) | undefined;
  exit: (required: { code: number }) => void;
}

/** An unattended or self-test launch must never block on a modal nobody can dismiss. */
function shouldShowErrorBox({ ports }: { ports: BootFailurePorts }, _optional = {}): boolean {
  return !ports.selftest && !ports.isUnattended();
}

/** Report a boot failure, preserving nonblocking exits for unattended launches. @complexity O(1). */
export async function reportBootFailure({ error, ports }: { error: unknown; ports: BootFailurePorts }, _optional = {}): Promise<void> {
  const { errorId } = ports.reporter.record({ error, operation: "desktop.boot", step: "Start Tovu" });
  ports.setExitCode({ code: 1 });
  if (shouldShowErrorBox({ ports })) ports.showError({
    title: "Tovu could not start",
    content: `Open Tovu again. If it still fails, contact support with reference ${errorId}.`,
  });
  // `app.exit(1)` ONLY when nothing is open — a boot failure this early (resolving which site
  // dir(s) to serve, before any window exists) always has `openSites` empty, so there is nothing
  // for the graceful `before-quit` drain to do, and `app.exit` guarantees the process actually
  // exits with `1` rather than depending on `app.quit()`'s normal shutdown to have honored
  // `process.exitCode` (measured live, 2026-09-06: it did not — the process reported `exitCode=0`
  // to its parent despite this same line running). When a site IS already open (a later site in a
  // multi-dir launch failing after an earlier one succeeded), `app.quit()` stays exactly as before
  // so `before-quit` still gets the chance to stop that child gracefully; that path's exit code is
  // unchanged pre-existing behavior, not something this fix touches.
  if (ports.openSiteCount() !== 0) {
    ports.quit();
    return;
  }
  // A hard exit bypasses before-quit. Drain the reference while the desktop process is still alive.
  try {
    await ports.closeFailureRecords?.();
  } finally {
    ports.exit({ code: 1 });
  }
}

/**
 * Wires `selftest-tracker.ts`'s pure completion tracking to this process's own reporting/exit
 * effects — the only Electron/process-specific glue that module deliberately leaves out so its own
 * logic is testable without Electron. See that file's own header for the two ordering hazards its
 * `expectedCount`-seeded design closes.
 *
 * @complexity O(1).
 */
export function buildSelftestTracker({ expectedCount, log, logError, setExitCode, quit }: {
  expectedCount: number;
  log: (required: { message: string }) => void;
  logError: (required: { message: string }) => void;
  setExitCode: (required: { code: number }) => void;
  quit: () => void;
  closeFailureRecords?: (() => Promise<void>) | undefined;
}, _optional = {}): SelftestTracker {
  return createSelftestTracker({ expectedCount, callbacks: {
    onWindowLoaded: ({ url, title }) => {
      log({ message: `tovu desktop: loaded ${url}` });
      log({ message: `tovu desktop: title=${JSON.stringify(title)}` });
    },
    onWindowFailed: ({ url, code, description }) => {
      logError({ message: `tovu desktop: FAILED to load ${url} (${code} ${description})` });
      setExitCode({ code: 1 });
    },
    onAllSettled: () => quit(),
  } });
}
