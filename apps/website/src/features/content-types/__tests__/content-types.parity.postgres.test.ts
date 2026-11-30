import { dropDatabase, freshPostgresDatabase } from "#src/platform/db/__tests__/postgres-database";
import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";
import { registerContentTypeParity } from "./content-types.parity-suite.js";

// Only this disposable database is recreated. An unavailable server fails instead of skipping.
const DATABASE = "tovu_content_type_query_parity";

registerContentTypeParity({
  name: "Postgres",
  open: () => openPostgresKernel<ContentDatabase>({ connectionString: freshPostgresDatabase(DATABASE) }),
  dispose: () => dropDatabase({ database: DATABASE }),
});
