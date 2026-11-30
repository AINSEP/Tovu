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
 * (the one SSE parser and AG-UI 1.0 validator). Jini's reducer bounds live tool decoding; this
 * visitor adapter pins delivery across resumes and binds HTTP, refusals and the idle policy.
 * Old loaded bundles keep the legacy wire,
 * which the server still serves to any request without the AG-UI range.
 */
import { EventType } from "@ag-ui/core";
import type { AGUIEvent, Message, RunAgentInput } from "@ag-ui/core";
import { assistantContentFromEvents, latestUserPromptFromHistory } from "@jini-ai/chat/core";
import type { ChatMessage } from "@jini-ai/chat/core";
import { createAgUiToAgentTranslationState, translateAgUiEventToAgentEvent } from "@jini-ai/chat/core/ag-ui/reduction";
import type { AgUiToAgentTranslationState } from "@jini-ai/chat/core/ag-ui/reduction";
import {
  createAgUiAnswerOnce, createAgUiResumeInput, readAgUiConfirmationInterrupt, type AgUiConfirmationInterrupt,
} from "@jini-ai/chat/core/assistant-client/ag-ui-approval-relay";
import type { ChatPaneAgentToolAction, ChatTransport, RunHandlers, StartRunInput } from "@jini-ai/chat/react";
import { createAgUiFetchAgent } from "@jini-ai/chat/transports/ag-ui";

import { NO_REPLY_REASON, UNCLASSIFIED_FAILURE_REASON, visitorFacingError } from "./site-assistant-errors.js";
import { createVisitorChatDiagnostics } from "./site-assistant-diagnostics.js";
import type { VisitorChatDiagnostic, VisitorChatOutcome } from "./site-assistant-diagnostics.js";
import { parseToolConfirmation } from "./tool-confirmation.js";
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
/** Match the visitor card and server confirmation window; waiting for a human is not stream idle. */
const APPROVAL_WAIT_MS = 60_000;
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
  // Precondition: `history` holds a user turn. `startRun` calls `latestUserPromptFromHistory` first,
  // which throws when there is none and scans for the same condition (last `role === "user"`, from
  // the end) over the same unmutated array — so this scan always stops at an index >= 0. The former
  // "no user turn" fallback (`return history`) was unreachable through the public API and was
  // removed; a caller breaking the precondition now fails fast instead of sending everything.
  let i = history.length - 1;
  while (history[i]!.role !== "user") i -= 1;
  return i;
}

/** Bounds the prior turns sent alongside a message. Not the security boundary (see file header) —
 *  just keeps a long local conversation from ballooning every request's payload. */
function boundHistoryForRequest({ prior }: { prior: ChatMessage[] }, _options = {}): Message[] {
  const recent = prior.length > MAX_HISTORY_MESSAGES ? prior.slice(prior.length - MAX_HISTORY_MESSAGES) : prior;
  return recent
    .filter((m) => m.content.trim().length > 0)
    .map((m): Message => {
      const content = m.content.length > MAX_HISTORY_MESSAGE_CHARS ? m.content.slice(0, MAX_HISTORY_MESSAGE_CHARS) : m.content;
      return m.role === "user" ? { id: m.id, role: "user", content } : { id: m.id, role: "assistant", content };
    });
}

/**
 * The visitor turn as an AG-UI 1.0 `RunAgentInput`: bounded prior turns with their ids and roles,
 * then the latest user turn. `state`, `tools` and `context` are empty because the server owns the
 * provider, catalog and identity; `forwardedProps.turnId` is the one client field it reads, for
 * turn dedupe (`visitor-turn-dedupe.ts`).
 * @complexity O(n) in the history length.
 */
export function buildVisitorRunInput(
  { input, threadId, runId, turnId }: { input: StartRunInput; threadId: string; runId: string; turnId: string },
  _optional: Record<string, never> = {},
): RunAgentInput {
  const history = input.history as ChatMessage[];
  const latest = latestUserTurnIndex({ history });
  return {
    threadId, runId, state: null, tools: [], context: [], forwardedProps: { turnId },
    messages: [
      ...boundHistoryForRequest({ prior: history.slice(0, latest) }),
      { id: history[latest]!.id, role: "user", content: latestUserPromptFromHistory({ history }) },
    ],
  };
}

