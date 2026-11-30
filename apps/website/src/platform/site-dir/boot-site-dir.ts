import { createConsoleLogger } from "@jini-ai/core/primitives";
import { stripControlSequences } from "@jini-ai/core/text";
import type { BootSiteDirDeps } from "./ports.js";
import type { SiteStore } from "./site-store.js";
import type { SitesWorkspace } from "./sites-home.js";
import { resolveSiteDatabasePaths } from "./site-databases.js";
import fs from "node:fs";
import path from "node:path";
import { createNodeAtomicFilesystem, writeJsonFileAtomic } from "@jini-ai/platform/fs";
import type { AtomicFilesystemPort } from "@jini-ai/platform/fs";

import { contentKernel } from "../db/content-kernel.js";
import { closeSqliteConnection } from "../db/kernel/index.js";
import { prepareContentStore } from "../db/prepare-content-store.js";
import { type ContentDb, migrateSqliteContentFile, siteMigrationCopyPorts } from "../db/sqlite/content-db.js";
import { SiteCorruptError, SiteDirInvalidError } from "./errors.js";
import { completeKeyOnlySiteMeta } from "./key-only-site-meta.js";
import { readSiteDir } from "./read-site-dir.js";
import { resolveDirectoryTarget } from "@jini-ai/platform/fs";
import { resolveWorkspace } from "./resolve-workspace.js";
import { compareSchemaVersion, runtimeSchemaVersion } from "./schema-guard.js";
import { parseSiteStorage } from "./site-storage.js";
import type { ConfigJson, SiteMetaJson, SiteStorage } from "./types.js";

const consoleLogger = createConsoleLogger({ prefix: "" });

/**
 * @file SPEC-003 C-008 — `bootSiteDir`, `tovu serve`'s validate -> guard -> migrate+stamp ->
 * resolve orchestration (BR-05/BR-06).
 *
 * Purpose:
 * Owns BR-06's stamp-write-after-migrate ordering in one place (CIC U-002): the schema guard
 * (step 4) runs BEFORE the db is ever opened, so a newer-or-divergent site's `content.db` is
 * never touched (AC-06); the `.site-meta.json` stamp rewrite (step 5) happens only AFTER
 * `migrate()` has already returned successfully, both fields written together in one atomic
 * operation (U-002-B2/ORD1); workspace resolution (step 6) is the final gate before the caller
 * (`cli/commands/serve.ts`) binds a listener (U-002-ORD2).
 *
 * Architectural role:
 * `site-dir` domain logic. No dependency on `cli/**` or `express` — this function never binds a
 * port; that is `cli`'s job (BR-05 step 7 lives one layer up). Every fs/db path here is derived
 * from the ONE resolved `target` (INV-01, CIC U-004).
 */

export interface BootSiteDirRequired {
  deps: BootSiteDirDeps;
  dir: string;
}

export interface BootSiteDirOptions {
  /** Resolve this exact workspace id instead of the default (oldest) — `tovu serve --workspace <id>`. */
  workspaceId?: string;
  /** Shared user config is injectable for isolated app-data/site fixtures. */
  workspace?: SitesWorkspace;
  /** Atomic metadata effects; defaults to the native filesystem, with Jini owning replacement. */
  metadataFilesystem?: AtomicFilesystemPort;
}

interface BootSiteDirResultBase {
  workspaceId: string;
  config: ConfigJson;
}

/** A SQLite site: the one open, migrated `content.db` handle. */
export interface SqliteSiteDirBoot extends BootSiteDirResultBase {
  storage: Extract<SiteStorage, { kind: "sqlite" }>;
  db: ContentDb;
  store?: undefined;
}

/** A Postgres/PGlite site (`.site-meta.json` `storage`): the store `openSiteStore` opened, at head. */
export interface StoreSiteDirBoot extends BootSiteDirResultBase {
  storage: Exclude<SiteStorage, { kind: "sqlite" }>;
  store: SiteStore;
  db?: undefined;
}

export type BootSiteDirResult = SqliteSiteDirBoot | StoreSiteDirBoot;

/**
 * Closes what {@link bootSiteDir} opened. `composed` is the store `createSiteRouteDeps` handed to
 * `onStoreOpened` when the composition got that far: closing it stops the composition's sweeps
 * (guest-chat, submission-IP retention; waiting for a pass in flight) and then closes `boot.store`
 * (Postgres/PGlite) or the `chat.db` the composition opened beside `content.db` (SQLite). Without
 * it, `boot.store` is closed directly. SQLite's borrowed `content.db` closes LAST, and even when
 * that close rejects: closing it first left a sweep batch still in flight on a closed connection.
 */
