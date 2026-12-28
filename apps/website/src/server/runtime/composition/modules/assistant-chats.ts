import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { respondToApiError } from "#src/server/error-mapping/respond";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createServerLogger } from "#src/platform/observability/server-logger";
import { markTerminalResponse } from "#src/server/inbound/shared/request-admissions";
import { isNonArrayRecord } from "@jini-ai/core";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { deleteCodexSession } from "@jini-ai/agent-runtime";
import { codexSessionStoreDirectory } from "#src/server/inbound/assistant/agent-daemon-scope-runtime";
import { readPickedFolders } from "#src/assistant/run-page-context";
/**
 * @file Durable chat history for the admin assistant — `GET/POST/PATCH/DELETE /api/assistant/chats`.
 *
 * Unlike its sibling `assistant.ts`, nothing here is proxied. Run execution belongs to the agent
 * daemon because that is where run state lives; transcripts belong to `content.db` because that is
 * where Tovu's data lives and where its backup, snapshot, and workspace scoping already work.
 * Splitting them that way means the daemon can restart, crash, or be replaced without history
 * being affected.
 *
 * Authorization is structural rather than per-route. `requireAdminSession` establishes *who* the
 * caller is, and `deps.chatHistory(principal)` hands back a store that can only see that
 * principal's own conversations (`assistant/persistence/tenant-scope.ts`). No handler below holds
 * a database handle, so none of them can accidentally write a query that omits the owner — the
 * omission this design exists to prevent.
 *
 * Not mounted here, deliberately: anything for anonymous visitors. The public assistant is
 * default-off (`assistant/public-assistant-settings.ts`) and its routes will need their own
 * cookie-based principal, its own rate limiting, and its own TTL. Reusing an admin-session-gated
 * router for it by loosening this middleware would be the easiest way to hand a visitor an admin
 * scope, so the two get separate mounts.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { Readable, pipeline } from "node:stream";
import { randomBytes } from "node:crypto";
import { readPreviousAssistantDaemon } from "../../lifecycle/assistant-daemon-registry.js";

import { deriveContentConversationTitle } from "@tovu/contracts/content-chat-title";
import { MAX_CONVERSATION_TITLE_LENGTH, deriveConversationTitle, redactUserMessage, redactUserText } from "@jini-ai/chat/core";
import type { ChatHistoryStore, ChatMessage } from "@jini-ai/chat/core";

import { requireAdminSession } from "#src/server/inbound/admin-http/dev-auth";
import { getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import type { RouteDeps } from "#src/server/routes/types";
import { runEventsForSave } from "@jini-ai/chat/core/run-events";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";
import { type AssistantRunFinalizer } from "./run-finalizer/entry.js";
import { assistantRunFinalizerFor } from "./run-finalizer/shared.js";
import { createHttpRunDaemonClient } from "./run-daemon-http-client.js";
import { closeAssistantChat, closeAssistantLiveChats } from "./assistant-daemon-client.js";
import { cancelOwnedRun } from "./assistant-run-acceptance.js";
import { createRoutineRecoveryAdmission } from "./routine-recovery-admission.js";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import type { JsonRouteSpec, Result, OriginContext } from "@jini-ai/core/contracts/server";
import type { CleanupPreviewStore } from "@jini-ai/core/contracts/storage";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import { createChatCleanupRoutes } from "@jini-ai/chat/server/chat-cleanup-routes";
import type { ChatOwnerScope, ChatStore } from "@jini-ai/chat/store";
import { createCleanupPreviewStore } from "@jini-ai/platform/retention";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { adminSameOriginWrites } from "#src/server/inbound/shared/admin-route-mount-support";
import { type AdminJsonRoutePortDeps } from "@jini-ai/http-kit/admin/request-ports";
import type { ChatBulkDeletion, OpenConversations } from "#src/assistant/persistence/store-factory";

const chatLogger = createServerLogger({ event: "assistant.chats" });

/** Preserve a standalone resource name (including skill slugs) verbatim. Prose still follows
 * the shared heuristic; injected guidance never enters the stored user message. */
function deriveAssistantConversationTitle({ text }: { text: string }, _optional = {}): string {
  return deriveContentConversationTitle({ prompt: text, deriveFallback: deriveConversationTitle });
}

