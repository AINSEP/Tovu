import { RunInputConflictError } from "@jini-ai/chat/store/runtime";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { CREDENTIAL_MESSAGE_BLOCKED } from "@tovu/contracts/credential-message-policy";
import { redactAdminRunContextRef, shouldBlockCredentialMessage } from "#src/assistant/credential-chat-intake";
import type { TrackerSpan } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { AgentRunTrackingOutcome } from "@jini-ai/core/contracts/observability";
/**
 * @file ADR-059 — the admin assistant's AG-UI canary transport (Agent-User Interaction Protocol,
 * https://ag-ui.com). Additive only: the existing Local CLI (`assistant.ts`) and BYOK
 * (`assistant-byok.ts`) paths are untouched, and this module changes none of their behavior.
 *
 * This is a translation layer in front of the SAME daemon-backed run lifecycle `assistant.ts`
 * already proxies — NOT a second execution path (`protocol-surfaces.spec.md`'s standing rule for
 * protocol adapters). One request here: (1) starts a real daemon run via
 * `assistant-daemon-client.ts`'s `fetchAgentDaemon`, the identical `POST /api/runs` shape
 * `assistant.ts`'s `proxyRunStart` uses (same `contextRef.principalId` stamping); (2) subscribes to
 * that run's native SSE stream server-side; (3) translates each daemon wire frame into real AG-UI
 * wire events and streams those back on THIS request's own held-open response. Permission checks
 * (`requireAdminSession`) happen before any of that, at route-registration time, not inside the
 * translator as an afterthought.
 *
 * ADR-059 Decision 3 (AMENDED 2026-08-18): built on the real `@ag-ui/core` (types/schema) and
 * `@ag-ui/encoder` (`EventEncoder.encodeSSE`, the same `data: <json>\n\n` framing this route used
 * by hand before) — no `@ag-ui/client` here (that package's `HttpAgent` is a client-side run
 * driver; this file IS the server the client talks to) and no `@copilotkit/*`. Event shapes come
 * straight from `@ag-ui/core`'s own exported `AGUIEvent` union, not a hand-rolled approximation kept
 * in sync by hand.
 *
 * Translation is two composed pure steps, matching ADR-059 Decision 2's "translate `AgentEvent`,
 * not either backend's raw wire format" — one shared pivot, not two adapters that could drift:
 * Jini's `translateRunFrame` (`@jini-ai/chat/core/run-events`) is the ONE reading of a daemon SSE
 * frame (`agent`, `stdout`, `stderr`, `error`, `end`) into `AgentEvent`s plus the run's ending,
 * shared with the browser and the run finalizer, and Jini’s AG-UI drain maps that
 * shared `AgentEvent` shape onward into AG-UI events. Tovu supplies only the notice words
 * (`RUN_NOTICES`).
 *
 * Client-supplied run/thread ids (`ADR-059` Consequences): unlike the daemon-backed Local CLI path
 * (server-minted, reattachable), AG-UI's own `RunAgentInput` shape expects the CALLER to supply
 * `runId`/`threadId`. This route accepts them from the request body and echoes them verbatim in
 * every emitted event (spec-conformant); if the caller omits either, one is minted here as a
 * fallback so a well-formed-but-partial request still gets a coherent stream. Internally, the
 * client-supplied `runId` is unrelated to the real daemon run id — no mapping between them is kept
 * beyond this one request's lifetime, since there is no reattach story for this path yet (mirrors
 * BYOK's own disclosed "no reattach" limitation).
 *
 * Tovu's agent-selector value arrives as `body.forwardedProps.agentId`, not a top-level
 * `body.agentId` — a real `RunAgentInput` (what the client's `HttpAgent` actually sends) has no
 * top-level `agentId` field; `forwardedProps` is that schema's own documented passthrough
 * extension point. Jini's `resolveAgUiRunInput` (`@jini-ai/chat/server/ag-ui/run-input`) reads it.
 */
import { randomUUID } from "node:crypto";

import type { Express, NextFunction, Request, Response } from "express";

import { EventType, type Interrupt } from "@ag-ui/core";
import { EventEncoder } from "@ag-ui/encoder";

import { confirmationChoiceInterrupt, createAgUiSseWriter, createConfirmationDelivery, type AgUiSseWriter } from "@jini-ai/chat/server/ag-ui";
import { readAgUiApprovalCard } from "@jini-ai/chat/server/ag-ui/resume";
import { readAgUiLaunchFields, resolveAgUiRunInput, type AgUiLaunchFields, type AgUiChatMessage, type AgUiRunBody, type AgUiRunInput } from "@jini-ai/chat/server/ag-ui/run-input";
import {
  createAgUiTranslationState,
  drainRunFramesToAgUi,
  type AgUiEvent,
  type CustomEventNames,
  type EventIdGenerator,
} from "@jini-ai/chat/core/ag-ui";

