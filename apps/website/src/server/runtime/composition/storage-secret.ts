import fs from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createNodeAtomicFilesystem, writeJsonFileAtomic } from "@jini-ai/platform/fs";

import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { EnvOrFileKeyring } from "#src/features/webhooks/keyring.env";
import type { KeyringPort } from "@jini-ai/core/contracts/vault";
import type { SecretSealerPort } from "@jini-ai/integrations/secrets";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import type { ensureSiteKey } from "#src/server/runtime/composition/site-key-write-bindings";
import { resolveSiteKeyId, siteKeySources } from "#src/features/webhooks/site-key-read-bindings";
import type { SealedSecret } from "@jini-ai/platform/secrets";
import { STORAGE_SECRET_FILENAME } from "#src/platform/site-dir/layout";
import type { SiteStorage } from "#src/platform/site-dir/types";
import { preferredConnectionString } from "#src/platform/db/postgres/connection-settings";

/**
 * @file Where a Postgres site's connection string comes from (owner decision O3, ADR-067): never
 * `.site-meta.json`. `secretRef: "site"` = sealed with the site key (AES-256-GCM, ADR-058's sealer)
 * in {@link STORAGE_SECRET_FILENAME} inside the site folder; `secretRef: { env }` = that environment
 * variable, for servers and containers that inject secrets instead of keeping them on disk.
 *
 * The sealer is built the way the composition's credential sealer is (`deps.ts`
 * `siteAssistantSecretSealer`): the site's own key sources, may read a key file, never mints one.
 * Errors never carry the connection string or the sealer's own message.
 */

/** The sealed connection string, in the site folder (mode 0600); named in `site-dir/layout.ts`. */
export { STORAGE_SECRET_FILENAME };

/** Bound into the ciphertext: a sealed value from any other store never opens as this one. */
const STORAGE_SECRET_AAD = "tovu:site-storage:postgres-connection:v1";

interface StorageSecretFile {
  version: 1;
  sealed: SealedSecret;
}

/** The connection string cannot be found or opened. The message says where to look, never the value. */
export class StorageSecretError extends Error {
  constructor({ message }: { message: string }, _optional = {}) {
    super(message);
    this.name = "StorageSecretError";
  }
}

export interface SiteSecretSealer {
  readonly sealer: SecretSealerPort;
  readonly keyring: KeyringPort;
}

/**
 * The site key's sealer for `siteDir` (its `.site-meta.json` names the key; `siteKeyId` names it
 * for a site whose meta file is not written yet).
 */
export function siteSecretSealer(
  { siteDir }: { siteDir: string },
  { env = process.env, siteKeyId = resolveSiteKeyId({ siteDir }) }: { env?: NodeJS.ProcessEnv; siteKeyId?: string | undefined } = {}
): SiteSecretSealer {
  const keyring = new EnvOrFileKeyring({
    sources: siteKeySources({ mode: resolveRuntimeMode({ env }), env, home: env.HOME ?? env.USERPROFILE ?? homedir(), cwd: env.TOVU_SITE_PROCESS_CWD ?? process.cwd(), siteKeyId }),
  }, { env: () => env });
  return { keyring, sealer: new AesGcmSecretSealer({ keyring }) };
}

/**
 * Seals `connectionString` with the site key into `<siteDir>/.storage-secret.json`, replacing any
 * earlier one. Written to a 0600 temp file and renamed, so a reader never sees half a file.
 *
 * @complexity One AES-GCM seal, one small file write.
 */
export async function writeSealedConnectionString(
  required: { siteDir: string; connectionString: string },
  optional: Partial<SiteSecretSealer> = {}
): Promise<void> {
  const { sealer, keyring } = { ...siteSecretSealer({ siteDir: required.siteDir }), ...optional };
  const sealed = await sealer.seal({ plaintext: required.connectionString, key: await keyring.activeKey({}), aad: STORAGE_SECRET_AAD });
  const file: StorageSecretFile = { version: 1, sealed };
  writeJsonFileAtomic({ filePath: path.join(required.siteDir, STORAGE_SECRET_FILENAME), data: file, fs: createNodeAtomicFilesystem({}, {}) }, { mode: 0o600 });
}

/**
 * `tovu init --storage postgres` without `--storage-env`: makes sure the new site's key exists (the
 * one place outside boot that may mint it, `ensureSiteKey`), then seals `connectionString` with it.
 * The site's `.site-meta.json` is written last by init, so the key id is passed in.
 *
 * @returns the sealer, so init can open the store before the meta file names the key.
 * @throws {StorageSecretError} when the site key cannot be made (an invalid key source, or a refusal).
 */