/**
 * Naming happens on append, not only at create time, because the admin dock creates the
 * conversation when "New" is clicked — before any prompt has been typed — so the create route's
 * `firstMessage` seed is never populated on that path and every admin chat stayed permanently
 * "Untitled". Deriving on append is what actually names them.
 *
 * Guarded on the title still being empty rather than on `title_source`: the store's no-clobber
 * guard only applies to `generated`, and a `fallback` rename would happily overwrite a manual one.
 * "Only name a chat that has no name" cannot do that, and it also self-limits — once a title
 * lands, this stops firing. A first prompt that yields no usable title (a bare URL, only
 * punctuation) leaves the chat unnamed and lets the next message name it, which is better than
 * locking in a blank.
 *
 * Deliberately swallows its own errors: a naming failure must never turn a successfully persisted
 * message into an error response. Only fires for a `user` message — an assistant reply is never
 * the source of a conversation's title.
 */
async function maybeNameFromFirstUserMessage(
  { store, id, message }: { store: ChatHistoryStore; id: string; message: ChatMessage },
  _optional = {},
): Promise<void> {
  if (message.role !== "user") return;
  try {
    const conversation = await store.get({ id });
    if (!conversation || conversation.title) return;
    // The already-redacted message, never the raw request body: a credential pasted into the first
    // prompt must not survive into the title, which is stored and listed in plain text.
    const derived = deriveAssistantConversationTitle({ text: message.content });
    if (derived) await store.rename({ id, title: derived }, { source: "fallback" });
  } catch (error) {
    // Leave it untitled; the next user message gets another chance.
    chatLogger.warn({ message: "Could not name a chat" }, { error });
  }
}

interface AssistantChatsModuleOptions {
  /** Tests inject one with a fake daemon; production builds the real one over `deps.chatRunLedger`. */
  readonly finalizer?: AssistantRunFinalizer;
  /** Only the site-serving composition opts in; export apps must never repair live turns. */
  readonly recoverInterrupted?: boolean;
  /** The routine host's boot handoff. Only the current lease owner waits for it; a passive or no-slot boot never does. */
  readonly routineBoot?: { isLeaseOwner: () => boolean; whenInterrupted: () => Promise<void> };
  readonly onBootWork?: ({ work }: { work: Promise<void> }, optional?: Record<string, never>) => void;
  /** The chat cleanup preview-token store; production builds one per module (tokens are in-memory). */
  readonly cleanupPreviews?: CleanupPreviewStore;
}

type ChatsRouteContext = { deps: RouteDeps; finalizer: AssistantRunFinalizer };
type ChatRoute = (req: Request, res: Response, next: NextFunction) => void;

/** The store for whoever is making this request, and nobody else. */
function storeFor({ deps, res }: { deps: RouteDeps; res: Response }) {
  const principal = getAuthedPrincipal(res);
  return deps.chatHistory({
    kind: "user",
    workspaceId: deps.workspaceId,
    userId: principal.id,
  });
}

/** Admission for every serving boot that repairs chats (web-only included): routine turns are reserved from generic recovery. */
function routineAdmissionFor({ deps, getFinalizer }: { deps: RouteDeps; getFinalizer: () => AssistantRunFinalizer }) {
  const durable = deps.chatRunLedger.durable;
  if (!durable) return undefined;
  return createRoutineRecoveryAdmission({ store: durable, workspaceId: deps.workspaceId,
    persistedTurns: ({ principalId, conversationId }) => deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: principalId })
      .messages({ conversationId }, { includeEvents: false }),
    cancel: (required, optional) => cancelOwnedRun({ ...required, ports: { store: durable, recover: ({ messageId }) => getFinalizer().recover({ messageId, trigger: "browser" }, {}) } }, optional),
    log: ({ event, error }) => console.error(`[assistant-chats] ${event}`, error) }, {});
}

function buildChatsFinalizer({ deps, options }: { deps: RouteDeps; options: AssistantChatsModuleOptions }): AssistantRunFinalizer {
  if (options.finalizer) return options.finalizer;
  const finalizer: AssistantRunFinalizer = assistantRunFinalizerFor({
    ledger: deps.chatRunLedger, tracker: deps.tracker, observability: deps.observability,
    ...(options.recoverInterrupted ? { admit: routineAdmissionFor({ deps, getFinalizer: () => finalizer }) } : {}),
    ...(options.recoverInterrupted && deps.siteBinding?.dir ? {
      recoveryDaemon: createHttpRunDaemonClient({ observability: deps.observability ?? createNoopObservabilityPort({}) }, {
        previousDaemon: () => readPreviousAssistantDaemon({ siteDir: deps.siteBinding.dir }, {}),
      }),
    } : {}),
  });
  return finalizer;
}

