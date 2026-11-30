import type { MigrationStep } from "@jini-ai/core/contracts/storage";
import type { KyselyKernel } from "@jini-ai/db/kernel";

/** Consent and identity commit together; this row independently marks legacy import completion. */
export function desktopProductConsent({ checksum }: { checksum: string }, _optional = {}): MigrationStep<KyselyKernel<unknown>> {
  return {
    id: "0002_desktop_product_consent",
    checksum,
    up: async kernel => {
      await kernel.run(db => db.schema.createTable("tovu_desktop_product_consent")
        .addColumn("id", "integer", column => column.primaryKey())
        .addColumn("crashes", "integer", column => column.notNull())
        .addColumn("usage", "integer", column => column.notNull())
        .addColumn("installation_id", "text")
        .addColumn("decided_at", "text")
        .execute());
    },
  };
}
