/**
 * ADR-059 canary for the daemon-backed assistant. The official HttpAgent owns HTTP and wire
 * validation, Jini owns delivery and approvals, and Tovu binds the canonical run and public copy.
 */
import { isIncidentId, UNAVAILABLE_ERROR_ID, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { HttpAgent } from "@ag-ui/client";
import { httpRefusalReason, readHttpRefusal } from "@tovu/contracts/http-refusal";
import { redactAdminErrorText } from "./admin-http/request";
import { createAgUiApprovalRunClient, type AcceptedAgUiRun, type AgUiDurableLocalCliBinding, type AgUiRunClient } from "@jini-ai/chat/transports/ag-ui";
import type { AgUiApprovalPoster } from "@jini-ai/chat/core/assistant-client/ag-ui-approval-relay";
import type { RunHandlers } from "@jini-ai/chat/core";
import { projectAgUiLaunchFields } from "@jini-ai/chat/server/ag-ui/run-input";
import { browserDurableSubscriptionPorts, followDurableRun, stopResponseError, sendPendingRunCancellation } from "./durable-run-subscription";
import { uniqueId } from "@jini-ai/admin/shell/lib/unique-id";
/** Must match `apps/website/src/server/runtime/composition/modules/assistant-ag-ui.ts`'s `AG_UI_RUN_PATH` exactly. */
export const AG_UI_RUN_PATH = "/api/admin/v1/assistant/ag-ui-run";
const CUSTOM_EVENT_NAMES = { usage: "tovu.usage", status: "tovu.status", extensionPrefix: "tovu.ext." };
/** `localStorage` key for the AG-UI canary toggle — a dev-facing flip, not an admin-settings row:
 *  this is experimental scaffolding (ADR-059), not a product setting, so it lives per-browser-tab
 *  rather than in `core.execution.*`'s settings ledger the "Execution mode" tab reads/writes. */
const AG_UI_TOGGLE_STORAGE_KEY = "tovu:assistant-ag-ui";

/**
 * Reads the AG-UI canary toggle fresh, for `AssistantDock.tsx`'s `getAgUiEnabled` callback (see
 * `CreateTovuAssistantTransportOptions.getAgUiEnabled`'s own doc for why this must be read live,
 * not captured once). `localStorage` over a build-time env var so it can be flipped per-tab from
 * devtools without a rebuild — flip it on with
 * `localStorage.setItem('tovu:assistant-ag-ui', '1')`.
 */
export function isAgUiTransportEnabled(): boolean {
  if (typeof localStorage === "undefined") return false;
  return localStorage.getItem(AG_UI_TOGGLE_STORAGE_KEY) === "1";
}

/** Distinguishes an AG-UI-run id (client-minted, no server-side run record reachable through THIS
 *  path — see module doc) from a daemon-run id or a `byok:`-prefixed id wherever a bare `runId`
 *  string is all a `ChatTransport` method receives. Mirrors `BYOK_RUN_ID_PREFIX`'s exact role. */
const AG_UI_RUN_ID_PREFIX = "agui:";

/** The two durable operations the AG-UI binding borrows from the Local CLI lifecycle: follow the
 *  canonical run through the existing checkpoint subscription, and the existing owned run-cancel. */
export interface AdminAgUiDurablePorts {
  followRun(required: AcceptedAgUiRun & { handlers: RunHandlers; signal: AbortSignal }, optional: Record<string, never>): void;
  cancelRun(required: AcceptedAgUiRun, optional: Record<string, never>): Promise<void>;
  cancelPendingRun(required: { messageId: string; conversationId: string }, optional: Record<string, never>): Promise<void>;
}

/** `assistant-ag-ui.ts`'s durable-identity field: a start that carries it gets the owned durable run. */
interface DurableRunProps { readonly conversationId: string; readonly assistantMessageId: string }

function durableRunProps(forwardedProps: unknown): DurableRunProps | undefined {
  const value = (forwardedProps as { durableRun?: Partial<DurableRunProps> } | null | undefined)?.durableRun;
  return typeof value?.conversationId === "string" && typeof value.assistantMessageId === "string"
    ? { conversationId: value.conversationId, assistantMessageId: value.assistantMessageId } : undefined;
}

/**
 * Binds AG-UI starts to the durable Local CLI lifecycle. The wire request names the prepared
 * message/conversation so the server accepts the one owned run for it; `RUN_STARTED` then names
 * that canonical run (not this segment), and from there the saved checkpoint is the only transcript.
 * A start without prepared identity, or a server answer that names only the segment, stays
 * delivery-only rather than pretending to be durable.
 * @complexity O(1). */
function adminAgUiDurableBinding({ ports }: { ports: AdminAgUiDurablePorts }, _optional: Record<string, never> = {}): AgUiDurableLocalCliBinding {
  return {
    prepareRunInput: ({ wire, launch }) => {
      if (!launch.messageId || !launch.conversationId) return wire;
      const forwarded = typeof wire.forwardedProps === "object" && wire.forwardedProps !== null ? wire.forwardedProps as Record<string, unknown> : {};
      // The prepared launch's agent selection is the one the Local CLI acceptance would send.
      return { ...wire, forwardedProps: { ...forwarded, ...(launch.agentId ? { agentId: launch.agentId } : {}),
        durableRun: { conversationId: launch.conversationId, assistantMessageId: launch.messageId,
          userMessage: launch.contextRef.userMessage, launch: projectAgUiLaunchFields({ contextRef: launch.contextRef }, {}) } } };
    },
    readAcceptedRun: ({ event, input }) => {
      const durable = durableRunProps(input.forwardedProps);
      if (!durable || event.runId === input.runId) return undefined;
      return { runId: event.runId, messageId: durable.assistantMessageId, conversationId: event.threadId };
    },
    followAcceptedRun: (required) => ports.followRun(required, {}),
    cancelAcceptedRun: (required) => ports.cancelRun(required, {}),
    cancelPendingRun: (required) => ports.cancelPendingRun(required, {}),
  };
}

/** Leave successful event streams with HttpAgent. An HTTP refusal uses the common error
 * decoder before HttpAgent can hand the raw response body to its diagnostic sink. */
const fetchAdminAgUi: typeof fetch = async (url, init) => {
  const response = await fetch(url, { ...init, credentials: "same-origin" });
  if (response.ok) return response;
  const failure = await readHttpRefusal({ response }, {
    signal: init?.signal ?? undefined, plainText: response.headers.get("content-type")?.startsWith("text/plain"),
  });
  const reason = httpRefusalReason(failure);
  const readCause = failure.cause instanceof Error ? redactAdminErrorText({ text: failure.cause.message }) : "";
  const diagnostic = failure.problem === "unreadable"
    ? ["The site response could not be read.", readCause].filter(Boolean).join(" ") : reason;
  throw Object.assign(new Error(`HTTP ${failure.status}: ${diagnostic}`),
    { status: failure.status, code: failure.code, errorId: failure.errorId });
};

/** A refused start was already recorded by the server, so the screen quotes that ID, not a second
 * local one. The host's reporter still receives the diagnostic. */
function quoteServerIncident({ host }: { host: Pick<ErrorReporter, "record"> | undefined }, _optional = {}): Pick<ErrorReporter, "record"> {
  return {
    record: (...args) => {
      const local = host?.record(...args) ?? { errorId: UNAVAILABLE_ERROR_ID };
      const upstream = (args[0].error as { errorId?: unknown } | null | undefined)?.errorId;
      return isIncidentId(upstream) ? { errorId: upstream } : local;
    },
  };
}

/** Bind the dock's wire endpoint, owned run ports, and user-facing approval copy. */
export function createAdminAgUiRunClient(
  { durable }: { durable: AdminAgUiDurablePorts },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {},
): AgUiRunClient & { approvals: AgUiApprovalPoster } {
  return createAgUiApprovalRunClient({
    ports: {
      endpoint: AG_UI_RUN_PATH,
      reporter: quoteServerIncident({ host: reporter }),
      runIdPrefix: AG_UI_RUN_ID_PREFIX,
      customEventNames: CUSTOM_EVENT_NAMES,
      mintId: uniqueId,
      createAgent: ({ url, threadId }) => new HttpAgent({
        url, threadId, fetch: fetchAdminAgUi,
      }),
      durableLocalCli: adminAgUiDurableBinding({ ports: durable }, {}),
    },
    copy: {
      expired: "This request expired. Ask again.",
      unsent: "Approval delivery could not be confirmed. Check the run before repeating the action.",
      noReply: "The assistant did not reply. Send your message again.",
    },
  }, {});
}

/** Explicit Stop of an accepted AG-UI run: the same owned `/api/runs/:runId/cancel` the Local CLI
 *  path posts to, with the message binding so a Stop racing acceptance still lands. */
export async function cancelAcceptedRunOverHttp({ runId, messageId, conversationId }: AcceptedAgUiRun, _optional: Record<string, never> = {}): Promise<void> {
  const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId, messageId, conversationId }) });
  // 404: the run is already gone, so nothing is left running to stop.
  if (!response.ok && response.status !== 404) throw await stopResponseError({ response }, { includeStatus: false });
}

/** Stop pressed before the server accepted the run: cancels by message, as no run id exists yet. */
export async function cancelPendingRunOverHttp({ messageId, conversationId }: { messageId: string; conversationId: string }, _optional: Record<string, never> = {}): Promise<void> {
  const response = await sendPendingRunCancellation({ messageId, conversationId });
  if (!response.ok) throw await stopResponseError({ response });
}

const client = createAdminAgUiRunClient({ durable: {
  followRun: ({ runId, messageId, conversationId, handlers, signal }) => {
    followDurableRun({ runId, handlers, signal, binding: { messageId, conversationId }, ports: browserDurableSubscriptionPorts({}, {}) }, {});
  },
  cancelRun: (required) => cancelAcceptedRunOverHttp(required, {}),
  cancelPendingRun: cancelPendingRunOverHttp,
} }, {});

/** Share the same client with the main transport so stop reaches its in-flight run. */
export const agUiRunClient: AgUiRunClient = client;
/** The same client's answer seam, for the dock's renderer composition (the existing approval card). */
export const agUiApprovalPoster: AgUiApprovalPoster = client.approvals;