/*
 * Serving-boot repair, before chat routes answer: a queued/running turn may still belong to
 * a live detached daemon, so dispatch each unfinished binding to the shared coordinator. It
 * reattaches live attempts, waits for uncertainty, and continues dead attempts within the
 * saved budget. Child teardown is best
 * effort, not proof of death. Route registration also happens during static exports inside the
 * daemon (and eagerly on importing app.ts); those are not restarts and must never sweep.
 */
type BootRecoveryFailure = { status: "unavailable"; code: "CHAT_RECOVERY_UNAVAILABLE"; message: string; errorId: string };
const recoveryFailures = new WeakMap<AssistantRunFinalizer, BootRecoveryFailure>();

function readChatRecoveryFailure({ finalizer }: { finalizer: AssistantRunFinalizer }, _optional = {}): BootRecoveryFailure | undefined {
  return recoveryFailures.get(finalizer);
}

function sendChatRecoveryUnavailable({ res, failure }: { res: Response; failure: BootRecoveryFailure }, _optional = {}): void {
  markTerminalResponse({ res }, { errorId: failure.errorId });
  res.set("Cache-Control", "no-store");
  respondToApiError({ res, code: failure.code, message: failure.message }, { status: 503, details: { errorId: failure.errorId } });
}

function startBootReconcile({ finalizer, options, reporter }: {
  finalizer: AssistantRunFinalizer; options: AssistantChatsModuleOptions; reporter: ErrorReporter;
}, _optional = {}): Promise<void> {
  if (!options.recoverInterrupted) return Promise.resolve();
  const reconciled = Promise.resolve().then(async () => {
    const boot = options.routineBoot;
    // Observe the routine lease owner's interruption before the ledger's ownership checks.
    if (boot?.isLeaseOwner()) await boot.whenInterrupted().catch((error: unknown) => {
      console.warn("Could not finish interrupting scheduled turns before chat recovery", describeErrorForLog({ err: error }));
    });
    const repaired = await finalizer.reconcileInterrupted({}, {});
    recoveryFailures.delete(finalizer);
    if (repaired > 0) console.log(`[assistant-chats] dispatched ${repaired} unfinished chat turn(s) to recovery`);
  }).catch((error: unknown) => {
    const { errorId } = reporter.record({ error, operation: "assistant.chat-recovery", step: "Recover interrupted assistant chats" });
    // A scan-level rejection carries no owned attempt. Preserve saved outcomes for history reads.
    recoveryFailures.set(finalizer, { status: "unavailable", code: "CHAT_RECOVERY_UNAVAILABLE", errorId,
      message: `The site could not recover interrupted assistant replies. Check the saved replies before sending anything again. Reference ${errorId}.` });
  });
  options.onBootWork?.({ work: reconciled });
  return reconciled;
}

function listChatsRoute({ deps }: ChatsRouteContext): ChatRoute {
  return (_req, res, next) => {
    storeFor({ deps, res })
      .list()
      .then((conversations) => res.json({ conversations }))
      .catch(next);
  };
}

function createChatRoute({ deps }: ChatsRouteContext): ChatRoute {
  return (req, res, next) => {
    const body = chatPatchFields({ body: req.body });
    const id = typeof body.id === "string" && body.id ? body.id : crypto.randomUUID();
    // A title derived from the first prompt, when the client sends one. Local and synchronous
    // — a conversation needs a name the moment it appears in the list, and a model call to
    // produce one would put a spinner in front of every "New chat".
    const seed = typeof body.firstMessage === "string" ? deriveAssistantConversationTitle({ text: redactUserText({ text: body.firstMessage }).text }) : "";
    storeFor({ deps, res })
      .create({
        id,
        ...(seed ? { title: seed, titleSource: "fallback" as const } : {}),
      })
      .then((conversation) => {
        // Owner-action product event (consent-gated port): a chat was started; never its text.
        void deps.tracker.capture({ name: "assistant_chat_started", userId: getAuthedPrincipal(res).id }, { properties: { chatSurface: "admin", conversationId: conversation.id, source: "admin", eventId: `assistant-chat:${conversation.id}` } });
        res.status(201).json({ conversation });
      })
      .catch(next);
  };
}

