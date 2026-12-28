import fs from "node:fs";
import path from "node:path";

import type { CopiedTable } from "@jini-ai/db/kernel/store-copy";
import { copyPgStore, nonEmptyTables } from "#src/platform/db/site-store-copy";
import { openPgliteKernel } from "#src/platform/db/kernel/drivers/pglite";
import { acquireOwnerLock } from "#src/platform/db/kernel/drivers/pglite-owner";
import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";
import { storageOps } from "#src/platform/db/kernel/ops";
import { type KyselyKernel } from "@jini-ai/db/kernel";
import { getEffective, type SettingsRepoPort } from "@jini-ai/core/settings";
import { orFallback } from "@jini-ai/core/errors/idioms";
import { AGENT_BEHAVIOR_NAMESPACE, agentBehaviorValue } from "@tovu/contracts/agent-behavior";
import { createNodeAtomicFilesystem, writeJsonFileAtomic } from "@jini-ai/platform/fs";
import { migrateChatDatabase, migrateContentDatabase } from "#src/platform/db/migrations/index";
import { ValidationError } from "#src/platform/site-dir/errors";
import { PGLITE_DATA_DIR_NAME } from "#src/platform/site-dir/layout";
import { parseSiteStorage, SITE_META_FILENAME } from "#src/platform/site-dir/site-storage";
import type { SiteStorage } from "#src/platform/site-dir/types";
import { resolveWorkspace } from "#src/platform/site-dir/resolve-workspace";
import { preferredConnectionString } from "#src/platform/db/postgres/connection-settings";
import type { ContentKernel } from "#src/platform/db/content-kernel";
import { SqliteSettingsRepo } from "#src/features/settings/repo.sqlite";
import { type SiteSecretSealer, writeSealedConnectionString } from "./storage-secret.js";

/**
 * @file `tovu storage move --to postgres` (R1 plan slice R1g): moves a site stored on PGlite onto a
 * Postgres server. Same dialect only; a SQLite site moves with the database transfer tools.
 *
 * Order, and why:
 * 1. The site must be STOPPED: the move takes the PGlite data dir's owner lock, so nothing (API or
 *    agent daemon) can write while rows are copied — a write during the copy would be lost. A running
 *    site is refused, never paused behind its back.
 * 2. The target must be empty (no rows in `public`/`ai_chat` besides the migration ledgers).
 * 3. Both sides are brought to head by the migration runner (content + AI chat histories).
 * 4. Every table is copied, verified and counter-fixed in one target transaction (`platform/db/site-store-copy.ts`).
 * 5. The connection string (see {@link connectionStringToSave}) is sealed with the site key (O3) into `.storage-secret.json` — or, with
 *    `secretRef: { env }`, left to that variable — and only then `.site-meta.json` is switched to
 *    `postgres`, atomically. The switch is the last write: any failure before it leaves the site on
 *    PGlite exactly as it was.
 * The PGlite data dir is KEPT (never deleted here) and named in the result.
 */

export interface MoveSiteStorageRequired {
  siteDir: string;
  connectionString: string;
  /** `"site"` = seal the connection string in the site folder; `{ env }` = the site reads that variable. */
  secretRef: "site" | { env: string };
}

export interface MoveSiteStorageOptional {
  /** The site key's sealer (default: the site's own, `siteSecretSealer`). */
  sealer?: Partial<SiteSecretSealer>;
  /** Runs inside the copy transaction once everything verified (tests inject a failure here). */
  onCopied?: () => Promise<void>;
  /** How a connection string about to be saved is completed (default: `preferredConnectionString`). */
  prefer?: typeof preferredConnectionString;
}

export interface MoveSiteStorageResult {
  storage: SiteStorage;
  tables: CopiedTable[];
  /** The PGlite data dir the site ran on; kept for the owner to remove once satisfied. */
  keptPgliteDir: string;
}

function readMeta({ siteDir }: { siteDir: string }, _optional = {}): Record<string, unknown> {
  const metaPath = path.join(siteDir, SITE_META_FILENAME);
  try {
    return JSON.parse(fs.readFileSync(metaPath, "utf8")) as Record<string, unknown>;
  } catch (err) {
    throw new ValidationError({ message: `storage move: ${metaPath} cannot be read: ${(err as Error).message}` });
  }
}