export async function closeSiteDirBoot(boot: BootSiteDirResult, { composed }: { composed?: Pick<SiteStore, "close"> } = {}): Promise<void> {
  try {
    const store = composed ?? boot.store;
    if (store !== undefined) await store.close();
  } finally {
    if (boot.db !== undefined) closeSqliteConnection({ source: boot.db });
  }
}

/**
 * Validate, guard, migrate, stamp, and resolve the workspace for `serve` (BR-05).
 *
 * @param required.dir - the install dir path; resolved once (CIC U-004) into `target`.
 * @param required.deps - host-owned repairs, store opening and vault normalization.
 * @param options.workspaceId - when supplied, resolve exactly this workspace id instead of the
 *   default (oldest) — threaded from `tovu serve --workspace <id>`.
 * @returns (as a promise; every failure below is a rejection) `{ storage, db | store, workspaceId,
 *   config }` — on SQLite `db` is the one open, migrated content.db handle; on Postgres/PGlite
 *   (`.site-meta.json` `storage`) `store` is the one opened store (see {@link bootStoreSiteDir}).
 *   `cli/commands/serve.ts` passes either straight to `createSiteRouteDeps`'s `overrides` (no
 *   second db is ever opened for the same boot).
 * @throws {SiteDirInvalidError} `config.json`/`.site-meta.json` invalid (via `readSiteDir`), a
 *   key-only `.site-meta.json` that cannot be completed (`key-only-site-meta.ts`), or `content.db`
 *   missing entirely.
 * @throws {SiteNewerThanRuntimeError} the site's schema is newer than, or diverges from, this
 *   runtime's (BR-05 step 4) — thrown BEFORE the db is opened, so it is never written (AC-06).
 * @throws {SiteCorruptError} `content.db` is unreadable/locked/corrupt (EC-05, RT-002), or the
 *   workspace table has zero rows (BR-05 step 6, via `resolveWorkspace`).
 * @throws {ValidationError} `options.workspaceId` was supplied but matches no workspace row.
 * @complexity Bounded — one db open+migrate, at most one atomic stamp rewrite, one workspace
 *   SELECT per call; not a function of any caller-controlled collection.
 * @overallScore 100
 */
export async function bootSiteDir(required: BootSiteDirRequired, options: BootSiteDirOptions = {}): Promise<BootSiteDirResult> {
  const { dir, deps } = required;
  const target = resolveDirectoryTarget({ dirArg: dir });
  // A dev site's `.site-meta.json` may hold only its site-key fields (`npm run dev` mints that
  // shape); complete it from the db first, or `readSiteDir` refuses a site that serves fine in dev.
  // Every folder boot (`serve`, `export`, `plugin install`, the desktop) comes through here.
  await completeKeyOnlySiteMeta({ dir: target });

  // BR-05 steps 1-2: dir/config/meta validation (SiteDirInvalidError).
  const { config, meta } = readSiteDir({ dir: target });
  const storage = parseSiteStorage({ value: meta.storage });
  if (storage.kind !== "sqlite") return bootStoreSiteDir({ deps, target, storage, config, meta }, options);
  const dbPath = resolveSiteDatabasePaths({ dir: target, siteId: meta.siteId }, { workspace: options.workspace }).contentDbPath;
  if (!fs.existsSync(dbPath)) {
    throw new SiteDirInvalidError({ message: `bootSiteDir: content.db is missing at ${dbPath}` });
  }

  // BR-05 step 4: schema guard, BEFORE the db is ever opened — a newer-or-divergent site's
  // content.db must never be written (AC-06), so this must not be reordered after the open below.
  const decision = compareSchemaVersion({ schemaVersion: meta.schemaVersion, schemaTag: meta.schemaTag });

  // BR-05 step 3 (continued): the host restores interrupted dataModule snapshots BEFORE the
  // runner migrates (a copy in `ops/` first when pending). A later lifecycle scan is too late.
  let db: ContentDb;
  try {
    db = await deps.openRecoverableContentDb({ dbPath });
  } catch (err) {
    throw new SiteCorruptError({ message: `bootSiteDir: content.db at ${dbPath} could not be opened or recovered: ${(err as Error).message}` });
  }

  try {
    await prepareSqliteSiteBoot({ deps, db, dbPath, target, decision, meta }, options);

    // BR-05 step 6 / CIC U-002-ORD2: workspace resolution is the final gate before the caller
    // may bind a listener — this must run AFTER the stamp write above, not before.
    const workspace = await resolveWorkspace({ kernel: contentKernel({ store: db }) }, { workspaceId: options.workspaceId });

    // Folder-only consumers (export/plugin operations) also need normalized credential payloads.
    await deps.normalizeSiteVaultAtBoot({ kernel: contentKernel({ store: db }), workspaceId: workspace.id, siteDir: target,
      clock: { nowMs: () => Date.now() } });

    // EC-07: an unrecognized templateId is provenance-only — warn, never block serving.
    warnSiteTemplateProvenance({ templateId: meta.templateId, target });

    return { storage, db, workspaceId: workspace.id, config };
  } catch (err) {
    closeSqliteConnection({ source: db });
    throw err;
  }
}