/** The validated, trimmed, redacted title, or the 400 message when it is empty or too long.
 *  B140: a typed title is user text like a message — a pasted credential must never be stored in
 *  the chat list, so it goes through the same redactor as the first-message seed above. */
function parseRenameTitle({ body }: { body: Record<string, unknown> }): { title: string } | { error: string } {
  const title = typeof body.title === "string" ? redactUserText({ text: body.title }).text.trim() : "";
  if (!title) return { error: "'title' must be a non-empty string" };
  if (title.length > MAX_CONVERSATION_TITLE_LENGTH) return { error: `'title' must be at most ${MAX_CONVERSATION_TITLE_LENGTH} characters` };
  return { title };
}

/**
 * The PATCH body as the Jini chat patch: a rename keeps the hand-written route's validation and
 * 400 `{ error, code: "VALIDATION_ERROR" }`; a pin-only body (`{ pinned }`) needs no title.
 * @throws RouteRefusalError 400 for an empty/oversized title or a non-boolean `pinned`.
 * @complexity O(title length).
 */
function readChatPatch({ body }: { body: unknown }, _optional = {}): { title?: string; pinned?: boolean; source?: "manual" | "generated" } {
  const fields = chatPatchFields({ body });
  const { pinned } = fields;
  if (pinned !== undefined && typeof pinned !== "boolean") rejectRoute({ status: 400, error: "'pinned' must be true or false", code: "VALIDATION_ERROR" });
  if (typeof pinned === "boolean" && fields.title === undefined) return { pinned };
  const parsed = parseRenameTitle({ body: fields });
  if ("error" in parsed) rejectRoute({ status: 400, error: parsed.error, code: "VALIDATION_ERROR" });
  // `source` defaults to `manual` in the store. A caller may pass `generated` for an
  // agent-produced title, which the store then refuses to apply over a manual rename.
  const source = fields.source === "generated" ? ("generated" as const) : ("manual" as const);
  return { title: parsed.title, source, ...(typeof pinned === "boolean" ? { pinned } : {}) };
}

function chatPatchFields({ body }: { body: unknown }): Record<string, unknown> {
  const candidate = { value: body };
  return isNonArrayRecord(candidate) ? candidate.value : {};
}

/** Who a cleanup/patch request acts for. */
interface ChatCleanupOwner { principal: string; scope: ChatOwnerScope }

/**
 * The owner of a chat cleanup request: the authenticated session principal (the admin ports'
 * `authenticate` context is a copy of `getAuthedPrincipal(res)`) in this site's workspace. Body
 * and query `ownerId`/`workspaceId` are never read — a caller cannot name whose chats it touches.
 * @throws Error when no session principal is present (requireAdminSession did not run).
 * @complexity O(1).
 */
export function ownerFromSession({ context, workspaceId }: { context: OperatorPrincipalRecord | undefined; workspaceId: string }, _optional = {}): ChatCleanupOwner {
  if (!context?.id) throw new Error("chat cleanup: no session principal — requireAdminSession must run first");
  return { principal: context.id, scope: { scopeId: workspaceId, ownerKind: "user", ownerId: context.id } };
}

const CHAT_CLEANUP_COPY = {
  invalidInput: "This request needs a cut-off date, or the chats to delete and confirm: true.",
  expired: "This cleanup preview has expired. Choose the chats again to see what would be deleted.",
  notFound: "not found",
} as const;

/**
 * Jini returns plain error results; the admin ports would send `INVALID_INPUT` as a 500 and add a
 * `code` to the 404. Answer them as this route family always has: an unowned or missing id is the
 * same bare 404 (distinguishing them would confirm another admin's chat exists), an expired preview
 * is told apart from a bad request so the dock can return to choosing.
 * @complexity O(1).
 */
