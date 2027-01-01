import { admittedDiagnosticAttributes, admittedOperation } from "../shared/diagnostic-metadata.js";
import { fetchDaemonText } from "../shared/refusal-reason.js";
/** Private Tovu retained-state client. No retry or acceptance mirror: a lost mutation response
 * remains uncertain in the server's real ledger. Provider plugins also have that single owner. */
import { z } from "zod/v3";
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { createTracker } from "@jini-ai/observability/node";
import { redactedFailureText } from "#src/platform/failure-text";
import { redactedTovuError } from "@tovu/contracts/diagnostics-redaction";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import type { AiTraceEvent, AiTraceSink, AiContentCapture } from "@jini-ai/core/contracts/ai-trace";
import type { AgentSessionStore } from "@jini-ai/daemon/store/agent-sessions";
import type { ConversationToolApprovalStore } from "@jini-ai/core/contracts/site/assistant-mcp-services";
import type { ToolAttemptAuditSink, ToolAttemptEvent } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import type { getEffective } from "@jini-ai/core/settings";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { daemonSpanRequest, DaemonCoreError, daemonCoreSnapshot, type DaemonDurableRunStore, type DaemonCoreSnapshot, type DaemonSettingsNamespace, type DaemonCliKeysRequest, type DaemonPlaybookRequest, type DaemonPeerRequest, type DaemonStoreRequest } from "#src/assistant/daemon-core-protocol";
import { daemonToolConsentSnapshot } from "@jini-ai/daemon/core-rpc-schema";
import type { DaemonCoreRequest, DaemonToolConsentSnapshot, DaemonCliConsentTarget, DaemonCliConsentAllow } from "@jini-ai/core/contracts/site/daemon-core-rpc";

export interface DaemonCoreClient {
  bootstrap(): Promise<DaemonCoreSnapshot>;
  readonly durable: DaemonDurableRunStore;
  readonly agentSessions: AgentSessionStore;
  readonly conversationToolApprovals: ConversationToolApprovalStore;
  readonly toolAttemptAuditSink: ToolAttemptAuditSink;
  readonly getEffective: typeof getEffective;
  readonly observability: Required<Pick<ObservabilityPort, "recordFinished">>;
  readonly tracker: Tracker;
  readToolConsentSnapshot(input: DaemonCliConsentTarget, options?: Record<string, never>): Promise<DaemonToolConsentSnapshot>;
  allowRunTools(input: DaemonCliConsentAllow, options?: Record<string, never>): Promise<boolean>;
  getSessionForAttempt(input: { runId: string }, options?: Record<string, never>): Promise<string | null>;
  /** The site-resolved how-tovu-works playbook, or its pointer. */
  readPlaybook(): Promise<string>;
  readCliKeys(input: DaemonCliKeysRequest["input"]): Promise<Record<string, string>>;
  persistPeer(input: DaemonPeerRequest["input"]): Promise<void>;
  trace(input: { capture: AiContentCapture }, options?: Record<string, never>): AiTraceSink;
  flush(): Promise<void>;
  close(): Promise<void>;
}

/** Compose only the retained private operations over Jini's bounded transport (TLS roots included).
 * @param required Actual site listener origin and separately held per-boot RPC credential.
 * @param optional Injectable fetch, never a local fallback.
 * @returns Site authority, fresh settings and an admission-bounded telemetry sender.
 * @throws On refused/invalid RPC; telemetry failures are reported locally and never escape a run.
 * @complexity O(payload bytes), 16 MiB/control request, 5 s/call; at most 128 ordered telemetry envelopes / 4 MiB queued; 1 s drain.
 * @example const site = createDaemonCoreClient({ baseUrl, token });
 */
export function createDaemonCoreClient({ baseUrl, token }: { baseUrl: string; token: string }, options: { fetch?: typeof fetch } = {}): DaemonCoreClient {

  const endpoint = new URL("/internal/agent-daemon-core", baseUrl);
  if (!["http:", "https:"].includes(endpoint.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) || !token) {
    throw new DaemonCoreError({ reason: "the daemon needs its site's authenticated loopback listener" });
  }
  const transport = createDaemonCoreTransport(endpoint, token, options);
  const { call } = transport;
  const pendingAudits = new Set<Promise<unknown>>();
  const durable = createDaemonDurableStore(call);
  const telemetry = createDaemonTelemetry({ transmit: transport.transmit, token });
  const { send, flush } = telemetry;
  const tracker = createDaemonTracker(send);
  const readEffective = createDaemonSettingsReader(call);
  return { bootstrap: async () => daemonCoreSnapshot.parse(await call({ operation: "bootstrap", input: {} })), durable,
    ...createDaemonStoreClients({ call, pendingAudits }), getEffective: readEffective, tracker, flush, close: async () => { telemetry.stop(pendingAudits); await flush(); },
    readToolConsentSnapshot: async (input: DaemonCliConsentTarget, _options = {}) => daemonToolConsentSnapshot.parse(await call({ operation: "cliConsentSnapshot", input })),
    allowRunTools: async (input: DaemonCliConsentAllow, _options = {}) => z.boolean().parse(await call({ operation: "cliConsentAllow", input: { ...input, keys: [...input.keys] } })),
    getSessionForAttempt: async (input: { runId: string }, _options = {}) => z.string().nullable().parse(await call({ operation: "sessionForAttempt", input })),
    persistPeer: async input => { await call({ operation: "peerMessage", input }); },
    readPlaybook: async () => z.string().parse(await call({ operation: "playbook", input: {} })),
    readCliKeys: async input => z.record(z.string()).parse(await call({ operation: "cliKeys", input })),
    observability: { recordFinished(input) {
      const span = daemonSpanRequest.safeParse({ operation: "telemetrySpan", input });
      if (span.success) send(span.data);
    } },
    trace: ({ capture }: { capture: AiContentCapture }, _options = {}): AiTraceSink => {
      transport.setCapture(capture);
      return { get capture() { return transport.capture; },
        record: (event: AiTraceEvent) => send({ operation: "telemetryTrace", input: event }), flush };
    },
  };
}