import { readRunPageContext, type RunPageContext } from "#src/assistant/run-page-context";
import { RUN_NOTICES } from "#src/contracts/core/assistant-run-events";
import { requireAdminSession } from "#src/server/inbound/admin-http/dev-auth";
import { getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import type { RouteDeps } from "#src/server/routes/types";
import { DAEMON_NOT_RESPONDING, assistantDaemonIdentityHeaders, cancelDaemonRunBestEffort, daemonFetch, fetchAgentDaemon, fetchAgentDaemonEventStream, type DaemonCallOptions, type DaemonEventStreamOptions } from "./assistant-daemon-client.js";
import { reportServerFailure } from "#src/server/inbound/shared/failure-recording";
import { markTerminalResponse } from "#src/server/inbound/shared/request-admissions";
import { assistantDaemonToken } from "../../lifecycle/assistant-daemon-connection.js";
import type { ServerModuleHandle } from "./types.js";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { respondToApiError } from "#src/server/error-mapping/respond";
import { decodeApiError } from "@jini-ai/protocol";
import { acceptOwnedAssistantRun, assistantRunAcceptancePorts, type AssistantRunAcceptancePorts } from "./assistant-run-acceptance.js";
import { SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { MCP_UI_TOOL_CALLS_PATH, RUN_PRINCIPAL_HEADER } from "#src/assistant/index";
import {
  ADMIN_APPROVAL_EXPIRED, type AdminAgUiApprovals, type AdminRedemption, type AnswerAdminExchange,
} from "#src/assistant/admin-ag-ui-approvals";
import { getAgentDaemonUrl } from "../../lifecycle/agent-daemon-port.js";

const AG_UI_RUN_PATH = "/api/admin/v1/assistant/ag-ui-run";

/** Bounds one AG-UI turn's history, mirroring `assistant-byok.ts`'s `MAX_HISTORY_MESSAGES` — same
 *  reasoning: each turn re-sends its whole history, so an unbounded one makes every later message
 *  in a long chat more expensive than the last. */
const MAX_HISTORY_MESSAGES = 40;

/**
 * Flattens an AG-UI message history into the single prompt string the daemon's `contextRef.prompt`
 * expects (`assistant-transport.ts`'s `buildLocalCliContextRef` does the equivalent client-side for
 * the Local CLI path). Deliberately simpler than that path's own `buildTranscript`: no boundary
 * escaping, truncation-per-message, or artifact summarization — this history arrives fresh on every
 * AG-UI POST from a client this project also controls, not replayed from persisted storage. A known
 * simplification for this first canary slice, not an oversight.
 */
function flattenMessagesToPrompt({ messages }: { messages: AgUiChatMessage[] }, _optional = {}): string {
  return messages.map((m) => `## ${m.role}\n${m.content}`).join("\n\n");
}

// ---------------------------------------------------------------------------------------------
// AgentEvent -> AG-UI event translation
// ---------------------------------------------------------------------------------------------

/**
 * Jini's narrowed `@ag-ui/core` event union is authoritative, including the required reasoning
 * `messageId` and literal `role: "reasoning"`; the host keeps only its IDs and custom wire names.
 *
 * Mutable state belongs to ONE run, threaded through every translation call — never a singleton,
 * which would merge concurrent admins/tabs. ADR-059 Decision 6: Tovu's boundary-less deltas have
 * no signal for a new text/thinking run except a change in `AgentEvent.kind`. Jini synthesizes the
 * strict START/CONTENT/END lifecycle; it closes reasoning before text (thinking to answering), text
 * before reasoning, and either before a tool call, avoiding a double START without an END.
 *
 * Text/thinking/tool-result events carry no message ID, so a monotonic per-run counter mints one.
 * Complete `tool_use` input emits START/ARGS/END back-to-back rather than incremental argument deltas.
 * Usage can arrive mid-stream: buffering it into RUN_FINISHED would lose that signal. Status labels
 * have no matched end, so CUSTOM is used instead of STEP_STARTED/STEP_FINISHED. Extension events
 * (`mcp-ui`/`a2ui`/unmodeled types) remain inert side-channels (ADR-059 Decision 5).
 *
 * Jini owns the exhaustive AgentEvent projection; this host supplies only the two values below,
 * its id format and its custom wire names, as one config for every run's translation state.
 * @complexity O(1) per state creation or translated event.
 */
export const AG_UI_TRANSLATION: { readonly ids: EventIdGenerator; readonly customEventNames: CustomEventNames } = {
  ids: { next: ({ prefix, ordinal }) => `${prefix}_${ordinal}` },
  customEventNames: { usage: "tovu.usage", status: "tovu.status", extensionPrefix: "tovu.ext." },
};

// ---------------------------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------------------------

/** No `accept` param — this route always answers plain SSE JSON, never protobuf, so
 *  `acceptsProtobuf` stays `false` for the module's lifetime; sharing one instance across requests
 *  is safe because `EventEncoder` holds no per-request state beyond that fixed flag. */
const agUiEncoder = new EventEncoder();

function createAdminWire({ res }: { res: Response }, _optional = {}): AgUiSseWriter {
  return createAgUiSseWriter({ encoder: agUiEncoder, write: ({ chunk }) => { res.write(chunk); } });
}

function beginAgUiStream({ req, res, requestId }: { req: Request; res: Response; requestId: string }, _optional = {}): AgUiSseWriter {
  const wire = createAdminWire({ res });
  res.status(200).set({
    "content-type": wire.contentType,
    "cache-control": "no-cache, no-transform",
    // Same reasoning as `site-assistant.ts`'s identical guard: HTTP/2 throws
    // `ERR_HTTP2_INVALID_CONNECTION_HEADER` on a `connection` header, and dropping it changes
    // nothing observable for an HTTP/1.1 client (keep-alive is already its default there).
    ...(req.httpVersionMajor < 2 ? { connection: "keep-alive" } : {}),
    "x-accel-buffering": "no",
    // Correlation for audit tooling (`protocol-surfaces.spec.md`'s `requestId`), carried as a
    // response header rather than folded into the wire body — AG-UI's own `runId`/`threadId`
    // already serve that spec's `jobId` role, and adding a non-spec field to every event would cost
    // wire conformance for no benefit a header doesn't already give.
    "x-tovu-request-id": requestId,
  });
  res.flushHeaders?.();
  return wire;
}

/** The durable identity a durable-aware client sends in `forwardedProps.durableRun`: the
 *  conversation and the assistant message it already created. Bounded here, before acceptance. */
interface AgUiDurableIdentity {
  readonly conversationId: string;
  readonly assistantMessageId: string;
  readonly launch: AgUiLaunchFields<RunPageContext>;
  readonly userMessage?: unknown;
}
const DURABLE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function readDurableIdentity({ body }: { body: AgUiRunBody }, _optional = {}): AgUiDurableIdentity | undefined {
  const props = body.forwardedProps;
  const durable = typeof props === "object" && props !== null ? (props as { durableRun?: unknown }).durableRun : undefined;
  if (typeof durable !== "object" || durable === null) return undefined;
  const { conversationId, assistantMessageId, userMessage } = durable as Record<string, unknown>;
  if (typeof conversationId !== "string" || typeof assistantMessageId !== "string") return undefined;
  return DURABLE_ID.test(conversationId) && DURABLE_ID.test(assistantMessageId)
    ? { conversationId, assistantMessageId, userMessage, launch: readAgUiLaunchFields({ durable, readPageContext: readRunPageContext }) }
    : undefined;
}

/** The daemon context, built only from server-parsed fields: the verified principal is stamped
 *  here, and nothing browser-owned (a claimed principal, recovery mode or recovery session) is
 *  copied through, matching `assistant.ts`'s `proxyRunStart`. */
function agUiContextRef({ run, principalId }: { run: AgUiRunInput; principalId: string }, { identity }: { identity?: AgUiDurableIdentity } = {}): string {
  const prompt = flattenMessagesToPrompt({ messages: run.messages });
  return JSON.stringify({ prompt, userPrompt: run.messages.at(-1)?.content, principalId,
    // Bounded launch fields only (attachments, plugins, model, reasoning); never browser authority.
    ...(identity ? { ...identity.launch, conversationId: identity.conversationId, assistantMessageId: identity.assistantMessageId,
      // The durable store compares the same accepted user turn as the direct endpoint.
      userMessage: identity.userMessage } : {}),
    ...(run.frontendBindToken ? { frontendBindToken: run.frontendBindToken } : {}),
    ...(run.frontendTabId ? { frontendTabId: run.frontendTabId } : {}),
    ...(run.secretRedacted ? { secretRedacted: true } : {}) });
}

/** The daemon context after the shared credential redactor, and whether THIS turn held a credential. */
function guardedAgUiContext(required: Parameters<typeof agUiContextRef>[0], optional: Parameters<typeof agUiContextRef>[1] = {}): { contextRef: string; secretRedacted: unknown } {
  const contextRef = redactAdminRunContextRef({ contextRef: agUiContextRef(required, optional) });
  return { contextRef, secretRedacted: (JSON.parse(contextRef) as { secretRedacted?: unknown }).secretRedacted };
}

type AgUiRouteDeps = Pick<RouteDeps, "tracker" | "observability" | "chatRunLedger" | "workspaceId" | "getEffective" | "settingsRepo" | "assistantSettingsReady">
  & Pick<Parameters<typeof assistantRunAcceptancePorts>[0]["deps"], "assistantDaemonDemand">;

/** The durable start: accept (or replay) the owned run through the same acceptance `/api/runs`
 *  uses, then follow THAT run's events. `RUN_STARTED` carries the durable run id and the accepted
 *  conversation, so a reopened client follows the actual run instead of a per-request segment.
 *
 *  Disconnect here is a detach, never a Stop: it closes only this reader's subscription and the
 *  run keeps going under its finalizer. Explicit Stop is the owned cancel at
 *  `/api/runs/:runId/cancel`, which also covers a Stop that lands before acceptance by message id.
 * @complexity O(h) in bounded history plus the drained run frames. */
async function handleDurableAgUiRun(
  { req, res, run, identity, ports, deps }: { req: Request; res: Response; run: AgUiRunInput; identity: AgUiDurableIdentity; ports: AssistantRunAcceptancePorts; deps: AgUiRouteDeps },
  { approvals }: { approvals?: AdminAgUiApprovals } = {},
): Promise<void> {
  const principalId = getAuthedPrincipal(res).id;
  const { contextRef, secretRedacted } = guardedAgUiContext({ run, principalId }, { identity });
  if (await shouldBlockCredentialMessage({ detected: secretRedacted, deps })) {
    res.status(422).json(CREDENTIAL_MESSAGE_BLOCKED);
    return;
  }
  const accepted = await acceptOwnedAssistantRun({ principalId, workspaceId: deps.workspaceId, ports,
    conversationId: identity.conversationId, messageId: identity.assistantMessageId,
    request: { ...(run.agentId ? { agentId: run.agentId } : {}), contextRef } },
    { adminSessionChat: res.locals.authCredentialKind === "session" && getAuthedPrincipal(res).kind === "user" });
  if (!accepted) { respondToApiError({ res, code: "NOT_FOUND", message: "not found" }); return; }
  if (accepted.message.runStatus === "canceled") { answerStoppedAgUiRun({ req, res, run, accepted }, {}); return; }
  await followDaemonRun({ req, res, requestId: run.requestId, threadId: accepted.conversationId, runId: accepted.runId, daemonRunId: accepted.runId,
    owner: principalId, observability: deps.observability, ...(approvals ? { approvals } : {}) }, {});
}

type AdminSegmentIds = { threadId: string; runId: string; daemonRunId: string; owner: string };

/** Park with the card's own record cursor before sending its interrupt. Refused parks flow as ordinary cards. */
function createAdminPauseHook(
  { approvals, segment }: { approvals: AdminAgUiApprovals; segment: AdminSegmentIds },
  _optional = {},
): (required: { event: AgUiEvent; cursor: string | undefined }, optional?: Record<string, never>) => Interrupt | undefined {
  return ({ event, cursor }, _optional = {}) => {
    const card = readAgUiApprovalCard({ event, extensionPrefix: AG_UI_TRANSLATION.customEventNames.extensionPrefix,
      fallbackMessage: "Approve this action?" });
    if (!card) return undefined;
    const interruptId = approvals.parkAdminApproval({ ...segment, card, ...(cursor ? { cursor } : {}) });
    if (!interruptId) return undefined;
    // The browser uses the exchange ID to match the already-rendered card, never as authority.
    // The temporary extraction seam for @jini-ai/chat is now the engine's framework-neutral approval
    // projection. The host owns parking and redemption; this value describes a choice, never permission.
    return confirmationChoiceInterrupt({ id: interruptId, message: card.message }, { exchangeId: card.exchangeId });
  };
}

/** One segment of an owned daemon run. HTTP close detaches this subscriber without stopping the run. */
async function followDaemonRun(
  { req, res, requestId, threadId, runId, daemonRunId, owner, observability, approvals, parentRunId }: AdminSegmentIds & {
    req: Request; res: Response; requestId: string;
    observability: AgUiRouteDeps["observability"]; approvals?: AdminAgUiApprovals; parentRunId?: string;
  },
  { cursorOverride }: { cursorOverride?: string | null } = {},
): Promise<void> {
  if (res.destroyed) return;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let detached = false;
  res.on("close", () => { detached = true; void cancelDaemonResponse({ stream: reader }); });
  const subscribed = await subscribeToDaemonEvents(req, res, daemonRunId, { observability, cursorOverride });
  if (!subscribed) return;
  if (detached) { await releaseUndrainedReader({ reader: subscribed }); return; }
  reader = subscribed;
  const { writeEvent } = beginAgUiStream({ req, res, requestId });
  writeEvent({ event: { type: EventType.RUN_STARTED, threadId, runId, ...(parentRunId ? { parentRunId } : {}) } });
  const pauseOn = approvals && createAdminPauseHook({ approvals, segment: { threadId, runId, daemonRunId, owner } });
  // Buffer only the compatibility card until the park hook decides whether a standard interrupt
  // replaces it. Supporting either hook order avoids coupling the host to a drain implementation.
  // A full registry must retain the compatibility card; dropping it would hide the only answer UI.
  const delivery = createConfirmationDelivery({
    write: ({ event }: { event: AgUiEvent }) => { if (!detached) writeEvent({ event }); },
    isConfirmation: ({ event }: { event: AgUiEvent }) => Boolean(approvals) && isNativeConfirmation({ req, event }),
    pauseOn: (frame: { event: AgUiEvent; cursor: string | undefined }) => detached ? undefined : pauseOn?.(frame),
  });
  await drainRunFramesToAgUi({ reader, threadId, runId, state: createAgUiTranslationState(AG_UI_TRANSLATION),
    notices: RUN_NOTICES, write: (event) => delivery.write({ event }) }, {
    interruptionMessage: AG_UI_INTERRUPTION_MESSAGE, failureMessage: AG_UI_FAILURE_MESSAGE,
    pauseOn: delivery.pauseOn,
  });
  reader = null; // The drain owns cancellation and lock release once it has the reader.
  if (!detached) res.end();
}

/** Cancellation is cleanup. A broken upstream stream must not replace the response outcome. */
async function cancelDaemonResponse(
  { stream }: { stream: ReadableStream<Uint8Array> | ReadableStreamDefaultReader<Uint8Array> | null | undefined }, _optional = {},
): Promise<void> {
  await stream?.cancel().catch((error: unknown) => {
    console.debug("Could not cancel the daemon response stream", describeErrorForLog({ err: error }));
  });
}

/** The response closed before the reader could be handed to the stream drain. */
async function releaseUndrainedReader(
  { reader }: { reader: ReadableStreamDefaultReader<Uint8Array> }, _optional = {},
): Promise<void> {
  await cancelDaemonResponse({ stream: reader });
  reader.releaseLock();
}

/** Delivers one answer into this process's own surface exchange store, the store a SITE tool parks
 *  in. Same shape as `SurfaceExchangeStore.deliver`, narrowed to what an answer needs. */
type DeliverApprovalLocally = (
  required: { exchangeId: string; principalId: string; params: Record<string, unknown> },
  optional: { toolId: string },
) => { ok: true } | { ok: false; reason: string };

/** The existing guarded answer for one exchange (`mcp-ui/tool-calls`, exchange delivery), as the
 *  parked owner: the bearer says "Tovu's proxy", the principal header says "for this admin", and
 *  the exchange compares it with its binding. `cancel` is the deny path.
 *
 *  `deliver` is tried first because a site tool's approval parks in THIS process's exchange store
 *  (`assistant-byok.ts`'s `toolSurface.surfaceExchanges`), which the daemon's route cannot see.
 *  Only an exchange that store does not know may belong to the daemon (a frontend `page.*` tool).
 * @complexity O(1) plus at most one daemon request. */
export function createDaemonApprovalAnswer(
  { endpoint, token, post, deliver }: {
    endpoint: () => string; token: () => string | undefined;
    post: (required: { url: string; init: RequestInit }, optional?: Record<string, never>) => Promise<globalThis.Response>;
    deliver?: DeliverApprovalLocally;
  }, { identityHeaders = ({ principalId }: { principalId: string }) => {
    const bearer = token();
    return { [RUN_PRINCIPAL_HEADER]: principalId, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) };
  } }: { identityHeaders?: (required: { principalId: string }) => Record<string, string> } = {},
): AnswerAdminExchange {
  return async ({ owner, toolId, exchangeId, allow }, { signal } = {}) => {
    const params = { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, decision: allow ? "confirm" : "cancel" };
    try {
      if (signal?.aborted) return false;
      if (deliver) {
        const delivered = deliver({ exchangeId, principalId: owner, params }, { toolId });
        if (delivered.ok) return true;
        // Only an explicit miss permits a second delivery attempt. A throw may follow acceptance.
        if (delivered.reason !== "unknown-or-closed") return false;
      }
      const response = await post({ url: endpoint(), init: { method: "POST",
        headers: { "content-type": "application/json", ...identityHeaders({ principalId: owner }) },
        body: JSON.stringify({ toolName: toolId, params }), ...(signal ? { signal } : {}) } });
      // Only delivery is acknowledged here; execution remains the held ToolExecutor call's job.
      void cancelDaemonResponse({ stream: response.body });
      return response.ok;
    } catch (error) {
      console.warn("Could not send the approval answer to the daemon", describeErrorForLog({ err: error }));
      return false;
    }
  };
}

export function bindDaemonApprovalAnswer(
  { observability, deliver }: Pick<DaemonCallOptions, "observability"> & { deliver?: DeliverApprovalLocally },
  _optional = {},
): AnswerAdminExchange {
  const send = daemonFetch(observability ? { observability } : {});
  return createDaemonApprovalAnswer({
    endpoint: () => `${getAgentDaemonUrl()}${MCP_UI_TOOL_CALLS_PATH}`,
    token: () => assistantDaemonToken({}, {}), post: ({ url, init }) => send(url, init),
    ...(deliver ? { deliver } : {}),
  }, { identityHeaders: assistantDaemonIdentityHeaders });
}

export const answerDaemonApprovalExchange = bindDaemonApprovalAnswer({});

/** One-release compatibility: old tabs keep their CUSTOM card; native interrupt clients opt out.
 * Ordinary MCP forms still stream because they do not represent an allow/deny approval. */
function isNativeConfirmation({ req, event }: { req: Request; event: AgUiEvent }, _optional = {}): boolean {
  if (req.get("x-ag-ui-confirmations") !== "interrupts") return false;
  return Boolean(readAgUiApprovalCard({ event, extensionPrefix: AG_UI_TRANSLATION.customEventNames.extensionPrefix,
    fallbackMessage: "Approve this action?" }));
}

type AdminApprovalRefusal = Exclude<AdminRedemption, { kind: "resumed" }>;

/** A verified timeout or failed answer: the only refusals that carry an incident id. */
function respondToAdminApprovalRefusal(
  { res, result }: { res: Response; result: AdminApprovalRefusal },
  _optional = {},
): void {
  // Avoid a second response if headers went out while the approval answer was pending.
  if (res.headersSent) return;
  if (result === "expired") {
    respondToApiError({ res, code: "BAD_REQUEST", message: ADMIN_APPROVAL_EXPIRED });
    return;
  }
  const failure = result.kind === "timed-out"
    ? { status: 504, code: "APPROVAL_TIMED_OUT", message: "The approval timed out. Check the run before repeating the action." }
    : { status: 502, code: "APPROVAL_DELIVERY_FAILED", message: "Approval delivery could not be confirmed. Check the run before repeating the action." };
  const details = result.errorId ? { details: { errorId: result.errorId } } : {};
  respondToApiError({ res, code: failure.code, message: failure.message }, { status: failure.status, ...details });
}

/**
 * The resume branch of the AG-UI route, before any run start or acceptance. The approval owner is
 * the authenticated admin session (the route's session gate ran first; there is no ownerless
 * fallback). Valid → claim and answer the parked exchange once (the site's own store first, then
 * the daemon's) → follow the SAME daemon run in a new segment (the resume's own run id, the
 * original thread, `parentRunId` = the interrupted run), reconnecting from the park cursor.
 * A verified timeout or failed answer carries its incident id. Other refusals stay anonymous.
 * @complexity O(1) plus the followed segment. */
async function handleAdminAgUiResume(
  { req, res, ports }: { req: Request; res: Response; ports: { approvals: AdminAgUiApprovals; observability: AgUiRouteDeps["observability"] } },
  _optional = {},
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const owner = getAuthedPrincipal(res).id;
  const result = await ports.approvals.redeemAgUiApproval({ input: req.body, owner });
  if (result === "expired" || result.kind !== "resumed") {
    respondToAdminApprovalRefusal({ res, result });
    return;
  }
  const { checkpoint, runId } = result;
  await followDaemonRun({ req, res, requestId: randomUUID(), threadId: checkpoint.threadId, runId, parentRunId: checkpoint.parentRunId,
    daemonRunId: checkpoint.daemonRunId, owner, observability: ports.observability, approvals: ports.approvals },
    { cursorOverride: checkpoint.cursor ?? null });
}

/** A Stop that beat acceptance (by message id) leaves a terminal tombstone the acceptance replays
 *  without launching anything, so there is no daemon stream to follow. Answer it as the ordinary
 *  end of an intentionally stopped run — never as an error banner — and let the client read the
 *  saved "Stopped." message from the existing checkpoint.
 * @complexity O(1). */
function answerStoppedAgUiRun(
  { req, res, run, accepted }: { req: Request; res: Response; run: AgUiRunInput; accepted: { runId: string; conversationId: string } }, _optional = {},
): void {
  const { writeEvent } = beginAgUiStream({ req, res, requestId: run.requestId });
  writeEvent({ event: { type: EventType.RUN_STARTED, threadId: accepted.conversationId, runId: accepted.runId } });
  // Match the shared projection for a stopped daemon run when no daemon stream exists.
  writeEvent({ event: { type: EventType.RUN_FINISHED, threadId: accepted.conversationId, runId: accepted.runId, result: { reason: "cancelled" } } });
  res.end();
}

/** Starts the real daemon run for one AG-UI request — the identical `POST /api/runs` shape
 *  `assistant.ts`'s `proxyRunStart` uses. Split out of `handleAgUiRun` so its own two failure shapes
 *  (transport-level via `fetchAgentDaemon`, and a non-ok daemon status) don't add to that function's
 *  branch count. `res` has already had an error response written on `{ ok: false }` — the caller's
 *  contract is to return immediately without touching `res` again.
 * @complexity O(h) time and space in bounded history plus the existing daemon request.
 * @overallScore 100 */
async function startDaemonRun(
  req: Request,
  res: Response,
  run: AgUiRunInput,
  principalId: string,
  daemon: LegacyDaemonCall,
): Promise<{ ok: true; daemonRunId: string } | { ok: false }> {
  const startUpstream = await fetchAgentDaemon({ req, res }, {
    path: "/api/runs",
    method: "POST",
    body: { contextRef: guardedAgUiContext({ run, principalId }).contextRef, agentId: run.agentId },
    ...daemon,
  });
  if (!startUpstream) return { ok: false }; // fetchAgentDaemon already wrote a 503/502.

  if (!startUpstream.ok) {
    await refuseDaemonStart({ res, upstream: startUpstream, reporter: daemon.reporter });
    return { ok: false };
  }
  const { run: daemonRun } = (await startUpstream.json()) as { run: { id: string } };
  return { ok: true, daemonRunId: daemonRun.id };
}

const EXPECTED_START_REFUSALS = new Map([
  ["CHAT_RUN_BUSY", 409], ["AGENT_NOT_FOUND", 404], ["NOT_FOUND", 404],
  ["VALIDATION_ERROR", 400], ["FORBIDDEN", 403],
]);

/** The whole body as text, or `undefined` once it passes 4 KiB: a refusal is one small JSON object. */
async function readSmallBody({ reader }: { reader: ReadableStreamDefaultReader<Uint8Array> }): Promise<string | undefined> {
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return text + decoder.decode();
    bytes += chunk.value.byteLength;
    if (bytes > 4096) return undefined;
    text += decoder.decode(chunk.value, { stream: true });
  }
}

