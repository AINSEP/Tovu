/**
 * @file A private, local record of what the desktop updater did: the owner's prompt answer, the
 * final-quit hold and the version the next launch started on. Never telemetry: one JSON file in the
 * app's own `userData`, explicit events and validated fields only, nothing sent anywhere, and every
 * read/write fails open so it can never block or change the updater. Every write is reprojected
 * through the allowlist below, so runtime caller fields and raw strings cannot reach the file.
 * Bounded to {@link MAX_UPDATE_DIAGNOSTIC_EVENTS} events / {@link MAX_UPDATE_DIAGNOSTICS_BYTES}
 * bytes; it never infers installer stages or durations, and records no error text or path.
 */
import { writeJsonFileAtomicAsync } from "@jini-ai/platform/fs";

export const MAX_UPDATE_DIAGNOSTIC_EVENTS = 20;
export const MAX_UPDATE_DIAGNOSTICS_BYTES = 16 * 1024;

export type UpdateDiagnosticEvent = "prompt_requested" | "restart_requested" | "restart_not_requested"
  | "restart_blocked_other_instances" | "prompt_failed" | "final_quit_held_for_update"
  | "startup_version_observed" | "startup_unchanged" | "startup_updated_to_target" | "startup_changed_to_other";
const EVENTS = new Set<string>(["prompt_requested", "restart_requested", "restart_not_requested", "restart_blocked_other_instances",
  "prompt_failed", "final_quit_held_for_update", "startup_version_observed", "startup_unchanged", "startup_updated_to_target", "startup_changed_to_other"]);

/** One persisted event: a known name, a numeric time, at most a version, platform and instance count. */
export interface UpdateDiagnosticEntry { event: UpdateDiagnosticEvent; at: number; version?: string; platform?: string; otherInstances?: number; }
/** The persisted file. `heldTargetVersion` is the update the last final quit was holding for, unconfirmed. */
export interface UpdateDiagnosticsRecord {
  schema: 1; events: UpdateDiagnosticEntry[];
  heldTargetVersion?: string; observedStartupVersion?: string; promptedVersion?: string;
}
/** What a startup version says about a pending held update. */
export type StartupVersionVerdict =
  | { kind: "unchanged"; version: string } | { kind: "updated_to_target"; target: string }
  | { kind: "changed_to_other"; from: string; to: string } | { kind: "unconfirmed"; version: string };

// Strict numeric x.y.z only: a prerelease or build suffix is not a version this record keeps.
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const PLATFORM = /^(?:darwin|win32|linux)$/;
const isVersion = (value: unknown): value is string => typeof value === "string" && VERSION.test(value);
const isPlatform = (value: unknown): value is string => typeof value === "string" && PLATFORM.test(value);
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 1_000;
const bytes = (record: UpdateDiagnosticsRecord): number => JSON.stringify(record).length;

function parseEntry(value: unknown): UpdateDiagnosticEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.event !== "string" || !EVENTS.has(row.event) || !isTime(row.at)) return null;
  // A present-but-invalid field drops the whole event: this record never keeps a half fact.
  if (row.version !== undefined && !isVersion(row.version)) return null;
  if (row.platform !== undefined && !isPlatform(row.platform)) return null;
  if (row.otherInstances !== undefined && !isCount(row.otherInstances)) return null;
  return { event: row.event as UpdateDiagnosticEvent, at: row.at,
    ...(row.version !== undefined ? { version: row.version as string } : {}),
    ...(row.platform !== undefined ? { platform: row.platform as string } : {}),
    ...(row.otherInstances !== undefined ? { otherInstances: row.otherInstances as number } : {}) };
}

/** Rebuild from the allowlist alone: unknown fields, invalid values and raw strings cannot survive. */
function sanitizeRecord(value: Partial<UpdateDiagnosticsRecord>): UpdateDiagnosticsRecord {
  const record: UpdateDiagnosticsRecord = { schema: 1, events: (Array.isArray(value.events) ? value.events : [])
    .map(parseEntry).filter((row): row is UpdateDiagnosticEntry => row !== null).slice(-MAX_UPDATE_DIAGNOSTIC_EVENTS) };
  if (isVersion(value.heldTargetVersion)) record.heldTargetVersion = value.heldTargetVersion;
  if (isVersion(value.observedStartupVersion)) record.observedStartupVersion = value.observedStartupVersion;
  if (isVersion(value.promptedVersion)) record.promptedVersion = value.promptedVersion;
  return record;
}

/** A persisted record; damaged or oversized text is empty. @complexity O(n) file bytes. */
export function parseUpdateDiagnostics({ text }: { text: string | null }, _optional = {}): UpdateDiagnosticsRecord {
  const empty: UpdateDiagnosticsRecord = { schema: 1, events: [] };
  if (text === null || text.length > MAX_UPDATE_DIAGNOSTICS_BYTES) return empty;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return empty; }
  if (typeof raw !== "object" || raw === null || (raw as { schema?: unknown }).schema !== 1) return empty;
  return sanitizeRecord(raw as Partial<UpdateDiagnosticsRecord>);
}

/**
 * The verdict for this launch's version. Compared only when both the prior startup version and the
 * held target are valid and distinct; a prompt answered but never installed is `unconfirmed`.
 * @complexity O(1).
 */
