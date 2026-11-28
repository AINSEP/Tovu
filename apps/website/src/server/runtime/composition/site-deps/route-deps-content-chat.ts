import { isDeepStrictEqual } from "node:util";
import { postPublicPath } from "#src/platform/routing/index";
import { RESERVED_SEGMENTS } from "@jini-ai/cms/routing/site/reserved-paths";
import type { WidgetSlugLookupPort } from "@jini-ai/cms/widgets";
import type { composeAgentPluginBootstrap } from "./agent-plugin-bootstrap.js";
import { POST_SEARCH_HOST } from "#src/features/post/search-host-config";
import type { SiteStore } from "../open-site-store.js";
import type { composeStoreBasics } from "./store-basics.js";
import type { composeTrashStores } from "./trash-stores.js";
import type { composeTrashAdapters } from "./trash-adapters.js";
import type { composeTrashService } from "./trash-service.js";
import type { composeContentStores } from "./content-stores.js";
import type { composePreAssembly } from "./pre-assembly.js";
import type { composeEventsOrigin } from "./events-origin.js";
import type { composeContentRepos } from "./content-repos.js";
import type { providerPluginBoot } from "./provider-identity.js";
import { COMMENT_ENTITY_TYPE } from "#src/features/trash/index";
import { MEDIA_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/media";
import { POST_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/post";
import { PagesHtmlDocumentStore } from "#src/features/pages/html-document-store.sqlite";
import { REDIRECT_ENTITY_TYPE } from "@jini-ai/cms/trash/site/adapters/redirect";
import { SqliteWorkspaceRepo } from "@jini-ai/cms/workspace/site/repo.sqlite";
import { schemaErasedKernel } from "#src/platform/db/content-kernel";
import { bindForgetRemovedEntity } from "@jini-ai/cms/trash";
import { bindRemoveEntity } from "@jini-ai/cms/trash";
import { bindWidgetRemoval } from "@jini-ai/cms/trash/site/widget-removal";
import { createChatRunLedger } from "#src/assistant/index";
import { createChatBulkDeletionFor, createChatStoreFactory } from "#src/assistant/index";
import { createPeerSiteReads } from "../peer-site-reads.js";
import { createSqliteAgentSessionStore } from "#src/assistant/index";
import { createSqliteConversationToolApprovalStore } from "#src/assistant/persistence/conversation-tool-approval-store";
import { createTrashSweep } from "@jini-ai/cms/trash";
import { getSlugChangeCapture } from "#src/platform/routing/adapter";
import { postSearchIndexFor } from "@jini-ai/cms/posts/sql";
import { removeEntityWithoutBlocker } from "@jini-ai/cms/trash/site/remove-without-blocker";
import { renderDocBodyAsPageHtml } from "#src/server/inbound/public-http/http/site/render/content-html";
import { sanitizeShareDatabase } from "#src/server/runtime/composition/site-portability";
import type { NewsletterRouteDeps } from "../../../inbound/admin-http/routes/newsletter/deps.js";
import type { ByokToolSurfaceDeps } from "#src/assistant/index";
import type { MediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { updatePost } from "@jini-ai/cms/posts/post-update";
import { restorePostForward } from "@jini-ai/cms/posts/post-trash";

interface RouteDepsContentTrashRequired {
  assistantAgentInventory: ReturnType<typeof composeAgentPluginBootstrap>["assistantAgentInventory"];
  resolvedSiteBinding: ReturnType<typeof composeAgentPluginBootstrap>["resolvedSiteBinding"];
  kernel: SiteStore["content"];
  workspaceId: string;
  postSearchBackfillReady: ReturnType<typeof composeStoreBasics>["postSearchBackfillReady"];
  trashRegistry: ReturnType<typeof composeTrashStores>["trashRegistry"];
  sqliteTrashDb: ReturnType<typeof composeTrashStores>["sqliteTrashDb"];
  trashRepo: ReturnType<typeof composeTrashStores>["trashRepo"];
  trashAdapters: ReturnType<typeof composeTrashAdapters>["trashAdapters"];
  trashTransaction: ReturnType<typeof composeTrashService>["trashTransaction"];
  trash: ReturnType<typeof composeTrashService>["trash"];
  postRepo: ReturnType<typeof composeContentStores>["postRepo"];
  mediaAccessEvidence: MediaAccessEvidence;
  pluginExports: ReturnType<typeof composePreAssembly>["pluginExports"];
}

interface RouteDepsChatAgentsRequired {
  kernel: SiteStore["content"];
  chat: SiteStore["chat"];
  clock: ReturnType<typeof composeStoreBasics>["clock"];
  outbox: ReturnType<typeof composeEventsOrigin>["outbox"];
  entryRefsRepo: ReturnType<typeof composeContentRepos>["entryRefsRepo"];
  /** B224: the slug lookup a page write uses to give a slug-only widget marker its widget id. */
  entryRepo: WidgetSlugLookupPort;
  tracker: Awaited<ReturnType<ReturnType<typeof providerPluginBoot>>>["tracker"];
  postRepo: ReturnType<typeof composeContentStores>["postRepo"];
  pluginExports: ReturnType<typeof composePreAssembly>["pluginExports"];
}

export function routeDepsContentTrash(required: RouteDepsContentTrashRequired, _optional = {}): Pick<NewsletterRouteDeps & ByokToolSurfaceDeps, "siteBackupSanitize" | "mediaAccessEvidence" | "pluginExports" | "assistantAgentInventory" | "workspaceId" | "peerSiteReads" | "workspaceRepo" | "trash" | "removePost" | "removeComment" | "removeMedia" | "removeRedirect" | "removeWidget" | "forgetRemovedMedia" | "forgetRemovedPost" | "widgetPostWrites" | "sweepTrash" | "isTrashableEntityType" | "registry" | "db" | "postRepo" | "postGoLiveCandidates" | "postSearch"> {
  const { assistantAgentInventory, resolvedSiteBinding, kernel, workspaceId, postSearchBackfillReady, trashRegistry, sqliteTrashDb, trashRepo, trashAdapters, trashTransaction, trash, postRepo, mediaAccessEvidence, pluginExports } = required;
  return {
    siteBackupSanitize: sanitizeShareDatabase,
    mediaAccessEvidence,
    pluginExports,
    assistantAgentInventory,
    workspaceId: workspaceId,
    peerSiteReads: createPeerSiteReads({ currentSiteDir: resolvedSiteBinding.dir }, {}),
    workspaceRepo: new SqliteWorkspaceRepo({ store: kernel, kernelFor: schemaErasedKernel }),
    trash,
    ...contentTrashRemovalPorts({ trash, trashRepo }),
    // A14: widget embeds on a post/page host write through the live editor's own chokepoints.
    widgetPostWrites: { updatePost: (required, optional) => updatePost({ ...required, deps: { ...required.deps, reservedSegments: RESERVED_SEGMENTS, postPublicPath, isDeepStrictEqual, } }, optional), restorePostForward },
    // The 60-day backstop's one pass. `createServingApp` owns the timer that calls it, so it runs
    // only in a site-serving process — never in the exporter or the agent daemon.
    sweepTrash: createTrashSweep({
      repo: trashRepo,
      adapters: trashAdapters,
      transaction: ({ work }) => trashTransaction(work),
      entityPolicy: ({ entityType }) => (trashAdapters).has(entityType)
    }),
    // Read on every call; see `TrashDeps.isTrashableEntityType`.
    isTrashableEntityType: ({ entityType }) => trashAdapters.has(entityType),
    // `TrashDeps.registry`/`db` — read by `moveToTrash` (`POST .../trash/items`) and by
    // `permissions.ts`'s registry-based permission lookup, both via this same `routeDeps` object.
    registry: trashRegistry,
    db: sqliteTrashDb,
    postRepo,
    postGoLiveCandidates: postRepo,
    postSearch: postSearchIndexFor({ kernel: schemaErasedKernel({ store: kernel }), config: POST_SEARCH_HOST }, { ready: postSearchBackfillReady }),
  };
}

function contentTrashRemovalPorts({ trash, trashRepo }: Pick<RouteDepsContentTrashRequired, "trash" | "trashRepo">) {
  return {
    // Pre-bound per domain. A delete path receives exactly one of these and therefore cannot reach
    // another domain's entities by passing the wrong string.
    removePost: removeEntityWithoutBlocker({ remove: bindRemoveEntity({
      trash: trash,
      entityType: POST_ENTITY_TYPE
    }) }),
    removeComment: bindRemoveEntity({
      trash: trash,
      entityType: COMMENT_ENTITY_TYPE
    }),
    removeMedia: removeEntityWithoutBlocker({ remove: bindRemoveEntity({
      trash: trash,
      entityType: MEDIA_ENTITY_TYPE
    }) }),
    removeRedirect: bindRemoveEntity({
      trash: trash,
      entityType: REDIRECT_ENTITY_TYPE
    }),
    removeWidget: removeEntityWithoutBlocker({ remove: bindWidgetRemoval({ trash }) }),
    forgetRemovedMedia: bindForgetRemovedEntity({
      repo: trashRepo,
      entityType: MEDIA_ENTITY_TYPE
    }),
    forgetRemovedPost: bindForgetRemovedEntity({
      repo: trashRepo,
      entityType: POST_ENTITY_TYPE
    }),
  };
}

export function routeDepsChatAgents(required: RouteDepsChatAgentsRequired, _optional = {}): Pick<NewsletterRouteDeps & ByokToolSurfaceDeps, "slugChangeCapture" | "docBodyAsPageHtml" | "pagesHtmlStore" | "recordedHtmlWrites" | "chatHistory" | "chatBulkDeletionFor" | "chatRunLedger" | "agentSessions" | "conversationToolApprovals"> {
  const { kernel, chat, clock, outbox, entryRefsRepo, entryRepo, tracker, postRepo, pluginExports } = required;
  return {
    // SPEC-009 REQ-15 — `updatePost` looks the capture up per write, so whatever is bound in routing's
    // slot at that moment (`registerSlugChangeCapture` above) decides whether a rename leaves a redirect.
    slugChangeCapture: () => getSlugChangeCapture({}),
    // SPEC-047/ADR-056 — the db handle and clock are closed over here so no route ever holds one;
    // a route supplies only the `(workspaceId, postId)` scope. See `RouteDeps.pagesHtmlStore`.
    // `entryRefsRepo` (SPEC-047 Slice 3) is the same instance `RouteDeps.entryRefsRepo` below
    // exposes — one shared index, not a second writer. `revisions: postRepo` (S1, fix plan
    // 2026-09-24 row 14) is the SAME `postRepo` constructed above — one `post_revisions` ledger,
    // not a second writer of that either.
    // `outbox`: a published HTML page edit enqueues `entry.updated`, so site search reindexes it.
    docBodyAsPageHtml: renderDocBodyAsPageHtml,
    pagesHtmlStore: (scope, options: { allowedKinds?: ReadonlySet<import("@jini-ai/core/contracts/site/post-kind").PostKind> } = {}) => new PagesHtmlDocumentStore(scope, { ...options, db: kernel, clock, entryRefsRepo, revisions: postRepo, outbox, validatePluginEmbeds: pluginExports.validateHtml, widgetSlugLookup: entryRepo }),
    // FIX 11: one kernel transaction spans the page write, its revisions, events and the change-set record.
    recordedHtmlWrites: "enabled",
    // `chat` is the store's chat kernel (on SQLite, the sidecar `chat.db`, NOT `content.db` —
    // ADS-memory/reports/2026-09-05-db-split-scoping.md §6). None of these stores opens a database
    // itself.
    chatHistory: createChatStoreFactory({ store: chat }),
    chatBulkDeletionFor: createChatBulkDeletionFor({ store: chat, now: () => clock.nowMs() }),
    chatRunLedger: createChatRunLedger({ store: chat }, { tracker }),
    // Migration `0051`'s table, over the same sidecar handle immediately above — see
    // `RouteDeps.agentSessions`'s own doc for why this is not principal-scoped like `chatHistory`.
    agentSessions: createSqliteAgentSessionStore({ store: chat, clock }),
    // G3 "Allow for this chat": with the conversation, over the same sidecar handle.
    conversationToolApprovals: createSqliteConversationToolApprovalStore({ store: chat }),
  };
}
