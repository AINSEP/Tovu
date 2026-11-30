import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import { openMemorySqliteKernel } from "#src/platform/db/kernel/drivers/sqlite";
import { openPgliteKernel } from "#src/platform/db/kernel/drivers/pglite";
import { registerContentTypeParity } from "./content-types.parity-suite.js";

for (const dialect of [
  { name: "SQLite", open: () => openMemorySqliteKernel<ContentDatabase>() },
  { name: "PGlite", open: () => openPgliteKernel<ContentDatabase>() },
]) registerContentTypeParity(dialect);
