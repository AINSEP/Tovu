import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "@jini-ai/db/kernel";

/** A null rectangle still marks completion, so later legacy files cannot revive stale geometry. */
export function desktopWindowBounds({ checksum }: { checksum: string }, _optional = {}): MigrationStep<KyselyKernel<unknown>> {
  return {
    id: "0003_desktop_window_bounds",
    checksum,
    up: async kernel => {
      await kernel.run(db => db.schema.createTable("tovu_desktop_window_bounds")
        .addColumn("id", "integer", column => column.primaryKey())
        .addColumn("x", "real")
        .addColumn("y", "real")
        .addColumn("width", "real")
        .addColumn("height", "real")
        .execute());
    },
  };
}
