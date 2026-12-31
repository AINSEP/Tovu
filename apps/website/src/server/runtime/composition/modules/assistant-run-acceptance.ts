import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { peerChatMessage } from "@jini-ai/chat/core";
import type { DaemonPeerRequest } from "#src/assistant/daemon-core-protocol";
import type { DurableRun, DurableRunStore } from "@jini-ai/chat/server/durable-runs";
import type { RoutineRunMarker } from "@tovu/contracts/routines";
import { createRunAcceptance, type RunAcceptancePorts } from "#src/assistant/durable-runs/accept";
import type { RouteDeps } from "#src/server/routes/types";
import type { ensureAssistantDaemonReady } from "../../lifecycle/daemon-supervisor.js";
import { createHttpRunDaemonClient } from "./run-daemon-http-client.js";
import { assistantRunFinalizerFor } from "./run-finalizer/shared.js";
import { DEFAULT_AGENT_ID } from "#src/server/inbound/assistant/default-agent-id";

/**
 * @file The owner-chat acceptance seam: the ONE way a run (browser send or routine fire) is durably
 * accepted, launched on the assistant daemon and attached to the finalizer.
 *
 * Why it lives apart from the HTTP route: the route owns parsing, auth and 201/404; routines need the
 * same acceptance (stub committed BEFORE launch, assistant message id as the idempotency identity)
 * without an HTTP request. Routine code never calls an executor directly.
 *
 * Why `routine` is deleted and re-added: the marker tells admission and tool access that a turn is an
 * unattended routine run. It is trusted ONLY when the host passes it in the optional field; any
 * `context.routine` a browser sent is dropped first, so a person cannot mark their chat as a routine
 * (and so cannot make generic recovery skip it or tool access treat it as unattended).
 *
 * The AG-UI canary route (`assistant-ag-ui.ts`) accepts through {@link acceptOwnedAssistantRun} over
 * the SAME ledger store, so `/api/runs` and AG-UI replay the same idempotent attempt and either one's
 * Stop (`cancelOwnedRun`, by assistant message id) stops it. That entry is browser-fed too, so it
 * applies the same marker strip: no browser path can stamp routine authority.
 */

/** A live run of the owner's own chat with the default agent, in this workspace. */
function isOwnerDefaultChat<R extends Pick<DurableRun, "principalId" | "workspaceId" | "cancelReason" | "request">>(
  run: R, { workspaceId, ownerPrincipalId }: { workspaceId: string; ownerPrincipalId: unknown },
): run is R & { principalId: string } {
  if (!run.principalId || run.workspaceId !== workspaceId || run.principalId !== ownerPrincipalId || run.cancelReason) return false;
  return !run.request.agentId || run.request.agentId === DEFAULT_AGENT_ID;
}

// Peer text has no owner authority. Save it without launching a run, creating an approval
// receipt or handing the text back to Claude. The store upserts the reply under the same id.
// Peer messaging exists only for the default agent, so a chat under any other agent has no match.
export async function appendPeerMessage({ deps, input }: {
  deps: Pick<RouteDeps, "workspaceId" | "ownerPrincipalId" | "chatRunLedger" | "chatHistory">;
  input: DaemonPeerRequest["input"];
}): Promise<void> {
  const run = await deps.chatRunLedger.durable?.find({ runId: input.runId }, {});
  if (!run || !isOwnerDefaultChat(run, { workspaceId: deps.workspaceId, ownerPrincipalId: await deps.ownerPrincipalId })) {
    throw new Error("The peer message has no matching owner chat. Reopen the chat and ask the sender to resend.");
  }
  const store = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: run.principalId });
  const conversationId = run.conversationId;
  const id = "peer-" + createHash("sha256").update(JSON.stringify([conversationId, input.uuid])).digest("hex");
  const prior = await store.message?.({ conversationId, messageId: id });
  if (prior && !input.reply) return;
  const saved = await store.appendMessage({ conversationId, message: peerChatMessage({ id, ...input }) });
  if (!saved) throw new Error("The chat was closed before the peer message arrived. Reopen the chat to reconnect.");
}

