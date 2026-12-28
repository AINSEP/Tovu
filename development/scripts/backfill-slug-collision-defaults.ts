/**
 * Reclassify confirmed legacy defaults in `posts.overrides_theme_page` from stored `false` to
 * `NULL` ("never decided"). Unreviewed values are preserved.
 *
 * ## Why this script exists
 *
 * The slug-collision-override column (2026-08-10) was `NOT NULL DEFAULT false` until the tri-state
 * migration (`drizzle/0039_slimy_doctor_doom.sql`, 2026-08-15) widened it to nullable. That migration
 * deliberately does not touch a single existing value — a stored `false` is ambiguous between two
 * different histories, and a schema migration has no way to tell them apart:
 *
 *   1. An author genuinely saw the admin editor's collision warning and explicitly chose "keep the
 *      theme page" (a real decision this script must never overwrite).
 *   2. The row was simply written by `createPost`/migration `0029`'s old `NOT NULL DEFAULT false`,
 *      and the author never saw a collision warning at all, because the post's slug has never
 *      matched any theme page this install has ever shipped (the admin checkbox only renders on an
 *      actual `hasSlugCollision`, `use-post-editor.hooks.ts`) — this is "never decided", and should
 *      read that way.
 *
 * This script recovers case 2 for rows confirmed as defaults from historical evidence, such as an
 * audited snapshot. Supply --confirmed-defaults with a JSON array of { id, workspaceId, slug, version }
 * records. With no confirmed rows the script leaves all values intact.
 *
 * It resolves the SAME theme catalog the production site resolver consults
 * (`server/routes/site/pages.ts:765`, `discoverAllBuiltInThemes({ dir: stockThemesDir() })` — the
 * exact call `server/runtime/composition/app.ts`'s composition root makes). The catalog is a check
 * on reviewed rows, since a theme or page may have been removed since the author's decision.
 * The script reclassifies only reviewed rows whose slug matches NO page in ANY of those themes,
 * at ANY tier the collision check applies to (`static`, the only tier
 * `theme.pages` is ever populated for — see `loadStaticTierAssets`'s own early return).
 *
 * A row IS a genuine collision candidate — and is deliberately left at `false`, untouched — the
 * moment its slug matches a page in even ONE locally-available static theme, even if that theme is
 * not the currently active one. The stored preference is not tied to a theme id (a known, separate,
 * pre-existing gap — see `pages.ts`'s own resolver doc). Compare against every theme currently on disk,
 * not just whichever theme happens to be active the moment this script runs.
 *
 * ## Not scoped per workspace, deliberately
 *
 * The theme catalog this script resolves is global — `discoverAllBuiltInThemes` scans one directory
 * (`stockThemesDir()`) with no per-workspace theme root anywhere in this codebase (grep-confirmed:
 * `discoverThemes` is only ever called against `stockThemesDir()` or a site's own themes root, never a
 * workspace-scoped path). So "every theme that workspace has" reduces to the same set for every
 * workspace, and this script queries `posts` across every `workspace_id` in one pass rather than
 * looping the `workspaces` table — looping would recompute the identical theme set on every
 * iteration for no safety benefit. If theme roots become workspace-scoped, this reasoning (and
 * this script) needs revisiting — the doc comment says so explicitly rather than silently going stale.
 *
 * ## Safety
 *
 * Dry-run by default; `--apply` is required to write. A `--db` that does not resolve to a real,
 * already-existing file (the default included) fails loudly via `resolveExistingDbPath` before
 * anything is opened — `openContentDb` creates-and-migrates on open, so a typo'd path used to open
 * (and migrate) a brand-new empty database and report "0 row(s) would be reclassified" instead of
 * the real problem. A dry run itself opens strictly read-only (`openContentDbReadOnly`), so unlike
 * an ordinary `openContentDb` open it never migrates the schema either — only `--apply` with confirmed rows does.
 *
 * A whole-file online-backup restore point (`@jini-ai/db`'s `SqliteDbOpsAdapter`, same mechanism
 * `convert-legacy-doc-pages-to-html.ts` already uses) is captured immediately before the first write
 * in an `--apply` run.
 *
 * Idempotent: only rows currently `overrides_theme_page = 0` (SQL false) are ever selected. A row
 * this script reclassifies becomes `NULL` and is excluded from every later run's own `WHERE` clause;
 * a row this script leaves alone is re-evaluated identically next run and reaches the same "still a
 * collision candidate, still left alone" conclusion. A second run over an already-processed database
 * therefore changes nothing.
 *
 * Usage:
 *   npx tsx development/scripts/backfill-slug-collision-defaults.ts               (dry run)
 *   npx tsx development/scripts/backfill-slug-collision-defaults.ts --confirmed-defaults review.json --apply
 *   npx tsx development/scripts/backfill-slug-collision-defaults.ts --db <path> --confirmed-defaults review.json --apply
 *
 * Every candidate row is either reclassified or deliberately left alone. There is no "wrong shape"
 * row class the way `convert-legacy-doc-pages-to-html.ts` has (this script's WHERE clause already
 * excludes anything that isn't a plain stored `false`). Rows must still match the reviewed workspace,
 * slug, revision and false value at write time.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import { openContentDb, openContentDbReadOnly, type ContentDb } from "../../apps/website/src/platform/db/sqlite/content-db.js";
import { SqliteDbOpsAdapter } from "../../apps/website/src/platform/db/sqlite/db-ops.js";
import { processCopyCoordinator } from "../../apps/website/src/platform/db/sqlite/copy-coordinator.js";
import { stockThemesDir } from "../../apps/website/src/platform/site-dir/product-root.js";
import { discoverAllBuiltInThemes } from "../../apps/website/src/features/theme/index.js";
import { resolveExistingDbPath } from "./backfill-db-path.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

interface Args {
  readonly dbPath: string;
  readonly apply: boolean;
  readonly confirmedDefaultsPath?: string;
}

function parseArgs(argv: readonly string[]): Args {
  const dbFlag = argv.indexOf("--db");
  const confirmedFlag = argv.indexOf("--confirmed-defaults");
  const confirmedDefaultsPath = confirmedFlag < 0 ? undefined : argv[confirmedFlag + 1];
  // Refuse a truncated flag instead of reporting an empty review as a successful run.
  if (confirmedFlag >= 0 && (!confirmedDefaultsPath || confirmedDefaultsPath.startsWith("--"))) {
    throw new Error("--confirmed-defaults needs a path to a reviewed JSON file.");
  }
  return {
    dbPath: dbFlag === -1 ? path.join(REPO_ROOT, "infra", "content.db") : path.resolve(argv[dbFlag + 1]),
    apply: argv.includes("--apply"),
    ...(confirmedDefaultsPath && { confirmedDefaultsPath }),
  };
}

/**
 * Every slug that could plausibly have triggered the admin editor's collision checkbox, across every
 * locally-available theme — the union of `theme.pages` keys for every STATIC-tier discovered theme,
 * minus `"index"` (never itself a collision target — mirrors `pages.ts:765`'s own `slug !== "index"`
 * gate exactly, so this script's notion of "could collide" matches the live resolver's, not a looser
 * or stricter approximation of it). Non-static tiers never populate `theme.pages` at all
 * (`loadStaticTierAssets` early-returns `NO_STATIC_TIER_ASSETS` for any other tier), so filtering on
 * tier here is belt-and-suspenders, not load-bearing — included for the same reason the resolver
 * itself states the check explicitly rather than relying on `pages` happening to be empty.
 *
 * Deliberately includes themes regardless of `DiscoveredTheme.status` ("valid" vs "invalid"): a theme
 * that loaded fine when an author made their decision and only later became invalid (e.g. a page file
 * removed) must not make this script forget that decision was ever reachable.
 *
 * @complexity O(t + p) — t discovered themes, p total page entries across all of them; both are small,
 * fixed by what ships on disk (single digits to low tens as of 2026-08-15), never row-scaled.
 */
