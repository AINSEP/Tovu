import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolExecutionOptions,
} from "@jini-ai/core";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { ChatBulkDeletion } from "#src/assistant/persistence/store-factory";
import { createToolHumanConfirmer } from "#src/assistant/tool-approval-policy";
import { chatBulkMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import type { RouteDeps } from "#src/server/routes/types";
import { bulkConversationDeletionFor, type BulkChatDeletionPorts } from "./chat-conversation-deletion.js";

const DOMAIN = "assistant-chat-cleanup";
const PREVIEW = "assistant_chats_cleanup_preview";
const CLEANUP = "assistant_chats_cleanup";
const DELETE_SELECTED = "assistant_chats_delete_selected";
const USE_ASSISTANT = "admin.assistant.use";
// The underlying bulk service accepts 500 conversations per apply, including from the admin route.
const APPLY_SIZE = 500;
const authorization = { permission: USE_ASSISTANT };
const beforeSchema = { type: "object", additionalProperties: false, required: ["before"], properties: { before: { type: "number" } } } as const;

export const chatBulkCatalog: readonly AgentToolDefinition[] = [
  { name: PREVIEW, authorization, sideEffects: "none",
    description: "Preview which saved conversations can be removed before a cutoff. Supply before as Unix milliseconds. No conversations are changed.",
    inputSchema: beforeSchema, inputExample: { before: 1767225600000 } },
  { name: CLEANUP, authorization, sideEffects: "deletes-durable-state",
    description: "Review and ask the signed-in operator to clear eligible conversations before a cutoff. Supply before as Unix milliseconds. The approval binds the exact reviewed selection.",
    inputSchema: beforeSchema, inputExample: { before: 1767225600000 } },
  { name: DELETE_SELECTED, authorization, sideEffects: "deletes-durable-state",
    description: "Ask the operator to delete chosen saved conversations. Supply ids found with assistant_chats_list. The existing cleanup checks still protect pinned and active conversations.",
    inputSchema: { type: "object", additionalProperties: false, required: ["ids"],
      properties: { ids: { type: "array", maxItems: APPLY_SIZE, items: { type: "string" } } } },
    inputExample: { ids: ["conversation-id"] } },
];
const risk: DerivedRiskByToolId = new Map([[PREVIEW, "none"], [CLEANUP, "deletes-durable-state"], [DELETE_SELECTED, "deletes-durable-state"]]);
type Deps = Pick<RouteDeps, "workspaceId" | "authorize"> & Partial<BulkChatDeletionPorts>;
type Call = { deps: Deps; ctx: ToolExecutionContext };
type ConfirmedCall = Call & { surfaces: ChatDeleteSurfaceDeps };

async function cleanupPort({ deps, ctx }: Call): Promise<ChatBulkDeletion> {
  await requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
    principalId: ctx.principal.id, permission: USE_ASSISTANT,
  });
  const { siteStoragePaths } = deps;
  if (!siteStoragePaths) throw new ToolInputError({ message: "Chat cleanup is unavailable on this site." });
  const port = bulkConversationDeletionFor({
    deps: { ...deps, siteStoragePaths }, principalId: ctx.principal.id,
    scope: { scopeId: deps.workspaceId, ownerKind: "user", ownerId: ctx.principal.id },
    // As on the browser route, the database protects active and recoverable runs.
    openConversations: async () => new Set<string>(),
  });
  if (!port) throw new ToolInputError({ message: "Chat cleanup is unavailable on this site." });
  ctx.signal.throwIfAborted();
  return port;
}

function readCutoff(input: unknown): number {
  const { before, ...extra } = requireInputRecord({ input });
  if (typeof before !== "number" || !Number.isFinite(before) || Object.keys(extra).length) {
    throw new ToolInputError({ message: "Supply before as a finite date in Unix milliseconds." });
  }
  return before;
}

function readSelection(input: unknown): string[] {
  const { ids, ...extra } = requireInputRecord({ input });
  if (!Array.isArray(ids) || ids.length > APPLY_SIZE || !ids.every(id => typeof id === "string") || Object.keys(extra).length) {
    throw new ToolInputError({ message: "Supply at most 500 conversation ids from assistant_chats_list." });
  }
  return [...new Set(ids)];
}

