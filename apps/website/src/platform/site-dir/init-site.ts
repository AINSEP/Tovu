import type { InitSiteDeps } from "./ports.js";
import type { InitSiteResult } from "@jini-ai/core/contracts/site/platform-site-dir";
import { resolveSiteDatabasePaths } from "./site-databases.js";
import { createSitesWorkspace, type SitesWorkspace } from "./sites-home.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
/**
 * SPEC-003 — the shared atomic JSON-write helper for the install-dir domain is `@jini-ai/platform/fs`.
 *
 * Purpose:
 * state.spec.md §7: "Atomicity: JSON files are written via temp-file + rename (best-effort
 * atomic on POSIX)." This file was the last production caller of the site-dir wrapper
 * (`.site-meta.json`'s initial write) — historically also `boot-site-dir.ts` (CIC U-002-B2's
 * `schemaVersion`+`schemaTag` stamp rewrite, which must land both fields in one atomic operation,
 * never a torn partial write); every site-dir writer now binds `@jini-ai/platform/fs`'s `writeFileAtomic` /
 * `writeJsonFileAtomic` directly with `createNodeAtomicFilesystem`. The wrapper (and its
 * unit test) were deleted once this file did the same (P9K D04, BX-29).
 *
 * Permissions (2026-09-05 site-dir env perms audit, F1): the rename target's mode is preserved
 * across an overwrite, and a brand-new file defaults to `0600` — never the loose
 * `0666 & ~umask` `fs.writeFileSync` gives an unmoded write. See the owner's `writeFileAtomic` doc.
 */
import { createNodeAtomicFilesystem, writeJsonFileAtomic } from "@jini-ai/platform/fs";
import type { AtomicFilesystemPort } from "@jini-ai/platform/fs";

import { contentKernel } from "../db/content-kernel.js";
import { closeSqliteConnection, sqliteKernel } from "../db/kernel/drivers/sqlite.js";
import { openPostgresKernel } from "../db/kernel/drivers/postgres.js";
import { migrateContentDatabase } from "../db/migrations/index.js";
import { prepareContentStore } from "../db/prepare-content-store.js";
import { openSqliteContentConnection } from "../db/sqlite/content-db.js";
import { seedSiteThemes } from "./seed-site-themes.js";
import { InitDirNotEmptyError, InternalError, ValidationError } from "./errors.js";
import { stockThemesDir } from "./product-root.js";
import { readTemplate, type ReadTemplateOptional } from "./read-template.js";
import { resolveDirectoryTarget } from "@jini-ai/platform/fs";
import { runtimeSchemaVersion } from "./schema-guard.js";
import type { ConfigJson, SiteMetaJson, SiteStorage } from "./types.js";
import type { ContentDbSeedData } from "../db/sqlite/content-db.js";
import { nonEmptyTables } from "#src/platform/db/site-store-copy";
import { resolveNewSiteAdminPassword } from "./new-site-owner.js";

/**
 * @file SPEC-003 C-007 — `initSite`, `tovu init`'s full orchestration.
 *
 * Purpose:
 * Create a complete install dir from the starter template, per BR-01's 8-step ordering, with
 * INV-02's commit-marker discipline (CIC U-003) and INV-01's path-containment discipline (CIC
 * U-004) both enforced structurally rather than left to caller discipline.
 *
 * Cleanup design (CIC U-003-B1/B2/B3, U-003-ORD1): a `wroteAnything` flag is set to `true` only
 * AFTER each mutating step actually succeeds (never before attempting it). On failure, cleanup is
 * attempted ONLY if something was actually written — an immediate failure before any write (e.g.
 * a pre-existing, permission-locked EMPTY target where even the first subdirectory create is
 * denied) leaves a pre-existing target exactly as the operator left it, never attempting to
 * remove a directory this call did not itself populate. Once anything has been written, cleanup
 * removes the ENTIRE target (including the directory node itself, even if it pre-existed) — INV-02
 * defines "no partial install dir survives", not "no partial install dir survives unless an
 * operator's own empty directory happened to be the target." If that removal itself fails (e.g. a
 * read-only grandparent blocking the final directory-entry removal), the surfaced error names the
 * partial directory's path rather than swallowing the cleanup failure silently (U-003-B3).
 *
 * Architectural role:
 * `site-dir` domain logic. No dependency on `cli/**` or `express`. Every fs write in this file is
 * derived from the ONE `target` variable `resolveDirectoryTarget` returns — never re-derived
 * from the raw `dir` argument (INV-01, CIC U-004-B1).
 */