export function compareStartupVersion({ record, observedVersion }: {
  record: Pick<UpdateDiagnosticsRecord, "heldTargetVersion" | "observedStartupVersion">; observedVersion: string;
}, _optional = {}): StartupVersionVerdict {
  const target = record.heldTargetVersion;
  const prior = record.observedStartupVersion;
  if (!isVersion(target) || !isVersion(prior) || !isVersion(observedVersion) || prior === target) {
    return { kind: "unconfirmed", version: observedVersion };
  }
  if (observedVersion === target) return { kind: "updated_to_target", target };
  if (observedVersion === prior) return { kind: "unchanged", version: observedVersion };
  return { kind: "changed_to_other", from: prior, to: observedVersion };
}

/** The update-ready prompt, recorded around the existing one and otherwise unchanged; failures rethrow as-is. */
export function wrapUpdateReadyPrompt({ prompt, record }: {
  prompt: (args: { version: string }) => Promise<boolean>;
  record: (args: { entry: UpdateDiagnosticEntry }) => Promise<void>;
}, { now }: { now: () => number }): (args: { version: string }) => Promise<boolean> {
  return async ({ version }) => {
    void record({ entry: { event: "prompt_requested", at: now(), version } });
    try {
      const restart = await prompt({ version });
      void record({ entry: { event: restart ? "restart_requested" : "restart_not_requested", at: now(), version } });
      return restart;
    } catch (error) {
      void record({ entry: { event: "prompt_failed", at: now(), version } });
      throw error;
    }
  };
}

export interface UpdateDiagnosticsPorts {
  filePath: string;
  /** The persisted text, or `null` when missing. Rejects only on a real read failure. */
  readText: () => Promise<string | null>;
}
export interface UpdateDiagnostics {
  load(required: Record<string, never>): Promise<UpdateDiagnosticsRecord>;
  recordEntry(required: { entry: UpdateDiagnosticEntry }): Promise<void>;
  holdFinalQuit(required: { version: string; platform: string; otherInstances?: number }): Promise<void>;
  /** Records the observed version and returns the verdict against any valid held record. */
  recordStartupVersion(required: { version: string }): Promise<StartupVersionVerdict>;
  recordPromptedVersion(required: { version: string }): Promise<void>;
}

/**
 * The record bound to one file. Writes are serialized (each waits for the previous), always
 * swallowed, and never rewrite an unchanged record. The final-quit hold latches once per PROCESS,
 * so a stale target left in the file by an earlier launch is replaced, not trusted forever.
 * @complexity O(1) memory; O(n) per write.
 */
export function createUpdateDiagnostics({ filePath, readText }: UpdateDiagnosticsPorts, {
  now, writeJson = async ({ filePath: target, data }) => { await writeJsonFileAtomicAsync({ filePath: target, data }); },
}: { now: () => number; writeJson?: (required: { filePath: string; data: UpdateDiagnosticsRecord }) => Promise<void> | void }): UpdateDiagnostics {
  let pending: Promise<void> = Promise.resolve();
  let held = false;
  const load = async (): Promise<UpdateDiagnosticsRecord> => {
    try { return parseUpdateDiagnostics({ text: await readText() }); } catch { return { schema: 1, events: [] }; }
  };
  const update = (change: (record: UpdateDiagnosticsRecord) => UpdateDiagnosticsRecord): Promise<void> => {
    pending = pending.then(async () => {
      try {
        const current = await load();
        const record = sanitizeRecord(change(current));
        // The allowlist above already caps this at 20 short events, so no trimming is needed; the
        // byte check stays as a last fail-open cap rather than ever writing an oversized file.
        if (bytes(record) > MAX_UPDATE_DIAGNOSTICS_BYTES || JSON.stringify(record) === JSON.stringify(current)) return;
        await writeJson({ filePath, data: record });
      } catch { /* fail open */ }
    });
    return pending;
  };
  return {
    load: async () => load(),
    recordEntry: async ({ entry }) => update((record) => ({ ...record, events: [...record.events, entry].slice(-MAX_UPDATE_DIAGNOSTIC_EVENTS) })),
    holdFinalQuit: async ({ version, platform, otherInstances }) => {
      if (held) return;
      held = true;
      await update((record) => ({ ...record, ...(isVersion(version) ? { heldTargetVersion: version } : {}),
        events: [...record.events, { event: "final_quit_held_for_update" as const, at: now(), ...(isVersion(version) ? { version } : {}),
          ...(isPlatform(platform) ? { platform } : {}), ...(isCount(otherInstances) ? { otherInstances } : {}) }].slice(-MAX_UPDATE_DIAGNOSTIC_EVENTS) }));
    },
    recordStartupVersion: async ({ version }) => {
      let verdict: StartupVersionVerdict = { kind: "unconfirmed", version };
      await update((record) => {
        verdict = compareStartupVersion({ record, observedVersion: version });
        const event = ({ unchanged: "startup_unchanged", updated_to_target: "startup_updated_to_target",
          changed_to_other: "startup_changed_to_other", unconfirmed: "startup_version_observed" } as const)[verdict.kind];
        // A match or a different version both make the old target stale; unchanged keeps it pending.
        return { ...record, observedStartupVersion: isVersion(version) ? version : record.observedStartupVersion,
          ...(verdict.kind === "updated_to_target" || verdict.kind === "changed_to_other" ? { heldTargetVersion: undefined } : {}),
          events: [...record.events, { event, at: now(), version }].slice(-MAX_UPDATE_DIAGNOSTIC_EVENTS) };
      });
      return verdict;
    },
    recordPromptedVersion: async ({ version }) => update((record) =>
      ({ ...record, promptedVersion: isVersion(version) ? version : record.promptedVersion })),
  };
}
