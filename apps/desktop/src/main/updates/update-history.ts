/**
 * The local record of each app update, kept in `userData` so it survives quit, install and the next
 * launch: what was found, how far it got and how it ended. Nothing here is sent anywhere, and it holds
 * only versions, times, an installer log offset and a short reason code (never a message or a path).
 *
 * The installer runs after the app has exited, so its own timings are recorded as "unknown". Every
 * write is best effort: a history that cannot be saved must never change an update or a launch.
 */
import { installerLogOffset, macInstallerLog } from "./installer-log.ts";
import { randomUUID } from "node:crypto";
import { readJsonFile, withFileLock, writeJsonFileAtomic } from "../../durable-json-file.ts";

/** Bounds the file: older attempts are dropped. */
export const UPDATE_HISTORY_LIMIT = 20;

export type UpdateOutcome = "installed" | "cancelled" | "failed" | "replaced";

type PhaseDuration = number | "unknown";

export interface UpdateAttempt {
  id: string;
  updateId?: string;
  durationsMs?: {
    checkToDownload: PhaseDuration;
    downloadToHandoff: PhaseDuration;
    handoffToLaunch: PhaseDuration;
    launchToUsable: PhaseDuration;
    downloadToUsable: PhaseDuration;
  };
  from: string;
  to: string;
  checkedAt: string | null;
  downloadedAt: string | null;
  handedOffAt: string | null;
  installerLogOffset?: number;
  launchedAt: string | null;
  usableAt: string | null;
  outcome: UpdateOutcome | null;
  reason?: string;
  installerTimings: "unknown";
  /** When the person was told this attempt did not install. */
  noticedAt: string | null;
}

export interface UpdateRetryOffer { from: string; to: string }

export interface UpdateHistory {
  /** Follows the native updater's events. Safe to call again with the same updater. */
  observe: (required: { updater: object }) => void;
  /** The installer has been given the downloaded update. */
  handedOff: () => void;
  cancelled: (required: { reason: string }) => void;
  /** Once per launch, before any window opens: settles the last attempt against the running version. */
  launched: () => void;
  /** A window finished loading. Returns the "it did not install" offer the first time it is due. */
  windowUsable: () => UpdateRetryOffer | null;
}

interface Ports {
  filePath: () => string;
  currentVersion: () => string;
}

interface Options {
  shipItLog?: string;
  now?: () => number;
  newId?: () => string;
  report?: (required: { message: string }) => void;
}

type Emitter = { on: (event: string, listener: (payload: unknown) => void) => unknown };

function storedAttempts({ filePath }: { filePath: string }): UpdateAttempt[] {
  const read = readJsonFile({ filePath });
  const attempts = read.state === "ok" ? (read.value as { attempts?: unknown } | null)?.attempts : null;
  return Array.isArray(attempts) ? attempts.filter((row): row is UpdateAttempt => typeof row === "object" && row !== null) : [];
}

/** A code such as `ERR_UPDATER_INVALID_SIGNATURE`; anything that could carry a path is dropped. */
function reasonCode({ error, fallback }: { error: unknown; fallback: string }): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : fallback;
}

function versionOf({ info }: { info: unknown }): string | null {
  const version = (info as { version?: unknown } | null)?.version;
  return typeof version === "string" ? version : null;
}

/** The latest attempt, only while it has not ended. */
function openAttempt({ attempts }: { attempts: UpdateAttempt[] }): UpdateAttempt | null {
  const last = attempts.at(-1);
  return last && last.outcome === null ? last : null;
}

/** The open attempt for this update, or a new one that replaces whatever was still open. */
function attemptFor({ attempts, from, to, id }: { attempts: UpdateAttempt[]; from: string; to: string; id: () => string }): UpdateAttempt {
  const open = openAttempt({ attempts });
  if (open && open.from === from && open.to === to && !open.handedOffAt) return open;
  if (open) open.outcome = "replaced";
  const attempt: UpdateAttempt = { id: id(), from, to, checkedAt: null, downloadedAt: null, handedOffAt: null,
    launchedAt: null, usableAt: null, outcome: null, installerTimings: "unknown", noticedAt: null };
  attempts.push(attempt);
  return attempt;
}

