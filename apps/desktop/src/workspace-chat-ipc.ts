/**
 * @file The main-process half of the desktop chat: every `workspace:chat:*`, `runner:agents:*`,
 * `workspace:conversations:*` and `runner:working-directory:*` invoke channel the ported pane calls,
 * backed by one embedded assistant host and the app-level conversation store.
 *
 * The shipped boot still uses `runner-ipc-stubs.ts`. Boot must select either this handler table
 * or the stubs before wiring the workspace host, because Electron rejects duplicate handlers.
 *
 * **Channel literals are INLINED, not imported from `src/contracts/*.ts`** — same trade, same reason
 * as `runner-ipc-stubs.ts`: those contracts import `./sections.js`, which only exists after a build,
 * and main loads `.ts` sources directly. `workspace-chat-ipc.test.ts` parses the contract sources and
 * fails on any drift, so the contracts stay the source of truth. Type-only imports are erased and safe.
 *
 * Streaming over a request/response IPC: `start` attaches the run's `RunLifecycle.stream()`
 * subscription BEFORE it resolves (the contract's own load-bearing ordering — see
 * `contracts/workspace-chat.ts`), and every event is pushed on `workspace:chat:event` tagged with the
 * renderer-minted `subscriptionId`.
 */
import path from "node:path";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { DesktopIpcFailureCode } from "./contracts/desktop-ipc-failure.ts";
import { DesktopIpcRefusal, recordDesktopIpcFailure } from "./desktop-ipc-failure.ts";
import type { RunProtocolEvent } from "@jini-ai/protocol";
import type { AssistantHost, ConversationStorePort, TurnOptions } from "@jini-ai/daemon/host";
import type { ChatMessage } from "@jini-ai/chat/core";
import type { TurnAddressee } from "./desktop-agent-tools.ts";
import type { WorkspaceChatEventMessage, WorkspaceChatReattachInput, WorkspaceChatRunSnapshot, WorkspaceChatStartInput } from "./contracts/workspace-chat.ts";
import type { AgentInventorySummary } from "@jini-ai/core/contracts/agents/inventory";
import type { RenameConversationInput, SaveConversationMessageInput } from "./contracts/workspace-conversations.ts";

const WORKSPACE_CHAT_IPC = Object.freeze({
  start: "workspace:chat:start",
  reattach: "workspace:chat:reattach",
  detach: "workspace:chat:detach",
  stop: "workspace:chat:stop",
  status: "workspace:chat:status",
  event: "workspace:chat:event",
  navigate: "workspace:chat:navigate",
});

const AGENT_INVENTORY_IPC = Object.freeze({
  list: "runner:agents:list",
  rescan: "runner:agents:rescan",
  daemonOnline: "runner:daemon:online",
});

const CONVERSATION_IPC = Object.freeze({
  list: "workspace:conversations:list",
  create: "workspace:conversations:create",
  rename: "workspace:conversations:rename",
  delete: "workspace:conversations:delete",
  loadMessages: "workspace:conversations:load-messages",
  saveMessage: "workspace:conversations:save-message",
});

const WORKING_DIRECTORY_IPC = Object.freeze({
  pick: "runner:working-directory:pick",
  exists: "runner:working-directory:exists",
  normalize: "runner:working-directory:normalize",
});

/** Every invoke channel this module claims — `runner-ipc-stubs.ts` must not stub any of them. */
const DESKTOP_CHAT_INVOKE_CHANNELS: readonly string[] = Object.freeze([
  WORKSPACE_CHAT_IPC.start, WORKSPACE_CHAT_IPC.reattach, WORKSPACE_CHAT_IPC.detach, WORKSPACE_CHAT_IPC.stop, WORKSPACE_CHAT_IPC.status,
  ...Object.values(AGENT_INVENTORY_IPC),
  ...Object.values(CONVERSATION_IPC),
  ...Object.values(WORKING_DIRECTORY_IPC),
]);

