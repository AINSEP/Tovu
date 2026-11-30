import { dropDatabase, freshPostgresDatabase } from "#src/platform/db/__tests__/postgres-database";
import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";
import { registerSettingsParity } from "./repo.parity-suite.js";

// The fixture recreates this disposable database. An unavailable PG server fails instead of skipping parity.
const DATABASE = "tovu_settings_query_parity";

registerSettingsParity({
  name: "Postgres",
  open: () => openPostgresKernel<ContentDatabase>({ connectionString: freshPostgresDatabase(DATABASE) }),
  dispose: () => dropDatabase({ database: DATABASE }),
});
