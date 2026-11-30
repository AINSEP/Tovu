/** Tovu's app.db configuration binding. Jini owns SQLite kernels and migration execution. */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SqliteSyncClient, SqliteSyncOpener } from "@jini-ai/core/contracts/storage";
import { closeSqliteConnection, sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import type { PreferenceFileRead } from "@jini-ai/desktop-host/electron/preferences";
import { migrateDesktopAppDatabase } from "./app-migrations/index.ts";
import { desktopCopy } from "./desktop-i18n.ts";

export interface DesktopAppDatabase {
  readAutomaticUpdates(required: Record<string, never>, optional?: {}): boolean;
  writeAutomaticUpdates(required: { enabled: boolean }, optional?: {}): void;
  close(required: Record<string, never>, optional?: {}): void;
}
interface DesktopAppDatabaseOptions {
  readLegacy?: (required: { filePath: string }, optional?: {}) => PreferenceFileRead;
}

class DesktopAppSettingsError extends Error {
  constructor({ message, cause }: { message: string; cause?: unknown }, _optional = {}) {
    super(message, { cause });
    this.name = "DesktopAppSettingsError";
  }
}

/** Do not salvage a JSON prefix: importing an incomplete snapshot could erase an existing choice. */
function readLegacyPreferences({ filePath }: { filePath: string }, _optional = {}): PreferenceFileRead {
  try { return { state: "ok", value: JSON.parse(readFileSync(filePath, "utf8")) }; }
  catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT" ? { state: "missing" } : { state: "unreadable" };
  }
}

/** The singleton row is also the import marker: it commits with the value or not at all. */
function importUpdateChoice({ db, userDataDir, locale, readLegacy }: {
  db: SqliteSyncClient; userDataDir: string; locale: string; readLegacy: NonNullable<DesktopAppDatabaseOptions["readLegacy"]>;
}, _optional = {}): void {
  db.transaction(() => {
    if (db.prepare("SELECT id FROM tovu_desktop_settings WHERE id = 1").get()) return;
    let read: PreferenceFileRead;
    try { read = readLegacy({ filePath: path.join(userDataDir, "desktop-preferences.json") }); }
    catch (cause) { throw new DesktopAppSettingsError({ message: desktopCopy({ locale }).appDatabase.import, cause }); }
    if (read.state === "unreadable" || (read.state === "ok" && (read.value === null || typeof read.value !== "object" || Array.isArray(read.value)))) {
      throw new DesktopAppSettingsError({ message: desktopCopy({ locale }).appDatabase.import });
    }
    const enabled = read.state !== "ok" || (read.value as Record<string, unknown>).automaticUpdates !== false;
    db.prepare("INSERT INTO tovu_desktop_settings (id, automatic_updates) VALUES (1, ?)").run(Number(enabled));
  }).immediate();
}

/** Synchronous reads keep Electron's native menu and updater contract; each read sees current SQL state. */
function settingsHandle({ db, locale }: { db: SqliteSyncClient; locale: string }, _optional = {}): DesktopAppDatabase {
  const copy = desktopCopy({ locale });
  return {
    readAutomaticUpdates: (_required, _options = {}) => {
      try {
        const row = db.prepare<[], { automatic_updates: number }>("SELECT automatic_updates FROM tovu_desktop_settings WHERE id = 1").get();
        if (!row || ![0, 1].includes(row.automatic_updates)) throw new Error("Desktop update settings row is absent or invalid");
        return row.automatic_updates === 1;
      } catch (cause) { throw new DesktopAppSettingsError({ message: copy.appDatabase.open, cause }); }
    },
    writeAutomaticUpdates: ({ enabled }, _options = {}) => {
      try {
        if (typeof enabled !== "boolean") throw new Error("The desktop update choice must be boolean");
        const result = db.prepare("UPDATE tovu_desktop_settings SET automatic_updates = ? WHERE id = 1").run(Number(enabled));
        if (Number(result.changes) !== 1) throw new Error("Desktop update settings row is absent");
      } catch (cause) { throw new DesktopAppSettingsError({ message: `${copy.saveUpdateError} (app.db).`, cause }); }
    },
    close: (_required, _options = {}) => { if (db.open) closeSqliteConnection({ source: db }); },
  };
}

/** Open the profile's app settings only; never accept a renderer-selected database or site path. */
export async function openDesktopAppDatabase(
  { userDataDir, locale, open }: { userDataDir: string; locale: string; open: SqliteSyncOpener },
  { readLegacy = readLegacyPreferences }: DesktopAppDatabaseOptions = {},
): Promise<DesktopAppDatabase> {
  let db: SqliteSyncClient | undefined;
  try {
    mkdirSync(userDataDir, { recursive: true });
    db = open(path.join(userDataDir, "app.db"), {});
    db.pragma("busy_timeout = 5000");
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    await migrateDesktopAppDatabase({ kernel: sqliteKernel<unknown>({ source: db }) });
    importUpdateChoice({ db, userDataDir, locale, readLegacy });
    return settingsHandle({ db, locale });
  } catch (cause) {
    if (db?.open) closeSqliteConnection({ source: db });
    if (cause instanceof DesktopAppSettingsError) throw cause;
    throw new DesktopAppSettingsError({ message: desktopCopy({ locale }).appDatabase.open, cause });
  }
}
