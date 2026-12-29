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
 * meet. The agent-payload projection is shared with main so detached replies hash the same way.
 */
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { desktopIpcFailureError, readDesktopIpcFailure, unwrapDesktopIpcReply } from "../contracts/desktop-ipc-failure.js";
import { buildTranscript, latestUserPromptFromHistory } from '@jini-ai/chat/core';
import type { ChatRunStatus, ChatTransport, RunHandlers, StartRunInput } from '@jini-ai/chat/core';
import type { RunAgentPayload, RunProtocolEvent, RunState } from '@jini-ai/protocol';
import { createWorkspaceAgentProjection } from '../workspace-chat-agent-events.js';
import { desktopVerbForAgentToolName } from '../contracts/workspace-chat.js';
import type { WorkspaceChatEventMessage, WorkspaceChatStartInput } from '../contracts/workspace-chat.js';
import type { RunnerInventoryBridge } from './runner-api.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

interface SubscriptionRecord {
  readonly handlers: RunHandlers;
  readonly events: AgentEvent[];
  readonly projection: ReturnType<typeof createWorkspaceAgentProjection>;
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
  const translated = record.projection.agentEvent({ payload });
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

function previousReplyId({ history }: Pick<StartRunInput, 'history'>, _options = {}): string | undefined {
  if (history.at(-1)?.role !== 'user') return undefined;
  const previous = history.at(-2);
  return previous?.role === 'assistant' ? previous.id : undefined;
}

function buildResumeFields(
  { history, assistantMessageId }: Pick<StartRunInput, 'history' | 'assistantMessageId'>,
  _options: Record<string, never> = {},
): Pick<WorkspaceChatStartInput, 'latestPrompt' | 'previousAssistantMessageId' | 'assistantMessageId'> {
  const previousAssistantMessageId = previousReplyId({ history });
  return {
    latestPrompt: latestUserPromptFromHistory({ history }),
    ...(previousAssistantMessageId === undefined ? {} : { previousAssistantMessageId }),
    ...(assistantMessageId === undefined ? {} : { assistantMessageId }),
  };
}

function buildChatStartPayload({ subscriptionId, agentId, input }: { subscriptionId: string; agentId: string; input: StartRunInput }, _options: Record<string, never> = {}): WorkspaceChatStartInput {
  return {
    subscriptionId,
    ...buildResumeFields(input),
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
 * `createWorkspaceChatTransport`'s closure. The startup listener now targets the reservation,
 * and the accepted-ID listener covers Stop across the acknowledgement boundary.
 */
function wireCancelSignal({ stopRun, cancelSignal, runId }: { stopRun: (runId: string) => Promise<void>; cancelSignal: AbortSignal | undefined; runId: string }, _options = {}): () => void {
  // The awaited stop path already projects the refusal; this abort listener cannot await it.
  const stop = (): void => {
    void stopRun(runId).catch((error: unknown) => {
      console.debug("Could not stop the canceled chat run", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS));
    });
  };
  if (cancelSignal?.aborted === true) stop();
  else cancelSignal?.addEventListener('abort', stop, { once: true });
  return () => cancelSignal?.removeEventListener('abort', stop);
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

    let stopWaiting: (() => void) | undefined;
    try {
      // During startup main recognizes the owning pane's subscription ID as a Stop target.
      const starting = bridge.chatStart(buildChatStartPayload({ subscriptionId, agentId, input }));
      if (input.conversationId && input.assistantMessageId) {
        stopWaiting = wireCancelSignal({ stopRun, cancelSignal: input.cancelSignal, runId: subscriptionId });
      }
      const result = await starting;
      const runId = runIdFromStartReply({ result, subscriptionId, input, handlers, records, bridge, alreadyDetached });
      wireCancelSignal({ stopRun, cancelSignal: input.cancelSignal, runId });
      return { runId };
    } catch (error) {
      records.delete(subscriptionId);
      throw error;
    } finally {
      stopWaiting?.();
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
  if (alreadyDetached) releaseChatSubscription({ bridge, subscriptionId });
  return runId;
}

/** Teardown can race shutdown after the renderer has already released the subscription. */
function releaseChatSubscription(
  { bridge, subscriptionId }: { bridge: RunnerInventoryBridge; subscriptionId: string }, _optional = {},
): void {
  void bridge.chatDetach({ subscriptionId }).catch((error: unknown) => {
    // The renderer is already done with this subscription; a failed teardown invoke (window
    // closing, main already torn down) has no remedy and nothing left to report to.
    console.debug("Could not release the chat subscription", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS));
  });
}

function createSubscriptionDetacher(records: Map<string, SubscriptionRecord>, bridge: RunnerInventoryBridge) {
  return function detach({ subscriptionId }: { subscriptionId: string }, _options: Record<string, never> = {}): void {
    const record = records.get(subscriptionId);
    if (!record) return;
    records.delete(subscriptionId);
    record.finish?.();
    releaseChatSubscription({ bridge, subscriptionId });
  };
}

function createSubscriptionOpener(records: Map<string, SubscriptionRecord>) {
  return function open(handlers: RunHandlers): { subscriptionId: string; record: SubscriptionRecord } {
    const subscriptionId = mintSubscriptionId();
    const record: SubscriptionRecord = {
      handlers,
      events: [],
      projection: createWorkspaceAgentProjection({
        isDesktopTool: required => desktopVerbForAgentToolName(required) !== undefined,
        onToolInputDelta: handlers.onToolInputDelta,
      }),
      errored: false,
      settled: false,
      finish: null,
    };
    records.set(subscriptionId, record);
    return { subscriptionId, record };
  };
}

function applyResumeNotice({ record, message }: { record: SubscriptionRecord; message: string }, _options = {}): void {
  if (record.settled) return;
  const event: AgentEvent = { kind: 'ext', name: 'desktop-resume-notice', data: message };
  record.events.push(event);
  record.handlers.onEvent(event);
}

function applySubscriptionClose(
  { record, message }: { record: SubscriptionRecord; message: Extract<WorkspaceChatEventMessage, { kind: 'closed' }> },
  _options: Record<string, never> = {},
): void {
  // The end event may have already settled the turn, so a late close must not surface a new error.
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
}

function listenToWorkspaceChatEvents(bridge: RunnerInventoryBridge, records: Map<string, SubscriptionRecord>) {
  return bridge.onChatEvent({ listener: (message: WorkspaceChatEventMessage) => {
    const record = records.get(message.subscriptionId);
    if (record === undefined) return;
    if (message.kind === 'event') {
      applyRunEvent({ record, event: message.event });
      return;
    }
    if (message.kind === 'notice') {
      applyResumeNotice({ record, message: message.message });
      return;
    }
    if (message.kind === 'closed') {
      applySubscriptionClose({ record, message });
      records.delete(message.subscriptionId);
    }
  } });
}