async function readDaemonRefusal({ response }: { response: globalThis.Response }, _optional = {}): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  try {
    const text = await readSmallBody({ reader });
    if (text === undefined) return undefined;
    const { code } = decodeApiError({ body: JSON.parse(text) });
    return typeof code === "string" && EXPECTED_START_REFUSALS.get(code) === response.status ? code : undefined;
  } catch (error) {
    console.debug("Could not read the daemon start refusal", describeErrorForLog({ err: error }));
    return undefined;
  } finally {
    await cancelDaemonResponse({ stream: reader });
    reader.releaseLock();
  }
}

async function refuseDaemonStart(
  { res, upstream, reporter }: { res: Response; upstream: globalThis.Response; reporter: Pick<ErrorReporter, "record"> }, _optional = {},
): Promise<void> {
  const reason = await readDaemonRefusal({ response: upstream });
  const code = "DAEMON_START_FAILED";
  if (reason) {
    respondToApiError({ res, code, message: AG_UI_START_REFUSAL_MESSAGE }, { status: upstream.status, details: { reason } });
    return;
  }
  // Daemon bodies may include invocation data. Status is enough to triage an unrecognized refusal.
  const { errorId } = reportServerFailure({
    error: new Error(`AG-UI daemon start refused: HTTP ${upstream.status}`), operation: "assistant.daemon-start",
  }, { reporter, res });
  markTerminalResponse({ res }, { errorId });
  respondToApiError({ res, code, message: `${AG_UI_START_REFUSAL_MESSAGE} Reference ${errorId}.` }, { status: upstream.status, details: { reportId: errorId } });
}