/** Migrate, prepare and stamp the opened SQLite site before resolving a workspace. */
async function prepareSqliteSiteBoot(
  { deps, db, dbPath, target, decision, meta }: {
    deps: BootSiteDirDeps; db: ContentDb; dbPath: string; target: string;
    decision: "migrate" | "compatible"; meta: SiteMetaJson;
  },
  options: BootSiteDirOptions = {},
): Promise<void> {
  await migrateSqliteContentFile({ db, filePath: dbPath, ...siteMigrationCopyPorts({ filePath: dbPath }) });

  // The watermark singleton row every content store carries.
  await prepareContentStore({ kernel: contentKernel({ store: db }) });
  // The stored-data repairs every other store opener runs. The CLI hands this handle to the
  // composition as `overrides.db`, which skips `openSiteContentDb` (where SQLite runs them), so
  // without this `tovu serve <dir>`/`tovu export <dir>` never repaired a SQLite install.
  await deps.runBootDataRepairs({ kernel: contentKernel({ store: db }) });

  // BR-05 step 5 / BR-06 / CIC U-002-B2/ORD1: the stamp rewrite happens ONLY when a migration
  // was actually needed, both fields together, in one atomic operation, and only AFTER
  // `migrateSqliteContentFile` above has returned successfully.
  if (decision === "migrate") {
    const runtime = runtimeSchemaVersion();
    const updatedMeta: SiteMetaJson = { ...meta, schemaVersion: runtime.index, schemaTag: runtime.tag };
    writeJsonFileAtomic({ filePath: path.join(target, ".site-meta.json"), data: updatedMeta, fs: options.metadataFilesystem ?? createNodeAtomicFilesystem({}, {}) }, {});
  }
}

/**
 * The Postgres/PGlite arm of {@link bootSiteDir}: `openSiteStore` (connection secret → migrations
 * to head → prepared store), then the same workspace gate. The SQLite schema guard and its
 * `.site-meta.json` stamp are skipped: they describe `content.db`'s legacy chain, and a Postgres
 * store's own history is its migration ledger, which the runner checks while it opens.
 *
 * @throws whatever `openSiteStore` throws (`StorageSecretError`, `PgliteOwnerLockedError` when the
 *   PGlite data dir is already served, a migration failure); `resolveWorkspace`'s errors. The store is
 *   closed before any rejection.
 */
async function bootStoreSiteDir(
  required: { deps: BootSiteDirDeps; target: string; storage: StoreSiteDirBoot["storage"]; config: ConfigJson; meta: SiteMetaJson },
  options: BootSiteDirOptions = {}
): Promise<StoreSiteDirBoot> {
  const { deps, target, storage, config, meta } = required;
  const store = await deps.openSiteStore({
    storage,
    dbPath: path.join(target, "content.db"),
    chatDbPath: path.join(target, "chat.db"),
    role: "owner",
  });
  try {
    const workspace = await resolveWorkspace({ kernel: store.content }, { workspaceId: options.workspaceId });
    await deps.normalizeSiteVaultAtBoot({ kernel: store.content, workspaceId: workspace.id, siteDir: target,
      clock: { nowMs: () => Date.now() } });
    warnSiteTemplateProvenance({ templateId: meta.templateId, target });
    return { storage, store, workspaceId: workspace.id, config };
  } catch (err) {
    await store.close();
    throw err;
  }
}

/** EC-07 / SEC-003-05: provenance is diagnostic only, including on store-backed sites. */
function warnSiteTemplateProvenance({ templateId, target }: { templateId: string; target: string }, _optional = {}): void {
  if (templateId === "starter") return;
  // Quote before Jini's control filter: CR/LF/tab must render literally, not forge log lines.
  // Apply the same boundary to the resolved path, whose filename bytes can also be untrusted.
  const templateLabel = stripControlSequences({ text: JSON.stringify(templateId) });
  const targetLabel = stripControlSequences({ text: JSON.stringify(target) });
  consoleLogger.warn({ message: `bootSiteDir: unrecognized .site-meta.json templateId ${templateLabel} at ${targetLabel} — proceeding (provenance only)` });
}
