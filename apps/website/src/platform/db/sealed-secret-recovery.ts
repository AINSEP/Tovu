import { orFallback } from "@jini-ai/core/errors/idioms";
import { sql } from "kysely";
import { listTables } from "@jini-ai/db/kernel";
import type { OwnerMfaDeps } from "@jini-ai/user-management/server";
import type { ContentKernel } from "./content-kernel.js";

/**
 * @file Site key recovery for sealed values kept in a `sealed_secret` column, which the
 * `*sealed_ciphertext` catalog scan (`vault-credential-inventory.ts`) does not find. The column holds
 * the owning package's own envelope text, so it is opened and sealed only through that package's
 * port, built by the host for each key.
 */

/** Every table with a `sealed_secret` column. `sealed-column-coverage.test.ts` fails when the schema
 *  gains a sealed column that neither this list nor the catalog scan covers. */
export const SEALED_SECRET_TABLES = ["owner_mfa_factors", "owner_mfa_pending"] as const;

type SealedSecretPort = OwnerMfaDeps["secrets"];

interface ResealSealedSecretsDeps {
  kernel: ContentKernel;
  target: SealedSecretPort;
  previous: Pick<SealedSecretPort, "open">;
}

interface Counts { resealed: number; unreadable: number }

interface SealedSecretRow { workspace_id: string; principal_id: string; sealed_secret: string }

/** The plaintext, or `undefined` when this key does not open the value. */
async function openedBy(required: {
  port: Pick<SealedSecretPort, "open">; scope: { workspaceId: string; principalId: string }; sealedSecret: string;
}, _options = {}): Promise<string | undefined> {
  return orFallback({
    work: () => required.port.open({ ...required.scope, sealedSecret: required.sealedSecret }),
    fallback: undefined,
    step: "check stored factor readability",
  });
}

/** One row, by the vault rows' rule: what already opens stays, what opens under the previous key
 *  moves, anything else is counted and left alone. The new envelope is opened before it is written,
 *  and a row changed since it was read is not overwritten. */
async function resealRow({ deps, table, row }: { deps: ResealSealedSecretsDeps; table: string; row: SealedSecretRow }, _options = {}): Promise<Counts> {
  const scope = { workspaceId: row.workspace_id, principalId: row.principal_id };
  if (await openedBy({ port: deps.target, scope, sealedSecret: row.sealed_secret }) !== undefined) return { resealed: 0, unreadable: 0 };
  const secret = await openedBy({ port: deps.previous, scope, sealedSecret: row.sealed_secret });
  if (secret === undefined) return { resealed: 0, unreadable: 1 };
  const sealedSecret = await deps.target.seal({ ...scope, secret });
  if (await deps.target.open({ ...scope, sealedSecret }) !== secret) throw new Error("Credential recovery verification failed");
  const written = await deps.kernel.query(sql`UPDATE ${sql.id(table)} SET sealed_secret=${sealedSecret}
    WHERE workspace_id=${row.workspace_id} AND principal_id=${row.principal_id} AND sealed_secret=${row.sealed_secret}
    RETURNING principal_id`);
  return { resealed: written.length, unreadable: 0 };
}

/** How many `sealed_secret` values open, and how many people have an enrolled sign-in factor that
 *  does not. `undefined` when there are none. Changes nothing.
 *  @complexity O(r) opens for r sealed rows, plus one catalog read. */
export async function checkSealedSecrets(deps: Pick<ResealSealedSecretsDeps, "kernel"> & { port: Pick<SealedSecretPort, "open"> }, _options = {}): Promise<{ opens: number; lockedPeople: number } | undefined> {
  const locked = new Set<string>();
  let opens = 0;
  let seen = 0;
  for (const { table, row } of await sealedSecretRows({ kernel: deps.kernel })) {
    seen += 1;
    const scope = { workspaceId: row.workspace_id, principalId: row.principal_id };
    if (await openedBy({ port: deps.port, scope, sealedSecret: row.sealed_secret }) !== undefined) opens += 1;
    else if (table === "owner_mfa_factors") locked.add(JSON.stringify([row.workspace_id, row.principal_id]));
  }
  return seen === 0 ? undefined : { opens, lockedPeople: locked.size };
}

async function sealedSecretRows({ kernel }: { kernel: ContentKernel }, _options = {}): Promise<Array<{ table: string; row: SealedSecretRow }>> {
  const existing = new Set(await listTables({ kernel }));
  const found: Array<{ table: string; row: SealedSecretRow }> = [];
  for (const table of SEALED_SECRET_TABLES.filter(name => existing.has(name))) {
    const rows = await kernel.query<SealedSecretRow>(sql`SELECT workspace_id, principal_id, sealed_secret FROM ${sql.id(table)} WHERE sealed_secret IS NOT NULL`);
    for (const row of rows) found.push({ table, row });
  }
  return found;
}

/** Moves every `sealed_secret` value onto the new key. The caller owns the transaction.
 *  @complexity O(r) seal/open calls and writes for r sealed rows, plus one catalog read. */
export async function resealSealedSecrets(deps: ResealSealedSecretsDeps, _options = {}): Promise<Counts> {
  const counts: Counts = { resealed: 0, unreadable: 0 };
  for (const { table, row } of await sealedSecretRows({ kernel: deps.kernel })) {
    const moved = await resealRow({ deps, table, row });
    counts.resealed += moved.resealed;
    counts.unreadable += moved.unreadable;
  }
  return counts;
}