/** One thread id per mounted conversation: a turn with nothing before it (first mount, or after
 *  "New thread" cleared the transcript) starts a new thread; every later turn reuses it. */
function createVisitorThreadIds({ newId }: { newId: () => string }, _optional = {}) {
  let current: string | null = null;
  return ({ input }: { input: StartRunInput }): string => {
    if (current === null || latestUserTurnIndex({ history: input.history as ChatMessage[] }) === 0) current = newId();
    return current;
  };
}

/** Retry replaces the assistant message, but preserves the user's message ID. Keep its admission
 *  identity across startRun calls, including a lost response after the server spent the turn.
 *  Bound transport-lifetime storage to the server dedupe store's 10,000-turn capacity. */
function createVisitorTurnIds({ newTurnId, threadIdFor }: {
  newTurnId: () => string; threadIdFor: (required: { input: StartRunInput }) => string;
}, _optional = {}) {
  const turns = new Map<string, { turnId: string; threadId: string }>();
  return ({ input }: { input: StartRunInput }) => {
    const history = input.history as ChatMessage[];
    const messageId = history[latestUserTurnIndex({ history })]!.id;
    const existing = turns.get(messageId);
    if (existing) return existing;
    const ids = { turnId: newTurnId(), threadId: threadIdFor({ input }) };
    if (turns.size >= 10_000) turns.delete(turns.keys().next().value!);
    turns.set(messageId, ids);
    return ids;
  };
}

/** The optional page channel of this document (`createVisitorPageControl`), injected by the host. */
export interface VisitorFrontend {
  /** All-or-nothing page binding headers for one turn's run; rejects when attach or rebind failed. */
  headers(required?: { signal?: AbortSignal }): Promise<Record<string, string>>;
  /** Snapshot the live tab identity without attaching a replacement page session. */
  currentHeaders?(required?: Record<string, never>, optional?: Record<string, never>): Record<string, string>;
  /** Retire this turn's claims and deferred effects locally before the server sees Stop. */
  cancelTurn?(required?: Record<string, never>, optional?: Record<string, never>): void;
  finish(args: { navigation: boolean; messages?: ChatMessage[] }): void;
  /** Live-only: a delivered page action goes here and nowhere else (never events or storage). */
  acceptBrowserInvocation(required: { runId: string; action: ChatPaneAgentToolAction }, optional?: Record<string, never>): void;
}

/** The only tool call this transport hands to the page; every other tool call name is ignored. */
const PAGE_ACTION_TOOL_NAME = "tovu.page_action";
/** Matches the page bridge's own response cap: a reviewed page action is small. */
const MAX_PAGE_ACTION_ARGS_CHARS = 96_000;

/**
 * Losing the optional page channel does not make a visitor's question unanswerable: a failed attach
 * or rebind (the page control already closed and forgot that binding) sends this turn without any
 * page header, and a Stop during the attach resolves at once so the caller can recheck its signal.
 */
