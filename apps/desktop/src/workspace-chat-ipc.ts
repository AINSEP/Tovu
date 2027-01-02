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
import { afterSettled, orFallback, orFallbackSync } from "@jini-ai/core/errors/idioms";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { DesktopIpcFailureCode } from "./contracts/desktop-ipc-failure.ts";
import { DesktopIpcRefusal, recordDesktopIpcFailure } from "./desktop-ipc-failure.ts";
import type { RunProtocolEvent } from "@jini-ai/protocol";
import type { ConversationStorePort } from "@jini-ai/daemon/host";
import type { ChatMessage } from "@jini-ai/chat/core";
import type { TurnAddressee } from "./desktop-agent-tools.ts";
import { createWorkspaceChatRuns, type ChatRuntime, type WorkspaceChatRun, type WorkspaceChatStop } from "./workspace-chat-runs.ts";
import type { WorkspaceChatSessionPorts } from "./workspace-chat-sessions.ts";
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
  runtime: Promise<ChatRuntime>;
  nativeSessions?: WorkspaceChatSessionPorts;
  conversations: ConversationStorePort<ChatMessage> | Promise<ConversationStorePort<ChatMessage>>;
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

type RuntimeAccess = (required: { event: ChatInvokeEvent }, optional?: Record<string, never>) => Promise<ChatRuntime>;
type SubscriptionInput = { subscriptionId: string };
type RunInput = { runId: string };

type RunControls = ReturnType<typeof createWorkspaceChatRuns>;
type AttachInput = { run: WorkspaceChatRun; lifecycle: ChatRuntime["lifecycle"]; afterCursor: string | null };
type Subscription = {
  attach(required: AttachInput, optional?: Record<string, never>): Promise<boolean>;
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
    unsubscribe = undefined;
  };
  const push = ({ message }: { message: WorkspaceChatEventMessage }, _optional = {}) => {
    if (closed) return;
    if (!isAdmitted({ event, allowedSender })) { close({}); return; }
    // Electron may lose the frame between checking it and sending.
    const sent = orFallbackSync({ work: () => { event.sender.send(WORKSPACE_CHAT_IPC.event, message); return true; }, fallback: false, step: "Send workspace chat event" });
    if (!sent) close({});
  };
  const onEvent = (item: RunProtocolEvent) => {
    push({ message: { subscriptionId, kind: "event", event: item } });
    if (item.kind !== "end") return;
    push({ message: { subscriptionId, kind: "closed", reason: "terminal" } });
    close({});
  };
  const notify = ({ message }: { message: string }, _optional = {}): void => push({ message: { subscriptionId, kind: "notice", message } });
  const disconnected = ({ reason }: { reason: "unknown-run" | "replay-gap" }, _optional = {}): void => {
    push({ message: { subscriptionId, kind: "closed", reason } });
    close({});
  };
  const attach = bindSubscriptionAttach({ isClosed: () => closed, onEvent, notify, disconnected,
    setUnsubscribe: ({ release: detach }) => {
      unsubscribe?.();
      if (closed) detach();
      else unsubscribe = detach;
    },
  });
  return { attach, close };
}

const RESUME_NOTICE = "The agent couldn’t reopen its session. Continuing from chat history.";

function bindSubscriptionAttach(
  { isClosed, onEvent, notify, disconnected, setUnsubscribe }: {
    isClosed(): boolean;
    onEvent(event: RunProtocolEvent): void;
    notify(required: { message: string }): void;
    disconnected(required: { reason: "unknown-run" | "replay-gap" }): void;
    setUnsubscribe(required: { release: () => void }): void;
  },
  _optional = {},
): Subscription["attach"] {
  const attach: Subscription["attach"] = async ({ lifecycle, run, afterCursor }, _optional = {}) => {
    if (isClosed()) return true;
    if (run.retried) notify({ message: RESUME_NOTICE });
    let resolveAttach!: (ok: boolean) => void;
    const attached = new Promise<boolean>(resolve => { resolveAttach = resolve; });
    const watcher = subscriptionWatcher({ run, onEvent, follow: async ({ next }) => {
      if (!await attached) return;
      await afterSettled({ promise: next.ready ?? Promise.resolve() });
      await attach({ lifecycle, run: next, afterCursor: null });
    }, disconnected });
    let ok = false;
    try {
      const result = await lifecycle.stream({ runId: run.runId, onEvent: watcher }, { afterCursor });
      if (result.kind !== "ok") {
        disconnected({ reason: result.kind === "unknown-run" ? "unknown-run" : "replay-gap" });
        return false;
      }
      // Replay or detach can close the subscription before stream returns its handle.
      setUnsubscribe({ release: result.unsubscribe });
      ok = true;
      return true;
    } finally { resolveAttach(ok); }
  };
  return attach;
}