function answerAsBefore<T>({ result }: { result: Result<T> }, _optional = {}): Result<T> {
  if (result.ok) return result;
  const { code, message } = result.error;
  // `null` means the id does not exist *or* belongs to someone else. Both answer 404, on
  // purpose: distinguishing them would confirm the existence of another admin's chat.
  if (code === "NOT_FOUND") rejectRoute({ status: 404, error: message });
  if (code === "INVALID_INPUT" && message === CHAT_CLEANUP_COPY.expired) rejectRoute({ status: 409, error: message, code: "PREVIEW_EXPIRED" });
  if (code === "INVALID_INPUT") rejectRoute({ status: 400, error: message, code });
  return result;
}

type OwnedDeps<D> = Omit<D, keyof ChatCleanupOwner>;

/** The Jini spec with its owner bound per request from the session, never from the request body. */
function ownedSpec<I, O, D extends ChatCleanupOwner>(
  { spec, ownerCheck }: { spec: Omit<JsonRouteSpec<I, O, D>, "ports">; ownerCheck: MountChatCleanupRequired["ownerCheck"] },
  _optional = {},
): Omit<JsonRouteSpec<I, O, OwnedDeps<D>, OperatorPrincipalRecord>, "ports"> {
  return {
    ...spec,
    handle: async ({ input, deps, context }, optional = {}) => {
      const owner = ownerCheck({ context });
      return answerAsBefore({ result: await spec.handle({ input, deps: { ...deps, ...owner } as D }, optional) });
    },
  };
}

/** Required collaborators of {@link mountChatCleanup}. */
interface MountChatCleanupRequired {
  app: Express;
  /** The owner-scoped store (rename/pin) and bulk deletion for exactly this owner. */
  ownerStoreFor: (required: ChatCleanupOwner & { openConversations: OpenConversations }) => { store: Pick<ChatStore, "updateConversation">; bulkDeletion: ChatBulkDeletion };
  /** Resolves the owner from the authenticated context; see {@link ownerFromSession}. */
  ownerCheck: (required: { context: OperatorPrincipalRecord | undefined }) => ChatCleanupOwner;
  openConversations: OpenConversations;
  previewStore: CleanupPreviewStore;
  /** The admin mount, its port deps, and the same-origin policy every route here requires. */
  adminPorts: { errors: RouteErrorPorts; mount: typeof mountAdminJsonRoute; deps: AdminJsonRoutePortDeps; origin: OriginContext };
}

/**
 * Mounts Jini's chat cleanup routes — `PATCH /:id` (rename and/or pin in one transaction),
 * `POST cleanup/preview`, `cleanup/apply` and `delete-selected` — behind the admin ports. Every one
 * requires same origin. Must be registered after `requireAdminSession` and the reconcile gate.
 * Nothing here deletes without an explicit preview token or `confirm: true` (owner rule d).
 * @complexity O(1) setup; per request as the Jini specs.
 */
export function mountChatCleanup(required: MountChatCleanupRequired, _optional = {}): void {
  const { app, ownerStoreFor, ownerCheck, openConversations, previewStore, adminPorts } = required;
  const forOwner = (owner: ChatCleanupOwner) => ownerStoreFor({ principal: owner.principal, scope: owner.scope, openConversations });
  const routes = createChatCleanupRoutes({
    paths: { patch: "/api/assistant/chats/:id", preview: "/api/assistant/chats/cleanup/preview", apply: "/api/assistant/chats/cleanup/apply", deleteSelected: "/api/assistant/chats/delete-selected" },
    previewStore,
    store: (owner) => forOwner(owner).store as ChatStore,
    bulkDeletionFor: (owner) => forOwner(owner).bulkDeletion,
  }, {});
  const deps = { ...adminPorts.deps, copy: CHAT_CLEANUP_COPY, readPatchInput: readChatPatch };
  adminPorts.mount({ errors: adminPorts.errors, app, spec: ownedSpec({ spec: routes.patch, ownerCheck }), deps, origin: adminPorts.origin });
  adminPorts.mount({ errors: adminPorts.errors, app, spec: ownedSpec({ spec: routes.preview, ownerCheck }), deps, origin: adminPorts.origin });
  adminPorts.mount({ errors: adminPorts.errors, app, spec: ownedSpec({ spec: routes.apply, ownerCheck }), deps, origin: adminPorts.origin });
  adminPorts.mount({ errors: adminPorts.errors, app, spec: ownedSpec({ spec: routes.deleteSelected, ownerCheck }), deps, origin: adminPorts.origin });
}