export async function sealConnectionStringForNewSite(
  required: {
    siteDir: string;
    siteKeyId: string;
    connectionString: string;
  },
  // Ports, real by default: `ensure` mints/validates the key on disk under the operator's home and
  // `sealerFor` builds the env/file keyring, so a unit test can drive the refusal and sealing arms
  // in-process without touching the real home directory.
  // `ensure` is imported on first use: only `tovu init` mints a key, and the module's graph reaches the
  // migration runner, which a reader of the connection string (the agent daemon's DB client) must not load.
  {
    ensure = async (input) => (await import("#src/server/runtime/composition/site-key-write-bindings")).ensureSiteKey(input),
    sealerFor = (siteKeyIdForSite: string) => siteSecretSealer({ siteDir: required.siteDir }, { env: process.env, siteKeyId: siteKeyIdForSite }),
    // A new site has no settings yet, so the "new database connections" switch is at its default (on).
    prefer = preferredConnectionString,
  }: { ensure?: typeof ensureSiteKey; sealerFor?: (siteKeyId: string) => SiteSecretSealer; prefer?: typeof preferredConnectionString } = {},
): Promise<SiteSecretSealer> {
  const { siteDir, siteKeyId, connectionString } = required;
  // A site being created holds no key-dependent data yet.
  const ensured = await ensure({ siteDir, siteKeyId, findSiteKeyDependentData: async () => false });
  if (ensured.action === "invalid" || ensured.action === "refuse") {
    throw new StorageSecretError({ message: `could not prepare this site's key to seal its Postgres connection string (${ensured.action}); fix the site key, then retry` });
  }
  const sealing = sealerFor(siteKeyId);
  await writeSealedConnectionString({ siteDir, connectionString: await prefer({ connectionString }) }, sealing);
  return sealing;
}

/**
 * Opens `<siteDir>/.storage-secret.json`.
 *
 * @throws {StorageSecretError} when the file is missing or malformed, or does not open with this
 *   site's key (a different key, a tampered file).
 */
export async function readSealedConnectionString(required: { siteDir: string }, optional: { sealer?: SecretSealerPort; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  const target = path.join(required.siteDir, STORAGE_SECRET_FILENAME);
  const file = readStorageSecretFile({ target });
  const sealed = file?.sealed;
  if (file?.version !== 1 || typeof sealed?.ciphertext !== "string" || typeof sealed.nonce !== "string") {
    throw new StorageSecretError({ message: `${target} is not a sealed connection string (version 1)` });
  }
  const sealer = optional.sealer ?? siteSecretSealer({ siteDir: required.siteDir }, { env: optional.env }).sealer;
  try {
    return await sealer.open({ sealed }, { aad: STORAGE_SECRET_AAD });
  } catch {
    // The sealer's own error may describe the key; it is replaced, never passed on.
    throw new StorageSecretError({ message: `${target} does not open with this site's key (a different site key, or the file was changed)` });
  }
}

/** Read failures keep the same redacted, path-only diagnostics as malformed JSON. */
function readStorageSecretFile(
  required: { target: string },
  _optional: Record<string, never> = {}
): StorageSecretFile {
  const { target } = required;
  try {
    return JSON.parse(fs.readFileSync(target, "utf8")) as StorageSecretFile;
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    throw new StorageSecretError({ message: missing ? `this site stores its Postgres connection string sealed in ${target}, which does not exist` : `${target} is not valid JSON` });
  }
}

/**
 * The connection string a `postgres` site names: its environment variable, or its sealed file.
 *
 * @throws {StorageSecretError} when the variable is unset/empty or the sealed file cannot be opened.
 */
export async function resolvePostgresConnectionString(
  required: { storage: Extract<SiteStorage, { kind: "postgres" }>; siteDir: string },
  optional: { env?: NodeJS.ProcessEnv; sealer?: SecretSealerPort } = {}
): Promise<string> {
  const { secretRef } = required.storage;
  if (secretRef === "site") return readSealedConnectionString({ siteDir: required.siteDir }, { sealer: optional.sealer, env: optional.env });
  const value = (optional.env ?? process.env)[secretRef.env];
  if (value === undefined || value.trim() === "") {
    throw new StorageSecretError({ message: `this site reads its Postgres connection string from the environment variable ${secretRef.env}, which is not set` });
  }
  return value;
}
