/** ADR-066: app.db is independent of the content, site-chat and desktop-chat histories. */
import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { migrate } from "@jini-ai/db/migrate";
import { desktopSettings } from "./0000_desktop_settings.ts";
import { desktopSiteViewSettings } from "./0001_desktop_site_view_settings.ts";
import { desktopProductConsent } from "./0002_desktop_product_consent.ts";
import { desktopWindowBounds } from "./0003_desktop_window_bounds.ts";

export const DESKTOP_APP_LEDGER = "tovu_desktop_app_migrations";
export const DESKTOP_APP_MIGRATIONS: readonly MigrationStep<KyselyKernel<unknown>>[] = [
  desktopSettings({ checksum: "d8f96f91a99ca0da823ab13b5d8d796b573c3ac4d5fac6bef9e6a9e37b3db70e" }),
  desktopSiteViewSettings({ checksum: "d67d3eb0d0804f2d6682da2145ee647ba0478433eca8776230790325735d64ff" }),
  desktopProductConsent({ checksum: "03eb4c1031d09c254eee50d854ceef1c9feea624bd06e25eb0d9686422de1135" }),
  desktopWindowBounds({ checksum: "f365e79e28f01757b50309e079257720d034d552bc5c154e3e339eddde1e1258" }),
];

/** Apply the app schema before any configuration reader is published to the shell. */
export function migrateDesktopAppDatabase({ kernel }: { kernel: KyselyKernel<unknown> }, _optional = {}) {
  // Jini's object-input facade keeps the ledger with the required migration inputs.
  return migrate({ kernel, steps: DESKTOP_APP_MIGRATIONS, ledgerTable: DESKTOP_APP_LEDGER }, { appName: "Tovu" });
}