/**
 * Plain, empty-on-init placeholder dirs. `themes` is deliberately NOT here: it is SEEDED (real
 * stock content copied in via `seedSiteThemes()`), not just `mkdirSync`'d empty — an empty
 * `themes/` immediately after init would be indistinguishable from "already seeded" to
 * `seedSiteThemes()`'s own (deliberately presence-only, contents-blind) check on the site's first
 * `tovu serve`, permanently bricking every fresh site's theme list. See step 4b below.
 */
const SUBDIRS = ["uploads", "plugins", "overrides"] as const;
const MAX_NAME_LENGTH = 200;

export interface InitSiteRequired {
  deps: InitSiteDeps;
  dir: string;
  /** Explicit new owner password; omission means tovu-dev, independently of process env. */
  adminPassword?: string;
  /**
   * Site display name; defaults to the target directory's basename (BR-03). Kept in the SAME
   * input object (not a separate options parameter) to match Contract Map C-007's Inputs shape
   * (`{ dir: string; name?: string }`) and the certified test suite's call sites verbatim —
   * a deliberate deviation from this codebase's default `func(required, options)` convention,
   * justified by the certified Contract Map being the binding shape for this exported function.
   */
  name?: string;
  /**
   * Where the site keeps its data (R1f "hidden creation"): only `tovu init --storage` sets it; the
   * admin's create-site flow and the sites MCP tools never do. Default SQLite.
   */
  storage?: SiteStorage;
  /** A `postgres` site with `secretRef: "site"`: the connection string init seals into the site folder. */
  connectionString?: string;
}

/** Site creation after the embedding host has bound its operations. */
export type InitSitePort = (required: Omit<InitSiteRequired, "deps">, optional?: InitSiteOptions) => Promise<InitSiteResult>;

/**
 * BR-03: `--name` (trimmed) when provided, else the target directory's basename. A
 * provided-but-empty name is VALIDATION, not a fall-through (EC-06).
 *
 * Exported (2026-09-05) — `duplicate-site.ts` needs the IDENTICAL display-name rule for its own
 * `name?` parameter (same shape as this function's own `required.name`), and a second copy of a
 * validation rule is exactly the kind of drift risk this codebase's own `RAW_SQL_MANAGED_TABLES`/
 * `declaredShape()` precedents (`db/migration/manifest.ts`) exist to avoid.
 */
export function resolveSiteName({ target, name }: { target: string; name: string | undefined }, _optional = {}): string {
  if (name === undefined) return path.basename(target);
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH) {
    throw new ValidationError({ message: `initSite: --name must be 1..${MAX_NAME_LENGTH} chars after trim` });
  }
  return trimmed;
}

/**
 * CIC U-003 cleanup-then-rethrow, split out of `initSite`'s own `catch` so that nested branching
 * doesn't compound `initSite`'s cognitive complexity. Always throws (never returns) — see
 * `initSite`'s own doc for the full cleanup-on-failure contract this implements (U-003-B1/B2/B3,
 * EC-10, RT-003).
 */
