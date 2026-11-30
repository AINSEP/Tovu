import { dropDatabase, freshPostgresDatabase } from "#src/platform/db/__tests__/postgres-database";
import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";
import { registerRevisionParity } from "./revisions.parity-suite.js";

// Recreates only this disposable database. An unavailable PG server fails instead of skipping.
const DATABASE = "tovu_post_revision_query_parity";

registerRevisionParity({
  name: "Postgres",
  open: () => openPostgresKernel<ContentDatabase>({ connectionString: freshPostgresDatabase(DATABASE) }),
  dispose: () => dropDatabase({ database: DATABASE }),
});