function collectPossiblyCollidingSlugs(themesDir: string): Set<string> {
  const themes = discoverAllBuiltInThemes({ dir: themesDir, source: "built-in" });
  const slugs = new Set<string>();
  for (const theme of themes) {
    if (theme.manifest.tier !== "static") continue;
    for (const pageId of Object.keys(theme.pages)) {
      if (pageId === "index") continue;
      slugs.add(pageId);
    }
  }
  return slugs;
}

interface CandidateRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly slug: string;
  readonly version: number;
}

const confirmedDefaultsSchema = z.array(z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  slug: z.string().min(1),
  version: z.number().int().nonnegative(),
}).strict());

function rowKey({ id, workspaceId, slug, version }: CandidateRow): string {
  return JSON.stringify([id, workspaceId, slug, version]);
}

function loadConfirmedDefaults(file?: string): Set<string> {
  // There is no safe way to infer historical intent from the database value alone.
  if (!file) return new Set();
  const rows = confirmedDefaultsSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  return new Set(rows.map(rowKey));
}

/**
 * Every row currently stored as an explicit `false` — the only shape this script is ever allowed to
 * touch. `NULL` rows (already "never decided") and `true` rows (an explicit post-wins choice) are
 * excluded by the WHERE clause itself, not by a runtime check, so there is no code path that could
 * accidentally widen this script's blast radius to a value class it was not designed to classify.
 */
