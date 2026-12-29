import type { OpenSiteStoreOptional, OpenSiteStoreRequired, SiteStore } from "#src/platform/site-dir/site-store";
export type { OpenSiteStoreOptional, OpenSiteStoreRequired, SiteStore, SiteStoreRole } from "#src/platform/site-dir/site-store";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { chatKernel, pgChatKernel } from "#src/platform/db/chat-kernel";
import { type ContentKernel, contentKernel } from "#src/platform/db/content-kernel";
import { closeSqliteConnection } from "#src/platform/db/kernel/drivers/sqlite";
import { openPostgresKernel } from "#src/platform/db/kernel/drivers/postgres";
import { type KyselyKernel } from "@jini-ai/db/kernel";
import { defaultPgliteSocketDir, PGLITE_SOCKET_FILE, startPgliteOwner, type PgliteOwner } from "#src/platform/db/kernel/drivers/pglite-owner";
import { openPgliteSocketKernel } from "#src/platform/db/kernel/drivers/pglite-socket";
import { migrateChatDatabase, migrateContentDatabase } from "#src/platform/db/migrations/index";
import { prepareContentStore } from "#src/platform/db/prepare-content-store";
import type { ContentDbSeedData } from "#src/platform/db/sqlite/content-db";
import { openSiteChatDb } from "#src/platform/db/sqlite/chat-db";
import { PGLITE_DATA_DIR_NAME } from "#src/platform/site-dir/layout";
import type { SiteStorage } from "#src/platform/site-dir/types";
import { resolveSiteStorage } from "#src/platform/site-dir/site-storage";
import { seededPosts, seededPresentation, seededWorkspace } from "../configuration/seed.js";
import { openSiteContentDb } from "./open-site-content-db.js";
import { runBootDataRepairs } from "./boot-data-repairs.js";
import { resolvePostgresConnectionString } from "./storage-secret.js";

/**
 * @file The composition root's one store opener: a site's storage choice (`resolveSiteStorage`) in,
 * the content and AI chat kernels every repo is built from out (R1 plan §0).
 *
 * - SQLite: `content.db` + `chat.db` in the site folder.
 * - Postgres (R1f): one database for both — content in `public`, AI chat in `ai_chat` (ADR-067) —
 *   through one node-postgres pool. The connection string comes from the site's sealed secret or
 *   its environment variable (`storage-secret.ts`, O3); both histories are migrated to head
 *   (`migrateContentDatabase`, `migrateChatDatabase`) and the content store prepared before the
 *   store is handed back. Every step is concurrency-safe (advisory locks), so the API process and
 *   the agent daemon may both run it.
 * - PGlite (R1f part 2): one embedded data dir, `<site>/pglite/`, same two schemas. The API process
 *   (`owner`) opens it and serves it on a private Unix socket (`startPgliteOwner`); every query,
 *   the owner's own included, goes through that socket with one connection
 *   (`openPgliteSocketKernel`). The agent daemon (`client`) never opens the data dir: it waits for
 *   the owner's socket, then connects the same way. The owner's socket path is always derived from
 *   the data dir; a client uses {@link PG_SOCKET_ENV} when set (the daemon supervisor passes the
 *   owner's), else the same derived path.
 * The journal (`ops/database-journal.db`) is not part of the store: it is SQLite on every kind.
 */

/** A PGlite site's data dir, inside the site folder (owned by `site-dir/layout.ts`). */
export { PGLITE_DATA_DIR_NAME };

/** The PGlite owner's socket file; the daemon supervisor hands the owner's to the daemon. */
export const PG_SOCKET_ENV = "TOVU_PG_SOCKET";

/** How long a PGlite client waits for its owner's socket by default. */
const PGLITE_CLIENT_WAIT_MS = 60_000;

/** A storage kind this build cannot open yet. */
export class StorageNotAvailableError extends Error {
  constructor({ message }: { message: string }) {
    super(message);
    this.name = "StorageNotAvailableError";
  }
}

/**
 * Opens the site's store: on SQLite, `content.db` (open → recover → migrate → prepare, unless
 * `optional.db` is given) and `chat.db` beside it; on Postgres, see {@link openPostgresSiteStore}.
 *
 * @throws {StorageSecretError} (Postgres) when the connection string cannot be read.
 * @throws {StorageNotAvailableError} (PGlite client) when the owner's socket does not appear in time.
 * @throws {PgliteOwnerLockedError} (PGlite owner) when another live process owns the data dir.
 */
export async function openSiteStore(required: OpenSiteStoreRequired, optional: OpenSiteStoreOptional = {}): Promise<SiteStore> {
  const { storage } = required;
  if (storage.kind === "pglite") return openPgliteSiteStore({ storage, required }, optional);
  if (storage.kind === "postgres") return openPostgresSiteStore({ storage, required }, optional);
  const ownsDb = optional.db === undefined;
  const sqliteOptions = optional.sqliteOpen ? { open: optional.sqliteOpen } : {};
  const db = optional.db ?? (await openSiteContentDb({ dbPath: required.dbPath }, sqliteOptions));
  let chatDb: Awaited<ReturnType<typeof openSiteChatDb>>;
  try {
    chatDb = await openSiteChatDb({ filePath: required.chatDbPath }, sqliteOptions);
  } catch (err) {
    if (ownsDb) closeSqliteConnection({ source: db });
    throw err;
  }
  return {
    storage,
    content: contentKernel({ store: db }),
    chat: chatKernel({ store: chatDb }),
    sqliteDb: db,
    close: async () => {
      closeSqliteConnection({ source: chatDb });
      if (ownsDb) closeSqliteConnection({ source: db });
    },
  };
}

