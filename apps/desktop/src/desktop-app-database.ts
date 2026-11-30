/** Tovu's app.db configuration binding. Jini owns SQLite kernels and migration execution. */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SqliteSyncClient, SqliteSyncOpener } from "@jini-ai/core/contracts/storage";
import { closeSqliteConnection, sqliteKernel } from "@jini-ai/db/kernel/sqlite";
import type { PreferenceFileRead } from "@jini-ai/desktop-host/electron/preferences";
import { migrateDesktopAppDatabase } from "./app-migrations/index.ts";
import { importSiteViewSettings, siteViewSettingsHandle } from "./desktop-site-view-settings.ts";
import { importProductTelemetrySettings, productTelemetrySettingsHandle } from "./desktop-product-telemetry-settings.ts";
import type { DesktopProductTelemetrySettings } from "./product-telemetry-preference.ts";
import type { DesktopSiteViewSettings } from "./contracts/site-view-preference.ts";
import type { DesktopWindowBoundsSettings } from "./contracts/window-bounds-settings.ts";
import { importWindowBoundsSettings, windowBoundsSettingsHandle } from "./desktop-window-bounds-settings.ts";
import { readWindowBounds } from "./main/windows/window-bounds-json-store.ts";
import { desktopCopy } from "./desktop-i18n.ts";

export interface DesktopAppDatabase extends DesktopSiteViewSettings, DesktopProductTelemetrySettings, DesktopWindowBoundsSettings {
  readAutomaticUpdates(required: Record<string, never>, optional?: {}): boolean;
  writeAutomaticUpdates(required: { enabled: boolean }, optional?: {}): void;
  close(required: Record<string, never>, optional?: {}): void;
}
interface DesktopAppDatabaseOptions {
  readLegacy?: (required: { filePath: string }, optional?: {}) => PreferenceFileRead;
  readLegacyBounds?: (required: { boundsPath: string }, optional?: {}) => unknown;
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

/** Invalid snapshots must remain repairable instead of silently importing defaults. */
function readLegacySnapshot({ userDataDir, locale, readLegacy }: {
  userDataDir: string; locale: string; readLegacy: NonNullable<DesktopAppDatabaseOptions["readLegacy"]>;
}, _optional = {}): Record<string, unknown> {
  let read: PreferenceFileRead;
  try { read = readLegacy({ filePath: path.join(userDataDir, "desktop-preferences.json") }); }
  catch (cause) { throw new DesktopAppSettingsError({ message: desktopCopy({ locale }).appDatabase.import, cause }); }
  if (read.state === "missing") return {};
  if (read.state === "unreadable" || read.value === null || typeof read.value !== "object" || Array.isArray(read.value)) {
    throw new DesktopAppSettingsError({ message: desktopCopy({ locale }).appDatabase.import });
  }
  return read.value as Record<string, unknown>;
}

/** Completion rows and imported choices commit together. Older profiles keep their SQL update choice. */
function importAppChoices({ db, userDataDir, locale, readLegacy, readLegacyBounds }: {
  db: SqliteSyncClient; userDataDir: string; locale: string; readLegacy: NonNullable<DesktopAppDatabaseOptions["readLegacy"]>;
  readLegacyBounds: NonNullable<DesktopAppDatabaseOptions["readLegacyBounds"]>;
}, _optional = {}): void {
  db.transaction(() => {
    const updatesDone = db.prepare("SELECT id FROM tovu_desktop_settings WHERE id = 1").get();
    const siteViewsDone = db.prepare("SELECT id FROM tovu_desktop_site_view_settings WHERE id = 1").get();
    const consentDone = db.prepare("SELECT id FROM tovu_desktop_product_consent WHERE id = 1").get();
    if (!updatesDone || !siteViewsDone || !consentDone) {
      const legacy = readLegacySnapshot({ userDataDir, locale, readLegacy });
      if (!updatesDone) db.prepare("INSERT INTO tovu_desktop_settings (id, automatic_updates) VALUES (1, ?)").run(Number(legacy.automaticUpdates !== false));
      if (!siteViewsDone) importSiteViewSettings({ db, legacy });
      if (!consentDone) importProductTelemetrySettings({ db, legacy });
    }
    importWindowBoundsSettings({ db, userDataDir, readLegacyBounds });
  }).immediate();
}

/** Synchronous reads keep Electron's native menu and updater contract; each read sees current SQL state. */
function settingsHandle({ db, locale }: { db: SqliteSyncClient; locale: string }, _optional = {}): DesktopAppDatabase {
  const copy = desktopCopy({ locale });
  return {
    ...siteViewSettingsHandle({ db, locale }),
    ...productTelemetrySettingsHandle({ db, locale }),
    ...windowBoundsSettingsHandle({ db, locale }),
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
  { readLegacy = readLegacyPreferences, readLegacyBounds = readWindowBounds }: DesktopAppDatabaseOptions = {},
): Promise<DesktopAppDatabase> {
  let db: SqliteSyncClient | undefined;
  try {
    mkdirSync(userDataDir, { recursive: true });
    db = open(path.join(userDataDir, "app.db"), {});
    db.pragma("busy_timeout = 5000");
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    await migrateDesktopAppDatabase({ kernel: sqliteKernel<unknown>({ source: db }) });
    importAppChoices({ db, userDataDir, locale, readLegacy, readLegacyBounds });
    return settingsHandle({ db, locale });
  } catch (cause) {
    if (db?.open) closeSqliteConnection({ source: db });
    if (cause instanceof DesktopAppSettingsError) throw cause;
    throw new DesktopAppSettingsError({ message: desktopCopy({ locale }).appDatabase.open, cause });
  }
}
