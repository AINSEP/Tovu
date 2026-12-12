import { after } from "node:test";
import { sql } from "kysely";
import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import { openMemorySqliteKernel } from "#src/platform/db/kernel/drivers/sqlite";

// The list handler looks up display kinds even when none of the trashed posts still exist.
export const emptyTrashPosts = openMemorySqliteKernel<ContentDatabase>();
after(() => emptyTrashPosts.close());
await emptyTrashPosts.execute(sql`CREATE TABLE posts (workspace_id TEXT, id TEXT, kind TEXT)`);