/** The composition's owner stores: the request's own tenant-scoped chat history for rename/pin,
 *  and the site's bulk deletion when this composition has a chat kernel to run it on. */
function ownerStoresFrom({ deps }: { deps: RouteDeps }, _optional = {}): MountChatCleanupRequired["ownerStoreFor"] {
  return ({ principal, scope, openConversations }) => {
    const history = deps.chatHistory({ kind: "user", workspaceId: scope.scopeId, userId: principal }) as Partial<ChatStore>;
    if (typeof history.updateConversation !== "function") throw new Error("chat history store cannot update conversations");
    const bulkDeletion = deps.chatBulkDeletionFor?.({ scope, openConversations }) ?? UNAVAILABLE_BULK_DELETION;
    return { store: history as Pick<ChatStore, "updateConversation">, bulkDeletion: closingDeletedChats({ bulkDeletion, principalId: principal, deps }) };
  };
}

function removeCodexHistory({ deps, threadId }: { deps: RouteDeps; threadId: string }): void {
  const dir = codexSessionStoreDirectory({ contentDbPath: deps.siteStoragePaths.contentDbPath });
  deleteCodexSession({ dir, threadId });
}

/** A bulk delete closes each deleted chat's process, as deleting one chat does. */
function closingDeletedChats({ bulkDeletion, principalId, deps }: { bulkDeletion: ChatBulkDeletion; principalId: string; deps: RouteDeps }): ChatBulkDeletion {
  return {
    preview: (...args) => bulkDeletion.preview(...args),
    apply: async (input, options) => {
      // The chat database cascades its session bindings away on deletion.
      const threads = new Map(await Promise.all(input.ids.map(async conversationId =>
        [conversationId, await deps.agentSessions?.getSessionId({ conversationId, agentId: "codex" })] as const)));
      const result = await bulkDeletion.apply(input, options);
      if (result.deleted.length > 0) await closeAssistantLiveChats({ principalId, body: { conversationIds: result.deleted } });
      for (const conversationId of result.deleted) {
        const threadId = threads.get(conversationId);
        if (threadId) removeCodexHistory({ deps, threadId });
      }
      return result;
    },
  };
}

const refuseUnavailable = (): never => rejectRoute({ status: 503, error: "Chat cleanup is not available on this site.", code: "NOT_CONFIGURED" });
const UNAVAILABLE_BULK_DELETION: ChatBulkDeletion = { preview: async () => refuseUnavailable(), apply: async () => refuseUnavailable() };

/** Cancel before deleting the binding. Once cascaded away, recovery cannot recreate it. */
async function cancelUnfinishedRuns({ context, store, id }: { context: ChatsRouteContext; store: ReturnType<typeof storeFor>; id: string }): Promise<void> {
  const messages = await store.messages({ conversationId: id }, { includeEvents: false });
  for (const message of messages) {
    if (!message.runId || !["queued", "running"].includes(message.runStatus ?? "")) continue;
    await context.deps.chatRunLedger.durable?.cancel({ runId: message.runId, reason: "conversation-deleted" }, {});
    await context.finalizer.recover({ messageId: message.id, trigger: "browser" }, {});
  }
}

async function deleteOwnedChat({ deps, store, id }: { deps: RouteDeps; store: ChatHistoryStore; id: string }): Promise<void> {
  const threadId = await deps.agentSessions?.getSessionId({ conversationId: id, agentId: "codex" });
  // The binding lookup is site-wide. Check ownership before touching files and retain the
  // binding if cleanup fails so the deletion can be retried.
  if (threadId && await store.get({ id })) removeCodexHistory({ deps, threadId });
  await store.delete({ id });
}

function deleteChatRoute(context: ChatsRouteContext): ChatRoute {
  return (req, res, next) => {
    const id = req.params.id;
    if (id === undefined) { respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 }); return; }
    const store = storeFor({ deps: context.deps, res });
    cancelUnfinishedRuns({ context, store, id })
      .then(() => closeAssistantChat({ conversationId: id, principalId: getAuthedPrincipal(res).id }))
      .then(() => deleteOwnedChat({ deps: context.deps, store, id }))
      .then(() => res.status(204).end())
      .catch(next);
  };
}