/** Subscribes to one daemon run's native SSE stream, returning a reader ready for
 *  {@link streamFromReader}, or `null` once an error response has already been written (same
 *  contract as {@link startDaemonRun}). Split out of `handleAgUiRun` for the same reason.
 *
 * Built on {@link fetchAgentDaemonEventStream} rather than `fetchAgentDaemon` — see that function's
 * own doc for why this specific stream needs `node:http`'s no-default-timeout transport: a parked
 * tool call can leave the daemon silent well past `fetch`'s default idle-body timeout, which is not a
 * stall on this endpoint, it's the normal shape of a human-in-the-loop wait. */
async function subscribeToDaemonEvents(req: Request, res: Response, daemonRunId: string, daemon: DaemonEventStreamOptions): Promise<ReadableStreamDefaultReader<Uint8Array> | null> {
  const eventsUpstream = await fetchAgentDaemonEventStream({ req, res, path: `/api/runs/${encodeURIComponent(daemonRunId)}/events` }, daemon);
  if (!eventsUpstream) return null; // fetchAgentDaemonEventStream already wrote a 503/502.
  if (eventsUpstream.statusCode < 200 || eventsUpstream.statusCode >= 300) {
    await cancelDaemonResponse({ stream: eventsUpstream.body });
    respondToApiError({ res, code: "BAD_GATEWAY", message: DAEMON_NOT_RESPONDING }, { status: 502 });
    return null;
  }
  return eventsUpstream.body.getReader();
}

