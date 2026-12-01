import { type ContentKernel, schemaErasedKernel } from "../../platform/db/content-kernel.js";
import type { ContentDb } from "../../platform/db/sqlite/content-db.js";
import { redirectRepoFor, type SqlRedirectRepo } from "@jini-ai/cms/redirects/sql";
import { REDIRECT_TABLES } from "@tovu/contracts/redirect-tables";

/**
 * Build the redirect repository on a site's SQLite `content.db`.
 * The single Kysely query body lives in Jini `packages/cms/src/redirects/sql/repo.ts`.
 * Kept under the composition's existing name; all query behavior belongs to Jini.
 * @param required The connection's kernel, or the content db handle it is derived from.
 * @param _optional Reserved options.
 * @returns The repository bound to this site's connection and schema.
 */
export function SqliteRedirectRepo(
  { store }: { store: ContentKernel | ContentDb },
  _optional: Record<string, never> = {},
): SqlRedirectRepo {
  return redirectRepoFor({
    kernel: schemaErasedKernel({ store }),
    tables: { redirects: REDIRECT_TABLES.redirects, revisions: REDIRECT_TABLES.revisions },
  }, {});
}