async function sendChatMessages({ store, id, req, res, next }: { store: ReturnType<typeof storeFor>; id: string; req: Request; res: Response; next: NextFunction }): Promise<void> {
  const version = await store.messagesVersion?.({ conversationId: id }, {});
  if (version != null) {
    const etag = '"' + encodeURIComponent(version) + '"';
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.query?.ifVersion === etag) { res.json({ unchanged: true }); return; }
  }
  if (store.messagesJson) {
    pipeJsonChunks({ chunks: await store.messagesJson({ conversationId: id }, {}), res, next });
    return;
  }
  res.json({ messages: await store.messages({ conversationId: id }) });
}

/** Native stream piping honors socket backpressure without building one enormous JSON body. */
function pipeJsonChunks({ chunks, res, next }: { chunks: AsyncIterable<string>; res: Response; next: NextFunction }): void {
  pipeline(Readable.from(chunks, { objectMode: false }), res.type("json"), error => {
    if (error && (error as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') next(error);
  });
}

/** Adds `recovery` to a streamed JSON object: its closing brace is only known to be in the last chunk. */
async function* withRecoveryField({ chunks, recovery }: { chunks: AsyncIterable<string>; recovery: BootRecoveryFailure }): AsyncGenerator<string> {
  let held = "";
  for await (const chunk of chunks) {
    if (held) yield held;
    held = chunk;
  }
  yield `${held.slice(0, -1)},"recovery":${JSON.stringify(recovery)}}`;
}

/** Reads the saved projection without mutating or re-dispatching any interrupted attempt. */
async function sendChatMessagesDuringRecovery({ store, id, recovery, res, next }: { store: ReturnType<typeof storeFor>; id: string; recovery: BootRecoveryFailure; res: Response; next: NextFunction }): Promise<void> {
  if (!store.messagesJson) {
    const messages = await store.messages({ conversationId: id });
    res.set("Cache-Control", "private, no-store").json({ messages, recovery });
    return;
  }
  const chunks = await store.messagesJson({ conversationId: id }, {});
  res.set("Cache-Control", "private, no-store");
  pipeJsonChunks({ chunks: withRecoveryField({ chunks, recovery }), res, next });
}

function listChatMessagesRoute({ deps, finalizer }: ChatsRouteContext, _optional = {}): ChatRoute {
  return (req, res, next) => {
    const id = req.params.id;
    if (id === undefined) { respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 }); return; }
    const recovery = readChatRecoveryFailure({ finalizer });
    if (recovery) {
      void Promise.resolve()
        .then(() => sendChatMessagesDuringRecovery({ store: storeFor({ deps, res }), id, recovery, res, next }))
        .catch((error: unknown) => {
          console.warn("Could not read saved messages during chat recovery", describeErrorForLog({ err: error }));
          sendChatRecoveryUnavailable({ res, failure: recovery });
        })
        .catch(next);
      return;
    }
    // Resolve the cheap validator before borrowing any raw history strings. Keep the version
    // read before the payload read: a racing write then invalidates the next refresh safely.
    void sendChatMessages({ store: storeFor({ deps, res }), id, req, res, next }).catch(next);
  };
}

/** The redacted message to append, or the 400 message for the first invalid field. */
function parseSavedMessage({ body, messageId }: { body: Record<string, unknown>; messageId: string }): { message: ChatMessage } | { error: string } {
  if (body.role !== "user" && body.role !== "assistant") return { error: "'role' must be 'user' or 'assistant'" };
  if (typeof body.content !== "string") return { error: "'content' must be a string" };
  try { readPickedFolders({ value: body.folders }, {}); }
  catch (error) {
    console.debug("Could not validate the picked folders on the saved message", describeErrorForLog({ err: error }));
    return { error: "Invalid picked folders" };
  }
  const sent = body as unknown as ChatMessage;
  const message: ChatMessage = redactUserMessage({ message: {
    ...sent,
    id: messageId,
    // Streamed text deltas saved as one event per run, the same shape the server finalizer writes.
    ...(Array.isArray(sent.events) ? { events: runEventsForSave({ events: sent.events }) } : {}),
  } }).message;
  return { message };
}