/** Stands in for the run's tracker until the daemon run exists, so `runTracker` is never null. Never
 *  ended: the close handler only ends a tracker once a daemon run exists. */
const UNSTARTED_RUN: TrackerSpan<AgentRunTrackingOutcome> = { setOutcome() {} };

async function handleAgUiRun(req: Request, res: Response, deps: AgUiRouteDeps, { reporter, approvals }: { reporter: Pick<ErrorReporter, "record">; approvals?: AdminAgUiApprovals }): Promise<void> {
  // A resume answers a parked approval and starts nothing. Without the composed resume path no
  // interrupt was ever emitted, so a resume-shaped body keeps today's handling.
  if (approvals && isResumeBody({ body: req.body })) {
    return handleAdminAgUiResume({ req, res, ports: { approvals, observability: deps.observability } }, {});
  }
  const body = (req.body ?? {}) as AgUiRunBody;
  const run = resolveAgUiRunInput({ body, maxHistoryMessages: MAX_HISTORY_MESSAGES, ids: { newId: randomUUID } });
  if (!run) {
    respondToApiError({ res, code: "VALIDATION_ERROR", message: "'messages' must end with a non-empty user message" }, { status: 400 });
    return undefined;
  }
  const durable = resolveDurableStart({ body, res, deps }, {});
  if (durable) return handleDurableAgUiRun({ req, res, run, identity: durable.identity, ports: durable.ports, deps }, approvals ? { approvals } : {});
  if (await shouldBlockCredentialMessage({ detected: guardedAgUiContext({ run, principalId: getAuthedPrincipal(res).id }).secretRedacted, deps })) {
    res.status(422).json(CREDENTIAL_MESSAGE_BLOCKED);
    return;
  }
  return handleLegacyAgUiRun({ req, res, run, deps, reporter }, {});
}

