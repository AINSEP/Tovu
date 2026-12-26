/**
 * @file The PUBLIC site chat's implementation of `@jini-ai/chat/core`'s `ChatTransport` port
 * (ADR-054 Task 2), the browser half of `apps/website/src/server/runtime/composition/modules/site-assistant.ts`.
 *
 * Deliberately NOT a copy of `apps/admin/src/lib/assistant-transport.ts`, and not only because this
 * bundle must not import admin code at all (enforced by `vite.config.ts`'s `forbidAdminImports`):
 * the two backends speak different protocols end to end.
 *
 * - The admin transport calls `POST /api/runs` (start) then opens a native `EventSource` against
 *   `GET /api/runs/:runId/events` — a persisted, reattachable run behind an admin-session daemon.
 * - This transport calls `POST /api/site-assistant/chat` exactly once per visitor turn, negotiating
 *   AG-UI with the exact `Accept: text/event-stream; agui=1` range and a `RunAgentInput` body
 *   (`buildVisitorRunInput`); the server's `site-assistant-ag-ui.ts` answers on that SAME request's
 *   response body. Nothing about the RUN is persisted server-side: there is still no run id to
 *   reattach to (see `reattachRun` below). The body carries the latest user turn plus, as of SPEC-046
 *   REQ-3, a bounded list of the turns before it, each keeping its own `role` — not a flattened
 *   transcript string the way `buildTranscript`'s "## user / ## assistant" replay format works (that
 *   is built for a coding-agent transcript, not a natural-language question); the server feeds them
 *   to Gemini as real multi-turn `Content` entries (`assistant/site/history.ts`).
 *   `boundHistoryForRequest` below is a bandwidth/politeness courtesy only — the server treats
 *   whatever arrives as untrusted and re-bounds/validates it independently, so this file's caps do
 *   not need to match the server's exactly.
 *
 * A native `EventSource` cannot POST, so the response body is read by Jini's `createAgUiFetchAgent`
 * (the one SSE parser and AG-UI 1.0 validator); this file owns only HTTP, refusals, the idle policy
 * and what each validated event means for the visitor. Old loaded bundles keep the legacy wire,
 * which the server still serves to any request without the AG-UI range.
 */
import { EventType } from "@ag-ui/core";
import { UNAVAILABLE_ERROR_ID } from "@jini-ai/core/errors/reporter";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { PAGE_CAPABILITIES } from "@jini-ai/agentic";
import type { AGUIEvent, Message, RunAgentInput } from "@ag-ui/core";
import { assistantContentFromEvents, latestUserPromptFromHistory } from "@jini-ai/chat/core";
import type { ChatMessage } from "@jini-ai/chat/core";
import { createAgUiToAgentTranslationState, translateAgUiEventToAgentEvent } from "@jini-ai/chat/core/ag-ui/reduction";
import type { AgUiToAgentTranslationState } from "@jini-ai/chat/core/ag-ui/reduction";
import {
  createAgUiAnswerOnce, createAgUiResumeInput, readAgUiConfirmationInterrupt, type AgUiConfirmationInterrupt,
} from "@jini-ai/chat/core/assistant-client/ag-ui-approval-relay";
import type { ChatPaneAgentToolAction, ChatTransport, DuplicateRunSettlement, RunHandlers, StartRunInput } from "@jini-ai/chat/react";
import { createAgUiFetchAgent } from "@jini-ai/chat/transports/ag-ui";

import { NO_REPLY_REASON, VisitorRunError, isVisitorNetworkFailure, visitorFacingError } from "./site-assistant-errors";
import { parseToolConfirmation } from "./tool-confirmation";
import type { ToolConfirmationDirective } from "@jini-ai/core/contracts/site/client-directives";
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

const CHAT_URL = "/api/site-assistant/chat";
/** The only media range the server answers with AG-UI; anything else gets the legacy wire. */
const VISITOR_AG_UI_ACCEPT = "text/event-stream; agui=1";
/** The server emits no usage/status CUSTOM events to visitors, and every CUSTOM event is
 *  intercepted before reduction, so these names are never consulted; they only satisfy the reducer. */
const UNCONSULTED_CUSTOM_EVENT_NAMES = { usage: "usage", status: "status", extensionPrefix: "ext." } as const;
/** Silence (no bytes at all) this long ends the turn with a visible error instead of an endless
 *  "Replying…". The server sends no keep-alive frames, and a reply can pause while it searches
 *  content, so this is generous; any received chunk restarts it. */
const IDLE_TIMEOUT_MS = 90_000;
// Includes framing, heartbeats, tool calls and approval resumes for the same turn.
const MAX_TURN_RESPONSE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_REASON = "the site took too long to respond";
/** Oldest-dropped-first turn cap and per-turn character cap for the `history` sent alongside a
 *  message — matches `assistant/site/history.ts`'s server-side defaults in VALUE only (the server is
 *  the actual enforcement point; see this file's header). */
