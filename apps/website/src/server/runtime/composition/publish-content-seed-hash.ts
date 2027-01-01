import { widgetRegionBindingRepoFor } from "@jini-ai/cms/widgets/sql";
import { SqliteEntryRefsRepo } from "#src/platform/db/sqlite/entry-refs-repo.sqlite";
import { SqlNavLocationBindingRepo, SqlMenuRepo } from "@jini-ai/cms/navigation/sql";
import { SqlTaxonomyRepo, SqlTermRepo, SqlEntryTermRepo } from "@jini-ai/cms/taxonomy/sql";
import { formDefinitionRepoFor } from "@jini-ai/cms/forms/sql";
import { contentTypeRepoFor } from "#src/features/content-types/content-type-repo";
import { entryRepoFor } from "#src/features/entries/entry-repo";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { WIDGETS_TABLES, FORMS_TABLES, NAVIGATION_TABLES, TAXONOMY_TABLES } from "#src/platform/db/content-tables";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import { existsSync, readFileSync } from "node:fs";

import type { Clock as ClockPort, IdGenerator as IdGeneratorPort } from "@jini-ai/core/primitives";
import { inMemoryReadableBytes } from "@jini-ai/db/transfer";

import { SqlitePresentationSettingsRepo } from "#src/features/presentation/index";
import { SqliteSettingsRepo } from "#src/features/settings/repo.sqlite";
import { SqlitePostRepo } from "#src/features/post/index";
import { createPublishContentSeedHash, type PublishContentSeedHashFn } from "@jini-ai/cms/publish/content/seed-hash";
import { type PublishContentDeps, buildPublishContentCatalog } from "#src/features/publish-content/type-registry";
import { SqliteRedirectRepo } from "#src/features/redirects/repo.sqlite";
import { type RedirectsWriteDeps } from "@jini-ai/cms/redirects";
import { buildContentPublishPorts } from "#src/server/runtime/composition/content-publish-ports";
import { openContentDb } from "#src/platform/db/sqlite/content-db";
import { openNativeSqlite } from "#src/platform/db/kernel/drivers/sqlite";
import { SqliteAssetBlobRepo, SqliteMediaRepo } from "#src/platform/db/sqlite/media-repo.sqlite";

/**
 * @file The SQLite composition root's D1 seed-version lookup: `@jini-ai/cms/publish/content/seed-hash`
 * over the stock `content.seed.db` this instance was hydrated from
 * (`builtInContentSeedDbPath()`, the same file `hydrateContentDbFromSeed()` copied into `content.db`
 * on first boot).
 *
 * Why a migrated COPY, not the shipped file read-only: the live `content.db` is "seed + every
 * migration since", and the repos below query the CURRENT schema. Opening the seed read-only would
 * hand a newer repo an older schema; migrating the shipped file in place would mutate a stock build
 * artifact. Deserializing it into memory and running the ordinary `openContentDb()` migration
 * on that private copy reproduces exactly what an untouched live row looks like today — so its hash is
 * comparable with the live row's hash by construction. The copy happens once per process, on the
 * first import plan, never at boot.
 */

export interface CreateSqlitePublishContentSeedHashInput {
  /** `builtInContentSeedDbPath()` — absent on any install that ships no seed (answers `null`). */
  readonly seedDbPath: string;
  /** The live workspace id. The live `content.db` IS the seed plus edits, so ids agree; a seed from
   *  another workspace simply finds nothing and every row stays a `conflict`. */
  readonly workspaceId: string;
  readonly clock: ClockPort;
  readonly idGen: IdGeneratorPort;
  /** The live bag, reused only for its non-repo fields; `repo`/`db` are swapped for the seed's. The
   *  redirect handler's `inspect()` reads nothing but `repo`. */
  readonly redirectsWriteDeps: RedirectsWriteDeps;
}

/**
 * A port {@link TovuPublishPorts} requires present but which this lookup's own callers
 * (`inspect()` on every registered handler) never actually invoke — `media.assetBlobRepo`/
 * `.blobStore` and `menu.bindingRepo` fall in this bucket (see the field comments above the ports
 * bag below for which handler reads which field). Throws loudly if that assumption is ever wrong,
 * rather than silently returning wrong data.
 * @complexity O(1).
 */
function unusedBySeedInspect<T extends object>({ label }: { label: string }, _optional = {}): T {
  return new Proxy(
    {},
    {
      get(): never {
        throw new Error(`publish-content-seed-hash: '${label}' was read by an inspect() call, but this seed lookup never wires it for real use`);
      },
    }
  ) as T;
}

/**
 * The seed-backed deps one lookup hashes against: a private, migrated in-memory copy of the seed DB,
 * or `null` when no seed ships. Extracted from {@link createSqlitePublishContentSeedHash} so the
 * ports bag (including its throwing stand-ins) is unit-testable directly.
 * @complexity O(seed bytes) — copies the seed file once per call.
 */
export function loadSqliteSeedDeps(input: CreateSqlitePublishContentSeedHashInput): PublishContentDeps | null {
  if (!existsSync(input.seedDbPath)) return null;
  // The native driver accepts a serialized DB. No temp file can survive either a failed open or
  // the cached lookup's lifetime; openContentDb still owns migration and failure-time close.
  // SQLite deserialization cannot open WAL-mode bytes (SQLITE_CANTOPEN). The shipped seed is a
  // complete, checkpointed file; Jini forces rollback mode at header bytes 18/19 on a private
  // buffer copy, as sqlite3_deserialize documents. Never rewrite the stock artifact on disk.
  const seedBytes = inMemoryReadableBytes({ bytes: readFileSync(input.seedDbPath) }, {});
  const seedDb = openContentDb({ filePath: ":memory:" }, { open: (_file, options) => openNativeSqlite(seedBytes, options) });
  return snapshotPublishDeps(seedDb, input);
}

