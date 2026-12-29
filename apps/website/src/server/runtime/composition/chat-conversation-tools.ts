import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolExecutionOptions,
} from "@jini-ai/core";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { createToolHumanConfirmer } from "#src/assistant/tool-approval-policy";
import { deleteOwnedConversation, type ChatDeletionPorts } from "./chat-conversation-deletion.js";
import { chatConversationMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import type { RouteDeps } from "#src/server/routes/types";
import { createOwnedConversation, ownedConversationPatchStore, readChatPatch } from "./chat-conversation-ports.js";

const DOMAIN = "assistant-conversation-settings";
const CREATE = "assistant_chat_create";
const UPDATE = "assistant_chat_update";
const DELETE = "assistant_chat_delete";
const USE_ASSISTANT = "admin.assistant.use";
const authorization = { permission: USE_ASSISTANT };
const string = { type: "string" } as const;
export const chatConversationCatalog: readonly AgentToolDefinition[] = [
  { name: CREATE, authorization, sideEffects: "mutates-durable-state",
    description: "Create a saved conversation without starting a run. Optionally pass firstMessage to derive a title. The seed is used only to name the conversation.",
    inputSchema: { type: "object", additionalProperties: false, properties: { firstMessage: string } }, inputExample: {} },
  { name: UPDATE, authorization, sideEffects: "mutates-durable-state",
    description: "Rename, pin or unpin a saved conversation. Find the conversation id with assistant_chats_list, then pass title, pinned, or both.",
    inputSchema: { type: "object", additionalProperties: false, required: ["id"],
      properties: { id: string, title: string, pinned: { type: "boolean" } } },
    inputExample: { id: "conversation-id", pinned: true } },
  { name: DELETE, authorization, sideEffects: "deletes-durable-state",
    description: "Ask the operator to permanently delete one of their saved conversations and its messages. Find the conversation id with assistant_chats_list.",
    inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: string } },
    inputExample: { id: "conversation-id" } },
];
const risk: DerivedRiskByToolId = new Map([
  [CREATE, "mutates-durable-state"], [UPDATE, "mutates-durable-state"], [DELETE, "deletes-durable-state"],
]);
type Deps = Pick<RouteDeps, "workspaceId" | "authorize" | "chatHistory"> & Partial<ChatDeletionPorts>;

function authorize({ deps, ctx }: { deps: Deps; ctx: ToolExecutionContext }) {
  return requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
    principalId: ctx.principal.id, permission: USE_ASSISTANT,
  });
}

async function createConversation({ deps, ctx }: { deps: Deps; ctx: ToolExecutionContext }) {
  await authorize({ deps, ctx });
  const { firstMessage, ...extra } = requireInputRecord({ input: ctx.input });
  if (Object.keys(extra).length || (firstMessage !== undefined && typeof firstMessage !== "string")) {
    throw new ToolInputError({ message: "The input only accepts an optional firstMessage." });
  }
  ctx.signal.throwIfAborted();
  const { id, title } = await createOwnedConversation({ deps, principalId: ctx.principal.id, body: { firstMessage } });
  ctx.noteDurableChange?.();
  return { id, title };
}

function updateFields(input: unknown) {
  const { id, title, pinned, ...extra } = requireInputRecord({ input });
  if (typeof id !== "string" || !id || Object.keys(extra).length) {
    throw new ToolInputError({ message: "Supply a conversation id from assistant_chats_list and a title or pinned value." });
  }
  try {
    const { source = "manual", ...patch } = readChatPatch({ body: { title, pinned } });
    return { id, patch, source };
  } catch (error) {
    // The shared route validator reports fixed field messages without including the title.
    if (error instanceof RouteRefusalError) {
      const { error: message } = error.response.body as { error: string };
      throw new ToolInputError({ message }, { cause: error });
    }
    throw error;
  }
}

async function updateConversation({ deps, ctx }: { deps: Deps; ctx: ToolExecutionContext }) {
  await authorize({ deps, ctx });
  const { id, patch, source } = updateFields(ctx.input);
  const store = ownedConversationPatchStore({ deps, workspaceId: deps.workspaceId, principalId: ctx.principal.id });
  ctx.signal.throwIfAborted();
  const conversation = await store.updateConversation({ id, ...patch }, { source });
  if (!conversation) throw new ToolInputError({ message: "Conversation not found. Use assistant_chats_list to find the id." });
  ctx.noteDurableChange?.();
  return { id: conversation.id, title: conversation.title, pinned: conversation.pinned ?? false };
}

function deletionPorts(deps: Deps): ChatDeletionPorts {
  const { chatRunLedger, siteStoragePaths } = deps;
  // A read-only history adapter cannot cancel and recover the runs that own a conversation.
  if (!chatRunLedger || !siteStoragePaths) throw new ToolInputError({ message: "Saved conversation removal is unavailable on this site." });
  return { ...deps, chatRunLedger, siteStoragePaths };
}

async function deleteConversation(
  { deps, ctx, surfaces }: { deps: Deps; ctx: ToolExecutionContext; surfaces: ChatDeleteSurfaceDeps },
  options: ToolExecutionOptions,
) {
  await authorize({ deps, ctx });
  const { id, ...extra } = requireInputRecord({ input: ctx.input });
  if (typeof id !== "string" || !id || Object.keys(extra).length) {
    throw new ToolInputError({ message: "Supply a conversation id from assistant_chats_list." });
  }
  const ports = deletionPorts(deps);
  const principalId = ctx.principal.id;
  const store = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: principalId });
  // Refuse a missing or foreign conversation before asking the operator to approve any deletion.
  if (!await store.get({ id })) throw new ToolInputError({ message: "Conversation not found. Use assistant_chats_list to find the id." });
  const decision = await createToolHumanConfirmer({ surfaces })({ ctx, description: {
    // This card has its own copy. The catalog summary is for discovery.
    description: "",
    toolId: DELETE, errorCode: "CONVERSATION_DELETE", title: "Delete this saved conversation?",
    details: [{ label: "Effect", value: "Removes the conversation and its messages" }],
    confirmLabel: "Delete conversation", humanOnly: true,
  } }, options);
  if (!decision.confirmed) return { ok: false, reason: decision.reason };
  ctx.signal.throwIfAborted();
  await deleteOwnedConversation({ deps: ports, principalId, id });
  ctx.noteDurableChange?.();
  return { deleted: true };
}

export function contributeChatConversationTools(_required = {}, _optional = {}): ToolContributor<Deps, ChatDeleteSurfaceDeps> {
  return { domain: DOMAIN, risk, build: (deps, surfaces) => buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/chat-conversation-tools.ts",
    catalog: indexCatalogById({ catalog: chatConversationCatalog }), metadata: chatConversationMetadata, derivedRisk: risk,
    handlers: {
      [CREATE]: ctx => createConversation({ deps, ctx }),
      [UPDATE]: ctx => updateConversation({ deps, ctx }),
      [DELETE]: (ctx, options) => deleteConversation({ deps, ctx, surfaces }, options ?? {}),
    },
  }) };
}