const MAX_HISTORY_MESSAGES = 12;
const MAX_HISTORY_MESSAGE_CHARS = 2000;

/**
 * `input.history`'s trailing entry is the message currently being sent — `useConversation.ts`'s
 * `sendMessage` builds `history` as `[...priorMessages, userMessage]` before calling `run.start`, and
 * `latestUserPromptFromHistory` extracts that same trailing user turn as `message`. This returns the
 * index of that turn, scanning from the end (the same direction `latestUserPromptFromHistory` scans
 * in) rather than assuming a fixed "drop the last element" so this stays correct even if a future
 * caller's `history` does not end in the user turn.
 */
function latestUserTurnIndex({ history }: { history: ChatMessage[] }, _options = {}): number {
  // startRun rejects an empty redacted prompt before this scan, so a user turn must exist.
  // Both lookups inspect the same unmutated history; fail fast if that precondition is broken.
  let i = history.length - 1;
  while (history[i]!.role !== "user") i -= 1;
  return i;
}

/** Bounds the prior turns sent alongside a message. Not the security boundary (see file header) —
 *  just keeps a long local conversation from ballooning every request's payload. */
function boundHistoryForRequest({ prior }: { prior: ChatMessage[] }, _options = {}): Message[] {
  const recent = prior.length > MAX_HISTORY_MESSAGES ? prior.slice(prior.length - MAX_HISTORY_MESSAGES) : prior;
  return recent
    .flatMap((m): Message[] => {
      let end = MAX_HISTORY_MESSAGE_CHARS;
      if (m.content.length > end) {
        const last = m.content.charCodeAt(end - 1);
        const next = m.content.charCodeAt(end);
        if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end -= 1;
      }
      const content = m.content.slice(0, end);
      if (!content.trim()) return [];
      return [m.role === "user" ? { id: m.id, role: "user", content } : { id: m.id, role: "assistant", content }];
    });
}

/** V1 identity fields are optional so cached hosts can still use the visitor transport. */
export type VisitorStartRunInput = StartRunInput & { userMessageId?: string; attemptId?: string };
export type VisitorDuplicateOutcome = DuplicateRunSettlement & { code: "DUPLICATE_TURN"; turnId: string; attemptId: string };
type VisitorRunHandlers = RunHandlers & { onDuplicate?: (outcome: VisitorDuplicateOutcome) => void };

/**
 * The visitor turn as an AG-UI 1.0 `RunAgentInput`: bounded prior turns with their ids and roles,
 * then the latest user turn. `state`, `tools` and `context` are empty because the server owns the
 * provider, catalog and identity; `forwardedProps` carries message and attempt identity for
 * attempt-scoped dedupe (`visitor-turn-dedupe.ts`).
 * @complexity O(n) in the history length.
 */
export function buildVisitorRunInput(
  { input, threadId, runId, turnId }: { input: VisitorStartRunInput; threadId: string; runId: string; turnId?: string },
  _optional: Record<string, never> = {},
): RunAgentInput {
  const history = input.history as ChatMessage[];
  const latest = latestUserTurnIndex({ history });
  const message = latestUserPromptFromHistory({ history });
  return {
    threadId, runId, state: null, tools: [], context: [], forwardedProps: {
      turnId: input.userMessageId ?? turnId ?? history[latest]!.id,
      // An explicit Retry has a new assistant attempt; repeating a POST keeps these fields intact.
      attemptId: input.attemptId ?? input.assistantMessageId ?? runId,
    },
    messages: [
      ...boundHistoryForRequest({ prior: history.slice(0, latest) }),
      { id: history[latest]!.id, role: "user", content: message },
    ],
  };
}

/** One thread id per mounted conversation: a turn with nothing before it (first mount, or after
 *  "New thread" cleared the transcript) starts a new thread; every later turn reuses it. */
function createVisitorThreadIds({ newId }: { newId: () => string }, _optional = {}) {
  let current: string | null = null;
  let firstUserId: string | undefined;
  return ({ input }: { input: StartRunInput }): string => {
    const root = input.history.find((message) => message.role === "user")?.id;
    // Retrying the first message is still the same conversation, unlike New thread.
    if (current === null || firstUserId !== root) { current = newId(); firstUserId = root; }
    return current;
  };
}

/** The optional page channel of this document (`createVisitorPageControl`), injected by the host. */
export interface VisitorFrontend {
  /** All-or-nothing page binding headers for one turn's run; rejects when attach or rebind failed. */
  headers(required?: { signal?: AbortSignal }): Promise<Record<string, string>>;
  finish(args: { navigation: boolean; messages?: ChatMessage[] }): void;
  /** Live-only: a delivered page action goes here and nowhere else (never events or storage). */
  acceptBrowserInvocation(required: { runId: string; action: ChatPaneAgentToolAction }, optional?: Record<string, never>): void;
}