/** The slice of a `WebContents` a subscription pushes to. */
interface EventSink {
  send(channel: string, message: WorkspaceChatEventMessage): void;
  isDestroyed(): boolean;
}

/** The invocation's original frame. Electron returns null if the frame is gone. */
type ChatInvokeEvent = { sender: EventSink; senderFrame?: { parent: unknown; url: string } | null };
type ChatHandler = (event: ChatInvokeEvent, ...args: any[]) => unknown;

interface ChatIpcMain {
  handle(channel: string, listener: ChatHandler): void;
}

class WorkspaceChatIpcError extends DesktopIpcRefusal {}

type AllowedSender = (required: { sender: EventSink; frameUrl: string }, optional?: Record<string, never>) => boolean;

function isAdmitted({ event, allowedSender }: { event: ChatInvokeEvent; allowedSender: AllowedSender }, _optional = {}): boolean {
  const { sender, senderFrame } = event;
  return !!senderFrame && senderFrame.parent === null && !sender.isDestroyed()
    && allowedSender({ sender, frameUrl: senderFrame.url });
}

function assertAdmitted({ event, allowedSender }: { event: ChatInvokeEvent; allowedSender: AllowedSender }, _optional = {}): void {
  if (!isAdmitted({ event, allowedSender })) throw new WorkspaceChatIpcError("Chat is only available in the main window.");
}

/** The pane's start input plus the active site the shell renderer reports for THIS turn. */
type DesktopChatStartInput = WorkspaceChatStartInput & { activeSiteDir?: string | null };

interface WorkspaceChatIpcDeps {
  ipcMain: ChatIpcMain;
  reporter?: Pick<ErrorReporter, "record">;
  allowedSender: AllowedSender;
  /** Site approvals share the embedded chat's live shell admission check. */
  answerSiteSurface?: (required: { toolName: string; params: Record<string, unknown> }) => Promise<unknown>;
  statDirectory: (required: { directory: string }, optional?: Record<string, never>) => boolean;
  /** A promise: the runtime binds its loopback listener asynchronously, while these handlers must
   *  be registered synchronously before the shell window can call any of them. */
  runtime: Promise<Pick<AssistantHost<TurnAddressee>, "lifecycle" | "startTurn">>;
  conversations: ConversationStorePort<ChatMessage>;
  /** Resolves a renderer-reported site dir to a TRACKED site, or `null`. Never trusts the path itself. */
  resolveAddressee: (input: { siteDir: string }, options?: Record<string, never>) => TurnAddressee | null;
  listAgents: (required: { rescan: boolean }) => Promise<AgentInventorySummary[]>;
  pickDirectory: (required: Record<string, never>, optional?: { currentDirectory?: string }) => Promise<string | null>;
}

/**
 * The turn's addressee from the renderer's report: only a site this app tracks counts, so a
 * renderer cannot point the agent's site tools at an arbitrary folder. Pure over its port.
 * @complexity O(1) plus the resolver.
 */
function addresseeForStart({ input, resolve }: { input: DesktopChatStartInput; resolve: WorkspaceChatIpcDeps["resolveAddressee"] }, _options = {}): TurnAddressee | null {
  const siteDir = input.activeSiteDir;
  return typeof siteDir === "string" && siteDir !== "" ? resolve({ siteDir }) : null;
}

/** Translate only renderer DTO fields. Attachment grants require a trusted main-process binding. */
function turnOptions(
  { input, resolve }: { input: DesktopChatStartInput; resolve: WorkspaceChatIpcDeps["resolveAddressee"] },
  _optional: Record<string, never> = {},
): TurnOptions<TurnAddressee> {
  const { conversationId, model, reasoning } = input;
  return {
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(model === undefined ? {} : { model }),
    ...(reasoning === undefined ? {} : { reasoning }),
    scope: addresseeForStart({ input, resolve }),
  };
}

type ChatRuntime = Awaited<WorkspaceChatIpcDeps["runtime"]>;
type RuntimeAccess = (required: { event: ChatInvokeEvent }, optional?: Record<string, never>) => Promise<ChatRuntime>;
type SubscriptionInput = { subscriptionId: string };
type RunInput = { runId: string };