function createDaemonCoreTransport(endpoint: URL, token: string, options: { fetch?: typeof fetch }) {
  let traceCapture: AiContentCapture = "metadata";

  /** One owner call, never retrying an uncertain write. The envelope distinguishes null from refusal. */
  async function call(request: DaemonCoreRequest | DaemonCliKeysRequest | DaemonPlaybookRequest | DaemonPeerRequest | DaemonStoreRequest): Promise<unknown> { return transmit({ body: JSON.stringify(request) }); }
  /** Send an already serialized host envelope without retaining a second object graph. */
  async function transmit({ body }: { body: string }, { signal }: { signal?: AbortSignal } = {}): Promise<unknown> {
    if (Buffer.byteLength(body) > 16 * 1024 * 1024) throw new DaemonCoreError({ reason: "retained-state request exceeds 16 MiB" });
    const { response, text, reason } = await fetchDaemonText({ url: endpoint, timeoutMs: 5_000, maxResponseBytes: 16 * 1024 * 1024, init: {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body, redirect: "error", cache: "no-store", ...(signal ? { signal } : {}),
    } }, { ...options, exactSecrets: [token], strictUtf8: true });
    if (!response.ok) throw new DaemonCoreError({ reason: `site retained-state RPC refused (${response.status})${reason}` });
    const envelope = z.object({ value: z.unknown(), traceCapture: z.enum(["off", "metadata", "full"]).optional() }).parse(JSON.parse(text) as unknown);
    // Durable intake reads before lifecycle.start, so the next recorder sees live provider policy.
    // The server's existing fan-out still enforces each destination's current consent on delivery.
    if (envelope.traceCapture !== undefined) traceCapture = envelope.traceCapture;
    return envelope.value;
  }
  return { call, transmit, get capture() { return traceCapture; }, setCapture(capture: AiContentCapture) { traceCapture = capture; } };
}

function createDaemonStoreClients({ call, pendingAudits }: {
  call: ReturnType<typeof createDaemonCoreTransport>["call"];
  pendingAudits: Set<Promise<unknown>>;
}, _optional = {}):
  Pick<DaemonCoreClient, "agentSessions" | "conversationToolApprovals" | "toolAttemptAuditSink"> {
  return {
    agentSessions: {
      getSessionId: async input => z.string().nullable().parse(await call({ operation: "sessionGet", input })),
      setSessionId: async input => { await call({ operation: "sessionSet", input }); },
      clearSessionId: async input => { await call({ operation: "sessionClear", input }); },
    },
    conversationToolApprovals: {
      has: async input => z.boolean().parse(await call({ operation: "approvalHas", input })),
      hasIdentity: async input => z.boolean().parse(await call({ operation: "approvalHasIdentity", input })),
      grant: async input => { await call({ operation: "approvalGrant", input }); },
    },
    toolAttemptAuditSink: {
      append: async (event, optional) => {
        const input: typeof event & Pick<ToolAttemptEvent, "detail"> = event;
        const detail = optional?.detail === undefined ? input.detail : optional.detail;
        // Catalog callers return immediately. Keep only the pending write handle until
        // it settles so a clean daemon exit cannot overtake it.
        const write = call({ operation: "auditAppend", input: { ...input, detail } });
        pendingAudits.add(write);
        try { await write; }
        finally { pendingAudits.delete(write); }
      },
    },
  };
}

