import { sql } from "kysely";
import { SqlSecretsVaultRepo, type SecretsVaultDatabase } from "@jini-ai/db/secrets-vault";
import type { SecretSealerPort, RootKeyHandle, VaultRecord } from "@jini-ai/core/contracts/vault";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { opensVaultCredential, snapshotVaultCredentials, siblingColumns,
  type VaultCredentialKeyDeps, type VaultCredentialValue } from "./vault-credential-inventory.js";

/** @file Last-resort host recovery. Jini retains CAS, default promotion and envelope persistence.
 * Callers take a restore point. Unlike restore artifacts, unknown live columns remain in coverage.
 * The retained device store has no revision; it and unknown columns keep their full-envelope guard.
 */
interface ResealCredentialsDeps extends VaultCredentialKeyDeps {
  sealer: Pick<SecretSealerPort, "seal" | "open">; key: RootKeyHandle; previous: Pick<SecretSealerPort, "open">;
  /** Host codec normalizes legacy rows or rotates ordinary rows through Jini, with CAS. */
  resealRecord: (input: { record: VaultRecord; previous: Pick<SecretSealerPort, "open"> }) => Promise<void>;
  /** Sealed values the column scan does not find; moved in the same transaction as the rest. */
  alongside?: () => Promise<{ resealed: number; unreadable: number }>;
}
const nothingAlongside = async () => ({ resealed: 0, unreadable: 0 });
const OPTIONAL_ENVELOPES = new Set(["site-assistant", "personal-execution", "media-provider", "publish-peer"]);

/** Lock workspaces in a deterministic order, matching every Jini vault writer and boot normalization. */
async function lockWorkspaces({ deps, values }: { deps: VaultCredentialKeyDeps; values: VaultCredentialValue[] }): Promise<void> {
  const workspaces = values.flatMap(value => value.record ? [value.record.workspaceId] : []);
  for (const workspaceId of [...new Set(workspaces)].sort()) await deps.kernel.lockKey(`secrets_vault:${workspaceId}`);
}
/** Recheck all revisions BEFORE mutations: default promotion may legitimately advance later rows. */
async function currentValues({ deps, values }: { deps: VaultCredentialKeyDeps; values: VaultCredentialValue[] }): Promise<VaultCredentialValue[]> {
  const repo = new SqlSecretsVaultRepo({ kernel: deps.kernel as unknown as KyselyKernel<SecretsVaultDatabase> });
  const current: VaultCredentialValue[] = [];
  for (const value of values) {
    if (!value.record) { current.push(value); continue; }
    const row = await repo.find(value.record);
    if (row?.revision === value.record.revision) current.push(value);
  }
  return current;
}
/** Unlink first in the same transaction, then delete the vault row (FK is deliberately RESTRICT).
 * OAuth refresh cannot resurrect the discarded session; a fresh connect is required.
 * Each unlink advances `version`: a stored credential disappearing is an edit (lost-update rule M7), so a form
 * loaded before it conflicts instead of saving the old pointers back.
 */
async function unlinkMcp({ deps, record }: { deps: VaultCredentialKeyDeps; record: VaultRecord }): Promise<void> {
  if (record.kind === "mcp-env") await deps.kernel.execute(sql`UPDATE external_mcp_servers SET env_secret_id=NULL, version=version+1
    WHERE workspace_id=${record.workspaceId} AND env_secret_id=${record.id}`);
  if (record.kind === "mcp-auth") await deps.kernel.execute(sql`UPDATE external_mcp_servers SET oauth_secret_id=NULL,
    oauth_status='needs_reauth', oauth_expires_at=NULL, oauth_refresh_lease_until=NULL, version=version+1
    WHERE workspace_id=${record.workspaceId} AND oauth_secret_id=${record.id}`);
}
/** Remove only a current record. Settings survive optional clears; hints and legacy markers do not. */
async function discardVaultValue({ deps, value }: { deps: VaultCredentialKeyDeps; value: VaultCredentialValue }): Promise<number> {
  if (!value.record) return mutateOther({ deps, value });
  const repo = new SqlSecretsVaultRepo({ kernel: deps.kernel as unknown as KyselyKernel<SecretsVaultDatabase> });
  const record = await repo.find(value.record);
  if (!record) return 0;
  if (OPTIONAL_ENVELOPES.has(record.kind)) {
    const { legacyAad: _legacy, normalization: _flag, ...meta } = record.meta;
    await repo.put({ expectedRevision: record.revision, record: { ...record, meta, sealed: null,
      last4: null, tokenLength: null, revision: record.revision + 1 } });
    return 1;
  }
  await unlinkMcp({ deps, record });
  return Number(await repo.delete({ workspaceId: record.workspaceId, id: record.id, expectedRevision: record.revision }));
}
/** Old device/unknown stores lack revisions: compare the complete envelope, plus known device PK.
 * Use RETURNING to report actual changes; concurrent replacement is never counted as discarded.
 */