type Subscription = {
  sender: EventSink;
  attach(required: RunInput & { lifecycle: ChatRuntime["lifecycle"]; afterCursor: string | null }, optional?: Record<string, never>): Promise<void>;
  close(required: Record<string, never>, optional?: Record<string, never>): void;
};

function createRunSubscription(
  { event, subscriptionId, allowedSender, release }: { event: ChatInvokeEvent; subscriptionId: string; allowedSender: AllowedSender; release: () => void },
  _optional = {},
): Subscription {
  let closed = false;
  let unsubscribe: (() => void) | undefined;
  const close: Subscription["close"] = (_required, _optional = {}) => {
    if (closed) return;
    closed = true;
    release();
    unsubscribe?.();
  };
  const push = ({ message }: { message: WorkspaceChatEventMessage }, _optional = {}) => {
    if (closed) return;
    if (!isAdmitted({ event, allowedSender })) { close({}); return; }
    try { event.sender.send(WORKSPACE_CHAT_IPC.event, message); }
    catch { close({}); } // Electron may lose the frame between checking it and sending.
  };
  const onEvent = (item: RunProtocolEvent) => {
    push({ message: { subscriptionId, kind: "event", event: item } });
    if (item.kind !== "end") return;
    push({ message: { subscriptionId, kind: "closed", reason: "terminal" } });
    close({});
  };
  const attach: Subscription["attach"] = async ({ lifecycle, runId, afterCursor }, _optional = {}) => {
    if (closed) return;
    const result = await lifecycle.stream({ runId, onEvent }, { afterCursor });
    if (result.kind === "ok") {
      // Replay or detach can close the subscription before stream returns its handle.
      if (closed) result.unsubscribe();
      else unsubscribe = result.unsubscribe;
      return;
    }
    push({ message: { subscriptionId, kind: "closed", reason: result.kind === "unknown-run" ? "unknown-run" : "replay-gap" } });
    close({});
  };
  return { sender: event.sender, attach, close };
}

type RunHandlerPorts = Pick<WorkspaceChatIpcDeps, "ipcMain" | "reporter" | "allowedSender" | "resolveAddressee"> & { getRuntime: RuntimeAccess };

function subscriptionOwner(
  { allowedSender }: Pick<WorkspaceChatIpcDeps, "allowedSender">,
  _optional = {},
): { subscriptions: Map<string, Subscription>; reserve: (required: SubscriptionInput & { event: ChatInvokeEvent }) => Subscription } {
  const subscriptions = new Map<string, Subscription>();
  const reserve = ({ event, subscriptionId }: SubscriptionInput & { event: ChatInvokeEvent }, _optional = {}): Subscription => {
    if (typeof subscriptionId !== "string" || subscriptionId.length === 0) {
      throw new WorkspaceChatIpcError("A valid subscription ID is required.");
    }
    if (subscriptions.has(subscriptionId)) throw new WorkspaceChatIpcError("This subscription ID is already in use.");
    const subscription = createRunSubscription({ event, subscriptionId, allowedSender, release: () => { subscriptions.delete(subscriptionId); } });
    subscriptions.set(subscriptionId, subscription);
    return subscription;
  };
  return { subscriptions, reserve };
}

function startAndAttach(
  { getRuntime, resolveAddressee, reporter }: Omit<RunHandlerPorts, "ipcMain" | "allowedSender">,
  _optional = {},
): (required: { event: ChatInvokeEvent; input: DesktopChatStartInput; subscription: Subscription }) => Promise<{ runId: string } | ReturnType<typeof recordDesktopIpcFailure>> {
  return async ({ event, input, subscription }) => {
    let acceptedRunId: string | undefined;
    try {
      const runtime = await getRuntime({ event });
      const { runId } = await runtime.startTurn({ prompt: input.prompt, agentId: input.agentId }, turnOptions({ input, resolve: resolveAddressee }));
      acceptedRunId = runId;
      await subscription.attach({ lifecycle: runtime.lifecycle, runId, afterCursor: null });
      return { runId };
    } catch (error) {
      subscription.close({});
      // Keep an accepted run available for reattachment; repeating start could repeat its work.
      if (acceptedRunId === undefined) throw error;
      return recordDesktopIpcFailure({ reporter, error, operation: "desktop.chat.attach", code: "CHAT_ATTACH_FAILED" }, { runId: acceptedRunId });
    }
  };
}

