import { createCollectionEntryTrashAdapter } from "./entry-trash-adapter.js";
import { ENTRY_TRASH_TYPE } from "#src/features/trash/entry-trash";
import { createWebhookTrashAdapter } from "./webhook-trash-adapter.js";
import { WEBHOOK_TRASH_TYPE } from "#src/features/webhooks/webhook-trash";
import { REDIRECT_TABLES } from "@tovu/contracts/redirect-tables";
import { tableExists } from "@jini-ai/db/kernel";
import { MediaStillReferencedError } from "@jini-ai/cms/media";
import { COMMENT_ENTITY_TYPE } from "#src/features/trash/index";
import { MEDIA_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/media";
import { PLUGIN_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/plugin";
import { POST_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/post";
import { REDIRECT_ENTITY_TYPE, createRedirectTrashAdapter } from "@jini-ai/cms/trash/site/adapters/redirect";
import { KernelUserPurge } from "@jini-ai/user-management/identity/sql/kernel-user-purge";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import { TRASH_TABLES } from "#src/features/trash/repo.sqlite";
import type { TrashAdapter } from "@jini-ai/cms/trash";
import { USER_ENTITY_TYPE, createUserTrashAdapter } from "@jini-ai/user-management/identity/sql/kernel-user-trash-adapter";
import { assertUserAccountAction } from "@jini-ai/user-management/identity/delete-user-service";
import { createCommentTrashAdapter } from "#src/features/trash/index";
import { createDirectoryTrashAdapter } from "@jini-ai/cms/trash/adapters/directory";
import { createMediaTrashAdapter } from "@jini-ai/cms/trash/site/adapters/media";
import { SqliteOutboxAdapter } from "#src/platform/db/sqlite/outbox-repo.sqlite";
import { createMediaSearchChangeSink } from "@jini-ai/search/site/media-search-source";
import { createMemberTrashAdapter } from "@jini-ai/cms/trash/site/adapters/member-credential-sql";
import { createPostTrashAdapter } from "@jini-ai/cms/trash/site/adapters/post";
import { createTableTrashAdapter } from "@jini-ai/cms/trash/sql";
import { forgetPluginActivations } from "@jini-ai/plugins/host";
import { identityServiceDepsFrom } from "#src/server/inbound/admin-http/routes/users/deps";
import { outboxEventValues } from "@jini-ai/db/events";
import { purgeMedia } from "@jini-ai/cms/media/site/purge-media";
import { withFollowUps } from "@jini-ai/cms/trash";
import { announcePostRestores } from "../announced-post-restore.js";
import type { composePluginRuntime } from "../plugin-runtime.js";
import type { followProviderActivations } from "@jini-ai/agent-plugins/site/provider-plugin-link";
import type { SiteStore } from "../open-site-store.js";
import type { SqliteMediaRepo, SqliteAssetBlobRepo, SqliteAssetRenditionRepo } from "#src/platform/db/sqlite/media-repo.sqlite";
import type { SqliteEntryRefsRepo } from "#src/platform/db/sqlite/entry-refs-repo.sqlite";
import type { SqlitePostRepo } from "#src/features/post/index";
import type { createMediaBlobStore } from "#src/features/object-storage/media-store";
import type { createSqliteIdentityRouteDeps } from "#src/features/identity/wiring";
import type { buildTrashRegistry } from "#src/features/trash/registry";
import type { TrashFollowUpHooks } from "@jini-ai/cms/trash";

interface ComposeTrashAdaptersRequired {
  pluginRuntime: ReturnType<typeof composePluginRuntime>;
  pluginActivationRepo: ReturnType<typeof followProviderActivations>;
  kernel: SiteStore["content"];
  mediaRepo: () => SqliteMediaRepo;
  entryRefsRepo: () => SqliteEntryRefsRepo;
  postRepo: () => SqlitePostRepo;
  assetBlobRepo: () => SqliteAssetBlobRepo;
  assetRenditionRepo: SqliteAssetRenditionRepo;
  blobStore: ReturnType<typeof createMediaBlobStore>["blobStore"];
  clock: { nowMs: () => number; nowIso: () => string };
  identity: ReturnType<typeof createSqliteIdentityRouteDeps>;
  idGen: { newId: () => string };
  trashRegistry: ReturnType<typeof buildTrashRegistry>;
  trashFollowUpHooks: Map<string, TrashFollowUpHooks>;
}

function pluginTrashAdapterFor(required: Pick<ComposeTrashAdaptersRequired, "pluginRuntime" | "pluginActivationRepo">, _optional = {}) {
  const { pluginRuntime, pluginActivationRepo } = required;
  return createDirectoryTrashAdapter({
    entityType: PLUGIN_ENTITY_TYPE,
    locate: ({ entityId }) => pluginRuntime.locatePluginPackageDirs(entityId),
    forget: ({ entityId }) => forgetPluginActivations({ pluginId: entityId, deps: { repo: pluginActivationRepo } }),
  });
}

export function composeTrashAdapters(required: ComposeTrashAdaptersRequired, _optional = {}) {
  const { pluginRuntime, pluginActivationRepo, kernel, mediaRepo, entryRefsRepo, postRepo, assetBlobRepo, assetRenditionRepo, blobStore, clock, identity, idGen, trashRegistry, trashFollowUpHooks } = required;
  const pluginTrashAdapter = pluginTrashAdapterFor({ pluginRuntime, pluginActivationRepo });
  const trashAdapters = new Map<string, TrashAdapter>([
    [POST_ENTITY_TYPE, announcePostRestores({
      adapter: createPostTrashAdapter({ store: kernel, tableExists: ({ table }, _o = {}) => tableExists({ kernel, table }) }),
      postRepo: () => postRepo(),
      outbox: new SqliteOutboxAdapter({ store: kernel }),
    })],
    [REDIRECT_ENTITY_TYPE, createRedirectTrashAdapter({ store: schemaErasedKernel({ store: kernel }), tables: REDIRECT_TABLES })],
    [COMMENT_ENTITY_TYPE, createCommentTrashAdapter(kernel)],
    [PLUGIN_ENTITY_TYPE, pluginTrashAdapter],
    [
      MEDIA_ENTITY_TYPE,
      createMediaTrashAdapter({ isReferencedError: ({ error }) => error instanceof MediaStillReferencedError,
        db: kernel,
        // Trash and restore here flip `media.status` in SQL, not through the media repo, so they
        // report to the same site-search change sink, inside the marker flip's transaction.
        changes: createMediaSearchChangeSink({ outbox: new SqliteOutboxAdapter({ store: kernel }), nowIso: () => clock.nowIso() }),
        // Media's hard delete is not a row delete: rendition rows hang off it and the blob store
        // holds bytes. `purgeMedia` owns that ladder, so the adapter delegates rather than
        // reimplementing it in SQL and silently orphaning bytes.
        purgeAsset: async ({ workspaceId: ws, entityId }) => {
          await purgeMedia({
            deps: { mediaRepo: mediaRepo(), entryRefsRepo: entryRefsRepo(), postRepo: postRepo(), blobRepo: assetBlobRepo(), renditionRepo: assetRenditionRepo, blobStore, clock },
            input: { workspaceId: ws, id: entityId },
          });
        },
      }),
    ],
    [
      USER_ENTITY_TYPE,
      createUserTrashAdapter({
        eventValues: outboxEventValues,
        db: schemaErasedKernel({ store: kernel }),
        assertAccountAction: async (required, optional) => {
          const service = identityServiceDepsFrom({ ...identity, clock, idGen });
          await service.repos.transactions.run({ workspaceId: required.workspaceId, execute: async () => {
            await assertUserAccountAction({ ...required, deps: service },
              { ...optional, seededOwnerPrincipalId: await identity.ownerPrincipalId });
          } });
        },
        // A fresh instance, not `identity.userPurge` (removed — see `wiring.ts`'s
        // `IdentityRouteDepsSlice.removeUser` doc): `purge`'s hard-delete is now reached only
        // through this adapter's own `purge()`, never directly from the route layer.
        purge: new KernelUserPurge({ kernel: schemaErasedKernel({ store: kernel }), eventValues: outboxEventValues }),
        idGen: { next: idGen.newId },
        clock,
      }),
    ],
    // One generic adapter per `TRASHABLE` entry — `createTableTrashAdapter` is
    // written once and driven entirely by each entry's own registration, so this line never changes
    // as G2-G4 add more entries.
    ...[...trashRegistry.values()].map((entry) => {
      if (entry.entityType === ENTRY_TRASH_TYPE) return [entry.entityType, createCollectionEntryTrashAdapter({ kernel })] as const;
      if (entry.entityType === WEBHOOK_TRASH_TYPE) return [entry.entityType, createWebhookTrashAdapter({ kernel })] as const;
      const tableAdapter = createTableTrashAdapter({ entry, kernel, tables: TRASH_TABLES });
      const adapter = entry.entityType === "member"
        ? createMemberTrashAdapter({ adapter: tableAdapter, db: schemaErasedKernel({ store: kernel }), tables: { members: "members", sessions: "member_sessions", tokens: "member_magic_tokens" } })
        : tableAdapter;
      const hooks = trashFollowUpHooks.get(entry.entityType);
      return [entry.entityType, hooks ? withFollowUps({ adapter }, hooks) : adapter] as const;
    }),
  ]);
  return { pluginTrashAdapter, trashAdapters };
}
