import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "@jini-ai/db/kernel";

/** Separate completion row lets round-2 profiles import site-view policy without resetting updates. */
export function desktopSiteViewSettings({ checksum }: { checksum: string }, _optional = {}): MigrationStep<KyselyKernel<unknown>> {
  return {
    id: "0001_desktop_site_view_settings",
    checksum,
    up: async kernel => {
      await kernel.run(db => db.schema.createTable("tovu_desktop_site_view_settings")
        .addColumn("id", "integer", column => column.primaryKey())
        .addColumn("maximum_live_site_views", "integer", column => column.notNull())
        .addColumn("idle_site_sleep_minutes", "integer", column => column.notNull())
        .execute());
    },
  };
}