function markInstalled({ attempt, at }: { attempt: UpdateAttempt; at: string }): void {
  attempt.outcome = "installed";
  delete attempt.reason;
  attempt.launchedAt = at;
}

/** Handed to the installer, yet this launch is still the old version. */
function markNotInstalled({ attempt }: { attempt: UpdateAttempt }): void {
  attempt.outcome ??= "failed";
  attempt.reason ??= "version-unchanged";
}

type ChangeAttempts = (required: { apply: (required: { attempts: UpdateAttempt[] }) => void }) => void;
type Stamp = () => string;

function durationBetween({ start, end }: { start: string | null; end: string | null }): PhaseDuration {
  const duration = Date.parse(end ?? "") - Date.parse(start ?? "");
  // Missing phase markers and backward wall-clock adjustments cannot give a meaningful duration.
  return Number.isFinite(duration) && duration >= 0 ? duration : "unknown";
}

function addTimingSummary(attempt: UpdateAttempt): UpdateAttempt {
  const { from, to, checkedAt, downloadedAt, handedOffAt, launchedAt, usableAt } = attempt;
  return {
    ...attempt,
    updateId: `${from}->${to}`,
    durationsMs: {
      checkToDownload: durationBetween({ start: checkedAt, end: downloadedAt }),
      downloadToHandoff: durationBetween({ start: downloadedAt, end: handedOffAt }),
      // This includes shutdown and time before the next launch. Native installer timing is unknown.
      handoffToLaunch: durationBetween({ start: handedOffAt, end: launchedAt }),
      launchToUsable: durationBetween({ start: launchedAt, end: usableAt }),
      downloadToUsable: durationBetween({ start: downloadedAt, end: usableAt }),
    },
  };
}

function createAttemptWriter({ filePath, report }: { filePath: Ports["filePath"]; report: NonNullable<Options["report"]> }): ChangeAttempts {
  /** Read, change and save under the lock shared with other copies of the app. */
  return ({ apply }) => {
    try {
      const file = filePath();
      withFileLock({ filePath: file, critical: () => {
        const attempts = storedAttempts({ filePath: file });
        const before = JSON.stringify(attempts);
        apply({ attempts });
        if (JSON.stringify(attempts) === before) return;
        writeJsonFileAtomic({ filePath: file, value: { attempts: attempts.slice(-UPDATE_HISTORY_LIMIT).map(addTimingSummary) } });
      } }, { waitMs: 500 });
    } catch (error) {
      report({ message: `update history not saved: ${reasonCode({ error, fallback: "unknown" })}` });
    }
  };
}

function observeAttempts({ change, currentVersion, newId, stamp, cancelled }: {
  change: ChangeAttempts;
  currentVersion: Ports["currentVersion"];
  newId: () => string;
  stamp: Stamp;
  cancelled: UpdateHistory["cancelled"];
}): UpdateHistory["observe"] {
  const observed = new WeakSet<object>();
  let checkStartedAt: string | null = null;

  function found({ info, downloaded }: { info: unknown; downloaded: boolean }): void {
    const to = versionOf({ info });
    if (!to) return;
    change({ apply: ({ attempts }) => {
      const attempt = attemptFor({ attempts, from: currentVersion(), to, id: newId });
      attempt.checkedAt ??= checkStartedAt;
      if (downloaded) attempt.downloadedAt ??= stamp();
    } });
  }

  /** An error ends an attempt that is downloading or installing, not one already waiting to install. */
  function failed({ error }: { error: unknown }): void {
    change({ apply: ({ attempts }) => {
      const open = openAttempt({ attempts });
      if (!open || (open.downloadedAt && !open.handedOffAt)) return;
      open.outcome = "failed";
      open.reason = reasonCode({ error, fallback: open.handedOffAt ? "install-error" : "download-error" });
    } });
  }

  return ({ updater }) => {
    if (observed.has(updater)) return;
    observed.add(updater);
    const emitter = updater as Emitter;
    emitter.on("checking-for-update", () => { checkStartedAt = stamp(); });
    // A look-only check (automatic updates off) downloads nothing, so it is not an attempt.
    emitter.on("update-available", (info) => {
      if ((updater as { autoDownload?: boolean }).autoDownload !== false) found({ info, downloaded: false });
    });
    emitter.on("update-downloaded", (info) => found({ info, downloaded: true }));
    emitter.on("update-cancelled", () => cancelled({ reason: "download-cancelled" }));
    emitter.on("error", (error) => failed({ error }));
  };
}

