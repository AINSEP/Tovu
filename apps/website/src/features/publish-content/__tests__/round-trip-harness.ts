import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { SqlTaxonomyRepo, SqlTermRepo, SqlEntryTermRepo, SqlTaxonomyRevisionRepo } from "@jini-ai/cms/taxonomy/sql";
import { formDefinitionRepoFor } from "@jini-ai/cms/forms/sql";
import { entryRepoFor } from "#src/features/entries/entry-repo";
import { FORMS_TABLES, TAXONOMY_TABLES } from "#src/platform/db/content-tables";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import { InMemoryChangeSetRepo } from "@jini-ai/cms/core/commands";
import { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";

import { InMemoryContentTypeRepo, NoopContentTypeIndexProvisioner } from "@jini-ai/cms/content-types";
import { SqlitePostRepo } from "#src/features/post/index";
import { SqlitePresentationSettingsRepo } from "#src/features/presentation/repo.sqlite";
import { SqliteSettingsRepo } from "#src/features/settings/repo.sqlite";
import type { DiscoveredTheme } from "#src/features/theme/theme";
import { openContentDb } from "#src/platform/db/sqlite/content-db";

import { PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION } from "@jini-ai/cms/publish/transfer";
import { buildContentPublishPorts } from "#src/server/runtime/composition/content-publish-ports";
import { CONTENT_HASH_VERSION } from "@jini-ai/cms/publish/content/content-hash";
import { planImport } from "@jini-ai/cms/publish/content/planner";
import { entityKey, type PublishContentReport } from "@jini-ai/cms/publish/content/plan-rows";
import { buildPublishContentCatalog, registerPublishContentContributor, resetPublishContentContributorsForTests, type PublishContentContributor, type PublishContentDeps } from "../type-registry.js";
import type { PackedEntity } from "@jini-ai/cms/publish/transfer";
import type { TovuPublishPorts } from "../tovu-publish-ports.js";

/**
 * @file Shared round trip for a factory-built type's test: pack the source, plan against the
 * destination, apply every writing row in apply order, then plan the same bundle again. Not a test
 * file itself (no `.test.ts`), so a scoped runner never picks it up on its own.
 *
 * `registerOnly` registers exactly `contributors`, plus an empty stand-in for any `dependsOn` type not among them,
 * so a type can be tested without wiring every type it depends on.
 */
export const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

/** One instance's apply-capable deps over `ports`: in-memory change sets and outbox, allow-all
 *  authorize, a ticking clock and counting ids. */
export function makeSite(ports: Partial<TovuPublishPorts>, name = "site"): PublishContentDeps {
  const outbox = new InMemoryOutbox();
  let tick = 0;
  let id = 0;
  return {
    workspaceId: WORKSPACE_ID,
    clock: { nowMs: () => Date.UTC(2026, 8, 26, 0, 0, tick++) },
    idGen: { newId: () => `${name}-id-${++id}` },
    outbox,
    changeSets: new InMemoryChangeSetRepo([], [], outbox),
    authorize: async () => ({ allowed: true, reason: "test-allow" }),
    ports,
  };
}

export function registerOnly(contributors: readonly PublishContentContributor[]): void {
  resetPublishContentContributorsForTests();
  const known = new Set(contributors.map((c) => c.entityType));
  for (const dep of new Set(contributors.flatMap((c) => c.dependsOn))) {
    if (known.has(dep)) continue;
    known.add(dep);
    registerPublishContentContributor({ contributor: emptyContributor(dep) });
  }
  for (const contributor of contributors) registerPublishContentContributor({ contributor });
}

function emptyContributor(entityType: string): PublishContentContributor {
  return {
    entityType,
    dependsOn: [],
    build: () => ({
      entityType,
      schemaVersion: 1,
      permission: "test.none",
      dependsOn: [],
      async *pack() {},
      inspect: async () => null,
      precheck: async () => null,
      apply: async () => {
        throw new Error(`stand-in ${entityType} cannot apply`);
      },
    }),
  };
}

export async function packAll(deps: PublishContentDeps): Promise<PackedEntity[]> {
  const entities: PackedEntity[] = [];
  for (const handler of buildPublishContentCatalog(deps).handlers) {
    for await (const entity of handler.pack()) entities.push(entity);
  }
  return entities;
}

/** No baselines, so a changed row plans `conflict`; `force` lists `entityKey`s to push past it. */
export async function plan(entities: readonly PackedEntity[], destination: PublishContentDeps, force: readonly string[] = []): Promise<PublishContentReport> {
  return planImport(
    {
      bundle: { artifactFormatVersion: PUBLISH_CONTENT_ARTIFACT_FORMAT_VERSION, hashVersion: CONTENT_HASH_VERSION, entities },
      deps: { catalog: { build: buildPublishContentCatalog }, publishContentDeps: destination, getBaseline: async () => null, hasBlob: async () => true, forcedEntityKeys: new Set(force) }
    }
  );
}

/** Applies every writing row of `report` in its apply order; `expectedVersion` from `inspect()`. The
 *  idempotency key names the content hash, as the apply loop's does, so a later edit re-applies. */
export async function applyReport(report: PublishContentReport, entities: readonly PackedEntity[], destination: PublishContentDeps): Promise<void> {
  // As the apply port: merge the ceremony's trusted actor into the run's deps (FIX 19 / H2).
  const { handlerByType } = buildPublishContentCatalog({ ...destination, mutationActor: { id: "owner", kind: "user" } });
  const byKey = new Map(entities.map((e) => [entityKey({ entityType: e.entityType, entityId: e.id }), e] as const));
  for (const row of report.rows) {
    if (!row.writes) continue;
    const handler = handlerByType.get(row.entityType)!;
    const entity = byKey.get(entityKey({ entityType: row.entityType, entityId: row.entityId }))!;
    // As `apply-loop.ts`: a `created` row is always a create; otherwise the freshly read version.
    const expectedVersion = row.outcome === "created" ? undefined : (await handler.inspect({ id: entity.id }))?.version;
    await handler.apply({ entity, expectedVersion, principalId: "owner", idempotencyKey: `idem-${row.entityType}-${row.entityId}-${entity.contentHash}` });
  }
}

/** Plan → apply → re-plan. Returns both reports and both sides' packs after the apply. */
export async function roundTrip(source: PublishContentDeps, destination: PublishContentDeps) {
  const entities = await packAll(source);
  const first = await plan(entities, destination);
  await applyReport(first, entities, destination);
  const second = await plan(await packAll(source), destination);
  return { entities, first, second, destinationPack: await packAll(destination) };
}

/** A never-read port: throws if a test path touches it. */
function unused<T extends object>(label: string): T {
  return new Proxy({}, { get: () => { throw new Error(`round-trip-harness: '${label}' is not wired`); } }) as T;
}

/** One SQLite `content.db` in memory with its repos, and the factory ports every real root builds
 *  from them (`buildContentPublishPorts`), plus `post`. Widget/entry-ref ports are not wired. */
export function sqliteContentSite() {
  const db = openContentDb({ filePath: ":memory:" });
  const workspaceId = WORKSPACE_ID;
  const repos = {
    db,
    posts: new SqlitePostRepo({ store: db, mediaAccessEvidence: createMediaAccessEvidence() }),
    entries: entryRepoFor({ store: db, mediaAccessEvidence: createMediaAccessEvidence() }),
    contentTypes: new InMemoryContentTypeRepo(),
    taxonomies: new SqlTaxonomyRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId }, {}),
    terms: new SqlTermRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId }, {}),
    entryTerms: new SqlEntryTermRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId }, {}),
    settings: new SqliteSettingsRepo({ store: db }),
    presentation: new SqlitePresentationSettingsRepo({ store: db }),
    /** The site's discovered themes; a test pushes stand-ins. */
    themes: [] as DiscoveredTheme[],
  };
  const ports: Partial<TovuPublishPorts> = {
    // A function port, so not `unused()`'s Proxy (calling a Proxy over `{}` is a bare TypeError).
    post: { reportRollbackError: (message: string, diagnostic: string) => console.error(message, diagnostic), repo: repos.posts, forgetRemoved: async () => {}, remove: async () => { throw new Error("round-trip-harness: 'post.remove' is not wired"); } },
    ...buildContentPublishPorts({
      formDefinitionRepo: formDefinitionRepoFor({ kernel: schemaErasedKernel({ store: db }), tables: FORMS_TABLES }),
      contentTypeRepo: repos.contentTypes,
      contentTypeIndexProvisioner: new NoopContentTypeIndexProvisioner(),
      workspaceId,
      postRepo: repos.posts,
      taxonomyRepo: repos.taxonomies,
      termRepo: repos.terms,
      entryTermRepo: repos.entryTerms,
      taxonomyRevisionRepo: new SqlTaxonomyRevisionRepo({ kernel: schemaErasedKernel({ store: db }), tables: TAXONOMY_TABLES, workspaceId }, {}),
      stampWatermark: () => {},
      entryRepo: repos.entries,
      entryRefsRepo: unused("entryRefsRepo"),
      widgetBindingRepo: unused("widgetBindingRepo"),
      settingsRepo: repos.settings,
      principalRepo: unused("principalRepo"),
      presentationRepo: repos.presentation,
      themes: repos.themes,
    }),
  };
  return { ...repos, ports };
}