export function cleanupAndRethrow({ err, target, wroteAnything }: { err: unknown; target: string; wroteAnything: boolean }, _optional = {}): never {
  if (wroteAnything) {
    try {
      fs.rmSync(target, { recursive: true, force: false });
    } catch (cleanupErr) {
      // CIC U-003-B3 / EC-10 / RT-003: the cleanup failure itself must name the partial dir
      // rather than being swallowed silently — the commit marker was never reached, so `serve`
      // still refuses this dir (INV-02 holds), but an operator needs to know manual removal is
      // required.
      throw new InternalError(
        { message: `initSite: cleanup failed after a mid-flight error — manual removal required at ${target}: ${(cleanupErr as Error).message}` }
      );
    }
  }
  if (err instanceof Error && err.name === "AbortError") throw err;
  if (err instanceof ValidationError || err instanceof InitDirNotEmptyError || err instanceof InternalError) {
    throw err;
  }
  throw new InternalError({ message: `initSite: failed while creating ${target}: ${(err as Error).message}` });
}

/** The directory of a SQLite content DB placed outside the new site folder, which cleanup must
 * remove separately; `undefined` when the DB lives inside the folder or storage is not SQLite.
 * @complexity O(path length). */
export function externalContentDbDir({ target, storage, contentDbPath }: { target: string; storage: { kind: string }; contentDbPath: string }, _optional: Record<string, never> = {}): string | undefined {
  return storage.kind === "sqlite" && !contentDbPath.startsWith(target + path.sep) ? path.dirname(contentDbPath) : undefined;
}

/** Undoes a partly created site (the external DB dir only if this run created it), then rethrows.
 * @complexity O(entries removed) for filesystem cleanup. */
export function cleanupFailedSite({ err, target, externalDbDir, progress }: { err: unknown; target: string; externalDbDir: string | undefined; progress: SiteCreateProgress }, _optional: Record<string, never> = {}): never {
  if (externalDbDir && progress.createdExternalDbDir) fs.rmSync(externalDbDir, { recursive: true, force: true });
  return cleanupAndRethrow({ err, target, wroteAnything: progress.wroteAnything });
}

/**
 * BR-01 step 2 (EC-01/EC-02/AC-04): target must be absent, or an empty directory, with an existing
 * parent.
 *
 * Exported (2026-09-05) — `duplicateSite` reuses this verbatim for its own target-dir refusal
 * rather than a second "is this a valid init target" implementation (the dispatch that requested
 * `duplicateSite` explicitly named `InitDirNotEmptyError` as established precedent to reuse, not
 * reinvent).
 */
export function validateInitTarget({ target }: { target: string }, _optional = {}): void {
  let stat: fs.Stats | undefined;
  try {
    stat = fs.statSync(target);
  } catch {
    stat = undefined;
  }

  if (stat === undefined) {
    if (!fs.existsSync(path.dirname(target))) {
      // behavior.spec.md §4: "Init target depth: parent directory must exist" — no recursive
      // `mkdir -p` of arbitrary ancestors (a typo guard), enforced in the same error class as an
      // occupied target.
      throw new InitDirNotEmptyError(
        { message: `initSite: the parent directory of ${target} does not exist (no recursive creation of arbitrary ancestors)` }
      );
    }
    return; // absent, parent exists — a valid init target (EC-01 "absent" branch).
  }
  if (!stat.isDirectory()) {
    throw new InitDirNotEmptyError({ message: `initSite: ${target} exists and is not a directory (EC-02)` });
  }
  if (fs.readdirSync(target).length > 0) {
    throw new InitDirNotEmptyError({ message: `initSite: ${target} exists and is not an empty directory (AC-04)` });
  }
}

export interface InitSiteRestorePort {
  readonly signal?: AbortSignal;
  /** Trusted caller only: verified restoration runs before owner seeding and the final marker. */
  restore(required: { dir: string; dbPath: string; siteId: string }, optional?: Record<string, never>): Promise<void>;
}