/** Refuse unsupported storage and missing data before acquiring any handles. O(1). */
function requirePgliteDataDir({ siteDir, meta }: { siteDir: string; meta: Record<string, unknown> }, _options = {}): string {
  const from = parseSiteStorage({ value: meta.storage });
  if (from.kind !== "pglite") {
    const hint = from.kind === "sqlite" ? "; a SQLite site moves with the database transfer tools" : "";
    throw new ValidationError({ message: `storage move: this site is stored on ${from.kind}, not pglite${hint}` });
  }
  const dataDir = path.join(siteDir, PGLITE_DATA_DIR_NAME);
  if (!fs.existsSync(dataDir)) throw new ValidationError({ message: `storage move: the site's PGlite data dir ${dataDir} does not exist` });

  return dataDir;
}

/**
 * The connection string a move saves, following the site's "new database connections" switch.
 * A switch that was never registered or cannot be read is at its default (on).
 */
export async function connectionStringToSave(
  required: { settingsRepo: SettingsRepoPort; workspaceId: string; connectionString: string },
  { prefer = preferredConnectionString }: Pick<MoveSiteStorageOptional, "prefer"> = {}
): Promise<string> {
  const { settingsRepo, workspaceId, connectionString } = required;
  const setting = await orFallback({ work: () => getEffective({ deps: { repo: settingsRepo }, namespace: AGENT_BEHAVIOR_NAMESPACE,
    key: "secureNewDatabaseConnections", scopeContext: { workspaceId } }), fallback: undefined, step: "Read the secure new database connections switch" });
  return agentBehaviorValue({ value: setting?.value, defaultValue: true }) ? prefer({ connectionString }) : connectionString;
}

/** Only a string this move saves is completed; one named by an environment variable is used as it is. */
async function moveConnectionString(
  { source, connectionString, secretRef }: MoveSiteStorageRequired & { source: KyselyKernel<unknown> },
  optional: Pick<MoveSiteStorageOptional, "prefer">
): Promise<string> {
  if (secretRef !== "site") return connectionString;
  const store = source as unknown as ContentKernel;
  const workspaceId = await resolveWorkspace({ kernel: store }).then((workspace) => workspace.id, () => "");
  return connectionStringToSave({ settingsRepo: new SqliteSettingsRepo({ store }), workspaceId, connectionString }, optional);
}

/**
 * Moves the PGlite site in `siteDir` onto the Postgres database `connectionString` names (see this
 * file's header for the order).
 *
 * @throws {ValidationError} the site is not on PGlite, is running, or the target already holds data —
 *   nothing changed.
 * @throws whatever the migration, the copy (`StoreCopyError`) or the secret write throws — the site's
 *   meta is unchanged; a failed copy leaves the target migrated but empty.
 * @complexity O(total rows) — one read and one write per row, batched.
 */
export async function moveSiteStorage(required: MoveSiteStorageRequired, optional: MoveSiteStorageOptional = {}): Promise<MoveSiteStorageResult> {
  const { siteDir, secretRef } = required;
  const dataDir = requirePgliteDataDir({ siteDir, meta: readMeta({ siteDir }) });
  const release = acquireOwnerLock({ dataDir }, {
    lockError: ({ pid }) => new ValidationError({ message: `storage move: the site is running (process ${pid ?? "unknown"}); stop it, then move it` }),
  });
  let source: KyselyKernel<unknown> | undefined;
  let target: KyselyKernel<unknown> | undefined;
  try {
    // Another move may have switched storage after preflight but before we acquired the lock.
    const meta = readMeta({ siteDir });
    requirePgliteDataDir({ siteDir, meta });
    source = openPgliteKernel<unknown>({ dataDir });
    const connectionString = await moveConnectionString({ ...required, source }, optional);
    target = openPostgresKernel<unknown>({ connectionString, max: 2 });
    const occupied = await nonEmptyTables({ kernel: target });
    if (occupied.length > 0) {
      const named = occupied.slice(0, 5).join(", ") + (occupied.length > 5 ? `, and ${occupied.length - 5} more` : "");
      throw new ValidationError({ message: `storage move: the target database already holds data (${named}); move into an empty database` });
    }
    for (const kernel of [source, target]) {
      await migrateContentDatabase({ kernel });
      await migrateChatDatabase({ kernel });
    }
    const tables = await copyPgStore({ source, target }, { onCopied: optional.onCopied });
    await storageOps({ kernel: target }).compactAndVerify();

    if (secretRef === "site") await writeSealedConnectionString({ siteDir, connectionString }, optional.sealer);
    const storage: SiteStorage = { kind: "postgres", secretRef };
    writeJsonFileAtomic({ filePath: path.join(siteDir, SITE_META_FILENAME), data: { ...meta, storage }, fs: createNodeAtomicFilesystem({}, {}) }, {});
    return { storage, tables, keptPgliteDir: dataDir };
  } finally {
    try {
      await target?.close();
    } finally {
      try {
        await source?.close();
      } finally {
        release();
      }
    }
  }
}