type AcceptOwnerChatRunRequired = Readonly<{
  principalId: string; workspaceId: string; conversationId: string; messageId: string;
  /** The decoded run-start envelope (prompt, folders, model...). `routine` here is never trusted. */
  context: Record<string, unknown>;
}>;
type SettlementStatus = "completed" | "failed" | "canceled";
type OwnerChatSettlement = Readonly<{ status: SettlementStatus; text: string }>;
type OwnerScope = Readonly<{ principalId: string; workspaceId: string; messageId: string }>;

interface OwnerChatAcceptancePorts {
  store: DurableRunStore;
  now: () => number;
  mintRunId: () => string;
  launch: Parameters<typeof createRunAcceptance>[0]["launch"];
  attach: (run: DurableRun, optional: Record<string, never>) => void;
  onAccepted?: (required: { run: DurableRun }, optional: Record<string, never>) => void;
  /** Injected so settlement backoff is testable without real time; aborts early on `signal`. */
  sleep: (required: { ms: number; signal?: AbortSignal }, optional?: Record<string, never>) => Promise<void>;
}

/** The browser's run-start envelope with every server-owned field removed (recovery choices and the routine marker). */
export function sanitizeBrowserRunContext({ decoded }: { decoded: Record<string, unknown> }, _optional = {}): Record<string, unknown> {
  // Recovery session choices are server decisions, never client-controlled launch fields.
  const { recoveryMode: _mode, recoverySessionId: _session, routine: _routine, adminSessionChat: _sessionAuthority, ...rest } = decoded;
  return rest;
}

const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 5_000;
const TERMINAL: Readonly<Record<string, SettlementStatus>> = { succeeded: "completed", failed: "failed", canceled: "canceled" };

type SavedMessage = { runStatus?: unknown; content?: unknown; events?: unknown };

/** The observer sees the last saved events before the same message's terminal verdict is read. */
function observeSettlement({ message, options }: { message: SavedMessage; options: { onEvents?: (events: readonly unknown[]) => void } }): OwnerChatSettlement | undefined {
  options.onEvents?.(Array.isArray(message.events) ? message.events : []);
  const status = typeof message.runStatus === "string" ? TERMINAL[message.runStatus] : undefined;
  if (status) return { status, text: typeof message.content === "string" ? message.content : "" };
  return undefined;
}

/** Pass the cancellation signal only when the observer supplied one for this poll. */
function settlementPollWait({ delay, options }: { delay: number; options: { signal?: AbortSignal } }): { ms: number; signal?: AbortSignal } {
  return { ms: delay, ...(options.signal ? { signal: options.signal } : {}) };
}

/** One owner-scoped read: the durable poll, or a scope-checked head when the store has no poll. */
async function readOwned(store: DurableRunStore, scope: OwnerScope, cursor: string | undefined): Promise<{ cursor?: string; message?: SavedMessage } | null> {
  if (store.poll) {
    const result = await store.poll({ messageId: scope.messageId, principalId: scope.principalId, workspaceId: scope.workspaceId }, cursor === undefined ? {} : { cursor });
    if (!result) return null;
    return { cursor: result.cursor, ...(result.messageJson === undefined ? {} : { message: JSON.parse(result.messageJson) as SavedMessage }) };
  }
  const head = await (store.head ?? store.load)({ messageId: scope.messageId }, {});
  if (!head || head.principalId !== scope.principalId || head.workspaceId !== scope.workspaceId) return null;
  return { message: head.message as SavedMessage };
}

/** Cancels this owner's run for `messageId` (by the saved assistant message, scoped to the current attempt),
 * or returns false when it is not theirs / not accepted. Used by boot admission and owner cancellation callers. */