/**
 * Create a complete install dir from the starter template (BR-01).
 *
 * @param required.dir - the install dir path; resolved once (path/symlink containment, CIC
 *   U-004) into the single `target` every write below derives from.
 * @param required.deps - host-owned repairs, store opening and connection-string sealing.
 * @param required.name - site display name; defaults to the target directory's basename (BR-03).
 * @param options.withSampleContent - Explicit demo/fixture opt-in; default creation has no entries.
 * @param options.workspace - Site catalog and database placement; defaults to the host workspace.
 * @param options.filesystem - Atomic filesystem port for config and metadata writes; defaults to Node.
 * @returns `{ siteId, dir }` — `dir` is the RESOLVED target path.
 * @throws {ValidationError} an invalid `--name` (EC-06, behavior.spec.md §4) — nothing created.
 * @throws {InitDirNotEmptyError} the target is occupied (file or non-empty dir, AC-04/EC-01/EC-02)
 *   or its parent is missing — nothing created.
 * @throws {InternalError} a corrupt template (BR-01 step 3, nothing created yet), or any fs/db
 *   failure during steps 4-7 (after best-effort cleanup per CIC U-003).
 * @complexity Bounded per fs/db operation count (3 plain subdirs, 2 JSON writes, one db
 *   open+migrate+seed) — never a function of caller-controlled input size — PLUS one
 *   `seedSiteThemes()` call whose own cost is O(bytes in the stock themes tree), a fixed,
 *   caller-independent size (see that function's own `@complexity`).
 * @overallScore 100
 */
export async function initSite(required: InitSiteRequired, options: InitSiteOptions = {}): Promise<InitSiteResult> {
  const { dir, name, deps } = required;
  assertVerifiedImportInput(required, options);
  const adminPassword = resolveNewSiteAdminPassword(required);
  const target = resolveDirectoryTarget({ dirArg: dir });

  const resolvedName = resolveSiteName({ target, name }); // step 1 (VALIDATION) — before any target/fs check.
  const storage = required.storage ?? { kind: "sqlite" };
  const postgres = validateStorageInput({ storage, connectionString: required.connectionString }); // step 1 too.
  validateInitTarget({ target }); // step 2 (INIT_DIR_NOT_EMPTY).
  const { template, seed } = readTemplate({ templateId: "starter" }, options); // step 3 (INTERNAL) — nothing created yet.

  const siteId = randomUUID();
  const workspace = options.workspace ?? createSitesWorkspace({});
  const dbPaths = resolveSiteDatabasePaths({ dir: target, siteId }, { workspace, placement: workspace.config({}).databases });
  const externalDbDir = externalContentDbDir({ target, storage, contentDbPath: dbPaths.contentDbPath });
  const site: NewSite = { deps, target, siteId, createdAt: new Date().toISOString(), resolvedName, storage, postgres, template, seed, adminPassword, dbPath: dbPaths.contentDbPath, externalDbDir };
  const progress: SiteCreateProgress = { wroteAnything: false, createdExternalDbDir: false };

  try {
    await createSiteContents({ site, options, progress });
    return { siteId, dir: target };
  } catch (err) {
    return cleanupFailedSite({ err, target, externalDbDir, progress });
  }
}

export type InitSiteOptions = ReadTemplateOptional & {
  workspace?: SitesWorkspace;
  filesystem?: AtomicFilesystemPort;
  verifiedRestore?: InitSiteRestorePort;
  onAllocated?: (required: InitSiteResult & { dbPath: string }, optional?: Record<string, never>) => void;
  /** The zone recorded as the site's creation zone (Bug D); defaults to this process's own zone. */
  detectTimeZone?: () => string;
};

const detectProcessTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Everything `initSite` resolved before its first write; every path derives from `target` or the allocated database path. */
interface NewSite {
  deps: InitSiteDeps;
  target: string;
  siteId: string;
  createdAt: string;
  resolvedName: string;
  storage: SiteStorage;
  postgres: PostgresTarget | undefined;
  template: ReturnType<typeof readTemplate>["template"];
  seed: ContentDbSeedData;
  adminPassword: string;
  dbPath: string;
  externalDbDir: string | undefined;
}