/** Shared read bindings for the stock database and the verified, sanitized import database. */
export function snapshotPublishDeps(seedDb: ReturnType<typeof openContentDb>, input: Omit<CreateSqlitePublishContentSeedHashInput, "seedDbPath" | "redirectsWriteDeps"> & { redirectsWriteDeps?: RedirectsWriteDeps }): PublishContentDeps {
  const redirectRepo = SqliteRedirectRepo({ store: seedDb }, {});
  // A throwaway in-memory seed copy that never serves media: its repos get their own private evidence store, not the site's.
  const seedEvidence = createMediaAccessEvidence();
  const seedPostRepo = new SqlitePostRepo({ store: seedDb, mediaAccessEvidence: seedEvidence });
  const { workspaceId } = input;
  return {
    workspaceId: input.workspaceId,
    clock: input.clock,
    idGen: input.idGen,
    // F2 — one ports bag. Only the ports each registered type's `inspect()` actually reads need
    // real seed-backed instances (see this file's own header: "the redirect handler's `inspect()`
    // reads nothing but `repo`" is one example of this already being partial by design). The
    // fields `TovuPublishPorts` requires but no `inspect()` reads get a throwing stand-in
    // ({@link unusedBySeedInspect}) instead of a real instance, so a future handler that DOES
    // start reading one fails loudly here rather than silently hashing against the wrong store.
    ports: {
      post: { reportRollbackError: (message: string, diagnostic: string) => console.error(message, diagnostic), repo: seedPostRepo },
      media: {
        repo: new SqliteMediaRepo({ store: seedDb }),
        assetBlobRepo: input.redirectsWriteDeps ? unusedBySeedInspect({ label: "media.assetBlobRepo" }) : new SqliteAssetBlobRepo({ store: seedDb }),
        blobStore: unusedBySeedInspect({ label: "media.blobStore" }),
        contentTypeStore: unusedBySeedInspect({ label: "media.contentTypeStore" }),
      },
      menu: { repo: new SqlMenuRepo({ kernel: schemaErasedKernel({ store: seedDb }), tables: NAVIGATION_TABLES }, {}), bindingRepo: input.redirectsWriteDeps ? unusedBySeedInspect({ label: "menu.bindingRepo" }) : new SqlNavLocationBindingRepo({ kernel: schemaErasedKernel({ store: seedDb }), tables: NAVIGATION_TABLES }, {}) },
      ...(input.redirectsWriteDeps ? { redirect: { ...input.redirectsWriteDeps, repo: redirectRepo, db: redirectRepo } } : {}),
      ...buildContentPublishPorts({
        formDefinitionRepo: formDefinitionRepoFor({ kernel: schemaErasedKernel({ store: seedDb }), tables: FORMS_TABLES }),
        contentTypeRepo: contentTypeRepoFor({ store: seedDb }),
        contentTypeIndexProvisioner: unusedBySeedInspect({ label: "contentTypeIndexProvisioner" }),
        workspaceId,
        postRepo: seedPostRepo,
        taxonomyRepo: new SqlTaxonomyRepo({ kernel: schemaErasedKernel({ store: seedDb }), tables: TAXONOMY_TABLES, workspaceId }, {}),
        termRepo: new SqlTermRepo({ kernel: schemaErasedKernel({ store: seedDb }), tables: TAXONOMY_TABLES, workspaceId }, {}),
        // Read by post/page/entry `inspect()` for their `termIds`.
        entryTermRepo: new SqlEntryTermRepo({ kernel: schemaErasedKernel({ store: seedDb }), tables: TAXONOMY_TABLES, workspaceId }, {}),
        taxonomyRevisionRepo: unusedBySeedInspect({ label: "taxonomyRevisionRepo" }),
        stampWatermark: () => unusedBySeedInspect<{ call: never }>({ label: "stampWatermark" }).call,
        entryRepo: entryRepoFor({ store: seedDb, mediaAccessEvidence: seedEvidence }),
        entryRefsRepo: input.redirectsWriteDeps ? unusedBySeedInspect({ label: "entryRefsRepo" }) : new SqliteEntryRefsRepo({ store: seedDb }),
        widgetBindingRepo: input.redirectsWriteDeps ? unusedBySeedInspect({ label: "widgetBindingRepo" }) : widgetRegionBindingRepoFor({ kernel: schemaErasedKernel({ store: seedDb }), tables: WIDGETS_TABLES }),
        // Read by site-setting/active-theme `inspect()`; `themes` only fills a packed-only field.
        settingsRepo: new SqliteSettingsRepo({ store: seedDb }),
        principalRepo: unusedBySeedInspect({ label: "principalRepo" }),
        presentationRepo: new SqlitePresentationSettingsRepo({ store: seedDb }),
        themes: [],
      }),
    },
  };
}

/**
 * @complexity O(1) to create. The first lookup copies and migrates the seed (O(seed bytes)); every
 *   later lookup is one indexed read.
 */
export function createSqlitePublishContentSeedHash(input: CreateSqlitePublishContentSeedHashInput): PublishContentSeedHashFn {
  return createPublishContentSeedHash({ loadSeedDeps: () => loadSqliteSeedDeps(input), buildCatalog: buildPublishContentCatalog });
}