/** A body carrying a `resume` array answers a parked approval instead of starting a turn.
 * @complexity O(1). */
function isResumeBody({ body }: { body: unknown }, _optional = {}): boolean {
  return Array.isArray((body as { resume?: unknown } | undefined)?.resume);
}

/** The durable identity and its acceptance ports, or undefined for the legacy start.
 * @complexity O(1). */
function resolveDurableStart({ body, res, deps }: { body: AgUiRunBody; res: Response; deps: AgUiRouteDeps }, _optional = {}) {
  // Clients that send durable identity get the owned durable run; clients without it keep the
  // legacy per-request start during the handoff (they do not have parity, and are not told so).
  const identity = readDurableIdentity({ body });
  const ports = identity ? assistantRunAcceptancePorts({ deps, principalId: getAuthedPrincipal(res).id }, {}) : null;
  return identity && ports ? { identity, ports } : undefined;
}

/** The legacy per-request run's mutable lifecycle, shared by its close handler and its stream. */
interface LegacyAgUiRunState {
  daemonRunId: string | null;
  // One agent-run span per daemon run (its own trace root, like the finalizer's), ended exactly once:
  // canceled by the close handler, failed if the subscribe fails, else the drain's own outcome.
  runTracker: TrackerSpan<AgentRunTrackingOutcome>;
  runFinished: boolean;
  closedEarly: boolean;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
}