export async function cancelOwnedRun(
  required: OwnerScope & { conversationId: string; ports: { store: DurableRunStore; recover: (required: { messageId: string }, optional?: Record<string, never>) => Promise<unknown> } },
  optional: { reason?: string } = {},
): Promise<boolean> {
  const { ports } = required;
  const head = await (ports.store.head ?? ports.store.load)({ messageId: required.messageId }, {});
  if (!head || head.principalId !== required.principalId || head.workspaceId !== required.workspaceId) return false;
  await ports.store.cancel({ runId: head.runId, reason: optional.reason ?? "user-stop" }, {});
  await ports.recover({ messageId: required.messageId }, {});
  return true;
}

/** Builds the owner-chat acceptance and settlement operations over injected ports. */
export function createOwnerChatAcceptance(ports: OwnerChatAcceptancePorts, _optional = {}) {
  const acceptance = createRunAcceptance({ store: ports.store, now: ports.now, mintRunId: ports.mintRunId, launch: ports.launch,
    attach: (run) => ports.attach(run, {}), ...(ports.onAccepted ? { onAccepted: ports.onAccepted } : {}) }, {});

  async function acceptOwnerChatRun(required: AcceptOwnerChatRunRequired, optional: { agentId?: string; routine?: RoutineRunMarker; adminSessionChat?: boolean } = {}): Promise<DurableRun | null> {
    const context = sanitizeBrowserRunContext({ decoded: required.context }, {});
    if (optional.adminSessionChat && !optional.routine) context.adminSessionChat = true;
    if (optional.routine) context.routine = { routineId: optional.routine.routineId, runId: optional.routine.runId, catchUp: optional.routine.catchUp, slotAt: optional.routine.slotAt };
    return acceptance.accept({ principalId: required.principalId, workspaceId: required.workspaceId,
      conversationId: required.conversationId, messageId: required.messageId,
      request: { ...(optional.agentId ? { agentId: optional.agentId } : {}), contextRef: JSON.stringify({ ...context, principalId: required.principalId }) } }, {});
  }

  /** Waits for the owned run to end. One read per tick feeds both the verdict and the event observer. */
  async function watchSettlement(required: OwnerScope, optional: { cursor?: string; onEvents?: (events: readonly unknown[]) => void; signal?: AbortSignal } = {}): Promise<OwnerChatSettlement> {
    let cursor = optional.cursor;
    let delay = BACKOFF_START_MS;
    for (;;) {
      if (optional.signal?.aborted) return { status: "canceled", text: "" };
      const read = await readOwned(ports.store, required, cursor);
      if (!read) return { status: "failed", text: "" };
      if (read.message) {
        cursor = read.cursor ?? cursor;
        delay = BACKOFF_START_MS;
        const settlement = observeSettlement({ message: read.message, options: optional });
        if (settlement) return settlement;
      }
      await ports.sleep(settlementPollWait({ delay, options: optional }), {});
      delay = Math.min(delay * 2, BACKOFF_MAX_MS);
    }
  }

  return { acceptOwnerChatRun, watchSettlement };
}

type OwnerChatAcceptance = ReturnType<typeof createOwnerChatAcceptance>;
export type AssistantAcceptanceRouteDeps = RouteDeps & {
  assistantDaemonDemand?: { ensureReady: typeof ensureAssistantDaemonReady; isReady: () => boolean };
};

/** Assembles the real acceptance over the site's ledger; undefined when the ledger has no durable store. */
export function ownerChatAcceptanceFor({ deps }: { deps: AssistantAcceptanceRouteDeps }, optional: { sleep?: OwnerChatAcceptancePorts["sleep"] } = {}): OwnerChatAcceptance | undefined {
  const ports = assistantRunAcceptancePorts({ deps, principalId: undefined }, {});
  if (!ports) return undefined;
  return createOwnerChatAcceptance({
    ...ports, attach: ports.watch,
    sleep: optional.sleep ?? (async ({ ms, signal }) => {
      try {
        await delay(ms, undefined, { signal });
      } catch (error) {
        if (!signal?.aborted) throw error;
      }
    }),
  }, {});
}