function registerRunHandlers(
  { ipcMain, allowedSender, getRuntime, resolveAddressee, reporter }: RunHandlerPorts,
  _optional = {},
): () => number {
  const { subscriptions, reserve } = subscriptionOwner({ allowedSender });
  const begin = startAndAttach({ getRuntime, resolveAddressee, reporter });
  ipcMain.handle(WORKSPACE_CHAT_IPC.start, (event, input: DesktopChatStartInput) =>
    begin({ event, input, subscription: reserve({ event, subscriptionId: input.subscriptionId }) }));
  ipcMain.handle(WORKSPACE_CHAT_IPC.reattach, async (event, { subscriptionId, runId, afterCursor }: WorkspaceChatReattachInput) => {
    const subscription = reserve({ event, subscriptionId });
    try {
      const { lifecycle } = await getRuntime({ event });
      await subscription.attach({ lifecycle, runId, afterCursor: afterCursor ?? null });
    } catch (error) { subscription.close({}); throw error; }
  });
  ipcMain.handle(WORKSPACE_CHAT_IPC.detach, ({ sender }, { subscriptionId }: SubscriptionInput) => {
    const subscription = subscriptions.get(subscriptionId);
    if (subscription?.sender === sender) subscription.close({});
  });
  ipcMain.handle(WORKSPACE_CHAT_IPC.stop, async (event, { runId }: RunInput) => {
    const { lifecycle } = await getRuntime({ event });
    await lifecycle.cancel({ runId, reason: "Stopped by the operator." });
  });
  ipcMain.handle(WORKSPACE_CHAT_IPC.status, async (event, { runId }: RunInput): Promise<WorkspaceChatRunSnapshot | null> => {
    const { lifecycle } = await getRuntime({ event });
    const run = await lifecycle.get({ runId });
    return run === undefined ? null : { runId: run.id, state: run.state };
  });
  return () => subscriptions.size;
}

function registerAuxiliaryHandlers(
  { ipcMain, conversations, listAgents, pickDirectory, statDirectory, isOnline }: Omit<WorkspaceChatIpcDeps, "runtime"> & { isOnline: () => boolean },
  _optional = {},
): void {
  const existingDirectory = ({ directory }: { directory: unknown }, _optional = {}): string | null => {
    if (typeof directory !== "string" || directory === "") return null;
    try {
      const exists = statDirectory({ directory });
      return exists ? directory : null;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw error;
    }
  };
  ipcMain.handle(AGENT_INVENTORY_IPC.list, () => listAgents({ rescan: false }));
  ipcMain.handle(AGENT_INVENTORY_IPC.rescan, () => listAgents({ rescan: true }));
  ipcMain.handle(AGENT_INVENTORY_IPC.daemonOnline, isOnline);
  ipcMain.handle(CONVERSATION_IPC.list, () => conversations.list({}));
  ipcMain.handle(CONVERSATION_IPC.create, () => conversations.create({}));
  ipcMain.handle(CONVERSATION_IPC.rename, (_event, input: RenameConversationInput) => conversations.rename(input));
  ipcMain.handle(CONVERSATION_IPC.delete, (_event, { id }: { id: string }) => conversations.remove({ id }));
  ipcMain.handle(CONVERSATION_IPC.loadMessages, (_event, { conversationId }: { conversationId: string }) => conversations.loadMessages({ conversationId }));
  ipcMain.handle(CONVERSATION_IPC.saveMessage, (_event, input: SaveConversationMessageInput) => conversations.saveMessage(input));
  ipcMain.handle(WORKING_DIRECTORY_IPC.pick, (_event, currentDirectory?: string) => pickDirectory({}, { currentDirectory }));
  ipcMain.handle(WORKING_DIRECTORY_IPC.exists, (_event, directory: unknown) => existingDirectory({ directory }) !== null);
  ipcMain.handle(WORKING_DIRECTORY_IPC.normalize, (_event, directory: unknown) => {
    const existing = existingDirectory({ directory });
    return existing === null ? null : path.resolve(existing);
  });
}