async function afterMessageSaved({ context, res, id, saved, message, store }: { context: ChatsRouteContext; res: Response; id: string; saved: ChatMessage; message: ChatMessage; store: ReturnType<typeof storeFor> }): Promise<void> {
  const { deps, finalizer } = context;
  if (saved.role === "user") void deps.tracker.capture({ name: "assistant_message_sent", userId: getAuthedPrincipal(res).id }, { properties: { chatSurface: "admin", conversationId: id, inputKind: "text", eventId: `assistant-message:${saved.id}` } });
  await maybeNameFromFirstUserMessage({ store, id, message });
  // The in-flight stub of a daemon run is the one moment the server learns which row a
  // run belongs to. From here the server saves the finished turn itself, so it no longer
  // depends on this browser staying connected (`run-finalizer/entry.ts`). A no-op for
  // anything that is not an in-flight daemon run.
  // Acceptance already starts the authoritative watch; a browser save merely returns
  // that row. Re-reading its attempt base prevents a replay from erasing prior segments.
  const runStore = deps.chatRunLedger.durable;
  const durable = runStore && await (runStore.head ?? runStore.load)({ messageId: saved.id }, { events: false });
  finalizer.watch({ principalId: getAuthedPrincipal(res).id, conversationId: id, message: saved }, { attemptBase: [...(durable?.attemptBase ?? [])] });
  res.json({ message: saved });
}

function saveChatMessageRoute(context: ChatsRouteContext): ChatRoute {
  return (req, res, next) => {
    const { id, messageId } = req.params;
    if (id === undefined || messageId === undefined) { respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 }); return; }
    const parsed = parseSavedMessage({ body: chatPatchFields({ body: req.body }), messageId });
    if ("error" in parsed) {
      respondToApiError({ res, code: "VALIDATION_ERROR", message: parsed.error }, { status: 400 });
      return;
    }
    const { message } = parsed;
    const store = storeFor({ deps: context.deps, res });
    store
      .appendMessage({ conversationId: id, message })
      .then(async (saved) => {
        if (!saved) {
          respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 });
          return;
        }
        await afterMessageSaved({ context, res, id, saved, message, store });
      })
      .catch(next);
  };
}

export function createAssistantChatsModule(deps: RouteDeps, options: AssistantChatsModuleOptions = {}): ServerModuleHandle<RouteRegistration> {
  const context: ChatsRouteContext = { deps, finalizer: buildChatsFinalizer({ deps, options }) };
  return {
    name: "assistant-chats",
    registerRoutes: ({ app, errors }, _options = {}) => {
      // The site reporter arrives with the routes, after the shared finalizer exists.
      if (!options.finalizer) assistantRunFinalizerFor({ ledger: deps.chatRunLedger, reporter: errors.reporter });
      const reconciled = startBootReconcile({ finalizer: context.finalizer, options, reporter: errors.reporter });
      const cleanupPreviews = options.cleanupPreviews ?? createCleanupPreviewStore({ randomToken: ({ bytes }) => randomBytes(bytes).toString("base64url"), mono: () => performance.now() });

      app.use("/api/assistant/chats", requireAdminSession(deps));
      // The repair is async now (storage kernel); no chat route answers until it has finished.
      app.use("/api/assistant/chats", (_req, _res, next) => {
        void reconciled.then(() => next(), next);
      });

      app.get("/api/assistant/chats", listChatsRoute(context));
      app.post("/api/assistant/chats", createChatRoute(context));
      // Before `/:id` routes so `cleanup/*` and `delete-selected` are never read as a chat id.
      mountChatCleanup({
        app,
        ownerStoreFor: ownerStoresFrom({ deps }),
        ownerCheck: ({ context }) => ownerFromSession({ context, workspaceId: deps.workspaceId }),
        // The server has no notion of an open browser tab; conversations with a live or still
        // recoverable run are kept by the bulk deletion's own run checks, so none are "open" here.
        openConversations: async () => new Set<string>(),
        previewStore: cleanupPreviews,
        adminPorts: { errors, mount: mountAdminJsonRoute, deps: { workspaceId: deps.workspaceId, authorize: deps.authorize }, origin: adminSameOriginWrites },
      });
      app.delete("/api/assistant/chats/:id", deleteChatRoute(context));
      app.get("/api/assistant/chats/:id/messages", listChatMessagesRoute(context));
      app.put("/api/assistant/chats/:id/messages/:messageId", saveChatMessageRoute(context));
    },
  };
}
