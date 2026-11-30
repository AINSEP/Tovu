import { resolveSiteDatabasePaths } from "#src/platform/site-dir/site-databases";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { ContentDatabase } from "#src/platform/db/content-database.generated";
import type { ContentKernel } from "#src/platform/db/content-kernel";
import { openSqliteFileKernel } from "#src/platform/db/kernel/drivers/sqlite";
import { discardVaultCredentialsNotOpening, resealVaultCredentialsOpeningUnder } from "#src/platform/db/vault-credential-recovery";
import { STORAGE_SECRET_FILENAME } from "#src/platform/site-dir/layout";
import { FixedSiteKeyKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { installSiteKey, mintSiteKeyHex } from "#src/server/runtime/composition/site-key-write-bindings";
import { readSealedConnectionString, writeSealedConnectionString } from "./storage-secret.js";
import { SqlSecretsVaultRepo, type SecretsVaultDatabase } from "@jini-ai/db/secrets-vault";
import { buildVaultAad, SecretsVaultService } from "@jini-ai/platform/secrets/credential-sets";
import {
  VAULT_KINDS,
  VaultError,
  type VaultMetaParsers,
  type VaultRecord,
} from "@jini-ai/core/contracts/vault";
import type { SecretSealerPort } from "@jini-ai/core/contracts/vault";
import type { KyselyKernel } from "@jini-ai/db/kernel";
import { inventoryVaultCredentials } from "#src/platform/db/vault-credential-inventory";
import { legacyVaultAad } from "@jini-ai/platform/secrets/legacy-codecs";
import { createTovuVaultKinds } from "#src/platform/secrets/vault-kinds";
import { legacyContext, loadSiteVaultKinds, recoverLegacyVaultRecord, TOVU_VAULT_OWNER_KEY } from "./vault-boot.js";

/**
 * @file What the admin Site key route's last-resort recovery ("Paste your old token", "Start
 * fresh") needs beyond HTTP, built here because the route may not import the key writer
 * (`site-key-ensure.ts`) or the storage kernel's sealed-row code. `app.ts` hands
 * {@link siteKeyRecovery} to `registerAdminSiteKeyRoutes`.
 *
 * Every check runs against a candidate key held only in memory (`FixedSiteKeyKeyring`), so nothing
 * is written until the caller decides. The store checked is the running site's own kernel when
 * there is one, otherwise its `content.db` opened (and closed) here.
 */

/** Whether `.storage-secret.json` (a Postgres site's sealed connection string) opens under a key. */
export type StorageSecretCheck = "absent" | "opens" | "locked";

export interface SiteKeyKeyCheck {
  /** Sealed credential values in the site's database. */
  readonly sealed: number;
  /** How many of them open under the checked key. */
  readonly opens: number;
  readonly storageSecret: StorageSecretCheck;
  readonly metadataOnly: number;
  readonly legacy: number;
}

export interface SiteKeyRecoveryInput {
  readonly siteDir: string;
  /** The running site's own store, when it has one open. */
  readonly contentKernel?: ContentKernel;
  readonly hex: string;
}

/** Counts sealed values (and the storage secret) that open under `input.hex`.
 *  @complexity {@link inventoryVaultCredentials}'s cost plus one small file read. */
async function checkKey(input: SiteKeyRecoveryInput): Promise<SiteKeyKeyCheck> {
  const sealer = new AesGcmSecretSealer({ keyring: new FixedSiteKeyKeyring({ hex: input.hex }) });
  const keyring = new FixedSiteKeyKeyring({ hex: input.hex });
  const counts = await withSiteKernel({ input, use: async kernel => {
    const inventory = await inventoryVaultCredentials({ kernel, sealer, keyring, hasSiteKeySource: () => true, aadFor: recoveryAad });
    return { sealed: inventory.totals.sealed, opens: inventory.totals.opens, metadataOnly: inventory.metadataOnly.length,
      legacy: inventory.legacySealed };
  }, empty: { sealed: 0, opens: 0, metadataOnly: 0, legacy: 0 } });
  return { ...counts, storageSecret: await checkStorageSecret({ siteDir: input.siteDir, sealer }) };
}

/** Removes every sealed value that does not open under `input.hex`. The caller takes a restore point
 *  first. @complexity {@link discardVaultCredentialsNotOpening}'s cost. */
async function discardNotOpening(input: SiteKeyRecoveryInput): Promise<{ discarded: number; kept: number }> {
  const sealer = new AesGcmSecretSealer({ keyring: new FixedSiteKeyKeyring({ hex: input.hex }) });
  return withSiteKernel({ input, use: (kernel) => discardVaultCredentialsNotOpening({ kernel, sealer, aadFor: recoveryAad }), empty: { discarded: 0, kept: 0 } });
}

export interface SiteKeyResealInput extends SiteKeyRecoveryInput {
  /** The key currently in place, which values saved since the switch were sealed under. */
  readonly previousHex: string;
}

interface ResealCounts { resealed: number; unreadable: number }

/** Moves every sealed value (and `.storage-secret.json`) that opens under `previousHex` but not
 *  under `hex` onto `hex`, so switching to `hex` strands nothing. The caller takes a restore point
 *  first. A rejected connection-file write rolls back the database reseals too.
 *  @complexity {@link resealVaultCredentialsOpeningUnder}'s cost plus one small file rewrite. */
async function resealFrom(input: SiteKeyResealInput,
  { writeConnectionString = writeSealedConnectionString }: { writeConnectionString?: typeof writeSealedConnectionString } = {},
): Promise<ResealCounts> {
  const keyring = new FixedSiteKeyKeyring({ hex: input.hex });
  const sealer = new AesGcmSecretSealer({ keyring });
  const previous = new AesGcmSecretSealer({ keyring: new FixedSiteKeyKeyring({ hex: input.previousHex }) });
  const key = await keyring.activeKey();
  const moveConnection = ({ counts }: { counts: ResealCounts }, _optional = {}) => resealStorageSecret({ input, sealer, previous, keyring, counts, writeConnectionString });
  // Vault lifecycle transactions join this outer transaction. A connection-file write refusal must
  // not strand committed rows under a token the route has not installed. This does not make a file
  // rename and a database commit atomic: interruption/commit-failure recovery still needs a journal.
  const counts = await withSiteKernel<ResealCounts | undefined>({ input, use: kernel => kernel.transaction(async () => {
    const moved = await resealVaultCredentialsOpeningUnder({ kernel, sealer, key, previous, aadFor: recoveryAad,
      resealRecord: ({ record, previous }) => resealRecord({ kernel, siteDir: input.siteDir, keyring, sealer, record, previous }),
    });
    return moveConnection({ counts: moved });
  }), empty: undefined });
  // A connection-only site still has work even without a database transaction to join.
  return counts ?? moveConnection({ counts: { resealed: 0, unreadable: 0 } });
}

async function resealStorageSecret({ input, sealer, previous, keyring, counts, writeConnectionString }: {
  input: SiteKeyResealInput; sealer: AesGcmSecretSealer; previous: AesGcmSecretSealer;
  keyring: FixedSiteKeyKeyring; counts: ResealCounts; writeConnectionString: typeof writeSealedConnectionString;
}, _optional = {}): Promise<ResealCounts> {
  if ((await checkStorageSecret({ siteDir: input.siteDir, sealer })) !== "locked") return counts;
  let connectionString: string;
  try {
    connectionString = await readSealedConnectionString({ siteDir: input.siteDir }, { sealer: previous });
  } catch {
    return { ...counts, unreadable: counts.unreadable + 1 };
  }
  await writeConnectionString({ siteDir: input.siteDir, connectionString }, { sealer, keyring });
  return { ...counts, resealed: counts.resealed + 1 };
}

async function checkStorageSecret({ siteDir, sealer }: { siteDir: string; sealer: AesGcmSecretSealer }, _optional = {}): Promise<StorageSecretCheck> {
  if (!existsSync(join(siteDir, STORAGE_SECRET_FILENAME))) return "absent";
  try {
    await readSealedConnectionString({ siteDir }, { sealer });
    return "opens";
  } catch {
    return "locked";
  }
}

/** Runs `use` on the site's open store, or on its `content.db` opened for this call; `empty` when
 *  the site has no database yet. */
async function withSiteKernel<R>({ input, use, empty }: { input: SiteKeyRecoveryInput; use: (kernel: ContentKernel) => Promise<R>; empty: R }, _optional = {}): Promise<R> {
  if (input.contentKernel !== undefined) return use(input.contentKernel);
  const dbPath = resolveSiteDatabasePaths({ dir: input.siteDir }).contentDbPath;
  if (!existsSync(dbPath)) return empty;
  const kernel = openSqliteFileKernel<ContentDatabase>({ filePath: dbPath });
  try {
    return await use(kernel);
  } finally {
    await kernel.close();
  }
}

/** The recovery half of the route's `SiteKeyServices`. */
export const siteKeyRecovery = { checkKey, discardNotOpening, resealFrom, installSiteKey, mintSiteKeyHex };

/** Check the pinned historical context, otherwise call Jini's current AAD builder. Never guess. */
export function recoveryAad({ record }: { record: VaultRecord }, _options = {}): string | undefined {
  // Includes the pinned former custom-kind vault marker; recovery shares boot's exact codec.
  const legacy = legacyContext({ record });
  return legacy ? legacyVaultAad({ record, legacy, formerCustomOwnerKey: TOVU_VAULT_OWNER_KEY }) : buildVaultAad(record);
}

/** Legacy recovery reuses boot normalization. Ordinary rotation calls Jini's lifecycle with a
 * source opener and target sealer, removing the safe failure flag once the payload is recovered.
 * The route has already authorized site-key management; this service is constrained to that row.
 */
async function resealRecord(input: {
  kernel: ContentKernel; siteDir: string; keyring: FixedSiteKeyKeyring; sealer: AesGcmSecretSealer;
  record: VaultRecord; previous: Pick<SecretSealerPort, "open">;
}, _options = {}): Promise<void> {
  const clock = { nowMs: () => Date.now() };
  if (input.record.meta.legacyAad !== undefined) {
    const registry = await loadSiteVaultKinds({ workspaceId: input.record.workspaceId, siteDir: input.siteDir });
    await recoverLegacyVaultRecord({ input: { ...input, kernel: input.kernel as unknown as KyselyKernel<unknown>,
      workspaceId: input.record.workspaceId, siteId: input.record.workspaceId, clock, registry },
      record: input.record, previous: input.previous });
    return;
  }
  const parsers = Object.fromEntries([...VAULT_KINDS, "custom" as const].map(kind => [kind, ({ meta, provider }: { meta: unknown; provider?: string | null }) => {
    const parsed = recoveryKinds.metaParsers[kind]({ meta, provider });
    const { normalization: _flag, ...plain } = parsed;
    return plain;
  }])) as VaultMetaParsers;
  const service = new SecretsVaultService({
    repo: new SqlSecretsVaultRepo({ kernel: input.kernel as unknown as KyselyKernel<SecretsVaultDatabase> }),
    keyring: input.keyring, metaParsers: parsers, now: () => new Date(clock.nowMs()).toISOString(),
    newId: () => { throw new VaultError({ code: "invalid-record" }); },
    authorize: async ({ context }) => {
      if (buildVaultAad({ ...context, id: input.record.id, binding: "binding" in context ? context.binding : input.record.binding }) !== buildVaultAad(input.record)) throw new VaultError({ code: "context" });
    },
    // The service seals AND verifies with the new key's sealer (Jini opens every fresh envelope again
    // before it is written); the previous key only reads the stored row, as rotate's source opener.
    sealer: input.sealer,
  });
  await service.rotate({ ...input.record, expectedRevision: input.record.revision }, { sourceOpener: input.previous });
}

// Ordinary rotation needs only the established safe metadata registration, not plugin discovery.
const recoveryKinds = createTovuVaultKinds({ policy: {
  validateMeta: ({ meta }) => meta, legacyPublishCredential: () => undefined, tokenField: () => undefined,
} });
