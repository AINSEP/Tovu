import { SqlTokenStore } from "@jini-ai/db/gated-mutations";
import type { CountedTokenStore } from "#src/contracts/core/gated-mutations/token";
import { type ContentKernel, schemaErasedKernel } from "../content-kernel.js";
import type { ContentDb } from "./content-db.js";

/** SPEC-022 requires tokens to survive a restart. Jini handles each atomic transition on the
 * same content kernel as the routes; Tovu supplies the table from migration 0052. */
// Durability, locking and single-use redemption: Jini packages/db/src/gated-mutations/repo.sql.ts.
// Tovu owns the persisted table name shared by the token store, backups and pins.
const GATED_MUTATION_TOKEN_TABLES = { tokens: "gated_mutation_tokens" } as const;

export function createSqliteTokenStore(
  { store }: { store: ContentKernel | ContentDb },
  { inner }: { inner?: CountedTokenStore } = {},
): CountedTokenStore {
  return inner ?? new SqlTokenStore({ kernel: schemaErasedKernel({ store }), tables: GATED_MUTATION_TOKEN_TABLES });
}
