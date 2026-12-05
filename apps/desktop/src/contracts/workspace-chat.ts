/**
 * Browser-safe contract for the LEFT-hand "Workspace chat" — Runner's operator agent.
 *
 * Mirrors `runtime-inventory.ts`/`the project registry contract`: channel constants and DTOs only,
 * no logic. The one structural difference is that a chat turn STREAMS, and Electron's
 * `ipcRenderer.invoke` is strictly request/response — so this contract has two halves:
 *
 *   - **Invoke channels** (`start`/`reattach`/`detach`/`stop`/`status`), renderer → main.
 *   - **Push channels** (`event`/`navigate`), main → renderer via `webContents.send`.
 *
 * A renderer subscription is identified by a renderer-minted {@link WorkspaceChatStartInput.subscriptionId},
 * NOT by the run id, and the id is supplied on the way IN rather than handed back on the way out.
 * That ordering is load-bearing: main attaches its `RunLifecycle.stream()` subscription inside the
 * `start` handler, before the invoke resolves, so there is no window in which the run is live but
 * nobody is listening. It also means one run can carry several independent subscriptions (a reattach
 * after a pane remount) without either of them having to guess when the other detached.
 *
 * Run events cross as `@jini-ai/protocol`'s canonical `RunProtocolEvent` envelope — the same shape
 * an SSE transport would carry. Reducing those wire deltas into `@jini-ai/chat`'s renderable
 * `AgentEvent` vocabulary is the renderer transport's job, per that package's own transport-adapter
 * contract; main stays free of chat display types.
 */
import type { RunProtocolEvent, RunState } from '@jini-ai/protocol';
export { desktopVerbForAgentToolName, mcpToolNameForVerb } from './sections.js';

export const WORKSPACE_CHAT_CHANNELS = {
  /** invoke: begin a turn and attach a subscription to it in one round trip. */
  start: 'workspace:chat:start',
  /** invoke: attach a subscription to an already-running (or already-finished) run. */
  reattach: 'workspace:chat:reattach',
  /** invoke: drop a subscription. The run itself keeps going — see `WorkspaceChatTransport`. */
  detach: 'workspace:chat:detach',
  /** invoke: request cancellation of a run. */
  stop: 'workspace:chat:stop',
  /** invoke: one-shot status read for a run id. */
  status: 'workspace:chat:status',
  /** push (main → renderer): one `RunProtocolEvent` for one subscription. */
  event: 'workspace:chat:event',
  /** push (main → renderer): the `desktop.navigate` tool moved the top nav. */
  navigate: 'workspace:chat:navigate',
} as const;

export interface WorkspaceChatStartInput {
  /** Renderer-minted. Scopes every pushed event back to the pane that asked for it. */
  subscriptionId: string;
  /** The already-flattened transcript sent to the agent CLI for a cold turn. */
  prompt: string;
  /** Redacted newest user turn, used only if main owns a matching native session. */
  latestPrompt?: string;
  previousAssistantMessageId?: string;
  assistantMessageId?: string;
  /** An `AgentInventorySummary.id` from the runtime inventory. */
  agentId: string;
  /** Stable conversation identity for automatic fallback audit attribution. */
  conversationId?: string;
  model?: string;
  reasoning?: string;
  /** Absolute paths of this turn's staged `+` attachments (`chat-attachments.ts`). */
  attachmentPaths?: readonly string[];
}

export interface WorkspaceChatStartResult {
  runId: string;
}

export interface WorkspaceChatReattachInput {
  subscriptionId: string;
  runId: string;
  /**
   * Opaque `RunProtocolEvent.opaqueCursor` to resume after. Omitted or `null` replays the run's
   * whole retained history, which is what a fresh pane wants.
   */
  afterCursor?: string | null;
}

/** Why a subscription stopped receiving events, pushed as the final message on its channel. */
export type WorkspaceChatDetachReason =
  /** The run reached a terminal state. `end` was already delivered. */
  | 'terminal'
  /** The event log could not replay from the requested cursor — the renderer must restart the turn. */
  | 'replay-gap'
  /** The run id is unknown to this daemon (evicted, or never existed). */
  | 'unknown-run';

export type WorkspaceChatEventMessage =
  | { subscriptionId: string; kind: 'event'; event: RunProtocolEvent }
  | { subscriptionId: string; kind: 'notice'; message: string }
  | { subscriptionId: string; kind: 'closed'; reason: WorkspaceChatDetachReason };

export interface WorkspaceChatRunSnapshot {
  runId: string;
  state: RunState;
}
