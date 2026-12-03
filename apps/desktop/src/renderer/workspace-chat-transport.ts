/**
 * `ChatTransport` over Electron IPC — the renderer half of the fleet chat.
 *
 * The port is written for a streaming transport, and Electron's `invoke` is not one. The shape that
 * closes the gap is documented on the main-process side (`apps/desktop/src/workspace-chat-ipc.ts`); what matters
 * here is the consequence: every run's events arrive on ONE shared push channel, tagged with a
 * subscription id this module minted. So this module owns a demultiplexer — one channel listener,
 * installed once, fanning out to per-subscription records — rather than a listener per run. A
 * listener per run is how a pane that remounts mid-conversation ends up rendering every token twice.
 *
 * It is also the reducer. `@jini-ai/chat` renders `AgentEvent`s and deliberately does not know about
 * `@jini-ai/protocol`'s wire vocabulary; reducing one to the other is the transport adapter's job by
 * that package's own contract, so `translateRunEvent` below is the only place the two vocabularies
 * meet.
 */
import { desktopIpcFailureError, readDesktopIpcFailure, unwrapDesktopIpcReply } from "../contracts/desktop-ipc-failure.js";
import { buildTranscript } from '@jini-ai/chat/core';
import type { ChatRunStatus, ChatTransport, ReattachRunOptions, RunHandlers, StartRunInput } from '@jini-ai/chat/core';
import type { RunAgentPayload, RunProtocolEvent, RunState } from '@jini-ai/protocol';
import { parseUsageEvent } from '@jini-ai/chat/core/run-events';
import { desktopVerbForAgentToolName } from '../contracts/workspace-chat.js';
import type { WorkspaceChatEventMessage, WorkspaceChatStartInput } from '../contracts/workspace-chat.js';
import type { RunnerInventoryBridge } from './runner-api.js';
import type { AgentEvent, ToolResultMediaBlock } from "@jini-ai/core/contracts/site/chat-core";

interface SubscriptionRecord {
  readonly handlers: RunHandlers;
  readonly events: AgentEvent[];
  /**
   * Tool-use ids already rendered.
   *
   * `@jini-ai/protocol` states outright that run-event delivery is at-least-once and that the
   * client reducer deduplicates, so this is the reducer holding up its end — and it is not
   * theoretical: `@jini-ai/agent-runtime`'s Claude stream parser emits each `tool_use` twice
   * (once from the streaming `content_block_stop`, once again from the `assistant` wrapper, whose
   * `streamedToolUseIds` guard misses when the wrapper itself arrives twice). Verified live against
   * Claude Code 2.1.221: two distinct log cursors, identical `toolu_…` id.
   */
  readonly renderedToolUseIds: Set<string>;
  /** Agent-reported tool-use ids whose `tool_result` must be dropped too — see `translateAgentPayload`. */
  readonly mirroredToolUseIds: Set<string>;
  errored: boolean;
  settled: boolean;
  /** Resolves the `reattachRun` promise, which must stay pending for the life of the stream. */
  finish: (() => void) | null;
}

let nextSubscriptionSeq = 0;

/** The clock/entropy ports {@link subscriptionRandomPart} reads; defaults are the real globals. */
interface SubscriptionEntropy {
  crypto?: { randomUUID?: () => string } | null;
  now?: () => number;
  random?: () => number;
}

/**
 * The random half of a subscription id: a UUID where the runtime has one, else a time+random token.
 * Uniqueness within this module comes from the sequence number; this part only keeps ids from two
 * transports (or two renderer reloads) from colliding in main's subscription table.
 * Pure given its ports; no errors.
 * @complexity O(1).
 */
export function subscriptionRandomPart(
  _input: Record<string, never> = {},
  { crypto = globalThis.crypto, now = Date.now, random = Math.random }: SubscriptionEntropy = {},
): string {
  return crypto?.randomUUID?.() ?? `${now().toString(36)}-${random().toString(36).slice(2)}`;
}

function mintSubscriptionId(): string {
  nextSubscriptionSeq += 1;
  return `sub-${nextSubscriptionSeq}-${subscriptionRandomPart()}`;
}