async function mutateOther({ deps, value, sealed }: {
  deps: VaultCredentialKeyDeps; value: VaultCredentialValue; sealed?: { keyId: string; ciphertext: string; nonce: string; alg: string };
}): Promise<number> {
  const { ref } = value;
  const siblings = siblingColumns({ column: ref.column });
  const envelope = value.guard ?? { [ref.column]: value.ciphertext };
  const guards = Object.entries(envelope).map(([column, value]) => value === null
    ? sql`${sql.id(column)} IS NULL` : sql`${sql.id(column)}=${value}`);
  if (value.device) guards.push(sql`workspace_id=${value.device.workspaceId}`, sql`server_id=${value.device.serverId}`);
  const match = sql.join(guards, sql` AND `);
  if (!sealed && ref.notNull) {
    return (await deps.kernel.query(sql`DELETE FROM ${sql.id(ref.table)} WHERE ${match} RETURNING ${sql.id(ref.column)}`)).length;
  }
  const prefix = ref.column.slice(0, -"sealed_ciphertext".length);
  const companions = ["masked", "key_tail", "token_tail"].map(name => `${prefix}${name}`).filter(name => ref.tableColumns.has(name));
  const values = sealed ? { [ref.column]: sealed.ciphertext, [siblings.keyId]: sealed.keyId, [siblings.nonce]: sealed.nonce, [siblings.alg]: sealed.alg }
    : Object.fromEntries([ref.column, siblings.keyId, siblings.nonce, siblings.alg, ...companions].filter(name => ref.tableColumns.has(name)).map(name => [name, null]));
  const assignments = sql.join(Object.entries(values).map(([column, value]) => sql`${sql.id(column)}=${value}`));
  return (await deps.kernel.query(sql`UPDATE ${sql.id(ref.table)} SET ${assignments} WHERE ${match} RETURNING ${sql.id(ref.column)}`)).length;
}
/** Restore-point guarded discard; snapshot races survive and a later failure rolls back all writes. */
export async function discardVaultCredentialsNotOpening(deps: VaultCredentialKeyDeps, _options = {}): Promise<{ discarded: number; kept: number }> {
  const { values } = await snapshotVaultCredentials(deps);
  const unreadable: VaultCredentialValue[] = [];
  for (const value of values) if (!await opensVaultCredential({ value, sealer: deps.sealer })) unreadable.push(value);
  const discarded = await deps.kernel.transaction(async () => {
    await lockWorkspaces({ deps, values });
    const eligible = await currentValues({ deps, values: unreadable });
    let removed = 0;
    for (const value of eligible) removed += await discardVaultValue({ deps, value });
    return removed;
  });
  return { discarded, kept: values.length - discarded };
}
/** Normalize legacy envelopes under the recovered key even if they already open there. Ordinary
 * rows rotate through Jini only when the previous key opens them. Unknown AADs remain recoverable.
 */
export async function resealVaultCredentialsOpeningUnder(deps: ResealCredentialsDeps, _options = {}): Promise<{ resealed: number; unreadable: number }> {
  const { values } = await snapshotVaultCredentials(deps);
  const moves: Array<{ value: VaultCredentialValue; previous: ResealCredentialsDeps["previous"] }> = [];
  let unreadable = 0;
  for (const value of values) {
    const opens = await opensVaultCredential({ value, sealer: deps.sealer });
    if (opens) {
      if (value.record?.meta.legacyAad !== undefined) moves.push({ value, previous: deps.sealer });
    } else if (await opensVaultCredential({ value, sealer: deps.previous })) {
      moves.push({ value, previous: deps.previous });
    } else unreadable += 1;
  }
  const { alongside = nothingAlongside } = deps;
  return deps.kernel.transaction(async () => {
    await lockWorkspaces({ deps, values });
    const eligible = new Set(await currentValues({ deps, values: moves.map(move => move.value) }));
    let moved = 0;
    for (const { value, previous } of moves) {
      if (!eligible.has(value)) continue;
      moved += await resealVaultValue({ deps, value, previous });
    }
    const others = await alongside();
    return { resealed: moved + others.resealed, unreadable: unreadable + others.unreadable };
  });
}

/** Normalize vault records through their owner; unknown columns retain full-envelope verification. */
async function resealVaultValue({ deps, value, previous }: {
  deps: ResealCredentialsDeps; value: VaultCredentialValue; previous: ResealCredentialsDeps["previous"];
}, _optional = {}): Promise<number> {
  if (value.record) {
    await deps.resealRecord({ record: value.record, previous });
    return 1;
  }
  if (!value.sealed) return 0;
  const plaintext = await previous.open({ sealed: value.sealed }, { aad: value.aad });
  const sealed = await deps.sealer.seal({ plaintext, key: deps.key, aad: value.aad ?? "" });
  if (await deps.sealer.open({ sealed }, { aad: value.aad }) !== plaintext) throw new Error("Credential recovery verification failed");
  return mutateOther({ deps, value, sealed });
}