/**
 * Postgres: connection string (O3) → one pool → content history to head → chat history to head
 * (`ai_chat`) → watermark row + first-run demo seed. Closes the pool when any step fails.
 */
async function openPostgresSiteStore(
  { storage, required }: { storage: Extract<SiteStorage, { kind: "postgres" }>; required: OpenSiteStoreRequired },
  optional: OpenSiteStoreOptional
): Promise<SiteStore> {
  if (optional.db !== undefined) throw new Error("openSiteStore: a caller-supplied SQLite db cannot back a postgres site");
  const connectionString = await resolvePostgresConnectionString({ storage, siteDir: dirname(required.dbPath) }, optional);
  const base = openPostgresKernel<unknown>({ connectionString });
  return preparePgStore({ storage, base, close: () => base.close() }, optional);
}

/** Check before connecting so a stale startup cannot write into a retained source database. */
function assertPgliteStorageCurrent({ siteDir }: { siteDir: string }, _optional = {}): void {
  // The owner can acquire its lock after the mover has already switched the metadata to Postgres.
  if (resolveSiteStorage({ siteDir }).kind === "postgres") {
    throw new StorageNotAvailableError({ message: "Site storage moved to Postgres during startup. Restart to load the current storage settings." });
  }
}

/**
 * PGlite: owner = start serving `<site>/pglite/` on its socket, then connect to it like any client;
 * client = wait for the owner's socket, then connect. Both then run the same head-migrate + prepare
 * as Postgres (idempotent and lock-serialized, so whichever process gets there second finds nothing
 * to do). The owner stops serving when the store closes or any step fails.
 */
async function openPgliteSiteStore(
  { storage, required }: { storage: Extract<SiteStorage, { kind: "pglite" }>; required: OpenSiteStoreRequired },
  optional: OpenSiteStoreOptional
): Promise<SiteStore> {
  if (optional.db !== undefined) throw new Error("openSiteStore: a caller-supplied SQLite db cannot back a pglite site");
  const dataDir = join(dirname(required.dbPath), PGLITE_DATA_DIR_NAME);
  // The env is a client-only input. The owner always serves the socket derived from its own data
  // dir: it unlinks whatever sits at its socket path, which is only safe when that path is its own.
  const fromEnv = (optional.env ?? process.env)[PG_SOCKET_ENV]?.trim();
  let owner: PgliteOwner | undefined;
  if (required.role === "owner") owner = await startPgliteOwner({ dataDir }, { socketDir: defaultPgliteSocketDir({ dataDir }) });
  const socketPath = owner?.socketPath ?? (fromEnv || join(defaultPgliteSocketDir({ dataDir }), PGLITE_SOCKET_FILE));
  const stopOwner = async () => {
    await owner?.close();
  };
  try {
    if (owner === undefined) await waitForPgliteSocket({ socketPath }, { waitMs: optional.pgliteClientWaitMs });
    assertPgliteStorageCurrent({ siteDir: dirname(dataDir) });
  } catch (err) {
    await stopOwner();
    throw err;
  }
  const base = openPgliteSocketKernel<unknown>({ socketPath });
  const close = async () => {
    try {
      await base.close();
    } finally {
      await stopOwner();
    }
  };
  const store = await preparePgStore({ storage, base, close }, optional);
  return { ...store, pgliteSocketPath: socketPath };
}

/** Polls for the owner's socket file; the owner creates it only once it accepts connections. */
async function waitForPgliteSocket(
  required: { socketPath: string },
  optional: { waitMs?: number } = {}
): Promise<void> {
  const { socketPath } = required;
  const deadline = Date.now() + (optional.waitMs ?? PGLITE_CLIENT_WAIT_MS);
  while (!existsSync(socketPath)) {
    if (Date.now() >= deadline) {
      throw new StorageNotAvailableError({ message: `this site is stored on pglite and its owner (the site's API process) is not serving ${socketPath}; start the site, then retry` });
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * Postgres and PGlite alike: content history to head → chat history to head (`ai_chat`) → watermark
 * row + first-run demo seed (with `optional.afterSeed`, in one transaction) → stored-data repairs
 * (`boot-data-repairs.ts`), over one kernel. `close` runs when any step fails. Content migration notes are logged so archive warnings reach operators.
 */
async function preparePgStore(
  required: {
    storage: Exclude<SiteStorage, { kind: "sqlite" }>;
    base: KyselyKernel<unknown>;
    close: () => Promise<void>;
  },
  optional: Pick<OpenSiteStoreOptional, "seed" | "afterSeed"> = {}
): Promise<SiteStore> {
  const { storage, base, close } = required;
  const seed = optional.seed ?? { workspace: seededWorkspace, posts: seededPosts, presentation: seededPresentation };
  // The same connection(s), typed per history: the content tables here, the chat tables via `pgChatKernel`.
  const content = base as ContentKernel;
  try {
    const report = await migrateContentDatabase({ kernel: base });
    for (const note of report.notes) console.log(`[migrations] ${note}`);
    await migrateChatDatabase({ kernel: base });
    // One transaction: a new Postgres site's database outlives a failed init, so a part-committed
    // seed would get the retry refused as "already holds data".
    await content.transaction(async () => {
      await prepareContentStore({ kernel: content }, { seed });
      await optional.afterSeed?.({ kernel: content });
    });
    await runBootDataRepairs({ kernel: content });
  } catch (err) {
    await close();
    throw err;
  }
  return { storage, content, chat: pgChatKernel({ kernel: base }), close };
}