function createDaemonDurableStore(call: ReturnType<typeof createDaemonCoreTransport>["call"]): DaemonDurableRunStore {
  return {
    find: async input => {
      const value = await call({ operation: "find", input });
      if (value === null) return null;
      // The private owner supplies only the retained head. Validate authority before use.
      z.object({ runId: z.string(), workspaceId: z.string(), messageId: z.string(), conversationId: z.string(),
        principalId: z.string().nullable(), cancelReason: z.string().nullable(),
        message: z.object({ runStatus: z.string().nullable().optional() }), request: z.object({ contextRef: z.string() }) }).parse(value);
      return value as Awaited<ReturnType<DaemonDurableRunStore["find"]>>;
    },
    captureSession: async input => z.boolean().parse(await call({ operation: "captureSession", input })),
    clearSession: async input => { await call({ operation: "clearSession", input }); },
    guardTool: async input => z.enum(["allowed", "unknown", "stale"]).parse(await call({ operation: "guardTool", input })),
    completeTool: async input => { await call({ operation: "completeTool", input }); },
  };
}

function createDaemonTelemetry({ transmit, token }: { transmit: ReturnType<typeof createDaemonCoreTransport>["transmit"]; token: string }, _optional = {}) {

  let tail: Promise<void> = Promise.resolve();
  let queued = 0;
  let queuedBytes = 0;
  let stopped = false;
  const telemetryAbort = new AbortController();
  /** Preserve provider event order without blocking a run. Reject overflow before retaining it:
   * at most 128 envelopes and 4 MiB of UTF-8 wire data (bounded expansion in JS strings).
   * Serialization and delivery failures are diagnostics only, never a new run failure. */
  function send(request: DaemonCoreRequest | z.infer<typeof daemonSpanRequest>): void {
    if (stopped) return;
    let body: string;
    try { body = JSON.stringify(request); }
    catch (error) { console.warn("[agent-daemon] telemetry serialization failed", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)); return; }
    const bytes = Buffer.byteLength(body);
    if (queued >= 128 || bytes > 2 * 1024 * 1024 || queuedBytes + bytes > 4 * 1024 * 1024) { console.warn("[agent-daemon] telemetry queue is full"); return; }
    queued++; queuedBytes += bytes;
    tail = tail.then(() => transmit({ body }, { signal: telemetryAbort.signal })).then(() => {}, (error: unknown) => {
      // JSON parser messages can include the contents of the upstream reply.
      const detail = error instanceof SyntaxError ? "The site returned malformed JSON." : redactedFailureText({ error }, { exactSecrets: [token] });
      console.warn("[agent-daemon] telemetry delivery failed", detail);
    }).finally(() => { queued--; queuedBytes -= bytes; });
  }
  /** Drain this client's accepted events and the trace sink; never dispose server provider leases. */
  async function flush(): Promise<void> {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<void>(resolve => { deadline = setTimeout(() => {
      stopped = true; telemetryAbort.abort();
      console.warn("[agent-daemon] telemetry drain exceeded one second"); resolve();
    }, 1_000); });
    const drain = tail.then(() => transmit({ body: JSON.stringify({ operation: "telemetryFlush", input: {} }) }, { signal: telemetryAbort.signal })).then(() => {});
    try { await Promise.race([drain, expired]); }
    finally { clearTimeout(deadline); }
  }
  function stop(pendingAudits: ReadonlySet<Promise<unknown>>) {
    stopped = true;
    // Share the existing drain deadline. The caller reports failures and a missing
    // response cannot tell us whether the site committed, so never replay the append.
    tail = Promise.all([tail, Promise.allSettled(pendingAudits)]).then(() => {});
  }
  return { send, flush, stop };
}

function createDaemonTracker(send: ReturnType<typeof createDaemonTelemetry>["send"]): Tracker {
  return { ...createTracker({}),
    capture: (input: { name: string; userId: string }, optional: { properties?: Readonly<Record<string, string | number | boolean>> } = {}) => {
      send({ operation: "telemetryCapture", input: { ...input, ...optional } });
    },
    error: (input: Parameters<ReturnType<typeof createTracker>["error"]>[0], optional: Parameters<ReturnType<typeof createTracker>["error"]>[1] = {}) => {
      const error = redactedTovuError({ error: input.error }, { exactSecrets: optional.context?.exactSecrets });
      send({ operation: "telemetryError", input: { name: error.name, message: error.message, stack: error.stack,
        operation: admittedOperation({ operation: optional.context?.operation }), level: optional.context?.level,
        attributes: admittedDiagnosticAttributes({ attributes: optional.context?.attributes }, { wire: true }) } });
    },
  };
}

function createDaemonSettingsReader(call: ReturnType<typeof createDaemonCoreTransport>["call"]): typeof getEffective {
  // The repo stays on this side of the RPC; only the setting coordinate crosses it.
  return async ({ deps: _deps, ...input }) => {
    const value = await call({ operation: "getEffective", input: input as Extract<DaemonCoreRequest<DaemonSettingsNamespace>, { operation: "getEffective" }>["input"] });
    if (value === null) return null;
    z.object({ value: z.unknown(), sourceLayer: z.string() }).parse(value);
    return value as Awaited<ReturnType<typeof getEffective>>;
  };
}