/** `@jini-ai/protocol` spells it `cancelled`; `@jini-ai/chat` spells it `canceled`. One L, one place. */
function toChatRunStatus({ state }: { state: RunState }, _options: Record<string, never> = {}): ChatRunStatus {
  switch (state) {
    case 'queued':
    case 'starting':
      return 'queued';
    case 'running':
      return 'running';
    case 'succeeded':
      return 'succeeded';
    case 'cancelled':
      return 'canceled';
    case 'failed':
      return 'failed';
  }
  // Typed cases are exhaustive; preserve undefined fallthrough for untyped callers.
  return undefined as never;
}

function isMediaBlock(value: unknown): value is ToolResultMediaBlock {
  if (typeof value !== 'object' || value === null) return false;
  const block = value as { type?: unknown; text?: unknown; mimeType?: unknown; data?: unknown };
  if (block.type === 'text') return typeof block.text === 'string';
  return block.type === 'image' && typeof block.mimeType === 'string' && typeof block.data === 'string';
}

function mediaBlocks({ media }: { media: unknown }, _options: Record<string, never> = {}): readonly ToolResultMediaBlock[] {
  return Array.isArray(media) ? media.filter(isMediaBlock) : [];
}

function translateStatus({ payload }: { payload: Extract<RunAgentPayload, { type: 'status' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return { kind: 'status', label: payload.label, ...(payload.detail === undefined ? {} : { detail: payload.detail }) };
}

function translateTextDelta({ payload }: { payload: Extract<RunAgentPayload, { type: 'text_delta' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return { kind: 'text', text: payload.delta };
}

function translateThinkingDelta({ payload }: { payload: Extract<RunAgentPayload, { type: 'thinking_delta' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return { kind: 'thinking', text: payload.delta };
}

/**
 * A `desktop.*` call reaches the transcript TWICE by design: once as the agent's own view of the
 * MCP call it made, and once as the `DelegatedToolBridge`'s canonical record of executing it. The
 * bridge's is the one that matters — it is the pair the deny-by-default gate actually produced,
 * and it carries the real verb name rather than the client's MCP alias — so the agent's mirror is
 * dropped here, along with the `tool_result` that will follow it.
 */
function translateToolUse(
  { payload, record }: { payload: Extract<RunAgentPayload, { type: 'tool_use' }>; record: SubscriptionRecord }, _options: Record<string, never> = {},
): AgentEvent | null {
  if (desktopVerbForAgentToolName({ agentToolName: payload.name }) !== undefined) {
    record.mirroredToolUseIds.add(payload.id);
    return null;
  }
  if (record.renderedToolUseIds.has(payload.id)) return null;
  record.renderedToolUseIds.add(payload.id);
  return { kind: 'tool_use', id: payload.id, name: payload.name, input: payload.input };
}

/** An ephemeral live preview the port routes through its own handler rather than the persisted event list. */
function translateToolInputDelta(
  { payload, record }: { payload: Extract<RunAgentPayload, { type: 'tool_input_delta' }>; record: SubscriptionRecord }, _options: Record<string, never> = {},
): AgentEvent | null {
  record.handlers.onToolInputDelta?.(payload.id, payload.name, payload.delta);
  return null;
}

function translateToolResult(
  { payload, record }: { payload: Extract<RunAgentPayload, { type: 'tool_result' }>; record: SubscriptionRecord }, _options: Record<string, never> = {},
): AgentEvent | null {
  if (record.mirroredToolUseIds.has(payload.toolUseId)) return null;
  const blocks = mediaBlocks({ media: payload.media });
  return {
    kind: 'tool_result',
    toolUseId: payload.toolUseId,
    content: payload.content,
    isError: payload.isError === true,
    // `media` is `unknown` on the wire by design (`@jini-ai/protocol` sits below every feature
    // package). `@jini-ai/chat` ports the same block vocabulary, so this narrows rather than
    // reinterprets — and drops anything that is not a recognised block instead of trusting it.
    ...(blocks.length === 0 ? {} : { media: blocks }),
  };
}

// Share the usage owner with web chat, including cumulative/session cost guards.
function translateUsage({ payload }: { payload: Extract<RunAgentPayload, { type: 'usage' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return parseUsageEvent({ payload: { ...payload } });
}

function translateRaw({ payload }: { payload: Extract<RunAgentPayload, { type: 'raw' }> }, _options: Record<string, never> = {}): AgentEvent | null {
  return { kind: 'raw', line: payload.line };
}

type PayloadTranslator = (input: { payload: RunAgentPayload; record: SubscriptionRecord }) => AgentEvent | null;

/**
 * One entry per named wire variant, keyed by `payload.type`. Anything not listed here — `stage_*`,
 * `surface_*`, `a2ui`, `mcp-ui`, and any future addition — falls through `translateAgentPayload`'s
 * `ext` escape hatch below rather than needing its own entry, so this table only grows when a
 * variant needs REAL handling, not for every wire addition.
 */
const payloadTranslators: Record<string, PayloadTranslator> = {
  status: translateStatus as PayloadTranslator,
  text_delta: translateTextDelta as PayloadTranslator,
  thinking_delta: translateThinkingDelta as PayloadTranslator,
  thinking_start: () => null, // The bracket carries no content of its own.
  tool_use: translateToolUse as PayloadTranslator,
  tool_input_delta: translateToolInputDelta as PayloadTranslator,
  tool_result: translateToolResult as PayloadTranslator,
  usage: translateUsage as PayloadTranslator,
  raw: translateRaw as PayloadTranslator,
};

/**
 * Reduces one `agent` wire payload to the renderable event, or to a `onToolInputDelta` side effect.
 * Returning `null` means "nothing to render". Dispatch is a lookup against `payloadTranslators`
 * rather than a switch over ten variants — each variant's own logic lives in its own named
 * `translate*` function above, independently readable and independently low-complexity.
 */
function translateAgentPayload({ payload, record }: { payload: RunAgentPayload; record: SubscriptionRecord }, _options: Record<string, never> = {}): AgentEvent | null {
  const translator = payloadTranslators[payload.type];
  if (translator === undefined) {
    // Every remaining variant is host-specific scaffolding no producer in this app emits. Carried
    // through the `ext` escape hatch rather than dropped, so a future producer shows up in the
    // transcript instead of vanishing.
    return { kind: 'ext', name: payload.type, data: payload };
  }
  return translator({ payload, record });
}

function settle(record: SubscriptionRecord): void {
  if (record.settled) return;
  record.settled = true;
  record.handlers.onDone([...record.events]);
  record.finish?.();
}

/** `stdout`/`stderr` are the raw child bytes, which the driver emits *alongside* the parsed `agent`
 *  events purely for diagnostics; `start` carries nothing to render. Rendering any of them shows
 *  every token twice. */
const NOOP_RUN_EVENT_KINDS = new Set<RunProtocolEvent['kind']>(['start', 'stdout', 'stderr']);

function applyAgentEvent({ record, payload }: { record: SubscriptionRecord; payload: RunAgentPayload }, _options: Record<string, never> = {}): void {
  const translated = translateAgentPayload({ payload, record });
  if (translated === null) return;
  record.events.push(translated);
  record.handlers.onEvent(translated);
}

function applyRunEndEvent({ record, event }: { record: SubscriptionRecord; event: Extract<RunProtocolEvent, { kind: 'end' }> }, _options: Record<string, never> = {}): void {
  // A failed run that never emitted an `error` event still has to surface as an error, or the pane
  // shows a turn that simply stopped mid-sentence with no explanation.
  const failedSilently = event.payload.status === 'failed' && !record.errored;
  if (failedSilently) {
    record.errored = true;
    record.handlers.onError(new Error(exitDescription({ code: event.payload.code, signal: event.payload.signal ?? null })));
  }
  settle(record);
}

function applyRunEvent({ record, event }: { record: SubscriptionRecord; event: RunProtocolEvent }, _options: Record<string, never> = {}): void {
  if (record.settled) return;
  if (NOOP_RUN_EVENT_KINDS.has(event.kind)) return;
  switch (event.kind) {
    case 'agent':
      applyAgentEvent({ record, payload: event.payload });
      return;
    case 'error':
      record.errored = true;
      record.handlers.onError(new Error(event.payload.message));
      return;
    case 'end':
      applyRunEndEvent({ record, event });
      return;
  }
}

function exitDescription({ code, signal }: { code: number | null; signal: string | null }, _options: Record<string, never> = {}): string {
  if (signal !== null) return `The agent process was terminated by ${signal}.`;
  if (code !== null) return `The agent process exited with code ${code}.`;
  return 'The agent run failed before producing a result.';
}

export interface WorkspaceChatTransport extends ChatTransport {
  /**
   * Removes the shared run-event listener and detaches every live subscription in main.
   *
   * The owner must call this when the pane unmounts. Closing the pane is NOT the same event as the
   * window being destroyed — main cleans up after the latter on its own, but a pane that opens and
   * closes ten times would otherwise leave ten listeners on the run-event channel, each still
   * holding its own `Map` of dead subscriptions, and a turn left running would keep pushing into
   * all of them.
   */
  dispose(): void;
}

function buildChatStartPayload({ subscriptionId, agentId, input }: { subscriptionId: string; agentId: string; input: StartRunInput }, _options: Record<string, never> = {}): WorkspaceChatStartInput {
  return {
    subscriptionId,
    prompt: buildTranscript({ history: input.history }, { targetAgentId: agentId }),
    ...(input.conversationId == null ? {} : { conversationId: input.conversationId }),
    agentId,
    ...(input.context?.['model'] === undefined ? {} : { model: String(input.context['model']) }),
    ...(input.context?.['reasoning'] === undefined ? {} : { reasoning: String(input.context['reasoning']) }),
    // `StartRunInput.attachments` is `ChatPane`'s own record of this turn's staged `+` files
    // (`chat-attachments.ts` populated their `.path` when `uploadAttachments` ran) — only their
    // paths cross into main. `workspace-chat-ipc.ts` does not forward renderer paths to the agent
    // (they never become directory grants) until a trusted attachment save exists.
    ...(input.attachments === undefined || input.attachments.length === 0
      ? {}
      : { attachmentPaths: input.attachments.map((attachment) => attachment.path) }),
  };
}

/**
 * The user may have hit stop while the start invoke was still in flight, in which case the abort
 * already fired against a run id nobody had yet. Honour it now that we have one. Takes `bridge`
 * explicitly rather than closing over the outer one, so this stays testable independent of
 * `createWorkspaceChatTransport`'s closure.
 */
function wireCancelSignal({ stopRun, cancelSignal, runId }: { stopRun: (runId: string) => Promise<void>; cancelSignal: AbortSignal | undefined; runId: string }, _options = {}): void {
  // The awaited stop path already projects the refusal; this abort listener cannot await it.
  const stop = (): void => { void stopRun(runId).catch(() => {}); };
  if (cancelSignal?.aborted === true) stop();
  else cancelSignal?.addEventListener('abort', stop, { once: true });
}

export function createWorkspaceChatTransport(bridge: RunnerInventoryBridge): WorkspaceChatTransport {
  const records = new Map<string, SubscriptionRecord>();

  // One listener per transport instance, installed at construction. `WorkspaceChatPane` memoizes the
  // transport, so this is one registration per pane lifetime, not per turn.
  const offChatEvent = listenToWorkspaceChatEvents(bridge, records);

  const open = createSubscriptionOpener(records);

  /** Detaches the browser side. The run keeps going in main — that is exactly `StartRunInput.signal`'s contract. */
  const detach = createSubscriptionDetacher(records, bridge);

  const stopRun = async (runId: string): Promise<void> => {
    unwrapDesktopIpcReply({ value: await bridge.chatStop({ runId }) });
  };
  return {
    startRun: createWorkspaceRunStarter({ open, records, detach, bridge, stopRun }),

    reattachRun: createWorkspaceRunReattacher({ open, detach, records, bridge }),

    async fetchRunStatus(runId: string): Promise<ChatRunStatus | null> {
      const snapshot = unwrapDesktopIpcReply({ value: await bridge.chatStatus({ runId }) });
      return snapshot === null ? null : toChatRunStatus({ state: snapshot.state });
    },

    stopRun,

    dispose(): void {
      offChatEvent();
      for (const subscriptionId of [...records.keys()]) detach({ subscriptionId });
    },
  };
}

type RendererSubscriptions = {
  open: ReturnType<typeof createSubscriptionOpener>;
  records: Map<string, SubscriptionRecord>;
  detach: ReturnType<typeof createSubscriptionDetacher>;
  bridge: RunnerInventoryBridge;
};

function createWorkspaceRunReattacher({ open, detach, records, bridge }: RendererSubscriptions, _optional = {}): ChatTransport["reattachRun"] {
  return async (runId, handlers, options) => {
    const signal = options?.signal;
    if (signal?.aborted) return;
    const { subscriptionId, record } = open(handlers);
    // An invoke acknowledgement opens the stream. The transport resolves at terminal, abort or teardown.
    const streamed = new Promise<void>(resolve => { record.finish = resolve; });
    const abort = (): void => { detach({ subscriptionId }); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      unwrapDesktopIpcReply({ value: await bridge.chatReattach({ subscriptionId, runId }) });
      await streamed;
    } catch (error) {
      records.delete(subscriptionId);
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  };
}

function createWorkspaceRunStarter({ open, records, detach, bridge, stopRun }: RendererSubscriptions & { stopRun: (runId: string) => Promise<void> }, _optional = {}): ChatTransport["startRun"] {
  return async function startRun(input: StartRunInput, handlers: RunHandlers): Promise<{ runId: string }> {
    const agentId = input.agentId;
    if (agentId === undefined || agentId === '') {
      throw new Error('Choose an agent runtime before sending a message.');
    }

    // Register before invoking main so events emitted during start have a subscription to reach.
    const { subscriptionId } = open(handlers);
    const alreadyDetached = input.signal.aborted;
    if (alreadyDetached) records.delete(subscriptionId);
    else input.signal.addEventListener('abort', () => detach({ subscriptionId }), { once: true });

    try {
      const result = await bridge.chatStart(buildChatStartPayload({ subscriptionId, agentId, input }));
      const runId = runIdFromStartReply({ result, subscriptionId, input, handlers, records, bridge, alreadyDetached });
      wireCancelSignal({ stopRun, cancelSignal: input.cancelSignal, runId });
      return { runId };
    } catch (error) {
      records.delete(subscriptionId);
      throw error;
    }
  };
}

function runIdFromStartReply(
  { result, subscriptionId, input, handlers, records, bridge, alreadyDetached }: {
    result: Awaited<ReturnType<RunnerInventoryBridge["chatStart"]>>; subscriptionId: string;
    input: StartRunInput; handlers: RunHandlers; records: Map<string, SubscriptionRecord>;
    bridge: RunnerInventoryBridge; alreadyDetached: boolean;
  },
  _optional = {},
): string {
  const failure = readDesktopIpcFailure({ value: result });
  if (failure?.code === "CHAT_ATTACH_FAILED" && failure.runId) {
    records.delete(subscriptionId);
    if (!input.signal.aborted) handlers.onError(desktopIpcFailureError({ failure }));
    // The attach failed after main accepted the run. Its ID still owns cancellation and reconnect.
    return failure.runId;
  }
  const { runId } = unwrapDesktopIpcReply({ value: result });
  // Main attached even though the pane was already gone, so release the claim without notifying it.
  if (alreadyDetached) void bridge.chatDetach({ subscriptionId }).catch(() => {});
  return runId;
}

function createSubscriptionDetacher(records: Map<string, SubscriptionRecord>, bridge: RunnerInventoryBridge) {
  return function detach({ subscriptionId }: { subscriptionId: string }, _options: Record<string, never> = {}): void {
    const record = records.get(subscriptionId);
    if (!record) return;
    records.delete(subscriptionId);
    record.finish?.();
    void bridge.chatDetach({ subscriptionId }).catch(() => {
      // The renderer is already done with this subscription; a failed teardown invoke (window
      // closing, main already torn down) has no remedy and nothing left to report to.
    });
  };
}

function createSubscriptionOpener(records: Map<string, SubscriptionRecord>) {
  return function open(handlers: RunHandlers): { subscriptionId: string; record: SubscriptionRecord } {
    const subscriptionId = mintSubscriptionId();
    const record: SubscriptionRecord = {
      handlers,
      events: [],
      renderedToolUseIds: new Set(),
      mirroredToolUseIds: new Set(),
      errored: false,
      settled: false,
      finish: null,
    };
    records.set(subscriptionId, record);
    return { subscriptionId, record };
  };
}

function listenToWorkspaceChatEvents(bridge: RunnerInventoryBridge, records: Map<string, SubscriptionRecord>) {
  return bridge.onChatEvent({ listener: (message: WorkspaceChatEventMessage) => {
    const record = records.get(message.subscriptionId);
    if (record === undefined) return;
    if (message.kind === 'event') {
      applyRunEvent({ record, event: message.event });
      return;
    }
    if (message.kind === 'closed') {
      if (message.reason !== 'terminal' && !record.settled) {
        record.errored = true;
        record.handlers.onError(
          new Error(
            message.reason === 'unknown-run'
              ? 'Runner no longer has this run; send the message again.'
              : "Runner couldn't replay this run's history; send the message again.",
          ),
        );
      }
      settle(record);
      records.delete(message.subscriptionId);
    }
  } });
}