function launchTracking({ change, currentVersion, stamp }: {
  change: ChangeAttempts;
  currentVersion: Ports["currentVersion"];
  stamp: Stamp;
}): Pick<UpdateHistory, "launched" | "windowUsable"> {
  /** The attempt this launch installed, until its first window loads. */
  let awaitingWindow: string | null = null;
  /** The attempt that did not install and has not been reported yet. */
  let awaitingNotice: string | null = null;
  return {
    launched() {
      change({ apply: ({ attempts }) => {
        const last = attempts.at(-1);
        if (!last || last.launchedAt) return;
        const version = currentVersion();
        if (version === last.to) {
          markInstalled({ attempt: last, at: stamp() });
          awaitingWindow = last.id;
        } else if (last.handedOffAt && version === last.from) {
          markNotInstalled({ attempt: last });
          if (!last.noticedAt) awaitingNotice = last.id;
        }
      } });
    },
    windowUsable() {
      if (!awaitingWindow && !awaitingNotice) return null;
      let offer: UpdateRetryOffer | null = null;
      change({ apply: ({ attempts }) => {
        const installed = attempts.find((row) => row.id === awaitingWindow);
        if (installed) installed.usableAt = stamp();
        const stuck = attempts.find((row) => row.id === awaitingNotice);
        if (stuck && !stuck.noticedAt) {
          stuck.noticedAt = stamp();
          offer = { from: stuck.from, to: stuck.to };
        }
      } });
      awaitingWindow = null;
      awaitingNotice = null;
      return offer;
    },
  };
}

/**
 * The update history bound to one file.
 * @complexity O(n) stored attempts per event, n <= `UPDATE_HISTORY_LIMIT`.
 */
export function createUpdateHistory({ filePath, currentVersion }: Ports, {
  now = Date.now, newId = randomUUID, shipItLog = macInstallerLog(),
  report = ({ message }) => console.warn(`[tovu-desktop] ${message}`),
}: Options = {}): UpdateHistory {
  const stamp = () => new Date(now()).toISOString();
  const change = createAttemptWriter({ filePath, report });

  function cancelled({ reason }: { reason: string }): void {
    change({ apply: ({ attempts }) => {
      const open = openAttempt({ attempts });
      if (!open || open.handedOffAt) return;
      open.outcome = "cancelled";
      open.reason = reason;
    } });
  }

  return {
    observe: observeAttempts({ change, currentVersion, newId, stamp, cancelled }),
    handedOff() {
      change({ apply: ({ attempts }) => {
        const open = openAttempt({ attempts });
        if (!open?.downloadedAt || open.handedOffAt) return;
        open.handedOffAt = stamp();
        const offset = installerLogOffset(shipItLog);
        if (offset !== undefined) open.installerLogOffset = offset;
      } });
    },
    cancelled,
    ...launchTracking({ change, currentVersion, stamp }),
  };
}

/**
 * Stamps a window's first load as usable and, when the last update did not install, offers to try
 * again. The offer waits for a window so it is a sheet on it and never holds up the launch.
 */
export function reportUpdateOnWindow({ window, history, offerRetry }: {
  window: { webContents: { once: (event: "did-finish-load", listener: () => void) => unknown } };
  history: Pick<UpdateHistory, "windowUsable">;
  offerRetry: (offer: UpdateRetryOffer) => void;
}): void {
  window.webContents.once("did-finish-load", () => {
    const offer = history.windowUsable();
    if (offer) offerRetry(offer);
  });
}