/** CIC U-003 cleanup facts shared by `initSite` and `duplicateSite`, set only after the recorded write succeeded. */
export interface SiteCreateProgress {
  wroteAnything: boolean;
  createdExternalDbDir: boolean;
}

/** Imported sites must never inherit either the default password or process credentials.
 * @throws {ValidationError} a verified import without an explicit owner password or with non-SQLite storage.
 */
function assertVerifiedImportInput(required: InitSiteRequired, { verifiedRestore }: Pick<InitSiteOptions, "verifiedRestore">): void {
  if (!verifiedRestore) return;
  if (required.adminPassword === undefined || (required.storage && required.storage.kind !== "sqlite")) throw new ValidationError({ message: "Verified import requires an explicit owner password and SQLite storage." });
}

/**
 * BR-01 steps 3b-8 in order, ending with the commit marker. Updates `progress` after each write so
 * the caller's cleanup removes only what this call created.
 * @complexity Bounded per fs/db operation count plus one stock-themes copy (see `initSite`).
 */
async function createSiteContents({ site, options, progress }: { site: NewSite; options: InitSiteOptions; progress: SiteCreateProgress }, _optional = {}): Promise<void> {
  const { target, siteId, externalDbDir } = site;
  // Step 3b: a Postgres database must be empty, checked before anything is created or sealed.
  await assertPostgresTargetEmpty({ postgres: site.postgres });

  if (externalDbDir && fs.existsSync(externalDbDir)) throw new InternalError({ message: `initSite: database target already exists at ${externalDbDir}` });

  // Journal the minted identity and BOTH storage locations before any site bytes exist.
  // Recovery must not guess an app-data path from settings that may change after a crash.
  options.onAllocated?.({ dir: target, siteId, dbPath: site.dbPath });

  createSiteFolders(site, progress);

  // Step 5: config.json write.
  // `timezone` (Bug D): post dates render in the site's zone; until the owner sets one, it is the
  // zone of the machine that created the site.
  const config: ConfigJson = { name: site.resolvedName, domain: null, port: null, timezone: (options.detectTimeZone ?? detectProcessTimeZone)() };
  writeJsonFileAtomic({ filePath: path.join(target, "config.json"), data: config, fs: siteFilesystem({ options }) }, {});

  // Steps 6-7: content.db create + migrate, then seed insertion on its kernel (see
  // read-template.ts's Known-Gap disclosure on why these two BR-01 steps are not independently
  // fault-isolable at the fs level).
  // SQLite: built through the migration runner (ADR-066), so the file is born with the
  // `tovu_migrations` ledger at head and its first boot has nothing to adopt or back up; a new,
  // empty file has nothing to copy, so no backup path. chat.db is created by the first boot's
  // chat runner (`openSiteChatDb`), which takes no copy either.
  // PGlite/Postgres: the store is created (runner to head, content + ai_chat) and seeded instead.
  if (site.storage.kind === "sqlite") await createSqliteSiteStore({ site, options, progress });
  else await createPgSiteStore({ deps: site.deps, target, storage: site.storage, seed: site.seed, siteKeyId: siteId, postgres: site.postgres, adminPassword: site.adminPassword });

  // Step 8: .site-meta.json write — the commit marker, and the physically LAST write on
  // success (CIC U-003-ORD1), gated on every prior step having already succeeded.
  options.verifiedRestore?.signal?.throwIfAborted();
  writeJsonFileAtomic({ filePath: path.join(target, ".site-meta.json"), data: siteMeta(site), fs: siteFilesystem({ options }) }, {});
}

/** The injected atomic filesystem port, else the Node one (see `InitSiteOptions.filesystem`). */
function siteFilesystem({ options }: { options: Pick<InitSiteOptions, "filesystem"> }, _optional = {}): AtomicFilesystemPort {
  return options.filesystem ?? createNodeAtomicFilesystem({}, {});
}

