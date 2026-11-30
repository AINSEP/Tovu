/** Tovu profile geometry in app.db; Jini owns rectangle validation and display resolution. */
import type { SqliteSyncClient } from "@jini-ai/core/contracts/storage";
import { readWindowBounds, type BoundsStorePort, type WindowBounds } from "@jini-ai/desktop-host/electron/usability";
import type { DesktopWindowBoundsSettings } from "./contracts/window-bounds-settings.ts";
import { desktopCopy } from "./desktop-i18n.ts";
import { sitesHomeBoundsPath } from "./main/windows/window-bounds-json-store.ts";

/** Called inside the app import transaction; absent geometry and its marker commit together. */
export function importWindowBoundsSettings({ db, userDataDir, readLegacyBounds }: {
  db: SqliteSyncClient; userDataDir: string; readLegacyBounds: (required: { boundsPath: string }) => unknown;
}, _optional = {}): void {
  if (db.prepare("SELECT id FROM tovu_desktop_window_bounds WHERE id = 1").get()) return;
  const boundsPath = sitesHomeBoundsPath({ userDataDir });
  // Match the old cache reader: malformed or unreadable geometry is absent, not a boot failure.
  const bounds = readWindowBounds({ store: { read: () => readLegacyBounds({ boundsPath }), write: () => {} }, key: boundsPath });
  db.prepare("INSERT INTO tovu_desktop_window_bounds (id, x, y, width, height) VALUES (1, ?, ?, ?, ?)")
    .run(bounds?.x ?? null, bounds?.y ?? null, bounds?.width ?? null, bounds?.height ?? null);
}

/** The key is fixed by this host; a caller can neither select a site nor write another window's row. */
function sqlBoundsStore({ db, locale }: { db: SqliteSyncClient; locale: string }, _optional = {}): BoundsStorePort {
  return {
    read: () => db.prepare("SELECT x, y, width, height FROM tovu_desktop_window_bounds WHERE id = 1").get(),
    write: ({ bounds }) => {
      try {
        const valid = readWindowBounds({ store: { read: () => bounds, write: () => {} }, key: "sites-home" });
        if (!valid) throw new Error("The saved window rectangle must have four finite coordinates");
        const result = db.prepare("UPDATE tovu_desktop_window_bounds SET x = ?, y = ?, width = ?, height = ? WHERE id = 1")
          .run(valid.x, valid.y, valid.width, valid.height);
        if (Number(result.changes) !== 1) throw new Error("The sites-home rectangle import marker is absent");
      } catch (cause) { throw new Error(desktopCopy({ locale }).appDatabase.saveWindowBounds, { cause }); }
    },
  };
}

/** Each read observes current committed SQL; failures use Jini's safe absent-geometry fallback. */
export function windowBoundsSettingsHandle({ db, locale }: { db: SqliteSyncClient; locale: string }, _optional = {}): DesktopWindowBoundsSettings {
  const store = sqlBoundsStore({ db, locale });
  return {
    readWindowBounds: (_required, _options = {}) => readWindowBounds({ store, key: "sites-home" }),
    writeWindowBounds: ({ bounds }: { bounds: WindowBounds }, _options = {}) => store.write({ key: "sites-home", bounds }),
  };
}