export async function resolvePageHeadersForTurn(
  { frontend, signal }: { frontend: VisitorFrontend | undefined; signal: AbortSignal },
  _optional = {},
): Promise<Record<string, string>> {
  if (!frontend || signal.aborted) return {};
  let onAbort = () => {};
  const stopped = new Promise<Record<string, string>>((resolve) => { onAbort = () => resolve({}); });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([frontend.headers({ signal }).catch(() => ({})), stopped]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export interface SiteAssistantTransportOptions {
  /** Opt-in, bounded visitor-wire evidence. No bodies, credentials or automatic retries. */
  readonly onDiagnostic?: (required: VisitorChatDiagnostic, optional?: Record<string, never>) => void;
  readonly frontend?: VisitorFrontend;
  /** Live UI only: challenges never enter events, persisted messages or provider history. */
  readonly onToolConfirmation?: (required: { directive: ToolConfirmationDirective | null }, optional?: Record<string, never>) => void;
  /** Mints the one turn id a visitor message keeps across retries of its POST, so the
   *  server can refuse a retry of a turn it already admitted (`visitor-turn-dedupe.ts`). Defaults to
   *  `crypto.randomUUID`. */
  readonly newTurnId?: () => string;
  /** Defaults to the global `fetch`, resolved per call. */
  readonly fetch?: typeof fetch;
  /** Defaults to {@link IDLE_TIMEOUT_MS}. */
  readonly idleTimeoutMs?: number;
}

/** Consume the human-only envelope even when malformed or late. It must never fall through into
 * transcript events, session persistence or a later provider history.
 */
function consumeToolConfirmation({ data, settled, receive }: {
  data: unknown; settled: boolean; receive: SiteAssistantTransportOptions['onToolConfirmation'];
}, _options = {}): boolean {
  if (!data || typeof data !== 'object' || (data as { kind?: unknown }).kind !== 'tool_confirmation') return false;
  const directive = parseToolConfirmation({ value: data });
  if (directive && !settled) receive?.({ directive });
  return true;
}

type Options = SiteAssistantTransportOptions;
type ApprovalDecision = "allow" | "deny" | "cancelled";
/** A live answer right, kept out of events, persistence, and provider history. */
type ParkedApproval = ReturnType<typeof createAgUiAnswerOnce<ApprovalDecision, boolean>> & { readonly challengeId: string };
/** Host-scoped (one per transport), keyed by challenge id. */
type Approvals = Map<string, ParkedApproval>;
type RunArgs = {
  input: StartRunInput; handlers: RunHandlers; options: Options; runId: string; controller: AbortController;
  idleTimeoutMs: number; fetchChat: typeof fetch; mintId: () => string;
  activeRuns: Map<string, AbortController>; approvals: Approvals; pageRun: PageRunPin;
  diagnostics: ReturnType<typeof createVisitorChatDiagnostics>;
};
/** The visitor turn owns one logical run and delivery set across every approval resume. */
type PageRunPin = { runId?: string; delivered: Set<string>; stopHeaders?: Record<string, string> };

function stopVisitorPageTurn({ options, pageRun, parked, timedOut, fail, finish }: {
  options: Options; pageRun: PageRunPin; parked: ParkedApproval | undefined; timedOut: boolean;
  fail: (required: { error: unknown }) => void; finish: (required: { expectReply: boolean }) => void;
}, _optional = {}): void {
  // Keep the approval's original owner before retiring the binding; reattaching would mint a new tab.
  pageRun.stopHeaders = options.frontend?.currentHeaders?.();
  // A successful begin may already be in flight; Stop must cancel its page queue immediately.
  options.frontend?.cancelTurn?.();
  // Stop competes for the current interrupt only. An answer already in flight keeps its choice.
  void parked?.answer({ choice: "cancelled" }, {});
  if (timedOut) fail({ error: TIMEOUT_REASON });
  finish({ expectReply: false });
}

/** A parked card has its own deadline. Failed answer I/O cannot renew that approval window. */
function createVisitorRunTimers({ controller, flags, idleTimeoutMs }: {
  controller: AbortController; flags: { settled: boolean; timedOut: boolean }; idleTimeoutMs: number;
}, _optional = {}) {
  let idle: ReturnType<typeof setTimeout> | undefined;
  let approval: ReturnType<typeof setTimeout> | undefined;
  const expire = () => { flags.timedOut = true; controller.abort(); };
  return {
    armIdle: () => { if (!flags.settled) { clearTimeout(idle); idle = setTimeout(expire, idleTimeoutMs); } },
    park: () => { clearTimeout(idle); approval = setTimeout(expire, Math.min(APPROVAL_WAIT_MS, idleTimeoutMs)); },
    clearApproval: () => { clearTimeout(approval); },
    clear: () => { clearTimeout(idle); clearTimeout(approval); },
  };
}

/** Run bookkeeping: one settle, one error at most, and the idle timer. Settled runs stay silent. */
function createRunLifecycle({ input, handlers, options, runId, controller, idleTimeoutMs, activeRuns, approvals, pageRun, diagnostics }: RunArgs, _options = {}) {
  const collected: AgentEvent[] = [];
  const flags = { settled: false, failed: false, replied: false, timedOut: false };
  const timers = createVisitorRunTimers({ controller, flags, idleTimeoutMs });
  let parked: ParkedApproval | undefined;
  const clearApproval = (): void => {
    timers.clearApproval();
    if (parked && approvals.get(parked.challengeId) === parked) approvals.delete(parked.challengeId);
    parked = undefined;
  };
  const setApproval = ({ approval }: { approval: ParkedApproval }, _optional = {}): void => {
    clearApproval();
    parked = approval;
    approvals.set(approval.challengeId, approval);
    timers.park();
  };
  // Unlike admin detach, closing a visitor subscription stops the provider turn.
  const abort = () => controller.abort();
  const fail = ({ error }: { error: unknown }, _failOptions = {}): void => {
    if (flags.settled || flags.failed) return;
    flags.failed = true;
    handlers.onError(visitorFacingError({ error }));
  };
  const finish = ({ expectReply = true }: { expectReply?: boolean } = {}): void => {
    if (flags.settled) return;
    const noReply = expectReply && !flags.failed && !flags.replied;
    flags.settled = true;
    timers.clear();
    pageRun.delivered.clear();
    input.signal.removeEventListener("abort", abort);
    controller.signal.removeEventListener("abort", onAbort);
    activeRuns.delete(runId);
    clearApproval();
    if (noReply) handlers.onError(visitorFacingError({ error: NO_REPLY_REASON }));
    diagnostics.finish({ outcome: visitorDiagnosticOutcome({ noReply, flags, aborted: controller.signal.aborted }) });
    options.onToolConfirmation?.({ directive: null });
    handlers.onDone(collected);
  };
  const onAbort = (): void => stopVisitorPageTurn({ options, pageRun, parked, timedOut: flags.timedOut, fail, finish });
  controller.signal.addEventListener("abort", onAbort, { once: true });
  if (input.signal.aborted) abort();
  else input.signal.addEventListener("abort", abort, { once: true });
  return { collected, flags, armIdleTimer: timers.armIdle, fail, finish, setApproval, clearApproval };
}
type RunLifecycle = ReturnType<typeof createRunLifecycle>;

function visitorDiagnosticOutcome({ noReply, flags, aborted }: {
  noReply: boolean; flags: { timedOut: boolean; failed: boolean }; aborted: boolean;
}, _optional = {}): VisitorChatOutcome {
  if (flags.timedOut) return 'timeout';
  if (aborted) return 'stopped';
  if (noReply) return 'no-reply';
  return flags.failed ? 'failed' : 'succeeded';
}

/** The active request's correlators. Events for another run, and events before this run's own
 *  `RUN_STARTED`, are ignored rather than trusted. */
interface VisitorWire {
  readonly threadId: string;
  readonly runId: string;
  readonly reduction: AgUiToAgentTranslationState;
  started: boolean;
  responded: boolean;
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
    ctx.args.diagnostics.text({ characters: ev.text.length });
    if (ev.text.trim()) ctx.life.flags.replied = true;
    ctx.life.collected.push(ev);
    ctx.args.handlers.onEvent(ev);
  }
}

/** Render a standard confirmation as the visitor's bounded, live card. */
function approvalDirective({ interrupt }: { interrupt: AgUiConfirmationInterrupt }, _optional = {}): ToolConfirmationDirective | null {
  // The server words the interrupt as "title: summary"; the card shows them as two parts.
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
  const submit = async ({ choice }: { choice: ApprovalDecision }): Promise<boolean> => {
    const ok = await resumeApproval({ ctx, challengeId, decision: choice });
    // Only an unaccepted connection failure stays retryable. HTTP refusals and accepted streams
    // settle or consume the right; the server's one-use claim also protects an ambiguous delivery.
    if (!ok && !life.flags.settled) answer = createAgUiAnswerOnce({ submit }, {});
    return ok;
  };
  let answer = createAgUiAnswerOnce({ submit }, {});
  life.setApproval({ approval: { challengeId, answer: (required, optional) => answer.answer(required, optional) } });
  args.options.onToolConfirmation?.({ directive });
}

/**
 * The parked approval's `cancelled` resume: the same chat route and in-memory correlators as an
 * answer, sent once and not awaited by the turn. It cannot ride the fetch agent, whose controller is the
 * one this Stop just aborted. Failures are dropped: the visitor already stopped, and the server's
 * own expiry still denies the call if this never arrives.
 */
async function sendCancelledResume({ args, input }: { args: RunArgs; input: RunAgentInput }, _optional = {}): Promise<void> {
  // The original approval owner survives local cancellation. Older hosts without a snapshot still
  // resolve their headers on a fresh call, since the turn's signal is aborted.
  const frontendHeaders = args.pageRun.stopHeaders ?? await args.options.frontend?.headers().catch(() => ({}));
  const response = await args.fetchChat(CHAT_URL, {
    method: "POST", headers: { "Content-Type": "application/json", ...frontendHeaders, Accept: VISITOR_AG_UI_ACCEPT },
    credentials: "same-origin", mode: "same-origin", redirect: "error", keepalive: true, body: JSON.stringify(input),
  });
  await response.body?.cancel();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPageIdentity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Only a server envelope naming its own call may reach the authorized Tovu page bridge. */
function readPageAction({ toolCallId, value }: { toolCallId: string; value: unknown }, _optional = {}) {
  if (!isRecord(value) || !toolCallId || value.invocationId !== toolCallId) return undefined;
  if (!isPageIdentity(value.runId) || !isPageIdentity(value.capabilityId)) return undefined;
  if (!isRecord(value.input)) return undefined;
  return { runId: value.runId, action: { invocationId: toolCallId, capabilityId: value.capabilityId, input: value.input } };
}

type ToolCallEvent = Extract<AGUIEvent, { type: EventType.TOOL_CALL_START | EventType.TOOL_CALL_ARGS | EventType.TOOL_CALL_END }>;

/** The model can request an effect but cannot deliver one: only the server's complete, bounded
 * `tovu.page_action` reaches the page bridge, which still owns claim/begin and execution checks.
 * The locked Jini release exports its bounded reducer but not T44's newer delivery factory.
 * Keep only Tovu's page-envelope binding here until that factory is published; never duplicate
 * the SSE parser or allow tool data into transcript events, saved replies or provider history.
 */
function handleToolCallEvent({ event, ctx }: { event: ToolCallEvent; ctx: EventContext }, _optional = {}): void {
  if (!ctx.wire.started) return;
  const [tool] = translateAgUiEventToAgentEvent({ event, state: ctx.wire.reduction }, {});
  if (tool?.kind !== "tool_use") return;
  const delivered = readPageAction({ toolCallId: tool.id, value: tool.input });
  if (!delivered) return;
  const pin = ctx.args.pageRun;
  pin.runId ??= delivered.runId;
  if (pin.runId !== delivered.runId || pin.delivered.has(tool.id)) return;
  // Record before the bridge: a throw or reentrant callback cannot authorize a second effect.
  pin.delivered.add(tool.id);
  ctx.args.options.frontend?.acceptBrowserInvocation(delivered);
}

function handleRunFinished({ event, ctx }: { event: Extract<AGUIEvent, { type: EventType.RUN_FINISHED }>; ctx: EventContext }, _options = {}) {
  if (!ctx.wire.started || !matchesActiveRun({ event, wire: ctx.wire })) return;
  const { input, options, runId } = ctx.args;
  const { life } = ctx;
  // Handled before ordinary terminal processing: an interrupt is a pause, not a completed reply.
  if (event.outcome?.type === "interrupt") {
    const interrupt = readAgUiConfirmationInterrupt({ event }, {});
    const directive = interrupt && approvalDirective({ interrupt });
    if (directive) return parkApproval({ directive, ctx });
    life.fail({ error: UNCLASSIFIED_FAILURE_REASON });
  }
  ctx.args.diagnostics.terminal({ reason: (event.result as { reason?: unknown } | undefined)?.reason });
  life.finish();
  // Only "navigation" releases the deferred page action; any other reason is server telemetry.
  const navigation = (event.result as { reason?: unknown } | undefined)?.reason === "navigation";
  options.frontend?.finish({ navigation, messages: [
    ...input.history, { id: input.assistantMessageId ?? runId, role: 'assistant', content: assistantContentFromEvents({ events: life.collected }), events: life.collected, runStatus: 'succeeded' },
  ] });
}

function handleRunError({ event, ctx }: { event: Extract<AGUIEvent, { type: EventType.RUN_ERROR }>; ctx: EventContext }, _options = {}) {
  // AG-UI 1.0's RUN_ERROR carries no correlators; the settled latch already drops late ones.
  ctx.args.diagnostics.failure({ kind: 'server-error' });
  ctx.life.fail({ error: new Error(event.code === "NO_REPLY" ? NO_REPLY_REASON : event.message) });
  ctx.life.finish();
}

function handleCustomEvent({ event, ctx }: { event: Extract<AGUIEvent, { type: EventType.CUSTOM }>; ctx: EventContext }, _options = {}) {
  // Confirmation directives go to their receiver; retired/unknown machine directives
  // never enter the visitor transcript either way.
  // Any other CUSTOM name is ignored: arbitrary CUSTOM data cannot drive the browser.
  if (event.name === "client_directive") consumeToolConfirmation({ data: event.value, settled: false, receive: ctx.args.options.onToolConfirmation });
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
  [EventType.TOOL_CALL_START]: handleToolCallEvent,
  [EventType.TOOL_CALL_ARGS]: handleToolCallEvent,
  [EventType.TOOL_CALL_END]: handleToolCallEvent,
  [EventType.TEXT_MESSAGE_START]: handleTextEvent,
  [EventType.TEXT_MESSAGE_CONTENT]: handleTextEvent,
  [EventType.TEXT_MESSAGE_END]: handleTextEvent,
};

/** Machine events are intercepted before reduction and never enter the transcript. */
function handleAgUiEvent({ event, ctx }: { event: AGUIEvent; ctx: EventContext }, _options = {}) {
  // End and pause are terminal for this delivery segment, even in a coalesced chunk.
  if (ctx.life.flags.settled || ctx.wire.interrupted) return;
  ctx.args.diagnostics.event({ event });
  // Ignore event kinds outside this transport's protocol.
  (EVENT_HANDLERS[event.type] as ((args: { event: AGUIEvent; ctx: EventContext }) => void) | undefined)?.({ event, ctx });
}

async function failOnRefusal({ response, life, diagnostics }: { response: Response; life: RunLifecycle; diagnostics: RunArgs['diagnostics'] }, _options = {}) {
  diagnostics.failure({ kind: 'http-refusal' });
  // A non-JSON refusal still reaches the visitor with its HTTP status below.
  const message = `This site could not answer (HTTP ${response.status})`;
  const body = (await response.json().catch((cause: unknown) => {
    if (cause instanceof SyntaxError) return null;
    throw new Error(message, { cause });
  })) as { error?: string; errorId?: string } | null;
  diagnostics.incident({ value: body?.errorId });
  const reference = body?.errorId ? ` Error ID: ${body.errorId}` : '';
  life.fail({ error: new Error((body?.error || message) + reference) });
  life.finish();
}

/** The fetch agent's injected HTTP: a refusal is settled here, before any stream is read. */
function createVisitorRequest({ ctx }: { ctx: EventContext }, _options = {}) {
  const { args, life, wire } = ctx;
  return async ({ input, signal }: { input: RunAgentInput; signal: AbortSignal }): Promise<Response> => {
    const frontendHeaders = await resolvePageHeadersForTurn({ frontend: args.options.frontend, signal });
    // A Stop that raced the page attachment ends the turn; it must never become a page-less chat.
    signal.throwIfAborted();
    args.diagnostics.request({ runId: input.runId });
    const response = await args.fetchChat(CHAT_URL, {
      method: "POST",
      // The exact range is what selects AG-UI; no frontend header may replace it.
      headers: { "Content-Type": "application/json", ...frontendHeaders, Accept: VISITOR_AG_UI_ACCEPT },
      credentials: "same-origin", mode: "same-origin", redirect: "error",
      // ADR-054 Decision 3: only visitor cookie/tab credentials travel here. The provider
      // key stays server-side, and this route requires no admin session.
      body: JSON.stringify(input),
      signal,
    });
    wire.responded = true;
    args.diagnostics.response({ status: response.status });
    if (!response.ok) {
      await failOnRefusal({ response, life, diagnostics: args.diagnostics });
      ctx.accepted?.(false);
      // The run is already settled with the refusal; this only stops the agent from reading a body.
      throw new Error("refused before streaming");
    }
    wire.streaming = true;
    if (ctx.accepted) life.clearApproval();
    ctx.accepted?.(true);
    return response;
  };
}

function handleStreamFailure({ error, ctx }: { error: unknown; ctx: EventContext }, _options = {}): void {
  const { life, wire } = ctx;
  ctx.accepted?.(false);
  if (wire.interrupted || life.flags.settled) return;
  // No response means the visitor can explicitly resend this still-live card. Its original
  // deadline remains armed; an accepted segment or an HTTP refusal follows the terminal path.
  if (ctx.accepted && !wire.responded) return;
  ctx.args.diagnostics.failure({ kind: wire.streaming ? 'stream' : 'network' });
  // Before the body streams, failures are classified (network, refusal body); a broken or
  // invalid stream gets the fixed recovery wording and keeps its cause privately.
  life.fail({ error: wire.streaming ? new Error(UNCLASSIFIED_FAILURE_REASON, { cause: error }) : error });
  life.finish();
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
    threadId: runInput.threadId, runId: runInput.runId, started: false, responded: false, streaming: false, interrupted: false,
    reduction: createAgUiToAgentTranslationState({ customEventNames: UNCONSULTED_CUSTOM_EVENT_NAMES }, {
      acceptToolCall: ({ toolCallName }) => toolCallName === PAGE_ACTION_TOOL_NAME,
      maxToolArgsChars: MAX_PAGE_ACTION_ARGS_CHARS,
    }),
  };
  const ctx: EventContext = { life, args, wire, ...(accepted ? { accepted } : {}) };
  // Any received bytes (a heartbeat or half a frame) restart the idle timer, not only whole events.
  const agent = createAgUiFetchAgent({ request: createVisitorRequest({ ctx }) }, {
    abortController: args.controller,
    onBytes: () => { args.diagnostics.bytes(); if (!wire.interrupted) life.armIdleTimer(); },
  });
  try {
    await agent.run(runInput).subscribe({
      next: (event) => handleAgUiEvent({ event, ctx }),
      error: (error) => handleStreamFailure({ error, ctx }),
      // A body that ends without RUN_FINISHED or RUN_ERROR was interrupted: partial text is not a
      // successful reply, so it is never saved as one.
      complete: () => {
        if (wire.interrupted || life.flags.settled) return;
        ctx.accepted?.(false);
        args.diagnostics.failure({ kind: 'missing-terminal' });
        life.fail({ error: UNCLASSIFIED_FAILURE_REASON });
        life.finish();
      },
    });
  } finally { wire.reduction.toolCalls.clear(); }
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
    void sendCancelledResume({ args, input: runInput }).catch(() => {});
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => { void performRun({ args, life, runInput }, { accepted: resolve }); });
}

