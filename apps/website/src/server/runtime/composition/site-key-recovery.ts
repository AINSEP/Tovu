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
import { createSealedMfaSecrets } from "@jini-ai/user-management/server";
import { checkSealedSecrets, resealSealedSecrets } from "#src/platform/db/sealed-secret-recovery";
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
import { checkPendingAgentPluginTokens, PENDING_AGENT_PLUGIN_TOKENS_FILENAME, resealPendingAgentPluginTokens } from "./pending-agent-plugin-tokens.js";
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
  /** Present when the site has sign-in secrets; `lockedPeople` have a factor this key cannot open. */
  readonly signIn?: { readonly opens: number; readonly lockedPeople: number };
  /** Present when access tokens wait for the site's first start. */
  readonly waitingTokens?: { readonly opens: number };
}

export interface SiteKeyRecoveryInput {
  readonly siteDir: string;
  /** The running site's own store, when it has one open. */
  readonly contentKernel?: ContentKernel;
  readonly hex: string;
}

/** Counts what opens under `input.hex`. Sign-in secrets and waiting tokens are counted apart from
 *  `sealed`/`opens`, which are the values Start fresh removes.
 *  @complexity {@link inventoryVaultCredentials}'s cost, one open per other sealed value, and two
 *  small file reads. */
async function checkKey(input: SiteKeyRecoveryInput): Promise<SiteKeyKeyCheck> {
  const keyring = new FixedSiteKeyKeyring({ hex: input.hex });
  const sealer = new AesGcmSecretSealer({ keyring });
  const counts = await withSiteKernel({ input, use: async kernel => {
    const inventory = await inventoryVaultCredentials({ kernel, sealer, keyring, hasSiteKeySource: () => true, aadFor: recoveryAad });
    const signIn = await checkSealedSecrets({ kernel, port: createSealedMfaSecrets({ keyring, sealer }) });
    return { sealed: inventory.totals.sealed, opens: inventory.totals.opens, metadataOnly: inventory.metadataOnly.length,
      legacy: inventory.legacySealed, ...(signIn === undefined ? {} : { signIn }) };
  }, empty: { sealed: 0, opens: 0, metadataOnly: 0, legacy: 0 } });
  const waitingTokens = await checkPendingAgentPluginTokens({ siteDir: input.siteDir, sealer });
  return { ...counts, storageSecret: await checkStorageSecret({ siteDir: input.siteDir, sealer }), ...(waitingTokens === undefined ? {} : { waitingTokens }) };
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

export interface SiteKeyResealResult {
  readonly resealed: number;
  readonly unreadable: number;
  /** Files that could not be rewritten, each with its error code. Running again finishes them. */
  readonly unfinished?: readonly string[];
}

type ResealCounts = Pick<SiteKeyResealResult, "resealed" | "unreadable">;

/** Moves every sealed value that opens under `previousHex` but not under `hex` onto `hex`, so
 *  switching to `hex` strands nothing: first the database in one transaction, then each sealed file.
 *  A file that fails leaves the database result in place and is named in `unfinished`. The caller
 *  takes a restore point first.
 *  @complexity {@link resealVaultCredentialsOpeningUnder}'s cost plus one seal per other sealed value. */
async function resealFrom(input: SiteKeyResealInput): Promise<SiteKeyResealResult> {
  const keyring = new FixedSiteKeyKeyring({ hex: input.hex });
  const sealer = new AesGcmSecretSealer({ keyring });
  const previousKeyring = new FixedSiteKeyKeyring({ hex: input.previousHex });
  const previous = new AesGcmSecretSealer({ keyring: previousKeyring });
  const key = await keyring.activeKey();
  const signIn = { target: createSealedMfaSecrets({ keyring, sealer }), previous: createSealedMfaSecrets({ keyring: previousKeyring, sealer: previous }) };
  const database = await withSiteKernel({ input, use: (kernel) => resealVaultCredentialsOpeningUnder({ kernel, sealer, key, previous, aadFor: recoveryAad,
      resealRecord: ({ record, previous }) => resealRecord({ kernel, siteDir: input.siteDir, keyring, sealer, record, previous }),
      alongside: () => resealSealedSecrets({ kernel, ...signIn }),
    }), empty: { resealed: 0, unreadable: 0 } });
  const { siteDir } = input;
  const storage = await resealFile({ name: STORAGE_SECRET_FILENAME, run: () => resealStorageSecret({ siteDir, keyring, sealer, previous }) });
  const tokens = await resealFile({ name: PENDING_AGENT_PLUGIN_TOKENS_FILENAME, run: () => resealPendingAgentPluginTokens({ siteDir, sealer, key, previous }) });
  return totalReseal({ parts: [database, storage, tokens] });
}

/** Runs one file's reseal, turning a failure into its name and error code. The error text is not
 *  passed on, so nothing sealed can reach the response. */
async function resealFile({ name, run }: { name: string; run: () => Promise<ResealCounts> }, _optional = {}): Promise<SiteKeyResealResult> {
  try {
    return await run();
  } catch (err) {
    const reason = (err as NodeJS.ErrnoException).code ?? "unexpected error";
    return { resealed: 0, unreadable: 0, unfinished: [`${name} (${reason})`] };
  }
}

async function resealStorageSecret({ siteDir, keyring, sealer, previous }: {
  siteDir: string; keyring: FixedSiteKeyKeyring; sealer: AesGcmSecretSealer; previous: AesGcmSecretSealer;
}, _optional = {}): Promise<ResealCounts> {
  if ((await checkStorageSecret({ siteDir, sealer })) !== "locked") return { resealed: 0, unreadable: 0 };
  let connectionString: string;
  try {
    connectionString = await readSealedConnectionString({ siteDir }, { sealer: previous });
  } catch {
    return { resealed: 0, unreadable: 1 };
  }
  await writeSealedConnectionString({ siteDir, connectionString }, { sealer, keyring });
  return { resealed: 1, unreadable: 0 };
}

function totalReseal({ parts }: { parts: readonly SiteKeyResealResult[] }, _optional = {}): SiteKeyResealResult {
  let resealed = 0;
  let unreadable = 0;
  for (const part of parts) {
    resealed += part.resealed;
    unreadable += part.unreadable;
  }
  const unfinished = parts.flatMap(part => part.unfinished ?? []);
  return unfinished.length === 0 ? { resealed, unreadable } : { resealed, unreadable, unfinished };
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
  validateMeta: ({ meta }) => meta,
} });
