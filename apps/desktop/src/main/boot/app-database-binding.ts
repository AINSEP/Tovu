/** Electron owns one app.db connection; the updater and menu receive only its settings ports. */
import { openDesktopAppDatabase, type DesktopAppDatabase } from "../../desktop-app-database.ts";
import type { DesktopProductTelemetrySettings } from "../../product-telemetry-preference.ts";
import { desktopCopy } from "../../desktop-i18n.ts";
import type { SqliteSyncOpener } from "@jini-ai/core/contracts/storage";
import type { WindowBounds } from "@jini-ai/desktop-host/electron/usability";

/** Closing also fences an in-flight initialization, so Quit cannot resume a half-finished launch. */
export function createDesktopAppDatabaseBinding(
  { userDataDir, locale, openSqlite }: { userDataDir: () => string; locale: () => string; openSqlite: SqliteSyncOpener },
  { open = openDesktopAppDatabase }: { open?: typeof openDesktopAppDatabase } = {},
) {
  let opening: Promise<DesktopAppDatabase> | undefined;
  let store: DesktopAppDatabase | undefined;
  let closing: Promise<void> | undefined;
  const current = () => {
    if (!store || closing) throw new Error(desktopCopy({ locale: locale() }).appDatabase.open);
    return store;
  };
  return {
    isOpen: (_required: Record<string, never>, _optional = {}) => store !== undefined && closing === undefined,
    initialize: async (_required: Record<string, never>, _optional = {}) => {
      if (closing) throw new Error(desktopCopy({ locale: locale() }).appDatabase.open);
      opening ??= open({ userDataDir: userDataDir(), locale: locale(), open: openSqlite });
      store = await opening;
      current();
    },
    readAutomaticUpdates: (_required: Record<string, never>, _optional = {}) => current().readAutomaticUpdates({}),
    writeAutomaticUpdates: (required: { enabled: boolean }, _optional = {}) => current().writeAutomaticUpdates(required),
    readWindowBounds: (_required: Record<string, never>, _optional = {}) => current().readWindowBounds({}),
    writeWindowBounds: (required: { bounds: WindowBounds }, _optional = {}) => current().writeWindowBounds(required),
    readMaximumLiveSiteViews: (_required: Record<string, never>, _optional = {}) => current().readMaximumLiveSiteViews({}),
    writeMaximumLiveSiteViews: (required: { maximumLiveSiteViews: number }, _optional = {}) => current().writeMaximumLiveSiteViews(required),
    readIdleSiteSleepMinutes: (_required: Record<string, never>, _optional = {}) => current().readIdleSiteSleepMinutes({}),
    writeIdleSiteSleepMinutes: (required: { idleSiteSleepMinutes: number }, _optional = {}) => current().writeIdleSiteSleepMinutes(required),
    readProductTelemetry: (_required: Record<string, never>, _optional = {}) => current().readProductTelemetry({}),
    writeProductTelemetry: (required: Parameters<DesktopProductTelemetrySettings["writeProductTelemetry"]>[0], _optional = {}) => current().writeProductTelemetry(required),
    close: (_required: Record<string, never>, _optional = {}): Promise<void> => {
      // Rejected opens already close their acquired handle; retain that original error at boot.
      if (!closing && store) {
        // will-quit is synchronous: release an acquired connection before returning to Electron.
        try { store.close({}); closing = Promise.resolve(); }
        catch (error) { closing = Promise.reject(error); }
      }
      closing ??= (opening ?? Promise.resolve(undefined)).then(value => { value?.close({}); }, () => {});
      return closing;
    },
  };
}
