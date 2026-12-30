import type { ChatCleanupPreview, ChatCleanupResult } from "@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks";
import { decodeApiError } from "@jini-ai/protocol";
import { createConditionalHistoryRead } from "@jini-ai/chat/transports/http";
import type { ChatMessage } from "@jini-ai/chat/core";
import { startBrowserStream, type BrowserStreamPorts } from "@jini-ai/admin/shell/lib/browser-stream";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { adminBrowserStreamPorts } from "./shell-collaborators";
import { adminFailureChannel, publishAdminFailure } from "./admin-failure-channel";
import { ApiError, authenticatedAdminRequest, redactAdminErrorText, type AuthenticatedAdminRequestOptions } from "./admin-http/request";

/**
 * @file The admin's client for `/api/assistant/chats` — the browser half of durable transcripts.
 *
 * The interesting decision here is *when* to write. `ChatPane` calls `onMessagesChange` on every
 * streamed delta, and persisting each one would mean a database write per token: Open Design does
 * the equivalent (a full read-modify-write of the whole events array per token) and it is O(n) per
 * token on a transcript that only grows. Jini's `persistableMessages` instead selects the messages
 * that have reached a settled state — every user turn, and assistant turns whose run has finished
 * — so a streaming reply is written once, when it is done.
 *
 * The cost of that choice, stated plainly: if the browser dies mid-stream the partial assistant
 * reply is lost. That is the right trade for now because the run itself is server-side and can be
 * re-read; it stops being the right trade the moment the transcript becomes the only record, at
 * which point the daemon should persist as it streams rather than the browser persisting at all.
 */

const CHAT_BASE_PATH = "/api/assistant/chats";
const CHAT_REQUEST_OPTIONS: AuthenticatedAdminRequestOptions = {
  basePath: CHAT_BASE_PATH,
  requireJson: true,
  errorFactory: ({ response, error }) => new HttpError({ status: response.status, statusText: response.statusText }, { code: error.code, body: error.body }),
};

import type { AssistantConversation } from "@jini-ai/chat/transports/http";

/**
 * A non-2xx response, carrying the status code rather than only rendering it into a message.
 *
 * `useAssistantChats`'s write retry needs that distinction and nothing else does: a 503 or a 429 is
 * worth another attempt, a 400 or a 404 never will be. The previous bare
 * `Error(`${status} ${statusText}`)` forced any caller that cared to parse the number back out of
 * the string, which is the kind of thing that keeps working until someone changes the wording.
 */
export class HttpError extends ApiError {
  constructor({ status, statusText }: { status: number; statusText: string }, { code, body }: { code?: string; body?: Record<string, unknown> } = {}) {
    // Keep the status fallback for older replies that never supplied public error copy.
    const fallbackMessage = `${status} ${statusText}`;
    const { message } = decodeApiError({ body }, { fallbackMessage });
    super({ message: redactAdminErrorText({ text: message.trim() ? message : fallbackMessage }), status }, { code, body });
    this.name = "HttpError";
  }
}

export async function listConversations(): Promise<AssistantConversation[]> {
  const { conversations } = await authenticatedAdminRequest<{ conversations: AssistantConversation[] }>(
    { path: "", method: "GET" }, CHAT_REQUEST_OPTIONS,
  );
  /*
   * Coerced, not trusted. The transport only guarantees the body parsed — not that it has the shape the
   * type annotation claims. A 200 whose body lacks `conversations` returned `undefined` from a
   * function typed `Promise<AssistantConversation[]>`, and `useAssistantChats`'s
   * `.catch(() => [])` does not help: there is no rejection to catch.
   *
   * That `undefined` reached `setConversations`, and `AssistantDock`'s header calls
   * `conversations.find(...)` — which threw and took down the ENTIRE admin, because the dock is
   * mounted once in `App.tsx` outside the routed content and therefore renders on every page. Found
   * as an intermittently failing route test whose real cause was this crash preventing `<main>` from
   * mounting at all.
   */
  return Array.isArray(conversations) ? conversations : [];
}

/** `firstMessage` seeds the local title heuristic; omit it for an untitled empty chat. */
export async function createConversation(_required: Record<string, never>, { firstMessage }: { firstMessage?: string } = {}): Promise<AssistantConversation> {
  const { conversation } = await authenticatedAdminRequest<{ conversation: AssistantConversation }>(
    { path: "", method: "POST", body: firstMessage === undefined ? {} : { firstMessage } }, CHAT_REQUEST_OPTIONS,
  );
  return conversation;
}

export async function renameConversation({ id, title }: { id: string; title: string }, _optional: Record<string, never> = {}): Promise<void> {
  await authenticatedAdminRequest(
    { path: `/${encodeURIComponent(id)}`, method: "PATCH", body: { title } }, CHAT_REQUEST_OPTIONS,
  );
}

export async function deleteConversation({ id }: { id: string }, _optional: Record<string, never> = {}): Promise<void> {
  await authenticatedAdminRequest(
    { path: `/${encodeURIComponent(id)}`, method: "DELETE" }, { ...CHAT_REQUEST_OPTIONS, requireJson: false },
  );
}

