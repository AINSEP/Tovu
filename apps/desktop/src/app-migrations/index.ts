/** ADR-066: app.db is independent of the content, site-chat and desktop-chat histories. */
import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { runMigrations } from "@jini-ai/db/migrate";
import { desktopSettings } from "./0000_desktop_settings.ts";

export const DESKTOP_APP_LEDGER = "tovu_desktop_app_migrations";
export const DESKTOP_APP_MIGRATIONS: readonly MigrationStep<KyselyKernel<unknown>>[] = [
  desktopSettings({ checksum: "d8f96f91a99ca0da823ab13b5d8d796b573c3ac4d5fac6bef9e6a9e37b3db70e" }),
];

/** Apply the app schema before any configuration reader is published to the shell. */
export function migrateDesktopAppDatabase({ kernel }: { kernel: KyselyKernel<unknown> }, _optional = {}) {
  return runMigrations({ kernel, steps: DESKTOP_APP_MIGRATIONS }, { ledgerTable: DESKTOP_APP_LEDGER, appName: "Tovu" });
}