/** Step 4 (target + placeholder subdirectories) and step 4b (seeded themes). */
function createSiteFolders({ target, resolvedName }: Pick<NewSite, "target" | "resolvedName">, progress: SiteCreateProgress): void {
  // Step 4: directory + subdirectory creation.
  if (!fs.existsSync(target)) {
    fs.mkdirSync(target);
    progress.wroteAnything = true;
  }
  for (const sub of SUBDIRS) {
    fs.mkdirSync(path.join(target, sub));
    progress.wroteAnything = true;
  }

  // Step 4b: themes/ is SEEDED, not plain-`mkdir`'d — see `SUBDIRS`'s own doc for why an empty
  // placeholder here would brick the site's first `tovu serve`. A seed failure is a real init
  // failure, same as any other step-4 sub-step (CIC U-003) — nothing here swallows it.
  seedSiteThemes({ stockDir: stockThemesDir(), siteThemesDir: path.join(target, "themes"), siteRoot: target }, { siteName: resolvedName });
  progress.wroteAnything = true;
}

/** Steps 6-7 for SQLite: create (or, for a verified import, restore) content.db, migrate it, repair and seed its owner. */
async function createSqliteSiteStore(
  { site, options, progress }: { site: NewSite; options: Pick<InitSiteOptions, "verifiedRestore">; progress: SiteCreateProgress },
  _optional = {},
): Promise<void> {
  const { deps, target, siteId, seed, adminPassword, dbPath, externalDbDir } = site;
  const { verifiedRestore } = options;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  progress.createdExternalDbDir = Boolean(externalDbDir);
  await verifiedRestore?.restore({ dir: target, dbPath, siteId });
  verifiedRestore?.signal?.throwIfAborted();
  const db = openSqliteContentConnection({ filePath: dbPath });
  try {
    await migrateContentDatabase({ kernel: sqliteKernel<unknown>({ source: db }) });
    if (!verifiedRestore) await prepareContentStore({ kernel: contentKernel({ store: db }) }, { seed });
    // A freshly initialized site must already carry current repair markers, so its first boot
    // does not mutate content.db merely to record a no-op repair. Older sites still repair on boot.
    await deps.runBootDataRepairs({ kernel: contentKernel({ store: db }) });
    await deps.seedNewSiteOwner({ kernel: contentKernel({ store: db }), seed, adminPassword });
    verifiedRestore?.signal?.throwIfAborted();
  } finally {
    closeSqliteConnection({ source: db });
  }
}

/** The commit marker's contents (step 8). */
function siteMeta({ siteId, template, createdAt, storage }: NewSite): SiteMetaJson {
  const runtime = runtimeSchemaVersion();
  return {
    siteId,
    templateId: template.id,
    templateVersion: template.version,
    schemaVersion: runtime.index,
    schemaTag: runtime.tag,
    createdAt,
    // Site-key plan §A.4: a brand-new site's key file is named after its own siteId — explicit
    // here rather than left for `resolveSiteKeyId`'s siteId fallback to infer, so the intent is
    // visible in the file itself and a future `duplicateSite` always has a real value to carry
    // forward (see that function's own `siteKeyId ?? siteId` carry-over).
    siteKeyId: siteId,
    // Written explicitly (absent also means SQLite) so the choice is visible in the file.
    storage,
  };
}

/** The Postgres database a new site will use, as validated before anything is created. */
interface PostgresTarget {
  /** The connection string exactly as given (sealed) or as read from the named variable. */
  url: string;
  /** True when init seals `url` into the site folder (`secretRef: "site"`). */
  sealed: boolean;
}

/**
 * `storage` + `connectionString` agree, checked before anything is created: a sealed Postgres site
 * needs its connection string, an env-named one needs that variable set, and nothing else takes one.
 *
 * @returns The validated Postgres target, or undefined for SQLite/PGlite storage.
 * @throws {ValidationError} naming the missing or extra input (never the connection string).
 */