type LegacyDaemonCall = DaemonCallOptions & { reporter: Pick<ErrorReporter, "record"> };

/** Arms the legacy run's close handler before either daemon call.
 *
 * Cancels the DAEMON run, not just this response's own SSE subscription (MEDIUM audit finding,
 * 2026-08-19 Codex sol bug/architecture audit; RE-AUDITED 2026-08-19 by both `gpt-5.6-sol` and
 * `gpt-5.6-terra`): the first fix armed `res.on("close")` only after BOTH `startDaemonRun` and
 * `subscribeToDaemonEvents` had already resolved. Two windows still leaked an orphaned daemon run:
 * (1) a client abort while either of those `await`s was still pending was missed permanently,
 * since nothing was listening for `"close"` yet; (2) a subscribe HTTP failure (the 502 branch
 * of `subscribeToDaemonEvents`) ends this response NORMALLY from the server's own point of view, so it looked identical
 * to a successful `drainRunFramesToAgUi` finish and never triggered a cancel either.
 *
 * The handler is registered here, before either daemon call, so no window is uncovered. It cannot
 * cancel before a daemon run actually exists, so `daemonRunId` starts `null`; if `"close"` fires
 * in that gap, `closedEarly` remembers it and the check right after `startDaemonRun` resolves
 * fires the cancel retroactively — the two can't race because JS's single-threaded execution
 * serializes "close fires first" against "the await resolves first," and either ordering leaves
 * the daemon run cancelled exactly once.
 *
 * `runFinished` (not `res.writableEnded`) is what distinguishes "the run reached its own terminal
 * state" from "this response ended early while the run is still executing" — both leave
 * `writableEnded === true`, which is exactly why the previous fix's guard missed case (2) above.
 * It is set `true` only once `drainRunFramesToAgUi` has actually driven the run to completion (terminal
 * frame, natural stream close, or a read error that already unwound the daemon side), synchronously
 * before this function returns and therefore strictly before the async `"close"` event can fire —
 * so an ordinary successful run still issues zero cancel calls, per this fix's own regression test.
 * @complexity O(1). */
function armLegacyCancelOnClose(
  { req, res, state, daemon }: { req: Request; res: Response; state: LegacyAgUiRunState; daemon: LegacyDaemonCall }, _optional = {},
): void {
  res.on("close", () => {
    if (state.runFinished) return;
    state.closedEarly = true;
    void cancelDaemonResponse({ stream: state.reader });
    if (state.daemonRunId) {
      state.runTracker.setOutcome({ status: "canceled" });
      cancelDaemonRunBestEffort({ req, res, daemonRunId: state.daemonRunId }, daemon);
    }
  });
}

/** The legacy start for canary clients without durable identity: one per-request daemon run whose
 *  response close cancels it.
 * @complexity O(h) in bounded history plus the drained run frames. */