// The package retains one parsed snapshot by reference. The host supplies only endpoint wiring;
// tiny unchanged replies avoid reading or reparsing a multi-MB history body.
const readHistory = createConditionalHistoryRead({ read: async ({ conversationId }, { version }) => {
  let nextVersion: string | undefined;
  const generation = adminFailureChannel.getGeneration();
  const query = version ? '?ifVersion=' + encodeURIComponent(version) : '';
  const path = `/${encodeURIComponent(conversationId)}/messages`;
  const { recovery, ...result } = await authenticatedAdminRequest<{
    messages?: ChatMessage[]; unchanged?: boolean; recovery?: { status: "unavailable"; code: string; errorId: string; message: string };
  }>(
    { path: path + query, method: 'GET' },
    { ...CHAT_REQUEST_OPTIONS, onOk: ({ response }, _optional = {}) => { nextVersion = response.headers.get('ETag') ?? undefined; } },
  );
  if (recovery?.status === "unavailable" && /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/.test(recovery.errorId)) {
    // History loaded successfully. Its separate recovery verdict still carries the site incident.
    publishAdminFailure({ body: { error: recovery.message, code: recovery.code, errorId: recovery.errorId },
      path, method: "GET", status: 503, generation }, { basePath: CHAT_BASE_PATH });
  }
  return { ...result, version: nextVersion };
} });

export async function loadMessages({ conversationId }: { conversationId: string }, _optional: Record<string, never> = {}): Promise<ChatMessage[]> {
  return readHistory({ conversationId });
}

type MessageEventSource = Pick<EventSource, "addEventListener" | "close">;

function watchMessages({ source, onChange }: { source: MessageEventSource; onChange: () => void }): () => void {
  source.addEventListener("open", onChange);
  source.addEventListener("message", onChange);
  return () => source.close();
}

/** Share one owner feed across chats and re-read after connection handoff or reconnect. */
export function subscribeMessages({ conversationId, onChange }: { conversationId: string; onChange: () => void }, {
  principalId, ports, open = (url: string) => new EventSource(url),
}: { principalId?: string; ports?: BrowserStreamPorts; open?: (url: string) => MessageEventSource } = {}): () => void {
  if (typeof EventSource !== "function") return () => {};
  if (!principalId) {
    return watchMessages({ source: open(`${CHAT_BASE_PATH}/${encodeURIComponent(conversationId)}/messages?watch=1`), onChange });
  }
  const stop = startBrowserStream({
    key: `saved-chats:${WORKSPACE_ID}:${principalId}`,
    connect: ({ emit }) => watchMessages({ source: open(`${CHAT_BASE_PATH}?watch=1`), onChange: () => emit({ frame: true }) }),
    receive: onChange,
  }, { ports: ports ?? adminBrowserStreamPorts(), scope: "origin" });
  // A follower can join an already-open stream after its initial history read.
  onChange();
  return stop;
}

export async function saveMessage({ conversationId, message }: { conversationId: string; message: ChatMessage }, _optional: Record<string, never> = {}): Promise<void> {
  await authenticatedAdminRequest(
    { path: `/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(message.id)}`, method: "PUT", body: message },
    CHAT_REQUEST_OPTIONS,
  );
}

/** Pins or unpins one chat (`PATCH /:id`); resolves the server's saved `pinned`, not the requested one. */
export async function setConversationPinned({ id, pinned }: { id: string; pinned: boolean }, _optional: Record<string, never> = {}): Promise<{ id: string; pinned: boolean }> {
  const { conversation } = await authenticatedAdminRequest<{ conversation: { id: string; pinned?: boolean } }>(
    { path: `/${encodeURIComponent(id)}`, method: "PATCH", body: { pinned } }, CHAT_REQUEST_OPTIONS,
  );
  return { id: conversation.id, pinned: conversation.pinned === true };
}

/** Asks the server what an age cleanup would delete. Deletes nothing. `before` is epoch ms. */
export async function previewChatCleanup({ before }: { before: number }, _optional: Record<string, never> = {}): Promise<ChatCleanupPreview> {
  return authenticatedAdminRequest<ChatCleanupPreview>({ path: "/cleanup/preview", method: "POST", body: { before } }, CHAT_REQUEST_OPTIONS);
}

/** Applies exactly the preview the server issued `previewToken` for; a 409 `PREVIEW_EXPIRED` means choose again. */
export async function applyChatCleanup({ previewToken }: { previewToken: string }, _optional: Record<string, never> = {}): Promise<ChatCleanupResult> {
  return authenticatedAdminRequest<ChatCleanupResult>({ path: "/cleanup/apply", method: "POST", body: { previewToken, confirm: true } }, CHAT_REQUEST_OPTIONS);
}

/** Deletes the chosen chats. `confirm: true` is part of the type so no caller can send it implicitly (owner rule d). */
export async function deleteSelectedConversations({ ids, confirm }: { ids: readonly string[]; confirm: true }, _optional: Record<string, never> = {}): Promise<ChatCleanupResult> {
  return authenticatedAdminRequest<ChatCleanupResult>({ path: "/delete-selected", method: "POST", body: { ids, confirm } }, CHAT_REQUEST_OPTIONS);
}