function subscriptionWatcher(
  { run, onEvent, follow, disconnected }: {
    run: WorkspaceChatRun;
    onEvent(event: RunProtocolEvent): void;
    follow(required: { next: WorkspaceChatRun }): Promise<void>;
    disconnected(required: { reason: "replay-gap" }): void;
  },
  _optional = {},
): (event: RunProtocolEvent) => void {
  // Delay errors only for a resume candidate, so a refused attempt never paints a failed reply.
  const errors: RunProtocolEvent[] = [];
  const flushErrors = (): void => { for (const error of errors.splice(0)) onEvent(error); };
  return event => {
    if (run.active) flushErrors();
    if (run.resume && !run.active && event.kind === "error") { errors.push(event); return; }
    if (event.kind !== "end" || !run.next) { onEvent(event); return; }
    const pendingNext = run.next;
    void orFallback({ work: async () => {
      const next = await pendingNext;
      if (next) await follow({ next });
      else { flushErrors(); onEvent(event); }
      return true;
    }, fallback: false, step: "Follow the resumed workspace chat run" }).then(followed => { if (!followed) disconnected({ reason: "replay-gap" }); });
  };
}

type RunHandlerPorts = Pick<WorkspaceChatIpcDeps, "ipcMain" | "reporter" | "allowedSender" | "resolveAddressee"> & { getRuntime: RuntimeAccess; runs: RunControls };

function subscriptionOwner(
  { allowedSender }: Pick<WorkspaceChatIpcDeps, "allowedSender">,
  _optional = {},
) {
  // Renderers mint IDs independently. A duplicate is meaningful only within the same window.
  const subscriptions = new WeakMap<EventSink, Map<string, Subscription>>();
  let active = 0;
  const reserve = ({ event, subscriptionId }: SubscriptionInput & { event: ChatInvokeEvent }, _optional = {}): Subscription => {
    if (typeof subscriptionId !== "string" || subscriptionId.length === 0) {
      throw new WorkspaceChatIpcError("A valid subscription ID is required.");
    }
    const owned = subscriptions.get(event.sender) ?? new Map<string, Subscription>();
    if (owned.has(subscriptionId)) throw new WorkspaceChatIpcError("This subscription ID is already in use.");
    const subscription = createRunSubscription({ event, subscriptionId, allowedSender, release: () => {
      if (owned.delete(subscriptionId)) active--;
    } });
    owned.set(subscriptionId, subscription);
    subscriptions.set(event.sender, owned);
    active++;
    return subscription;
  };
  return { subscriptions, reserve, size: () => active };
}

function startAndAttach(
  { getRuntime, resolveAddressee, reporter, allowedSender, runs }: Omit<RunHandlerPorts, "ipcMain">,
  _optional = {},
): (required: { event: ChatInvokeEvent; input: DesktopChatStartInput; subscription: Subscription; stop: WorkspaceChatStop }) =>
  Promise<{ runId: string } | ReturnType<typeof recordDesktopIpcFailure>> {
  return async ({ event, input, subscription, stop }) => {
    let run: WorkspaceChatRun | undefined;
    try {
      const runtime = await getRuntime({ event });
      const scope = { addressee: addresseeForStart({ input, resolve: resolveAddressee }) };
      run = await runs.start({ runtime, input, scope, stop, checkStart: () => {
        assertAdmitted({ event, allowedSender });
        if (stop.requested) throw new WorkspaceChatIpcError("The turn was stopped before the agent started.");
      } });
      stop.runId = run.runId;
      if (stop.requested) await runs.stop({ runId: run.runId, runtime });
      await run.ready;
      const ok = await subscription.attach({ lifecycle: runtime.lifecycle, run, afterCursor: null });
      run.attached?.({ ok });
      return { runId: run.runId };
    } catch (error) {
      run?.attached?.({ ok: false });
      subscription.close({});
      // Keep an accepted run available for reattachment; repeating start could repeat its work.
      if (!run) throw error;
      return recordDesktopIpcFailure({ reporter, error, operation: "desktop.chat.attach", code: "CHAT_ATTACH_FAILED" }, { runId: run.runId });
    }
  };
}

type PendingStarts = WeakMap<EventSink, Map<string, WorkspaceChatStop>>;