/** The only tool call this transport hands to the page; every other tool call name is ignored. */
const PAGE_ACTION_TOOL_NAME = "tovu.page_action";
const PAGE_ACTION_CAPABILITIES: ReadonlySet<string> = new Set(PAGE_CAPABILITIES.map(({ id }) => id));
/** Matches the page bridge's own response cap: a reviewed page action is small. */
const MAX_PAGE_ACTION_ARGS_CHARS = 96_000;

/**
 * Losing the optional page channel does not make a visitor's question unanswerable: a failed attach
 * or rebind (the page control already closed and forgot that binding) sends this turn without any
 * page header, and a Stop during the attach resolves at once so the caller can recheck its signal.
 */
async function resolvePageHeadersForTurn(
  { frontend, signal }: { frontend: VisitorFrontend | undefined; signal: AbortSignal },
  _optional = {},
): Promise<Record<string, string>> {
  if (!frontend || signal.aborted) return {};
  let onAbort = () => {};
  const stopped = new Promise<Record<string, string>>((resolve) => { onAbort = () => resolve({}); });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const attached = frontend.headers({ signal }).catch((error: unknown) => {
      console.error("[site-chat] Page actions are unavailable for this message", describeErrorForLog({ err: error }));
      return {};
    });
    return await Promise.race([attached, stopped]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export interface SiteAssistantTransportOptions {
  readonly frontend?: VisitorFrontend;
  /** Live UI only: challenges never enter events, persisted messages or provider history. */
  readonly onToolConfirmation?: (required: { directive: ToolConfirmationDirective | null }, optional?: Record<string, never>) => void;
  /** Compatibility fallback only for hosts whose user message has no identity. */
  readonly newTurnId?: () => string;
  /** Defaults to the global `fetch`, resolved per call. */
  readonly fetch?: typeof fetch;
  /** Defaults to {@link IDLE_TIMEOUT_MS}. */
  readonly idleTimeoutMs?: number;
}

type Options = SiteAssistantTransportOptions;
type ApprovalDecision = "allow" | "deny" | "cancelled";
/** A live answer right, kept out of events, persistence, and provider history. */
type ParkedApproval = ReturnType<typeof createAgUiAnswerOnce<ApprovalDecision, boolean>> & { readonly challengeId: string };
/** Host-scoped (one per transport), keyed by challenge id. */
type Approvals = Map<string, ParkedApproval>;
type RunArgs = {
  input: VisitorStartRunInput; handlers: VisitorRunHandlers; options: Options; runId: string; controller: AbortController;
  idleTimeoutMs: number; fetchChat: typeof fetch; mintId: () => string;
  activeRuns: Map<string, AbortController>; approvals: Approvals; pageRun: PageRunPin; identity: VisitorDuplicateOutcome;
};
/** The server's logical run for this visitor turn, pinned by its first delivered page action. */
type PageRunPin = { runId: string | undefined };

/** A settled attempt releases only its own live approval, never another run's card. */
function createRunApprovalSlot({ approvals }: { approvals: Approvals }, _optional = {}) {
  let parked: ParkedApproval | undefined;
  const clearApproval = (): void => {
    if (parked && approvals.get(parked.challengeId) === parked) approvals.delete(parked.challengeId);
    parked = undefined;
  };
  const setApproval = ({ approval }: { approval: ParkedApproval }, _optional = {}): void => {
    clearApproval();
    parked = approval;
    approvals.set(approval.challengeId, approval);
  };
  return { clearApproval, setApproval, current: () => parked };
}

/** Run bookkeeping: one settle, one error at most, and the idle timer. Settled runs stay silent. */
function createRunLifecycle({ input, handlers, options, runId, controller, idleTimeoutMs, activeRuns, approvals }: RunArgs, _options = {}) {
  const collected: AgentEvent[] = [];
  let responseBytes = 0;
  const recordResponseBytes = ({ byteLength }: { byteLength: number }): void => {
    responseBytes += byteLength;
    if (responseBytes > MAX_TURN_RESPONSE_BYTES) {
      throw new VisitorRunError({ message: "the reply was too large", code: "REPLY_TOO_LARGE" });
    }
  };
  const flags = { settled: false, failed: false, replied: false, timedOut: false };
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const approvalSlot = createRunApprovalSlot({ approvals });
  // Unlike admin detach, closing a visitor subscription stops the provider turn.
  const abort = () => controller.abort();
  const armIdleTimer = (): void => {
    if (flags.settled) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { flags.timedOut = true; controller.abort(); }, idleTimeoutMs);
  };
  const fail = ({ error }: { error: unknown }, _failOptions = {}): void => {
    if (flags.settled || flags.failed) return;
    flags.failed = true;
    handlers.onError(visitorFacingError({ error }));
  };
  const notifyFinished = (duplicate?: VisitorDuplicateOutcome): void => {
    if (duplicate && handlers.onDuplicate) handlers.onDuplicate(duplicate);
    else handlers.onDone(collected);
  };
  const finish = ({ expectReply = true, duplicate }: { expectReply?: boolean; duplicate?: VisitorDuplicateOutcome } = {}): void => {
    if (flags.settled) return;
    const noReply = expectReply && !duplicate && !flags.failed && !flags.replied;
    flags.settled = true;
    clearTimeout(idleTimer);
    input.signal.removeEventListener("abort", abort);
    controller.signal.removeEventListener("abort", onAbort);
    activeRuns.delete(runId);
    approvalSlot.clearApproval();
    if (noReply) handlers.onError(visitorFacingError({ error: new VisitorRunError({ message: NO_REPLY_REASON, code: "NO_REPLY" }) }));
    options.onToolConfirmation?.({ directive: null });
    notifyFinished(duplicate);
  };
  const onAbort = (): void => {
    // Stop competes for the current interrupt only. An answer already in flight keeps its choice.
    void approvalSlot.current()?.answer({ choice: "cancelled" }, {});
    if (flags.timedOut) fail({ error: new VisitorRunError({ message: TIMEOUT_REASON, code: "REPLY_TIMEOUT" }) });
    finish({ expectReply: false });
  };
  controller.signal.addEventListener("abort", onAbort, { once: true });
  if (input.signal.aborted) abort();
  else input.signal.addEventListener("abort", abort, { once: true });
  return { collected, flags, recordResponseBytes, armIdleTimer, fail, finish, setApproval: approvalSlot.setApproval };
}
type RunLifecycle = ReturnType<typeof createRunLifecycle>;

/** The active request's correlators. Events for another run, and events before this run's own
 *  `RUN_STARTED`, are ignored rather than trusted. */
interface VisitorWire {
  readonly threadId: string;
  readonly runId: string;
  readonly reduction: AgUiToAgentTranslationState;
  started: boolean;
  streaming: boolean;
  /** This segment ended with an approval interrupt: its body closing is not a lost terminal. */
  interrupted: boolean;
}
/** `accepted` reports whether a resume segment's POST was taken; the first report wins. */
type EventContext = { life: RunLifecycle; args: RunArgs; wire: VisitorWire; accepted?: (ok: boolean) => void };

function matchesActiveRun({ event, wire }: { event: { threadId: string; runId: string }; wire: VisitorWire }, _options = {}): boolean {
  return event.threadId === wire.threadId && event.runId === wire.runId;
}

/** Text events go through Jini's reduction; only text reaches the transcript, never its step markers. */
function handleTextEvent({ event, ctx }: { event: AGUIEvent; ctx: EventContext }, _options = {}) {
  if (!ctx.wire.started) return;
  const reduced = translateAgUiEventToAgentEvent({ event: event as Parameters<typeof translateAgUiEventToAgentEvent>[0]["event"], state: ctx.wire.reduction });
  for (const ev of reduced) {
    if (ev.kind !== "text") continue;
    if (ev.text.trim()) ctx.life.flags.replied = true;
    ctx.life.collected.push(ev);
    ctx.args.handlers.onEvent(ev);
  }
}

/** Render a standard confirmation as the visitor's bounded, live card. */
function approvalDirective({ interrupt, metadata }: { interrupt: AgUiConfirmationInterrupt; metadata?: unknown }, _optional = {}): ToolConfirmationDirective | null {
  const display = isRecord(metadata) ? metadata.confirmation : undefined;
  if (isRecord(display)) {
    return parseToolConfirmation({ value: { kind: "tool_confirmation", challengeId: interrupt.interruptId,
      title: display.title, summary: display.summary } });
  }
  // One-release fallback: old servers word the interrupt as "title: summary"; the card shows them as two parts.
  const message = interrupt.message ?? "";
  const split = message.indexOf(": ");
  const [title, summary] = split < 0 ? [message, ""] : [message.slice(0, split), message.slice(split + 2)];
  return parseToolConfirmation({ value: { kind: "tool_confirmation", challengeId: interrupt.interruptId, title, summary } });
}

/** Park the turn on a live approval: the logical turn stays busy across segments until a resume
 *  segment settles it, Stop/unmount/idle aborts it, or the server refuses the answer. */
function parkApproval({ directive, ctx }: { directive: ToolConfirmationDirective; ctx: EventContext }, _options = {}): void {
  const { args, life } = ctx;
  const challengeId = directive.challengeId;
  ctx.wire.interrupted = true;
  ctx.wire.reduction.toolCalls.clear();
  const answer = createAgUiAnswerOnce<ApprovalDecision, boolean>({
    submit: ({ choice }) => resumeApproval({ ctx, challengeId, decision: choice }),
  }, {});
  life.setApproval({ approval: { challengeId, ...answer } });
  args.options.onToolConfirmation?.({ directive });
}

/**
 * The parked approval's `cancelled` resume: the same chat route and in-memory correlators as an
 * answer, sent once and not awaited by the turn. It cannot ride the fetch agent, whose controller is the
 * one this Stop just aborted. Failures are logged because the visitor already stopped. The
 * server's own expiry still denies the call if this never arrives.
 */
async function sendCancelledResume({ args, input }: { args: RunArgs; input: RunAgentInput }, _optional = {}): Promise<void> {
  // The tab identity that owns the approval; a fresh call, since the turn's signal is aborted.
  const frontendHeaders = await args.options.frontend?.headers().catch((error: unknown) => {
    console.warn("[site-chat] Approval cancellation could not refresh page credentials", describeErrorForLog({ err: error }));
    return {};
  });
  const response = await args.fetchChat(CHAT_URL, {
    method: "POST", headers: { "Content-Type": "application/json", ...frontendHeaders, Accept: VISITOR_AG_UI_ACCEPT },
    credentials: "same-origin", mode: "same-origin", redirect: "error", keepalive: true, body: JSON.stringify(input),
  });
  if (!response.ok) {
    console.warn(`[site-chat] Approval cancellation was refused (HTTP ${response.status})`);
  }
  await response.body?.cancel();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The delivered `{ runId, invocationId, capabilityId, input }`, only when it names its own tool call:
 * a model call id is not a capability. `runId` is the server's logical run (the frontend registry's
 * binding key), not this segment's AG-UI run id, which the client chose and a resume replaces.
 */
function readPageAction({ toolCallId, value }: { toolCallId: string; value: unknown }, _options = {}): { runId: string; action: ChatPaneAgentToolAction } | undefined {
  if (!isRecord(value) || !toolCallId.trim() || value.invocationId !== toolCallId) return undefined;
  if (typeof value.runId !== "string" || !value.runId.trim()) return undefined;
  // Validate the host's page catalog before pinning: a non-page action must not strand this
  // turn on a foreign logical run and suppress a later registry-delivered page action.
  if (typeof value.capabilityId !== "string" || !PAGE_ACTION_CAPABILITIES.has(value.capabilityId) || !isRecord(value.input)) return undefined;
  return { runId: value.runId, action: { invocationId: toolCallId, capabilityId: value.capabilityId, input: value.input } };
}

/** One logical run per visitor turn: an action naming any other run than the first is ignored. */
function deliverPageAction({ delivered, ctx }: { delivered: { runId: string; action: ChatPaneAgentToolAction }; ctx: EventContext }, _options = {}) {
  const pinned = (ctx.args.pageRun.runId ??= delivered.runId);
  if (delivered.runId !== pinned) return;
  ctx.args.options.frontend?.acceptBrowserInvocation({ runId: pinned, action: delivered.action });
}

type ToolCallEvent = Extract<AGUIEvent, { type: EventType.TOOL_CALL_START | EventType.TOOL_CALL_ARGS | EventType.TOOL_CALL_END }>;

/**
 * The model can request an effect but cannot deliver one: only a complete `tovu.page_action` the
 * server projected onto this validated segment reaches the page control, under the server's logical run
 * id it names, and as live-only data — it never enters events, the transcript or storage.
 */
function handleToolCallEvent({ event, ctx }: { event: ToolCallEvent; ctx: EventContext }, _options = {}): void {
  const { wire } = ctx;
  if (!wire.started) return;
  const [tool] = translateAgUiEventToAgentEvent({ event, state: wire.reduction }, {});
  if (tool?.kind !== "tool_use") return;
  const delivered = readPageAction({ toolCallId: tool.id, value: tool.input });
  if (delivered) deliverPageAction({ delivered, ctx });
}

type RunFinishedEvent = Extract<AGUIEvent, { type: EventType.RUN_FINISHED }>;

function parkFinishedApproval({ event, ctx }: { event: RunFinishedEvent; ctx: EventContext }): boolean {
  if (event.outcome?.type !== "interrupt") return false;
  const interrupt = readAgUiConfirmationInterrupt({ event }, {});
  const directive = interrupt && approvalDirective({ interrupt,
    metadata: event.outcome.interrupts.find(value => value.id === interrupt.interruptId)?.metadata });
  if (!directive) {
    ctx.life.fail({ error: new VisitorRunError({ message: "the site sent an invalid approval request", code: "INVALID_APPROVAL" }) });
    return false;
  }
  parkApproval({ directive, ctx });
  return true;
}

function handleRunFinished({ event, ctx }: { event: RunFinishedEvent; ctx: EventContext }, _options = {}) {
  if (!ctx.wire.started || !matchesActiveRun({ event, wire: ctx.wire })) return;
  const { input, options, runId } = ctx.args;
  const { life } = ctx;
  // Handled before ordinary terminal processing: an interrupt is a pause, not a completed reply.
  if (parkFinishedApproval({ event, ctx })) return;
  life.finish();
  // Only "navigation" releases the deferred page action; any other reason is server telemetry.
  const navigation = (event.result as { reason?: unknown } | undefined)?.reason === "navigation";
  options.frontend?.finish({ navigation, messages: [
    ...input.history, { id: input.assistantMessageId ?? runId, role: 'assistant', content: assistantContentFromEvents({ events: life.collected }), events: life.collected, runStatus: 'succeeded' },
  ] });
}

function handleRunError({ event, ctx }: { event: Extract<AGUIEvent, { type: EventType.RUN_ERROR }>; ctx: EventContext }, _options = {}) {
  // AG-UI 1.0's RUN_ERROR carries no correlators; the settled latch already drops late ones.
  ctx.life.fail({ error: new VisitorRunError({ message: event.code === "NO_REPLY" ? NO_REPLY_REASON : event.message, code: event.code }) });
  ctx.life.finish();
}

function handleCustomEvent({ event, ctx }: { event: Extract<AGUIEvent, { type: EventType.CUSTOM }>; ctx: EventContext }, _options = {}) {
  // Confirmation directives go to their receiver; retired/unknown machine directives
  // never enter the visitor transcript either way.
  // Any other CUSTOM name is ignored: arbitrary CUSTOM data cannot drive the browser.
  if (event.name !== "client_directive") return;
  const directive = parseToolConfirmation({ value: event.value });
  if (directive) ctx.args.options.onToolConfirmation?.({ directive });
}

type EventHandler = (args: { event: never; ctx: EventContext }) => void;
/** One handler per event kind this transport speaks; any other kind is ignored. */
const EVENT_HANDLERS: Partial<Record<EventType, EventHandler>> = {
  [EventType.RUN_STARTED]: ({ event, ctx }: { event: Extract<AGUIEvent, { type: EventType.RUN_STARTED }>; ctx: EventContext }) => {
    if (matchesActiveRun({ event, wire: ctx.wire })) ctx.wire.started = true;
  },
  [EventType.RUN_FINISHED]: handleRunFinished,
  [EventType.RUN_ERROR]: handleRunError,
  [EventType.CUSTOM]: handleCustomEvent,
  [EventType.TEXT_MESSAGE_START]: handleTextEvent,
  [EventType.TEXT_MESSAGE_CONTENT]: handleTextEvent,
  [EventType.TEXT_MESSAGE_END]: handleTextEvent,
  [EventType.TOOL_CALL_START]: handleToolCallEvent,
  [EventType.TOOL_CALL_ARGS]: handleToolCallEvent,
  [EventType.TOOL_CALL_END]: handleToolCallEvent,
};

/** Machine events are intercepted before reduction and never enter the transcript. */
function handleAgUiEvent({ event, ctx }: { event: AGUIEvent; ctx: EventContext }, _options = {}) {
  // End and pause are terminal for this delivery segment, even in a coalesced chunk.
  if (ctx.life.flags.settled || ctx.wire.interrupted) return;
  // Ignore event kinds outside this transport's protocol.
  (EVENT_HANDLERS[event.type] as ((args: { event: AGUIEvent; ctx: EventContext }) => void) | undefined)?.({ event, ctx });
}

function readRefusalText(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function resolveHttpRefusal({ body, message, httpCode }: { body: unknown; message: string; httpCode: string }) {
  const refusal: Record<string, unknown> = isRecord(body) ? body : {};
  const reference = readRefusalText(refusal.errorId);
  const reason = readRefusalText(refusal.error) ?? message;
  return { message: reference ? reason + ` Error ID: ${reference}` : reason, code: readRefusalText(refusal.code) ?? httpCode };
}

async function settleRefusal({ response, ctx }: { response: Response; ctx: EventContext }, _options = {}) {
  const { life, args } = ctx;
  // A non-JSON refusal still reaches the visitor with its HTTP status below.
  const message = `This site could not answer (HTTP ${response.status})`;
  const httpCode = `HTTP_${response.status}`;
  let body: unknown;
  try {
    body = await response.json();
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) {
      life.fail({ error: new VisitorRunError({ message, code: httpCode, cause }) });
      life.finish();
      return;
    }
  }
  const refusal = resolveHttpRefusal({ body, message, httpCode });
  if (response.status === 409 && refusal.code === "DUPLICATE_TURN") {
    life.finish({ duplicate: args.identity });
    return;
  }
  life.fail({ error: new VisitorRunError(refusal) });
  life.finish();
}

/** The fetch agent's injected HTTP: a refusal is settled here, before any stream is read. */
function createVisitorRequest({ ctx }: { ctx: EventContext }, _options = {}) {
  const { args, life, wire } = ctx;
  return async ({ input, signal }: { input: RunAgentInput; signal: AbortSignal }): Promise<Response> => {
    const frontendHeaders = await resolvePageHeadersForTurn({ frontend: args.options.frontend, signal });
    // A Stop that raced the page attachment ends the turn; it must never become a page-less chat.
    signal.throwIfAborted();
    const currentPath = globalThis.location?.pathname;
    const response = await args.fetchChat(CHAT_URL, {
      method: "POST",
      // The exact range is what selects AG-UI; no frontend header may replace it.
      headers: {
        "Content-Type": "application/json",
        ...frontendHeaders,
        ...(currentPath && currentPath.length <= 1024 ? { "X-Visitor-Page": currentPath } : {}),
        Accept: VISITOR_AG_UI_ACCEPT,
      },
      credentials: "same-origin", mode: "same-origin", redirect: "error",
      // ADR-054 Decision 3: only visitor cookie/tab credentials travel here. The provider
      // key stays server-side, and this route requires no admin session.
      body: JSON.stringify(input),
      signal,
    });
    if (!response.ok) {
      ctx.accepted?.(false);
      await settleRefusal({ response, ctx });
      // The run is already settled with the refusal; this only stops the agent from reading a body.
      throw new Error("refused before streaming");
    }
    if (!response.body) {
      throw new VisitorRunError({ message: "the site returned no reply stream", code: "MISSING_REPLY_STREAM" });
    }
    wire.streaming = true;
    ctx.accepted?.(true);
    return response;
  };
}

function handleStreamFailure({ error, ctx }: { error: unknown; ctx: EventContext }, _options = {}): void {
  const { life, wire } = ctx;
  ctx.accepted?.(false);
  if (wire.interrupted || life.flags.settled) return;
  // Before the body streams, failures are classified (network, refusal body); a broken or
  // invalid stream gets fixed recovery wording for its failure class and keeps its cause privately.
  life.fail({ error: classifyDeliveryFailure({ error, streaming: wire.streaming }) });
  life.finish();
}

/** Raw fetch and parser errors can quote private request or reply data. */
function classifyDeliveryFailure({ error, streaming }: { error: unknown; streaming: boolean }): VisitorRunError {
  if (error instanceof VisitorRunError) return error;
  if (isVisitorNetworkFailure({ error })) {
    return new VisitorRunError({ message: "couldn't reach the site", code: "NETWORK_FAILURE", cause: error });
  }
  if (!streaming) {
    return new VisitorRunError({ message: "the request could not be sent", code: "REQUEST_FAILED", cause: error });
  }
  if (error instanceof SyntaxError) {
    return new VisitorRunError({ message: "the site sent a malformed reply", code: "MALFORMED_REPLY", cause: error });
  }
  return new VisitorRunError({ message: "the reply stream could not be read", code: "REPLY_READ_FAILED", cause: error });
}

/** One chat turn end to end: POST, read the AG-UI body, and always settle the run exactly once. */
async function performRun(
  { args, life, runInput }: { args: RunArgs; life: RunLifecycle; runInput: RunAgentInput },
  { accepted }: { accepted?: (ok: boolean) => void } = {},
): Promise<void> {
  if (life.flags.settled) { accepted?.(false); return; }
  // Armed before headers: a server that never answers is as stuck as one that stops mid-reply.
  life.armIdleTimer();
  const wire: VisitorWire = {
    threadId: runInput.threadId, runId: runInput.runId, started: false, streaming: false, interrupted: false,
    reduction: createAgUiToAgentTranslationState({ customEventNames: UNCONSULTED_CUSTOM_EVENT_NAMES }, {
      acceptToolCall: ({ toolCallName }) => toolCallName === PAGE_ACTION_TOOL_NAME,
      maxToolArgsChars: MAX_PAGE_ACTION_ARGS_CHARS,
    }),
  };
  const ctx: EventContext = accepted ? { life, args, wire, accepted } : { life, args, wire };
  // A pause ends this response but the logical turn still needs its controller for resuming.
  // End each response independently. Only Stop and timeout abort the logical request.
  const segment = new AbortController();
  const abortSegment = () => segment.abort();
  args.controller.signal.addEventListener("abort", abortSegment, { once: true, signal: segment.signal });
  let deliveryFailure: VisitorRunError | undefined;
  const agent = createAgUiFetchAgent({ request: createVisitorRequest({ ctx }) }, {
    abortController: segment,
    // Any received bytes (a heartbeat or half a frame) restart the idle timer, not only whole events.
    onBytes: ({ byteLength }) => {
      if (wire.interrupted || life.flags.settled) return;
      life.recordResponseBytes({ byteLength });
      life.armIdleTimer();
    },
    // Preserve the recognized browser network failure before the shared fetch agent sanitizes it.
    reporter: {
      record({ error }) {
        deliveryFailure = classifyDeliveryFailure({ error, streaming: wire.streaming });
        return { errorId: UNAVAILABLE_ERROR_ID };
      },
    },
  });
  try {
    await agent.run(runInput).subscribe({
      next: (event) => {
        handleAgUiEvent({ event, ctx });
        if (life.flags.settled || wire.interrupted) abortSegment();
      },
      error: (error) => handleStreamFailure({ error: deliveryFailure ?? error, ctx }),
      // A body that ends without RUN_FINISHED or RUN_ERROR was interrupted: partial text is not a
      // successful reply, so it is never saved as one.
      complete: () => {
        if (wire.interrupted) return;
        ctx.accepted?.(false);
        life.fail({ error: new VisitorRunError({ message: "the reply ended before it was complete", code: "INCOMPLETE_REPLY" }) });
        life.finish();
      },
    });
  } finally {
    args.controller.signal.removeEventListener("abort", abortSegment);
    // A refusal has already consumed its body, and a failed request never opened a stream.
    if (wire.streaming) abortSegment();
  }
}

/**
 * The one resume for a parked approval: a fresh run id on the original thread, the original run as
 * parent, and nothing else the server could mistake for a new turn. Read with the same fetch agent
 * and lifecycle, so the resumed segment continues and settles the same logical turn.
 */
function resumeApproval(
  { ctx, challengeId, decision }: { ctx: EventContext; challengeId: string; decision: ApprovalDecision },
  _options = {},
): Promise<boolean> {
  const { args, life, wire } = ctx;
  const runInput = createAgUiResumeInput({
    threadId: wire.threadId, runId: args.mintId(), parentRunId: wire.runId, interruptId: challengeId, decision,
  }, {});
  if (decision === "cancelled") {
    // Best effort: expiry denies the held call if this independent POST never arrives.
    void sendCancelledResume({ args, input: runInput }).catch((error: unknown) => {
      console.warn("[site-chat] Approval cancellation delivery failed", describeErrorForLog({ err: error }));
    });
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => { void performRun({ args, life, runInput }, { accepted: resolve }); });
}

/** The visitor transport plus the host-scoped answer for its live approval cards. */
export interface SiteAssistantTransport extends ChatTransport {
  startRun(input: VisitorStartRunInput, handlers: VisitorRunHandlers): Promise<{ runId: string }>;
  answerApproval(required: { challengeId: string; allow: boolean }, optional?: Record<string, never>): Promise<boolean>;
}

/** Allocate one delivery while preserving a caller-supplied attempt across resends. */
function createVisitorRunStarter({ options, fetchChat, mintId, newTurnId, idleTimeoutMs, threadIdFor, activeRuns, approvals }: {
  options: Options; fetchChat: typeof fetch; mintId: () => string; newTurnId: () => string; idleTimeoutMs: number;
  threadIdFor: ReturnType<typeof createVisitorThreadIds>; activeRuns: Map<string, AbortController>; approvals: Approvals;
}, _optional = {}): SiteAssistantTransport["startRun"] {
  return async (input, handlers) => {
    const message = latestUserPromptFromHistory({ history: input.history as ChatMessage[] });
    if (!message) throw new Error("no user message to send");

    const runId = mintId();
    const controller = new AbortController();
    activeRuns.set(runId, controller);
    const latest = input.history[latestUserTurnIndex({ history: input.history })]!;
    const runInput = buildVisitorRunInput({ input, threadId: threadIdFor({ input }), runId, turnId: latest.id || newTurnId() });
    const identity = { outcome: "duplicate" as const, code: "DUPLICATE_TURN" as const, ...runInput.forwardedProps as { turnId: string; attemptId: string } };
    const args: RunArgs = { input, handlers, options, runId, controller, idleTimeoutMs, fetchChat, mintId, activeRuns, approvals, identity, pageRun: { runId: undefined } };
    void performRun({ args, life: createRunLifecycle(args), runInput });
    return { runId };
  };
}

/**
 * Duplicate delivery is a separate terminal outcome; it never renders an assistant reply.
 * Every failure a visitor can hit — other non-ok HTTP (incl. the server's JSON `{ error }`), a
 * `RUN_ERROR`, a network/stream failure, a stream that ends with no terminal or no reply, or
 * {@link IDLE_TIMEOUT_MS} of silence — reaches `onError` exactly once, worded by
 * `visitorFacingError`, and the run always finishes so the composer re-enables for another try.
 */
export function createSiteAssistantTransport(_required: Record<string, never> = {}, options: SiteAssistantTransportOptions = {}): SiteAssistantTransport {
  const fetchChat: typeof fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
  const idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
  const mintId = () => crypto.randomUUID();
  const newTurnId = options.newTurnId ?? mintId;
  const threadIdFor = createVisitorThreadIds({ newId: mintId });
  const activeRuns = new Map<string, AbortController>();
  const approvals: Approvals = new Map();
  return {
    /** Unknown, settled or already-answered challenges post nothing new: a double click shares
     *  the first answer's one resume, and there is no automatic retry of an approval. */
    answerApproval({ challengeId, allow }, _optional = {}) {
      const parked = approvals.get(challengeId);
      if (!parked) return Promise.resolve(false);
      return parked.answer({ choice: allow ? "allow" : "deny" }, {});
    },

    startRun: createVisitorRunStarter({ options, fetchChat, mintId, newTurnId, idleTimeoutMs, threadIdFor, activeRuns, approvals }),

    /** Once the fetch closes, there is no server-run state to reattach to. */
    async reattachRun(_runId: string, handlers: RunHandlers): Promise<void> {
      handlers.onDone([]);
    },

    /** No server-side run registry exists to ask — every run's outcome is observed only through its
     *  own `RunHandlers`, never polled after the fact. */
    async fetchRunStatus(): Promise<null> {
      return null;
    },

    async stopRun(runId: string): Promise<void> {
      activeRuns.get(runId)?.abort();
    },
  };
}
