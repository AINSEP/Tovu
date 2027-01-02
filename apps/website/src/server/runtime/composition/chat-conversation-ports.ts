import { isNonArrayRecord } from "@jini-ai/core";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import { MAX_CONVERSATION_TITLE_LENGTH, deriveConversationTitle } from "@jini-ai/chat/core";
import type { ChatStore } from "@jini-ai/chat/store";
import { redactChatText } from "#src/assistant/credential-chat-intake";
import { deriveContentConversationTitle } from "@tovu/contracts/content-chat-title";
import type { RouteDeps } from "#src/server/routes/types";

type ChatOwnerPorts = Pick<RouteDeps, "chatHistory">;

/** Preserve a standalone resource name (including skill slugs) verbatim. Prose still follows
 * the shared heuristic; injected guidance never enters the stored user message. */
export function deriveAssistantConversationTitle({ text }: { text: string }, _optional = {}): string {
  return deriveContentConversationTitle({ prompt: text, deriveFallback: deriveConversationTitle });
}

/** Browser and assistant creation both use one owner-scoped store and the same consent-gated event. */
export async function createOwnedConversation({ deps, principalId, body }: {
  deps: ChatOwnerPorts & Pick<RouteDeps, "workspaceId"> & Partial<Pick<RouteDeps, "tracker">>; principalId: string; body: unknown;
}, _optional = {}) {
  const fields = chatPatchFields({ body });
  const id = typeof fields.id === "string" && fields.id ? fields.id : crypto.randomUUID();
  // A title derived from the first prompt, when the client sends one. Local and synchronous
  // — a conversation needs a name the moment it appears in the list, and a model call to
  // produce one would put a spinner in front of every "New chat".
  const seed = typeof fields.firstMessage === "string"
    ? deriveAssistantConversationTitle({ text: redactChatText({ text: fields.firstMessage }).text }) : "";
  const store = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: principalId });
  const conversation = await store.create({ id, ...(seed ? { title: seed, titleSource: "fallback" as const } : {}) });
  // Owner-action product event (consent-gated port): a chat was started; never its text.
  void deps.tracker?.capture({ name: "assistant_chat_started", userId: principalId }, {
    properties: { chatSurface: "admin", conversationId: conversation.id, source: "admin", eventId: `assistant-chat:${conversation.id}` },
  });
  return conversation;
}

/** The validated, trimmed, redacted title, or the 400 message when it is empty or too long.
 *  A typed title is user text like a message — a pasted credential must never be stored in
 *  the chat list, so it goes through the same redactor as the first-message seed above. */
function parseRenameTitle({ body }: { body: Record<string, unknown> }): { title: string } | { error: string } {
  const title = typeof body.title === "string" ? redactChatText({ text: body.title }).text.trim() : "";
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
export function readChatPatch({ body }: { body: unknown }, _optional = {}): { title?: string; pinned?: boolean; source?: "manual" | "generated" } {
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

export function chatPatchFields({ body }: { body: unknown }): Record<string, unknown> {
  const candidate = { value: body };
  return isNonArrayRecord(candidate) ? candidate.value : {};
}

/** The same owner-scoped store handles title and pin changes for both entry points. */
export function ownedConversationPatchStore({ deps, workspaceId, principalId }: {
  deps: ChatOwnerPorts; workspaceId: string; principalId: string;
}, _optional = {}): Pick<ChatStore, "updateConversation"> {
  const history = deps.chatHistory({ kind: "user", workspaceId, userId: principalId }) as Partial<ChatStore>;
  // Tests and optional host compositions can supply a history port without the combined update.
  if (typeof history.updateConversation !== "function") throw new Error("chat history store cannot update conversations");
  return history as Pick<ChatStore, "updateConversation">;
}