function safeKept(kept: Awaited<ReturnType<ChatBulkDeletion["apply"]>>["kept"]) {
  // Conversation titles from older clients are unnecessary to identify a kept row.
  return kept.map(({ id, reason }) => ({ id, reason }));
}

async function previewCleanup(call: Call) {
  const port = await cleanupPort(call);
  const { before, ids, kept, count, bytes } = await port.preview({ before: readCutoff(call.ctx.input) });
  return { before, ids, count, bytes, kept: safeKept(kept) };
}

async function applyCleanup({ port, ctx, ids, before }: {
  port: ChatBulkDeletion; ctx: ToolExecutionContext; ids: readonly string[]; before?: number;
}) {
  const result: Awaited<ReturnType<ChatBulkDeletion["apply"]>> = { deleted: [], kept: [] };
  for (let offset = 0; offset < ids.length; offset += APPLY_SIZE) {
    ctx.signal.throwIfAborted();
    // Keep the reviewed cutoff and ids even if a conversation changes while the card is open.
    const batch = await port.apply({ ids: ids.slice(offset, offset + APPLY_SIZE), ...(before === undefined ? {} : { before }) });
    if (batch.deleted.length) ctx.noteDurableChange?.();
    result.deleted.push(...batch.deleted);
    result.kept.push(...batch.kept);
  }
  return { deleted: result.deleted, kept: safeKept(result.kept) };
}

async function confirmCleanup({ deps, ctx, surfaces }: ConfirmedCall, options: ToolExecutionOptions = {}) {
  const port = await cleanupPort({ deps, ctx });
  const before = readCutoff(ctx.input);
  const { ids, kept } = await port.preview({ before });
  if (ids.length === 0) return { deleted: [], kept: safeKept(kept) };
  const cutoff = new Date(before);
  const cutoffLabel = Number.isNaN(cutoff.getTime()) ? String(before) : cutoff.toISOString();
  const decision = await createToolHumanConfirmer({ surfaces })({ ctx, description: {
    // This card has its own copy. The catalog summary is for discovery.
    description: "",
    toolId: CLEANUP, errorCode: "CHAT_CLEANUP", title: "Remove the reviewed older conversations?",
    details: [{ label: "Conversations", value: String(ids.length) }, { label: "Before", value: cutoffLabel }],
    confirmLabel: "Delete conversations", humanOnly: true,
  } }, options);
  if (!decision.confirmed) return { ok: false, reason: decision.reason };
  return applyCleanup({ port, ctx, ids, before });
}

async function deleteSelected({ deps, ctx, surfaces }: ConfirmedCall, options: ToolExecutionOptions = {}) {
  const port = await cleanupPort({ deps, ctx });
  const ids = readSelection(ctx.input);
  if (ids.length === 0) return { deleted: [], kept: [] };
  const decision = await createToolHumanConfirmer({ surfaces })({ ctx, description: {
    // This card has its own copy. The catalog summary is for discovery.
    description: "",
    toolId: DELETE_SELECTED, errorCode: "CHAT_DELETE_SELECTION", title: "Delete these saved conversations?",
    details: [{ label: "Conversations", value: String(ids.length) }], confirmLabel: "Delete conversations", humanOnly: true,
  } }, options);
  if (!decision.confirmed) return { ok: false, reason: decision.reason };
  return applyCleanup({ port, ctx, ids });
}

export function contributeChatBulkTools(_required = {}, _optional = {}): ToolContributor<Deps, ChatDeleteSurfaceDeps> {
  return { domain: DOMAIN, risk, build: (deps, surfaces) => buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/chat-bulk-tools.ts",
    catalog: indexCatalogById({ catalog: chatBulkCatalog }), metadata: chatBulkMetadata, derivedRisk: risk,
    handlers: {
      [PREVIEW]: ctx => previewCleanup({ deps, ctx }),
      [CLEANUP]: (ctx, options) => confirmCleanup({ deps, ctx, surfaces }, options),
      [DELETE_SELECTED]: (ctx, options) => deleteSelected({ deps, ctx, surfaces }, options),
    },
  }) };
}