/** The visitor transport plus the host-scoped answer for its live approval cards. */
export interface SiteAssistantTransport extends ChatTransport {
  answerApproval(required: { challengeId: string; allow: boolean }, optional?: Record<string, never>): Promise<boolean>;
}

type VisitorRunStartArgs = Pick<RunArgs, 'input' | 'handlers' | 'options' | 'idleTimeoutMs' | 'fetchChat' | 'mintId' | 'activeRuns' | 'approvals'> & {
  idsFor: ReturnType<typeof createVisitorTurnIds>;
};

/** Keep the diagnostic and admission identities on the same logical turn, across resume segments. */
function startVisitorRun({ input, handlers, options, idleTimeoutMs, fetchChat, mintId, activeRuns, approvals, idsFor }: VisitorRunStartArgs, _optional = {}): { runId: string } {
  const message = latestUserPromptFromHistory({ history: input.history as ChatMessage[] });
  if (!message) throw new Error("no user message to send");
  const runId = mintId();
  const controller = new AbortController();
  activeRuns.set(runId, controller);
  const ids = idsFor({ input });
  const diagnostics = createVisitorChatDiagnostics({ runId, ...ids, report: options.onDiagnostic });
  const args: RunArgs = { input, handlers, options, runId, controller, idleTimeoutMs, fetchChat, mintId, activeRuns, approvals, pageRun: { delivered: new Set() }, diagnostics };
  const runInput = buildVisitorRunInput({ input, ...ids, runId });
  void performRun({ args, life: createRunLifecycle(args), runInput });
  return { runId };
}

/**
 * Every failure a visitor can hit — non-ok HTTP (incl. the server's JSON `{ error }`), a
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
  const idsFor = createVisitorTurnIds({ newTurnId, threadIdFor });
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

    async startRun(input: StartRunInput, handlers: RunHandlers): Promise<{ runId: string }> {
      return startVisitorRun({ input, handlers, options, idleTimeoutMs, fetchChat, mintId, activeRuns, approvals, idsFor });
    },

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