function loadFalseRows(db: ContentDb): CandidateRow[] {
  const rows = db.$client
    .prepare("SELECT id, workspace_id AS workspaceId, slug, version FROM posts WHERE overrides_theme_page = 0")
    .all() as CandidateRow[];
  return rows;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  // Prove the database is really there BEFORE opening it: `openContentDb` creates-and-migrates on
  // open, so a mistyped path would otherwise open (and migrate) a brand-new empty database and
  // report a false "nothing to reclassify" instead of the real problem — no such database.
  const dbPath = resolveExistingDbPath(args.dbPath);
  const confirmedDefaults = loadConfirmedDefaults(args.confirmedDefaultsPath);
  // A dry run must never migrate the schema — which `openContentDb` does unconditionally. Only
  // `--apply` gets the read-write, migrating open; every dry run opens strictly read-only.
  // An apply with no confirmed defaults also opens read-only because it has no rows to write.
  const db = args.apply && confirmedDefaults.size > 0
    ? openContentDb({ filePath: dbPath })
    : openContentDbReadOnly({ filePath: dbPath });

  const possiblyCollidingSlugs = collectPossiblyCollidingSlugs(stockThemesDir());
  console.log(
    `Resolved ${possiblyCollidingSlugs.size} possibly-colliding slug(s) across every locally-available static theme: ${[...possiblyCollidingSlugs].sort().join(", ") || "(none)"}`
  );

  const rows = loadFalseRows(db);
  console.log(`Found ${rows.length} row(s) currently stored as explicit false, across every workspace.`);

  const toReclassify = selectReviewedRows(rows, { possiblyCollidingSlugs, confirmedDefaults });
  if (toReclassify.length === 0) {
    console.log("Nothing to reclassify — no reviewed default matches an eligible row.");
    return;
  }

  if (!args.apply) {
    for (const row of toReclassify) {
      console.log(`DRY RUN: id=${row.id} workspace=${row.workspaceId} slug='${row.slug}' would reclassify false -> NULL.`);
    }
    console.log(`DRY RUN: ${toReclassify.length} row(s) would be reclassified. Re-run with --apply to write.`);
    return;
  }

  await applyReviewedRows({ db, dbPath, rows: toReclassify });
}

function selectReviewedRows(rows: readonly CandidateRow[], { possiblyCollidingSlugs, confirmedDefaults }: {
  possiblyCollidingSlugs: ReadonlySet<string>;
  confirmedDefaults: ReadonlySet<string>;
}): CandidateRow[] {
  return rows.filter(row => {
    // Keep the existing collision check even for reviewed rows in case the current theme changed.
    if (possiblyCollidingSlugs.has(row.slug)) {
      console.log(`LEFT ALONE (possible real collision): id=${row.id} workspace=${row.workspaceId} slug='${row.slug}' — matches a locally-available static theme page.`);
      return false;
    }
    return confirmedDefaults.has(rowKey(row));
  });
}

async function applyReviewedRows({ db, dbPath, rows }: {
  db: ContentDb;
  dbPath: string;
  rows: readonly CandidateRow[];
}): Promise<void> {
  const dbOps = new SqliteDbOpsAdapter({ db, filePath: dbPath, copies: processCopyCoordinator });
  const restorePoint = await dbOps.captureRestorePoint({ scopeId: "backfill-slug-collision-defaults" });
  console.log(`RESTORE POINT CAPTURED: artifactRef='${restorePoint.artifactRef}' watermarkAtCapture=${restorePoint.watermarkAtCapture}`);

  const update = db.$client.prepare(
    "UPDATE posts SET overrides_theme_page = NULL WHERE id = ? AND workspace_id = ? AND slug = ? AND version = ? AND overrides_theme_page = 0",
  );
  let updated = 0;
  for (const row of rows) {
    const result = update.run(row.id, row.workspaceId, row.slug, row.version);
    if (result.changes > 0) {
      updated += 1;
      console.log(`RECLASSIFIED: id=${row.id} workspace=${row.workspaceId} slug='${row.slug}' false -> NULL.`);
    } else {
      // Re-checked at write time (`AND overrides_theme_page = 0`) rather than trusting the read from
      // `loadFalseRows` above — the only way to reach this branch is a concurrent write between this
      // script's read and write, which idempotency already makes harmless: a re-run will simply see
      // the row's new value and re-decide from there. The workspace, slug and version checks also
      // catch edits to the row while the restore point is being captured.
      console.log(`SKIPPED (changed since read): id=${row.id} workspace=${row.workspaceId} slug='${row.slug}'.`);
    }
  }
  console.log(`Done: ${updated} row(s) reclassified false -> NULL.`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