async function handleLegacyAgUiRun(
  { req, res, run, deps, reporter }: { req: Request; res: Response; run: AgUiRunInput; deps: AgUiRouteDeps; reporter: Pick<ErrorReporter, "record"> }, _optional = {},
): Promise<void> {
  const daemon: LegacyDaemonCall = { observability: deps.observability, reporter };
  const state: LegacyAgUiRunState = { daemonRunId: null, runTracker: UNSTARTED_RUN, runFinished: false, closedEarly: false, reader: null };
  armLegacyCancelOnClose({ req, res, state, daemon }, {});

  // Start the real daemon run BEFORE switching this response into SSE mode — a daemon failure at
  // this point can still answer with an ordinary JSON error status, which is no longer possible
  // once headers have been flushed for the event stream below.
  const principal = getAuthedPrincipal(res);
  const started = await startDaemonRun(req, res, run, principal.id, daemon);
  if (!started.ok) return undefined;
  const failure = await deps.tracker.trace({ name: "assistant.run",
    run: async span => {
      try {
        await streamLegacyDaemonRun({ req, res, run, daemonRunId: started.daemonRunId, span, state, daemon });
      } catch (error) {
        span.setOutcome({ status: state.closedEarly ? "canceled" : "failed" });
        if (!res.headersSent) return { error };
        if (!state.closedEarly) answerAgUiStreamFailure({ res, reporter, error });
      }
      return undefined;
    } },
  { agent: { runId: started.daemonRunId, conversationId: run.threadId, agentName: run.agentId } });
  // Forward before-headers faults after settling the span so Express owns their incident.
  if (failure) throw failure.error;
}

/** Subscribes and drains one started legacy daemon run under its tracker span.
 * @complexity O(n) in the drained run frames. */
async function streamLegacyDaemonRun(
  { req, res, run, daemonRunId, span, state, daemon }:
  { req: Request; res: Response; run: AgUiRunInput; daemonRunId: string; span: TrackerSpan<AgentRunTrackingOutcome>; state: LegacyAgUiRunState; daemon: LegacyDaemonCall },
  _optional = {},
): Promise<void> {
  // Publish the run and its span together so only one close path sends Stop.
  state.daemonRunId = daemonRunId;
  state.runTracker = span;
  if (state.closedEarly) {
    span.setOutcome({ status: "canceled" });
    cancelDaemonRunBestEffort({ req, res, daemonRunId }, daemon);
    return;
  }

  const subscribedReader = await subscribeToDaemonEvents(req, res, daemonRunId, daemon);
  if (!subscribedReader) {
    if (!state.closedEarly) span.setOutcome({ status: "failed" });
    return;
  }
  if (state.closedEarly) { await releaseUndrainedReader({ reader: subscribedReader }); return; }
  state.reader = subscribedReader;

  const { writeEvent } = beginAgUiStream({ req, res, requestId: run.requestId });
  writeEvent({ event: { type: EventType.RUN_STARTED, threadId: run.threadId, runId: run.runId } });

  const translation = createAgUiTranslationState(AG_UI_TRANSLATION);
  const outcome = await drainRunFramesToAgUi({ reader: subscribedReader, threadId: run.threadId, runId: run.runId, state: translation,
    notices: RUN_NOTICES, write: (event) => { if (!state.closedEarly) writeEvent({ event }); } },
    { interruptionMessage: AG_UI_INTERRUPTION_MESSAGE, failureMessage: AG_UI_FAILURE_MESSAGE });
  state.reader = null;
  state.runFinished = true;
  if (state.closedEarly) return;
  res.end();
  span.setOutcome(outcome);
}

/** The owner-approved RUN_ERROR words for a daemon stream that drops mid-run (bugs1 T4). The
 *  transport's own message stays private: Jini's drain returns it to the run tracker only. */
const AG_UI_INTERRUPTION_MESSAGE = "The assistant’s response was interrupted. Send your request again.";

/** The plain sentence for a run the daemon refused to start; its own reason stays at the reporter. */
const AG_UI_START_REFUSAL_MESSAGE = "The assistant could not start that request. Send it again; if it keeps failing, restart the site.";

/** The plain sentence for a run the daemon reported as failed. The daemon's own wording (exit
 *  codes, transport errors) is not shown here; it stays in the run's status line and the logs. */
const AG_UI_FAILURE_MESSAGE = "The assistant could not finish that request. Send it again, or try a shorter request.";

function answerAgUiStreamFailure({ res, reporter, error }: {
  res: Response; reporter: Pick<ErrorReporter, "record">; error: unknown;
}, _optional = {}): void {
  if (res.destroyed || res.writableEnded) return;
  const token = assistantDaemonToken({}, {});
  const { errorId } = reportServerFailure({ error, operation: "assistant.run" }, {
    reporter, res, ...(token ? { exactSecrets: [token] } : {}),
  });
  // The deployed AG-UI client renders RUN_ERROR.message. Its stock schema also admits code.
  // Claim the incident before writing, since a broken socket can reach the close observer.
  markTerminalResponse({ res }, { errorId });
  try {
    createAdminWire({ res }).writeEvent({ event: { type: EventType.RUN_ERROR, code: errorId, message: `${AG_UI_FAILURE_MESSAGE} Reference ${errorId}.` } });
    res.end();
  } catch (error) {
    // Once reporting is committed, a broken socket can only be closed.
    console.debug("Could not send the recorded run error", describeErrorForLog({ err: error }));
    res.destroy();
  }
}

/** The host closer owns failures before a stream starts. Open segments use the AG-UI codec. */
export function createAssistantAgUiModule(routeDeps: RouteDeps & AgUiRouteDeps, { reporter, approvals }: { reporter: Pick<ErrorReporter, "record">; approvals?: AdminAgUiApprovals }): ServerModuleHandle {
  return {
    name: "assistant-ag-ui",
    registerRoutes: ({ app }, _options = {}) => {
      app.use(AG_UI_RUN_PATH, requireAdminSession(routeDeps));
      app.post(AG_UI_RUN_PATH, (req: Request, res: Response, next: NextFunction) => {
        void handleAgUiRun(req, res, routeDeps, { reporter, ...(approvals ? { approvals } : {}) }).catch((error: unknown) => {
          if (!res.headersSent && error instanceof RunInputConflictError) {
            respondToApiError({ res, code: error.code, message: error.message }, { status: 409 });
            return;
          }
          if (!res.headersSent) return next(error);
          answerAgUiStreamFailure({ res, reporter, error });
        });
      });
    },
  };
}