function registerRunControls(
  { ipcMain, getRuntime, runs, pending }: Pick<RunHandlerPorts, "ipcMain" | "getRuntime" | "runs"> & { pending: PendingStarts },
  _optional = {},
): void {
  ipcMain.handle(WORKSPACE_CHAT_IPC.stop, async (event, { runId }: RunInput) => {
    // Before start acknowledges, the sender can request Stop through its own subscription ID.
    const starting = pending.get(event.sender)?.get(runId);
    if (starting) {
      starting.requested = true;
      if (!starting.runId) return;
      runId = starting.runId;
    }
    const runtime = await getRuntime({ event });
    await runs.stop({ runId, runtime });
  });
  ipcMain.handle(WORKSPACE_CHAT_IPC.status, async (event, { runId }: RunInput): Promise<WorkspaceChatRunSnapshot | null> => {
    const { lifecycle } = await getRuntime({ event });
    const live = await runs.target({ runId });
    const run = await lifecycle.get({ runId: live.runId });
    return run === undefined ? null : { runId, state: run.state };
  });
}

function registerRunHandlers(ports: RunHandlerPorts, _optional = {}): () => number {
  const { ipcMain, allowedSender, getRuntime, runs } = ports;
  const { subscriptions, reserve, size } = subscriptionOwner({ allowedSender });
  const pending: PendingStarts = new WeakMap();
  const begin = startAndAttach(ports);
  ipcMain.handle(WORKSPACE_CHAT_IPC.start, (event, input: DesktopChatStartInput) => {
    const { subscriptionId } = input;
    const starts = pending.get(event.sender) ?? new Map<string, WorkspaceChatStop>();
    if (starts.has(subscriptionId)) throw new WorkspaceChatIpcError("This subscription ID is already in use.");
    const subscription = reserve({ event, subscriptionId });
    const stop = { requested: false };
    starts.set(subscriptionId, stop);
    pending.set(event.sender, starts);
    return begin({ event, input, subscription, stop }).finally(() => { starts.delete(subscriptionId); });
  });
  ipcMain.handle(WORKSPACE_CHAT_IPC.reattach, async (event, { subscriptionId, runId, afterCursor }: WorkspaceChatReattachInput) => {
    const subscription = reserve({ event, subscriptionId });
    try {
      const { lifecycle } = await getRuntime({ event });
      const run = await runs.target({ runId });
      await afterSettled({ promise: run.ready ?? Promise.resolve() });
      await subscription.attach({ lifecycle, run, afterCursor: afterCursor ?? null });
    } catch (error) { subscription.close({}); throw error; }
  });
  ipcMain.handle(WORKSPACE_CHAT_IPC.detach, ({ sender }, { subscriptionId }: SubscriptionInput) => {
    subscriptions.get(sender)?.get(subscriptionId)?.close({});
  });
  registerRunControls({ ipcMain, getRuntime, runs, pending });
  return size;
}

function registerAuxiliaryHandlers(
  { ipcMain, conversations, listAgents, pickDirectory, statDirectory, isOnline, runs }: Omit<WorkspaceChatIpcDeps, "runtime"> & { isOnline: () => boolean; runs: RunControls },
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
  ipcMain.handle(CONVERSATION_IPC.list, async () => (await conversations).list({}));
  ipcMain.handle(CONVERSATION_IPC.create, async () => (await conversations).create({}));
  ipcMain.handle(CONVERSATION_IPC.rename, async (_event, input: RenameConversationInput) => (await conversations).rename(input));
  ipcMain.handle(CONVERSATION_IPC.delete, async (_event, { id }: { id: string }) => {
    const result = await (await conversations).remove({ id });
    await runs.remove({ conversationId: id });
    return result;
  });
  ipcMain.handle(CONVERSATION_IPC.loadMessages, async (_event, { conversationId }: { conversationId: string }) => (await conversations).loadMessages({ conversationId }));
  ipcMain.handle(CONVERSATION_IPC.saveMessage, async (_event, input: SaveConversationMessageInput) => (await conversations).saveMessage(input));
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
  const runs = createWorkspaceChatRuns(deps);
  const activeSubscriptions = registerRunHandlers({ ...deps, ipcMain, getRuntime, runs });
  registerAuxiliaryHandlers({ ...deps, ipcMain, runs, isOnline: () => online });
  const { answerSiteSurface } = deps;
  if (answerSiteSurface) {
    ipcMain.handle(ANSWER_CHANNEL, (_event, input) => answerSiteSurface(input));
  }
  return { activeSubscriptions };
}

export { registerWorkspaceChatIpc, addresseeForStart, DESKTOP_CHAT_INVOKE_CHANNELS, WORKSPACE_CHAT_IPC, AGENT_INVENTORY_IPC, CONVERSATION_IPC, WORKING_DIRECTORY_IPC };
export type { WorkspaceChatIpcDeps, EventSink, ChatIpcMain };
