import { protectUsedBlocks } from "#src/features/widgets/block-trash";
import { clearCollectionEntryTerms } from "../../site-deps/entry-trash-adapter.js";
import { ENTRY_TRASH_TYPE, isCollectionEntry } from "#src/features/trash/entry-trash";
import { createDirectoryTrashAdapter, unhideIfRemoveThrows } from "@jini-ai/cms/trash/adapters/directory";
import { PLUGIN_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/plugin";
import { attributeAssistantTrash, reportDirectoryRollbackFailure } from "#src/features/trash/index";
import { forgetPluginActivations } from "@jini-ai/plugins/host";
import type { RemovePluginFn } from "@jini-ai/core/contracts/site/plugins-host";
import { composeMemoryTrashAdapters } from "../../memory-deps/slices/trash-adapters.js";
import { attachFormAttachmentPurge } from "../../memory-deps/slices/form-attachment-purge.js";
import { createTrashService, bindRemoveEntity } from "@jini-ai/cms/trash";
import { randomUUID } from "node:crypto";
import { TRASH_RETENTION_DAYS } from "#src/server/runtime/composition/trash-retention";
import { composePluginRuntime } from "../../plugin-runtime.js";
import { followProviderActivations } from "@jini-ai/agent-plugins/site/provider-plugin-link";
import { InMemoryPostRepo } from "#src/features/post/index";
import type { Clock, IdGenerator, IsoClock } from "@jini-ai/core/primitives";
import type { composeTaxonomyTrashRepos } from "./taxonomy-trash-repos.js";
import type { InMemoryOutbox } from "@jini-ai/infra/events/memory-bus";
import type { InMemoryRedirectRepo } from "@jini-ai/cms/redirects";
import type { InMemoryCommentRepo } from "@jini-ai/cms/comments";
import type { InMemoryVersionedMediaRepo } from "@jini-ai/cms/media";
import type { InMemoryFormDefinitionRepo, InMemoryFormSubmissionRepo } from "@jini-ai/cms/forms";
import type { TrashAwareInMemoryEntryRepo } from "@jini-ai/cms/entries";
import type { TrashDb } from "#src/features/trash/index";
import type { InMemoryEntryRefsRepo } from "@jini-ai/cms/widgets";
import type { TrashAwareInMemoryMenuRepo } from "@jini-ai/cms/navigation/site/trash-aware-memory-menu-repo";
import type { InMemoryNavLocationBindingRepo } from "@jini-ai/cms/navigation";
import type { NewsletterRouteDeps } from "../../../../inbound/admin-http/routes/newsletter/deps.js";
import type { AdminCommandSurfaceDeps } from "#src/assistant/index";

type TaxonomyTrashRepos = ReturnType<typeof composeTaxonomyTrashRepos>;

export interface MemoryTrashInput {
  pluginRuntime: ReturnType<typeof composePluginRuntime>;
  pluginActivationRepo: ReturnType<typeof followProviderActivations>;
  trashRegistry: TaxonomyTrashRepos["trashRegistry"];
  taxonomyFollowUpTermRepo: TaxonomyTrashRepos["taxonomyFollowUpTermRepo"];
  trashRepo: TaxonomyTrashRepos["trashRepo"];
  taxonomyFollowUpRevisions: TaxonomyTrashRepos["taxonomyFollowUpRevisions"];
  taxonomyFollowUpOutbox: TaxonomyTrashRepos["taxonomyFollowUpOutbox"];
  outbox: InMemoryOutbox;
  clock: Clock & IsoClock;
  idGen: IdGenerator;
  postRepo: InMemoryPostRepo;
  redirectRepo: InMemoryRedirectRepo;
  commentRepo: InMemoryCommentRepo;
  mediaRepo: InMemoryVersionedMediaRepo;
  formSubmissionRepo: InMemoryFormSubmissionRepo;
  entryRepo: TrashAwareInMemoryEntryRepo;
  sqliteTrashDb: TrashDb;
  formDefinitionRepo: () => InMemoryFormDefinitionRepo;
  entryRefsRepo: () => InMemoryEntryRefsRepo;
  menuRepo: () => TrashAwareInMemoryMenuRepo;
  navLocationBindingRepo: () => InMemoryNavLocationBindingRepo;
  routeDeps: () => NewsletterRouteDeps & AdminCommandSurfaceDeps;
}

export function composeMemoryTrash(required: MemoryTrashInput, _optional = {}) {
  const { pluginRuntime, pluginActivationRepo, trashRegistry, taxonomyFollowUpTermRepo, trashRepo, taxonomyFollowUpRevisions, taxonomyFollowUpOutbox, outbox, clock, idGen, postRepo, redirectRepo, commentRepo, mediaRepo, formSubmissionRepo, entryRepo, sqliteTrashDb, formDefinitionRepo, entryRefsRepo, menuRepo, navLocationBindingRepo, routeDeps } = required;
  const pluginTrashAdapter = createDirectoryTrashAdapter({
    entityType: PLUGIN_ENTITY_TYPE,
    locate: ({ entityId }) => pluginRuntime.locatePluginPackageDirs(entityId),
    forget: ({ entityId }) => forgetPluginActivations({ pluginId: entityId, deps: { repo: pluginActivationRepo } }),
  });
  const termTrashEntry = trashRegistry.get("term");
  const taxonomyTrashEntry = trashRegistry.get("taxonomy");
  const formTrashEntry = trashRegistry.get("form");
  if (!termTrashEntry || !taxonomyTrashEntry || !formTrashEntry) throw new Error("memory trash registry is missing a term, taxonomy, or form entry");
  const taxonomyFollowUps = { termRepo: taxonomyFollowUpTermRepo, trash: trashRepo, revisions: taxonomyFollowUpRevisions, outbox: taxonomyFollowUpOutbox, clock };
  const trashAdapters = composeMemoryTrashAdapters({
    pluginTrashAdapter, outbox, postRepo, redirectRepo, commentRepo, mediaRepo, formSubmissionRepo, trashRepo, entryRepo,
    formDefinitionRepo, entryRefsRepo,
    menuRepo, navLocationBindingRepo,
    term: { entry: termTrashEntry, db: sqliteTrashDb, followUps: taxonomyFollowUps },
    taxonomy: { entry: taxonomyTrashEntry, db: sqliteTrashDb, followUps: taxonomyFollowUps },
  });
  const collectionEntry = trashAdapters.get(ENTRY_TRASH_TYPE);
  if (collectionEntry) {
    trashAdapters.set(ENTRY_TRASH_TYPE, { ...collectionEntry, purge: async input => {
      const row = await entryRepo.findAnyById({ workspaceId: input.workspaceId, id: input.entityId });
      if (row?.deletedAt === null) return "version-changed";
      const outcome = await collectionEntry.purge(input);
      if (outcome === "purged" && row && isCollectionEntry(row)) {
        await clearCollectionEntryTerms({ ...input, kernel: sqliteTrashDb, type: row.type });
      }
      return outcome;
    } });
  }
  attachFormAttachmentPurge({ adapters: trashAdapters, formSubmissionRepo, mediaRepo, postRepo, clock, idGen, outbox, entryRefsRepo, routeDeps });
  const attributed = attributeAssistantTrash({ trash: createTrashService({
    repo: trashRepo,
    adapters: trashAdapters,
    idGen: { newId: () => randomUUID() },
    // Nothing here opens a database transaction, so the runner is a pass-through. The atomicity
    // guarantee this replaces is a SQLite one; an in-memory store has no partial-write window.
    transaction: ({ work }) => work(),
    entityPolicy: ({ entityType }) => (trashAdapters).has(entityType)
  }, {
    retentionDays: TRASH_RETENTION_DAYS,
  }) });
  const trash = protectUsedBlocks(attributed, () => ({ entryRepo, entryRefsRepo: entryRefsRepo(), postRepo }));
  // Folder moves before the Trash row is written; if that write throws, move the folder back.
  const removePlugin: RemovePluginFn = unhideIfRemoveThrows({ onRollbackError: reportDirectoryRollbackFailure, adapter: pluginTrashAdapter, remove: bindRemoveEntity({
    trash,
    entityType: PLUGIN_ENTITY_TYPE
  }) });
  return { trash, trashAdapters, formTrashEntry, removePlugin };
}
