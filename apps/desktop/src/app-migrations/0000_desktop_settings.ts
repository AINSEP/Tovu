import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "@jini-ai/db/kernel";

/** Tovu's app configuration has its own history; chat schemas never enter this file. */
export function desktopSettings({ checksum }: { checksum: string }, _optional = {}): MigrationStep<KyselyKernel<unknown>> {
  return {
    id: "0000_desktop_settings",
    checksum,
    up: async kernel => {
      await kernel.run(db => db.schema.createTable("tovu_desktop_settings")
        .addColumn("id", "integer", column => column.primaryKey())
        .addColumn("automatic_updates", "integer", column => column.notNull())
        .execute());
    },
  };
}