/** The accepted contextRef as an object; a non-object (never produced by the routes) becomes `{}`.
 * @complexity O(n) in the contextRef length. */
function parseContextRef({ contextRef }: { contextRef: string }, _optional = {}): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(contextRef);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** Everything acceptance touches, injected: ledger store, clock, id source, daemon launch, the
 *  finalizer watch and the start capture. */
export interface AssistantRunAcceptancePorts {
  readonly store: DurableRunStore;
  readonly now: () => number;
  readonly mintRunId: () => string;
  readonly launch: RunAcceptancePorts["launch"];
  readonly watch: (required: DurableRun, optional: {}) => void;
  readonly onAccepted: NonNullable<RunAcceptancePorts["onAccepted"]>;
}

/** Accepts (or replays) the owned durable run for one assistant message. `null` when the store
 *  refuses it (a foreign or mismatched message), which both routes answer as not found.
 * @complexity O(1) store calls plus at most one daemon launch. */
export async function acceptOwnedAssistantRun(
  { principalId, workspaceId, conversationId, messageId, request, ports }: {
    principalId: string; workspaceId: string; conversationId: string; messageId: string;
    request: { agentId?: string; contextRef: string }; ports: AssistantRunAcceptancePorts;
  },
  { adminSessionChat }: { adminSessionChat?: boolean } = {},
): Promise<DurableRun | null> {
  const acceptance = createRunAcceptance({ store: ports.store, now: ports.now, mintRunId: ports.mintRunId,
    onAccepted: ports.onAccepted, launch: ports.launch, attach: (run) => ports.watch(run, {}) }, {});
  // Browser-fed: strip any routine marker / recovery choice before it becomes the accepted contextRef.
  const context = sanitizeBrowserRunContext({ decoded: parseContextRef({ contextRef: request.contextRef }) }, {});
  const contextRef = JSON.stringify(adminSessionChat ? { ...context, adminSessionChat: true } : context);
  return acceptance.accept({ principalId, workspaceId, conversationId, messageId, request: { ...request, contextRef } }, {});
}

/** The production ports, or `null` without a durable store (the legacy start remains).
 * AG-UI supplies its verified principal; owner-chat acceptance uses each accepted row's principal.
 * @complexity O(1). */
export function assistantRunAcceptancePorts(
  { deps, principalId }: {
    deps: Pick<RouteDeps, "chatRunLedger" | "tracker" | "observability"> & { assistantDaemonDemand?: { ensureReady: NonNullable<Parameters<typeof createHttpRunDaemonClient>[1]>["ensureReady"] } | undefined };
    principalId: string | undefined;
  },
  _optional = {},
): AssistantRunAcceptancePorts | null {
  const store = deps.chatRunLedger.durable;
  if (!store) return null;
  const finalizer = assistantRunFinalizerFor({ ledger: deps.chatRunLedger, tracker: deps.tracker, observability: deps.observability }, {});
  const client = createHttpRunDaemonClient({ observability: deps.observability }, { ensureReady: deps.assistantDaemonDemand?.ensureReady });
  return { store, now: Date.now, mintRunId: randomUUID,
    onAccepted: ({ run }) => deps.tracker.capture({ name: "assistant_run_started", userId: principalId ?? run.principalId ?? "" }, { properties: { chatSurface: "admin", logicalRunId: run.messageId, eventId: `assistant-start:${run.messageId}` } }),
    launch: (required, optional) => {
      if (!client.launch) throw new Error("assistant daemon has no launch operation");
      return client.launch(required, optional);
    },
    watch: (run) => {
      const owner = principalId ?? run.principalId;
      if (owner !== null) finalizer.watch({ principalId: owner, conversationId: run.conversationId, message: run.message });
    },
  };
}