const ANSWER_CHANNEL = "workspace:chat:site-surface-answer";

const FAILURE_FAMILIES: readonly (readonly [readonly string[], string, DesktopIpcFailureCode])[] = [
  [[WORKSPACE_CHAT_IPC.start], "desktop.chat.start", "CHAT_START_FAILED"],
  [[WORKSPACE_CHAT_IPC.reattach], "desktop.chat.attach", "CHAT_ATTACH_FAILED"],
  [[WORKSPACE_CHAT_IPC.stop], "desktop.chat.stop", "CHAT_STOP_FAILED"],
  [[WORKSPACE_CHAT_IPC.status], "desktop.chat.status", "CHAT_STATUS_FAILED"],
  [[AGENT_INVENTORY_IPC.list, AGENT_INVENTORY_IPC.rescan], "desktop.chat.inventory", "CHAT_INVENTORY_FAILED"],
  [Object.values(CONVERSATION_IPC), "desktop.chat.conversation", "CHAT_CONVERSATION_FAILED"],
  [Object.values(WORKING_DIRECTORY_IPC), "desktop.chat.directory", "CHAT_DIRECTORY_FAILED"],
  [[ANSWER_CHANNEL], "desktop.chat.answer", "CHAT_ANSWER_FAILED"],
];

function admitChatHandlers(
  { ipcMain, allowedSender, reporter }: Pick<WorkspaceChatIpcDeps, "ipcMain" | "allowedSender" | "reporter">,
  _optional = {},
): ChatIpcMain {
  return { handle: (channel, handler) => {
    const family = FAILURE_FAMILIES.find(([channels]) => channels.includes(channel));
    ipcMain.handle(channel, async (event, ...args) => {
      assertAdmitted({ event, allowedSender });
      try { return await handler(event, ...args); }
      catch (error) {
        if (!family || error instanceof DesktopIpcRefusal) throw error;
        const [, operation, code] = family;
        return recordDesktopIpcFailure({ reporter, error, operation, code });
      }
    });
  } };
}

/** Register every chat invoke behind the same shell admission check. */
function registerWorkspaceChatIpc(deps: WorkspaceChatIpcDeps, _optional: Record<string, never> = {}): { activeSubscriptions: () => number } {
  const { allowedSender } = deps;
  const ipcMain = admitChatHandlers(deps);
  let online = false;
  const ready = deps.runtime.then(runtime => { online = true; return runtime; }, () => undefined);
  const getRuntime: RuntimeAccess = async ({ event }, _optional = {}) => {
    const runtime = await ready;
    assertAdmitted({ event, allowedSender });
    if (!runtime) throw new WorkspaceChatIpcError("The desktop assistant is offline.");
    return runtime;
  };
  const activeSubscriptions = registerRunHandlers({ ...deps, ipcMain, getRuntime });
  registerAuxiliaryHandlers({ ...deps, ipcMain, isOnline: () => online });
  const { answerSiteSurface } = deps;
  if (answerSiteSurface) {
    ipcMain.handle(ANSWER_CHANNEL, (_event, input) => answerSiteSurface(input));
  }
  return { activeSubscriptions };
}

export { registerWorkspaceChatIpc, addresseeForStart, DESKTOP_CHAT_INVOKE_CHANNELS, WORKSPACE_CHAT_IPC, AGENT_INVENTORY_IPC, CONVERSATION_IPC, WORKING_DIRECTORY_IPC };
export type { WorkspaceChatIpcDeps, EventSink, ChatIpcMain };
