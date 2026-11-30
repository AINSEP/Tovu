/** Tovu's live-site policy in app.db; Jini owns the SQLite kernel and generic validation. */
import type { SqliteSyncClient } from "@jini-ai/core/contracts/storage";
import { positiveWholeNumber } from "@jini-ai/desktop-host/electron/preferences";
import { clampLiveSiteViews, idleSiteSleepChoice, IDLE_SITE_SLEEP, LIVE_SITE_VIEWS, type IdleSiteSleepMinutes, type DesktopSiteViewSettings } from "./contracts/site-view-preference.ts";
import { desktopCopy } from "./desktop-i18n.ts";

/** Called inside the app import transaction; a row commits both choices and their completion marker. */
export function importSiteViewSettings({ db, legacy }: { db: SqliteSyncClient; legacy: Record<string, unknown> }, _optional = {}): void {
  const whole = positiveWholeNumber({ value: legacy.maximumLiveSiteViews });
  const maximum = whole === undefined ? LIVE_SITE_VIEWS.fallback : clampLiveSiteViews({ value: whole });
  const sleep = idleSiteSleepChoice({ value: legacy.idleSiteSleepMinutes }) ?? IDLE_SITE_SLEEP.fallback;
  db.prepare("INSERT INTO tovu_desktop_site_view_settings (id, maximum_live_site_views, idle_site_sleep_minutes) VALUES (1, ?, ?)").run(maximum, sleep);
}

/** Each read sees the latest committed profile choice, including changes made by another instance. */
function readSiteViewSettings({ db, locale }: { db: SqliteSyncClient; locale: string }, _optional = {}) {
  try {
    const row = db.prepare<[], { maximum_live_site_views: number; idle_site_sleep_minutes: number }>(
      "SELECT maximum_live_site_views, idle_site_sleep_minutes FROM tovu_desktop_site_view_settings WHERE id = 1",
    ).get();
    if (!row || !Number.isInteger(row.maximum_live_site_views) || row.maximum_live_site_views < LIVE_SITE_VIEWS.min
      || row.maximum_live_site_views > LIVE_SITE_VIEWS.max || idleSiteSleepChoice({ value: row.idle_site_sleep_minutes }) === undefined) {
      throw new Error("Desktop site-view settings row is absent or invalid");
    }
    return { maximum: row.maximum_live_site_views, sleep: row.idle_site_sleep_minutes as IdleSiteSleepMinutes };
  } catch (cause) { throw new Error(desktopCopy({ locale }).appDatabase.open, { cause }); }
}

/** Single-field SQL updates preserve the sibling setting when two app instances save independently. */
function saveSiteViewSetting({ db, locale, field, value }: {
  db: SqliteSyncClient; locale: string; field: "maximum_live_site_views" | "idle_site_sleep_minutes"; value: number;
}, _optional = {}): void {
  try {
    const result = db.prepare(`UPDATE tovu_desktop_site_view_settings SET ${field} = ? WHERE id = 1`).run(value);
    if (Number(result.changes) !== 1) throw new Error("Desktop site-view settings row is absent");
  } catch (cause) { throw new Error(desktopCopy({ locale }).appDatabase.saveSiteViews, { cause }); }
}

/** Expose only Tovu choices; callers never choose an SQL identifier or a profile path. */
export function siteViewSettingsHandle({ db, locale }: { db: SqliteSyncClient; locale: string }, _optional = {}): DesktopSiteViewSettings {
  const saveError = desktopCopy({ locale }).appDatabase.saveSiteViews;
  return {
    readMaximumLiveSiteViews: (_required, _options = {}) => readSiteViewSettings({ db, locale }).maximum,
    readIdleSiteSleepMinutes: (_required, _options = {}) => readSiteViewSettings({ db, locale }).sleep,
    writeMaximumLiveSiteViews: ({ maximumLiveSiteViews }, _options = {}) => {
      if (positiveWholeNumber({ value: maximumLiveSiteViews }) === undefined) throw new Error(saveError);
      const saved = clampLiveSiteViews({ value: maximumLiveSiteViews });
      saveSiteViewSetting({ db, locale, field: "maximum_live_site_views", value: saved });
      return saved;
    },
    writeIdleSiteSleepMinutes: ({ idleSiteSleepMinutes }, _options = {}) => {
      const saved = idleSiteSleepChoice({ value: idleSiteSleepMinutes });
      if (saved === undefined) throw new Error(saveError);
      saveSiteViewSetting({ db, locale, field: "idle_site_sleep_minutes", value: saved });
      return saved;
    },
  };
}