function validateStorageInput({ storage, connectionString }: { storage: SiteStorage; connectionString: string | undefined }, _optional = {}): PostgresTarget | undefined {
  if (storage.kind !== "postgres") {
    assertNoConnectionString({ storage, connectionString });
    return undefined;
  }
  if (storage.secretRef === "site") {
    if (connectionString === undefined || connectionString.trim() === "") throw new ValidationError({ message: "initSite: a postgres site sealed in its folder needs its connection string" });
    return { url: connectionString, sealed: true };
  }
  assertNoConnectionString({ storage, connectionString });
  return { url: requiredEnvConnectionString(storage.secretRef), sealed: false };
}

/** @throws {ValidationError} when a storage that keeps no sealed secret is handed a connection string. */
function assertNoConnectionString({ storage, connectionString }: { storage: SiteStorage; connectionString: string | undefined }, _optional = {}): void {
  if (connectionString !== undefined) throw new ValidationError({ message: `initSite: a ${storage.kind} site takes no connection string here` });
}

/** @throws {ValidationError} when the named variable is unset or blank (never echoing a value). */
function requiredEnvConnectionString({ env }: { env: string }): string {
  const value = process.env[env];
  if (value === undefined || value.trim() === "") {
    throw new ValidationError({ message: `initSite: the environment variable ${env} (the site's Postgres connection string) is not set` });
  }
  return value;
}

/**
 * A new Postgres site needs an empty database: refuses one where any non-ledger table in `public`
 * or `ai_chat` holds a row (`nonEmptyTables`, the storage move's own target check). Otherwise a
 * second `tovu init` against another site's database would mint a new site identity and key that
 * silently shares that site's content and cannot decrypt its credentials. Taking over an existing
 * database is a separate, explicit adopt step (not built yet). A PGlite site's data dir is new with
 * the folder, so it has nothing to check.
 *
 * @throws {ValidationError} naming up to five occupied tables (never the connection string).
 */
async function assertPostgresTargetEmpty({ postgres }: { postgres: PostgresTarget | undefined }, _optional = {}): Promise<void> {
  if (!postgres) return;
  const kernel = openPostgresKernel<unknown>({ connectionString: postgres.url.trim(), max: 1 });
  try {
    const occupied = await nonEmptyTables({ kernel });
    if (occupied.length === 0) return;
    const named = occupied.slice(0, 5).join(", ") + (occupied.length > 5 ? `, and ${occupied.length - 5} more` : "");
    throw new ValidationError(
      { message: `initSite: the Postgres database already holds data (${named}); a new site needs an empty database. ` +
        "Adopting an existing Tovu database into a new site folder is a separate step that is not available yet." }
    );
  } finally {
    await kernel.close();
  }
}

/**
 * A PGlite/Postgres site's store at init: seal the connection string when the site keeps it, then
 * open the store as its owner (PGlite: creates `<site>/pglite/`), which runs both migration
 * histories to head and seeds the template, and close it.
 */
async function createPgSiteStore(required: {
  deps: InitSiteDeps;
  adminPassword: string;
  target: string;
  storage: Exclude<SiteStorage, { kind: "sqlite" }>;
  seed: ContentDbSeedData;
  siteKeyId: string;
  postgres: PostgresTarget | undefined;
}): Promise<void> {
  const { deps, target, storage, seed, siteKeyId, postgres } = required;
  const sealed = postgres?.sealed
    ? await deps.sealConnectionStringForNewSite({ siteDir: target, siteKeyId, connectionString: postgres.url })
    : undefined;
  const store = await deps.openSiteStore(
    { storage, dbPath: path.join(target, "content.db"), chatDbPath: path.join(target, "chat.db"), role: "owner" },
    { seed, sealer: sealed?.sealer }
  );
  try {
    await deps.seedNewSiteOwner({ kernel: store.content, seed, adminPassword: required.adminPassword });
  } finally {
    await store.close();
  }
}
