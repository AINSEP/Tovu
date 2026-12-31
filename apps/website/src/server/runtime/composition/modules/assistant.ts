import { respondToApiError } from "#src/server/error-mapping/respond";
import { readHttpRefusal } from "@tovu/contracts/http-refusal";
import { maskSecretsAndPaths } from "#src/server/inbound/shared/refusal-reason";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { CREDENTIAL_MESSAGE_BLOCKED } from "@tovu/contracts/credential-message-policy";
import { assistantDaemonToken } from "../../lifecycle/assistant-daemon-connection.js";
import { isNonArrayRecord } from '@jini-ai/core';
import { redactAdminRunContextRef, shouldBlockCredentialMessage } from "#src/assistant/credential-chat-intake";
import { parseRendererToAgentMessage } from '@jini-ai/protocol/a2ui';
import { parseSurfaceCallbackRequest, surfaceNotPendingBody, restoreSurface, a2uiNotPendingBody, deliverA2uiAction, isTypedSurfaceAnswer, readA2uiAction } from '@jini-ai/daemon/http';
import { answerSurface } from '#src/assistant/surface-answer';
import { nodeIntervalScheduler } from '../../../../platform/express/jini-routes.js';
/**
 * @file ADR-049 (process-shape correction) — Tovu never spawns a coding-agent CLI itself. This
 * module is a thin, session-authenticated reverse proxy in front of the standalone agent daemon
 * (`apps/website/src/server/inbound/assistant/agent-daemon-server.ts`, a separate OS process `src/index.ts` spawns after its
 * own boot completes). It owns exactly one thing the daemon cannot: verifying the browser's admin
 * session. Everything downstream of that is the daemon's to decide, so this module's job is to
 * report the verified principal accurately and nothing more — stamped into a new run's
 * `contextRef` at creation, and asserted in `RUN_PRINCIPAL_HEADER` on every request thereafter so
 * the daemon can compare it against the run's recorded owner (`apps/website/src/assistant/daemon-access.ts`).
 * Authorization deliberately does NOT live here: the daemon owns run state, so it is the only
 * process where an ownership record and the run it protects share a lifetime.
 *
 * `/api/delegated-tool-calls` is NOT mounted here. Tool execution moved into the daemon process
 * entirely (see that file's module doc for why: `DelegatedToolBridge` writes `tool_use`/
 * `tool_result` straight into the run's own event log via `lifecycle.emit()`, so it has to live
 * wherever that `RunLifecycle` really is). A spawned CLI's injected `.mcp.json` calls the
 * daemon's own origin directly — this module is never in that path.
 *
 * Authentication, both directions: inbound, `requireAdminSession` gates every route below.
 * Outbound, `fetchAgentDaemon` attaches `Authorization: Bearer <TOVU_AGENT_DAEMON_TOKEN>` —
 * the daemon rejects any request without it (`apps/website/src/assistant/daemon-access.ts`), so this proxy is the
 * only thing on the machine that can reach it. That env var is read INSIDE the request path, never
 * at module scope: ES module imports are all evaluated before `src/index.ts`'s own top-level
 * `main()` call runs, and `main()` is what mints the token — a module-scope read would capture
 * `undefined` forever. `getAgentDaemonUrl()` below (2026-08-28 dispatch) is now resolved the same
 * way, for a related but distinct reason: see `runtime/lifecycle/agent-daemon-port.ts`'s header.
 *
 * Header forwarding: `Last-Event-ID` is forwarded on every proxied request. The daemon's SSE route
 * (`@jini-ai/http-kit`'s `requestedAfterCursor`) reads exactly that header to resume a stream after
 * a cursor; dropping it made a browser tab's automatic `EventSource` reconnect replay the run's
 * entire event history from the start, duplicating every message already shown in the chat pane.
 *
 * MCP-UI redemption is no longer a pure passthrough. `proxyMcpUiToolCall` now tries LOCAL delivery
 * first, against `byokSurfaceExchanges` — the same `SurfaceExchangeStore` reference
 * `modules/assistant-byok.ts` composed its tool surface with, passed in by `app.ts` at boot (not
 * rebuilt here; a second instance would leave every BYOK-mode exchange unreachable). Only when that
 * store reports `unknown-or-closed` — meaning the exchange isn't one of this process's own BYOK
 * parks — does the request fall through to the daemon, on the theory that it belongs to a Local CLI
 * run instead. A `binding-mismatch` is answered locally without forwarding: that reason means the
 * exchange WAS found here, just not for this caller, and forwarding an id the daemon has never seen
 * would only spend a wasted round trip discovering the same 409 the local store already knows.
 *
 * The daemon-talking plumbing below (`getAgentDaemonUrl`, `outboundHeaders`, the retry/known-failed
 * `fetch` wrapper) moved to `assistant-daemon-client.ts` (2026-08-18, ADR-059) so
 * `assistant-ag-ui.ts` can reach the same daemon process without duplicating it. Pure extraction —
 * every function this file still calls has the exact body it had inline here before the split.
 */
import { ensureAssistantDaemonReady, isAssistantDaemonReady } from "../../lifecycle/daemon-supervisor.js";
import type { AgentSummary } from "@jini-ai/daemon/http";
import { createLiveModelDiscovery, fetchLiveClaudeModels, unionModels, type LiveModelDiscovery } from "@jini-ai/agent-runtime/model-catalog/live-discovery";
import { VENDOR_API_BASE_URLS } from "@jini-ai/integrations/media-providers/catalog";
import type { Express, NextFunction, Request, Response } from "express";

import {
  A2UI_ACTIONS_PATH,
  resolveExecutionCredential,
  isMcpUiToolCallPermitted,
  MCP_UI_TOOL_CALLS_PATH,
} from "#src/assistant/index";
import type { SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { rejectUnlessSessionCredential, requireAdminSession } from "#src/server/inbound/admin-http/dev-auth";
import { getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import { registerAdminChatAttachmentReadRoute } from "./assistant-attachment-read.js";
import type { RouteDeps } from "#src/server/routes/types";

import { getAgentDaemonUrl } from "../../lifecycle/agent-daemon-port.js";
import { DAEMON_NOT_RESPONDING, assistantDaemonIdentityHeaders, daemonFetch, fetchAgentDaemon, parkColdFrontendStream, awaitDaemonForResponse, type DaemonCallOptions } from "./assistant-daemon-client.js";
import type { ServerModuleHandle } from "./types.js";
import { randomUUID } from "node:crypto";
import { ownerChatAcceptanceFor, sanitizeBrowserRunContext } from "./assistant-run-acceptance.js";
import { assistantRunFinalizerFor } from "./run-finalizer/shared.js";
import type { DurableRun, DurableRunHead, DurableRunPoll } from "@jini-ai/chat/server/durable-runs";
import { RunInputConflictError, RunSlotBusyError } from "@jini-ai/chat/store/runtime";
import type { AdminAgUiApprovals } from "#src/assistant/admin-ag-ui-approvals";
import { LOCAL_CLI_AGENT_SETTING } from "#src/assistant/execution-mode-settings";
import { orFallback } from "@jini-ai/core/errors/idioms";

/** The one approval operation a Stop needs: settle what the stopped run parked. */
type StopSettlesApprovals = Pick<AdminAgUiApprovals, "settleAdminApprovalsOnStop">;

/** The API composition uses the real lifecycle; route tests inject discovery-free demand ports. */
type AssistantRouteDeps = RouteDeps & {
  assistantDaemonDemand?: { ensureReady: typeof ensureAssistantDaemonReady; isReady: () => boolean };
};

/** Streams `upstream`'s response back onto `res` as it arrives — required for the SSE run-events
 * endpoint, where buffering the whole body first would defeat live streaming entirely.
 *
 * Cancels on `res`'s `"close"`, not `req`'s. Node's `IncomingMessage` ("`req`") emits `"close"` once
 * its body has been fully consumed — for a request with a JSON body (e.g. `POST /api/runs`, whose
 * body Express's global `express.json()` parser (`apps/website/src/server/inbound/shared/json-body-parsers.ts`) already reads in full before
 * this function ever runs), that happens almost immediately, independent of the actual client
 * connection. A listener attached here — necessarily AFTER the `await fetch(...)` to the daemon in
 * `fetchAgentDaemon`, itself after body-parsing — is registered too late to ever observe that
 * emission, so `req.on("close", ...)` was silently inert for every proxied POST: measured directly
 * (2026-08-05, isolated repro against this exact Express/Node version — see QA/E2E's report), an
 * identical EARLY listener caught `"close"` ~1ms after body-parsing, ~200ms before the response was
 * even sent, while a LATE listener at this function's real placement never fired at all. `res.on
 * ("close")`, by contrast, ties to the response's own lifecycle (finishes normally, or the
 * connection is torn down) — measured to fire correctly in both directions: never early on a
 * healthy request (POST or a fully-read multi-chunk SSE stream), and immediately on a genuine
 * mid-flight disconnect (POST or SSE). Same remedy `@jini-ai/daemon`'s http-kit commit `898303a5`
 * documents for the identical failure. */
async function relayResponse({ upstream, res }: { upstream: globalThis.Response; res: Response }, _optional = {}): Promise<void> {
  res.status(upstream.status);
  const contentType = upstream.headers.get("content-type");
  if (contentType) res.setHeader("Content-Type", contentType);
  if (!upstream.body) {
    res.end();
    return;
  }
  const reader = upstream.body.getReader();
  // The browser can leave while the daemon is still being awaited; "close" has then already fired.
  if (res.destroyed) {
    await reader.cancel().catch(() => undefined);
    return;
  }
  res.on("close", () => {
    // The downstream connection is closed, so upstream cancellation is best-effort cleanup.
    reader.cancel().catch(() => undefined);
  });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } finally {
    res.end();
  }
}

/** The one route that needs its body rewritten before forwarding: stamps the session-authenticated
 * principal into `contextRef` so the daemon (no cookie of its own) can answer `resolveDelegatedPrincipal`
 * for this run later, and can record who owns it. Every other route is a transparent pass-through
 * — they carry the same principal in a header instead, since they have no body to stamp. */
async function proxyRunStart(req: Request, res: Response, daemon: DaemonCallOptions, deps: AssistantRouteDeps): Promise<void> {
  const principal = getAuthedPrincipal(res);
  const body = (req.body ?? {}) as { contextRef?: unknown; agentId?: unknown; idempotencyKey?: unknown };

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(redactAdminRunContextRef({ contextRef: typeof body.contextRef === "string" ? body.contextRef : "{}" }, {})) as Record<string, unknown>;
  } catch {
    respondToApiError({ res, code: "VALIDATION_ERROR", message: "'contextRef' must be a JSON-encoded object" }, { status: 400 });
    return;
  }

  if (!isNonArrayRecord({ value: parsed })) {
    respondToApiError({ res, code: "VALIDATION_ERROR", message: "'contextRef' must be a JSON-encoded object" }, { status: 400 }); return;
  }
  // Recovery session choices and the routine marker are server decisions, never client-controlled
  // fields; stripped here so the non-durable proxy fallback below cannot forward them either.
  const decoded = sanitizeBrowserRunContext({ decoded: parsed }, {});
  if (await shouldBlockCredentialMessage({ detected: decoded.secretRedacted, deps })) {
    res.status(422).json(CREDENTIAL_MESSAGE_BLOCKED);
    return;
  }
  if (await proxyAcceptedRun({ decoded, body, deps, res }, {})) return;
  const upstream = await fetchAgentDaemon({ req, res }, { ...daemon, body: {
    ...body,
    contextRef: JSON.stringify({ ...decoded, principalId: principal.id }),
  } });
  if (!upstream) return;
  await relayResponse({ upstream, res });
}

/** HTTP side of acceptance only (parse, 201/404); the binding lives in `assistant-run-acceptance.ts`.
 * Never passes `routine`: a browser send can never be a routine run. */
async function proxyAcceptedRun(
  { decoded, body, deps, res }: { decoded: Record<string, unknown>; body: { agentId?: unknown }; deps: AssistantRouteDeps; res: Response }, _optional = {},
): Promise<boolean> {
  const principal = getAuthedPrincipal(res);
  const acceptance = ownerChatAcceptanceFor({ deps }, {});
  if (!acceptance || typeof decoded.conversationId !== "string" || typeof decoded.assistantMessageId !== "string") return false;
  const run = await acceptance.acceptOwnerChatRun({ principalId: principal.id, workspaceId: deps.workspaceId,
    conversationId: decoded.conversationId, messageId: decoded.assistantMessageId, context: decoded },
    { ...(typeof body.agentId === "string" ? { agentId: body.agentId } : {}),
      adminSessionChat: res.locals.authCredentialKind === "session" && principal.kind === "user" });
  if (!run) { respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 }); return true; }
  res.status(201).json({ run: { id: run.runId }, messageId: run.messageId, conversationId: run.conversationId });
  return true;
}

async function proxyPassthrough(req: Request, res: Response, daemon: DaemonCallOptions): Promise<void> {
  const upstream = await fetchAgentDaemon({ req, res }, { ...daemon, body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body });
  if (!upstream) return;
  await relayResponse({ upstream, res });
}

/** Keep a stalled or oversized diagnostic body from delaying the activation refusal. */
async function readActivationRefusal({ response }: { response: globalThis.Response }, _optional = {}) {
  const { code, message, errorId, problem, cause } = await readHttpRefusal({ response }, {
    exactSecrets: [assistantDaemonToken({}, {})], redact: maskSecretsAndPaths,
  });
  if (problem === "large") return { message: "The daemon response was too large." };
  if (problem === "invalid") {
    // A parse error quotes the body, so only its class reaches the log. The caller gets approved copy.
    console.warn("[assistant] the daemon's activation refusal body could not be decoded", "SyntaxError");
    return { message: "The daemon returned invalid JSON." };
  }
  if (problem === "unreadable") {
    console.warn("[assistant] the daemon's activation refusal body could not be decoded", describeErrorForLog({ err: cause }));
    return { message: "The daemon response could not be read." };
  }
  return { code, message, errorId };
}

/** Prove intake is still accepting before asking the browser to rebind. Discovery alone can race
 * idle teardown; the existing cheap context read resets idle credit and retries a park refusal.
 * @complexity At most two bounded demand sends; no session or mutating request is created. */
export async function activateFrontendDaemon({ req, res }: { req: Request; res: Response }, daemon: DaemonCallOptions = {}): Promise<void> {
  const response = await fetchAgentDaemon({ req, res }, { ...daemon, path: "/api/active", method: "GET" });
  if (!response) return;
  if (!response.ok) {
    // A non-JSON refusal still reports the upstream status to the browser.
    const { code, message, errorId } = await readActivationRefusal({ response });
    const refusal = code || message || errorId ? { code, message, errorId } : { status: response.status };
    const detail = JSON.stringify(refusal).slice(0, 2048);
    res.status(response.status).json({ error: 'The assistant could not attach to this page. Retry your message; if it keeps failing, restart the site.',
      code: 'FRONTEND_ACTIVATION_FAILED', detail: `GET /api/active: HTTP ${response.status}; ${detail}`, ...(errorId ? { errorId } : {}) });
    return;
  }
  await response.body?.cancel();
  res.sendStatus(204);
}

async function ownedDurableRun({ req, res, deps }: { req: Request; res: Response; deps: AssistantRouteDeps }, _optional = {}): Promise<DurableRunHead | null> {
  const store = deps.chatRunLedger.durable;
  if (!store) return null;
  const principalId = getAuthedPrincipal(res).id;
  const messageId = req.method === "GET" ? req.query.messageId : (req.body as { messageId?: unknown } | undefined)?.messageId;
  const runId = req.params.runId;
  const run = typeof messageId === "string" ? await (store.head ?? store.load)({ messageId }, {}) : runId === undefined ? null : await store.find({ runId, principalId }, {});
  return ownedRunOrNull({ run, principalId, workspaceId: deps.workspaceId });
}

function ownedRunOrNull({ run, principalId, workspaceId }: { run: DurableRunHead | null | undefined; principalId: string; workspaceId: string }, _optional = {}): DurableRunHead | null {
  return run?.principalId === principalId && run.workspaceId === workspaceId ? run : null;
}

/** Write raw JSON from the store without reserializing its event tree. An unchanged owned
 * projection is an empty 304, so cancelled/quiet polls do not churn multi-MB bodies.
 */
function sendDurableCheckpoint({ res, result }: { res: Response; result: DurableRunPoll }, _options = {}): void {
  res.setHeader('ETag', '"' + result.cursor + '"');
  res.setHeader('Cache-Control', 'private, no-store');
  if (result.messageJson === undefined) { res.status(304).end(); return; }
  res.type('json');
  res.write('{"conversationId":' + JSON.stringify(result.conversationId) + ',"message":');
  res.write(result.messageJson);
  res.end('}');
}

/** Routine polls read the owned saved projection; only recovery signals invoke the finalizer. */
async function readDurableCheckpoint({ req, res, deps }: { req: Request; res: Response; deps: AssistantRouteDeps }, _optional = {}): Promise<void> {
  const store = deps.chatRunLedger.durable;
  const messageId = req.query.messageId;
  if (store?.poll && typeof messageId === 'string') {
    const etag = req.get('If-None-Match');
    const cursor = etag?.match(/^"([a-zA-Z0-9%:-]{1,256})"$/)?.[1];
    const result = await store.poll({ messageId, principalId: getAuthedPrincipal(res).id, workspaceId: deps.workspaceId },
      cursor === undefined ? {} : { cursor });
    if (!result) { respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 }); return; }
    sendDurableCheckpoint({ res, result });
    return;
  }
  const run = await ownedDurableRun({ req, res, deps }, {});
  if (!run) { respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 }); return; }
  res.json({ message: run.message, conversationId: run.conversationId });
}

async function recoverDurableRun({ req, res, deps }: { req: Request; res: Response; deps: AssistantRouteDeps }, _optional = {}): Promise<void> {
  const run = await ownedDurableRun({ req, res, deps }, {});
  if (!run) { respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 }); return; }
  const finalizer = assistantRunFinalizerFor({ ledger: deps.chatRunLedger, tracker: deps.tracker, observability: deps.observability }, {});
  await finalizer.recover({ messageId: run.messageId, trigger: "browser" }, {});
  const store = deps.chatRunLedger.durable;
  if (!store) throw new Error("assistant recovery has no durable run store");
  const current = await (store.head ?? store.load)({ messageId: run.messageId }, {});
  if (!current) { respondToApiError({ res, code: "NOT_FOUND", message: "not found" }, { status: 404 }); return; }
  res.json({ message: current.message, conversationId: current.conversationId });
}

async function cancelDurableRun(
  { req, res, deps, daemon }: { req: Request; res: Response; deps: AssistantRouteDeps; daemon: DaemonCallOptions },
  { approvals }: { approvals?: StopSettlesApprovals } = {},
): Promise<void> {
  let run = await ownedDurableRun({ req, res, deps }, {});
  if (!run) run = await cancelBeforeAcceptance({ req, res, deps }, {});
  if (!run) { await proxyPassthrough(req, res, daemon); return; }
  // A Stop owns every AG-UI approval this run parked, synchronously, before anything is awaited: a
  // racing resume either claimed first (its answer reaches the daemon, which this cancel then ends)
  // or finds nothing to claim. Never both.
  approvals?.settleAdminApprovalsOnStop({ owner: getAuthedPrincipal(res).id, daemonRunId: run.runId });
  const store = deps.chatRunLedger.durable;
  if (!store) throw new Error("assistant cancellation has no durable run store");
  await store.cancel({ runId: run.runId, reason: "user-stop" }, {});
  await assistantRunFinalizerFor({ ledger: deps.chatRunLedger, tracker: deps.tracker, observability: deps.observability }, {})
    .recover({ messageId: run.messageId, trigger: "browser" }, {});
  res.json({ run: { id: run.runId, state: "cancelled" } });
}

async function cancelBeforeAcceptance({ req, res, deps }: { req: Request; res: Response; deps: AssistantRouteDeps }, _optional = {}): Promise<DurableRun | null> {
  const body = (req.body ?? {}) as { messageId?: unknown; conversationId?: unknown };
  if (typeof body.messageId !== "string" || typeof body.conversationId !== "string") return null;
  return deps.chatRunLedger.durable?.cancelPending({ messageId: body.messageId, conversationId: body.conversationId,
    runId: randomUUID(), workspaceId: deps.workspaceId, principalId: getAuthedPrincipal(res).id, now: Date.now(),
  }, {}) ?? null;
}

/**
 * `GET /api/agents` / `POST /api/agents/rescan`'s dedicated handler — the one route pair that
 * reads the API-owned inventory, preserving the daemon route's existing response contract.
 * Design: `ADS-memory/reports/local-cli-live-model-discovery-design-2026-08-05.md` §3.1.
 *
 * Both routes answer the identical `{agents: AgentSummary[]}` shape (`@jini-ai/http-kit`'s
 * `agentListRoute`/`rescanAgentsRoute`, both `ok({agents: await ...()})`), so one handler serves
 * both. For the one entry with `id === "claude"`, enriches `models`/`modelsSource` with a live
 * discovery call against the ADMIN's own stored `anthropic` execution credential (never the SITE's
 * — see `@jini-ai/agent-runtime/model-catalog/live-discovery`'s header) — UNIONED into the static fallback list, never replacing
 * it (design §3.5: the bare `sonnet`/`opus`/`haiku` aliases are resolved by the CLI itself at spawn
 * time and must never be at risk of being dropped by an API-account-scoped live list that doesn't
 * contain them). `modelsSource` is only overwritten to `"live"` when the live call actually
 * contributed at least one entry — a `null`/empty result leaves the daemon's own
 * `models`/`modelsSource: "fallback"` byte-identical, which is what makes the credential branch a
 * pure enrichment step rather than something the picker can be gated or degraded by.
 *
 */
/** Enriches one agent's `models`/`modelsSource` with a live discovery call — the `claude` entry
 *  only, unioned into its static fallback list. See {@link respondWithEnrichedAgentList}'s own doc
 *  for the full union/never-replace/never-hard-fail contract this implements. */
async function enrichAgentWithLiveModels(
  { agent, liveModels, workspaceId, principalId }: { agent: AgentSummary; liveModels: LiveModelDiscovery; workspaceId: string; principalId: string },
  _options = {},
): Promise<AgentSummary> {
  if (agent.id !== "claude") return agent;
  const live = await liveModels.getLiveClaudeModels({ workspaceId, principalId });
  if (!live || live.length === 0) return agent;
  return { ...agent, models: unionModels({ fallback: agent.models ?? [], live }), modelsSource: "live" };
}

export async function respondWithEnrichedAgentList(
  { req, res, routeDeps, liveModels }: { req: Request; res: Response; routeDeps: AssistantRouteDeps; liveModels: LiveModelDiscovery },
  _options = {},
): Promise<void> {
  // The API owns inventory and rescans even after the run daemon exhausts its restart budget.
  const inventory = routeDeps.assistantAgentInventory;
  if (!inventory) { respondToApiError({ res, code: "AGENT_DAEMON_UNAVAILABLE", message: "the agent inventory is not configured" }, { status: 503 }); return; }
  const principal = getAuthedPrincipal(res);
  const selectedAgentId = await readSelectedLocalAgent({ deps: routeDeps, principalId: principal.id });
  const readInventory = req.method === "POST" ? inventory.rescanAssistantAgents : inventory.listAssistantAgents;
  const agents = await readInventory({ selectedAgentId });
  const enriched = await Promise.all(agents.map((agent) => enrichAgentWithLiveModels({ agent, liveModels, workspaceId: routeDeps.workspaceId, principalId: principal.id })));

  res.json({ agents: enriched });
}

/** Read the same per-person CLI choice as the picker. Inventory stays available if settings fail. */
async function readSelectedLocalAgent({ deps, principalId }: { deps: RouteDeps; principalId: string }): Promise<string | undefined> {
  return orFallback({ work: async () => {
    await deps.executionSettingsReady;
    const selected = await deps.getEffective({ deps: { repo: deps.settingsRepo }, ...LOCAL_CLI_AGENT_SETTING,
      scopeContext: { workspaceId: deps.workspaceId, principalId } });
    return typeof selected?.value === "string" && selected.value ? selected.value : undefined;
  }, fallback: undefined, step: "Read selected Local CLI agent" });
}

/**
 * `POST /api/admin/v1/mcp-ui/tool-calls` (ADR-053 Decision 3, extended for BYOK below) — the
 * redemption half of the MCP-UI confirmation pattern: a human clicked a rendered dialog
 * (`McpUiSurfaceCard` / `useMcpUiHost`), and `@jini-ai/chat`'s `createMcpUiToolCaller` posted
 * `{toolName, params}` here.
 *
 * Not `proxyPassthrough`: that client deliberately validates neither field (its own module doc says
 * so — a View's HTML is untrusted, so a client-side check would be a check the attacker writes both
 * sides of), which makes the allowlist check below load-bearing rather than decorative. Checked
 * again, authoritatively, by `mcp-ui-tool-calls-route.ts` on the daemon side and, for a locally-held
 * exchange, by `SurfaceExchangeStore.deliver`'s own binding check below — either way, THIS check
 * exists only to fail fast and keep an obviously-bad request off the wire at all; removing it would
 * not reopen a hole, but would turn a cheap 403 into wasted work.
 *
 * Two possible destinations now, tried in order:
 * 1. **Local delivery**, against `byokSurfaceExchanges` — reachable because this route and
 *    `modules/assistant-byok.ts`'s tool surface share ONE process and were handed the SAME store
 *    reference by `app.ts` at boot. Tried first because it costs one in-memory map lookup, vs. an
 *    HTTP round trip for the daemon fallback. A `binding-mismatch` is answered here, not forwarded —
 *    see this file's own header for why that reason specifically must not fall through.
 * 2. **Forward to the daemon** — the pre-existing behavior, unchanged, for anything the local store
 *    reports `unknown-or-closed` (including every request with no `exchangeId` at all, which never
 *    reaches the local branch below): `fetchAgentDaemon` attaches the daemon bearer token and
 *    {@link RUN_PRINCIPAL_HEADER} exactly like every other route in this module, and the daemon-side
 *    route trusts both the same way `apps/website/src/assistant/daemon-access.ts`'s routes do.
 */
/**
 * Tries LOCAL delivery against `byokSurfaceExchanges` for a redeemable `exchangeId`. Returns
 * `true` once it has already fully answered `res` (a genuine 202 success or a definitive 409
 * rejection) — `false` means the caller must fall through to the daemon, either because there was
 * no usable `exchangeId` at all or because the local store reported `unknown-or-closed` (this
 * exchange may belong to the DAEMON's own store, a Local CLI run this process cannot see).
 */
function tryLocalMcpUiDelivery(
  { res, byokSurfaceExchanges, exchangeId, params, toolName }: {
    res: Response;
    byokSurfaceExchanges: SurfaceExchangeStore;
    exchangeId: unknown;
    params: Record<string, unknown>;
    toolName: string;
  },
  _optional = {},
): boolean {
  if (typeof exchangeId !== "string" || exchangeId.length === 0) return false;

  const principalId = getAuthedPrincipal(res).id;
  const delivered = byokSurfaceExchanges.deliver({ exchangeId, params, principalId }, { toolId: toolName });
  if (delivered.ok) {
    // Deliberately not the tool's result — same reasoning as the daemon-side route's identical
    // 202: the agent's own held-open call is what returns that, to the model, where it belongs.
    res.status(202).json({ delivered: true });
    return true;
  }
  if (delivered.reason === "binding-mismatch") {
    // Found locally, just not for this caller/tool — a real rejection, not "try elsewhere". Same
    // 409 shape `mcp-ui-tool-calls-route.ts` uses for its own version of this same check.
    res.status(409).json(surfaceNotPendingBody({ reason: delivered.reason }));
    return true;
  }
  // `delivered.reason === "unknown-or-closed"`: fall through, let the daemon answer authoritatively.
  return false;
}

/**
 * `POST /api/admin/v1/a2ui/actions` — the browser relaying an A2UI renderer message (an action, or
 * the renderer's refusal of a surface). BYOK-first, like {@link proxyMcpUiToolCall}: a BYOK run's
 * A2UI exchange (`assistant_render_ui`, `assistant_demo_a2ui`) lives in `byokSurfaceExchanges`, in
 * this process, and the daemon cannot see it. Forwarded blindly, the renderer's refusal got a 409,
 * `assistant_render_ui` waited out its grace period, and reported a refused surface as rendered.
 *
 * Validated here with the daemon route's own `readA2uiAction`, so a malformed post is refused the
 * same way whichever store would have held it. A `binding-mismatch` is final (the exchange is here,
 * just not this caller's, or not an A2UI one); only `unknown-or-closed` falls through to the daemon.
 */
async function proxyA2uiAction(req: Request, res: Response, byokSurfaceExchanges: SurfaceExchangeStore, daemon: DaemonCallOptions): Promise<void> {
  const action = readA2uiAction({ rawBody: req.body, parseRendererMessage: parseRendererToAgentMessage });
  if (!action.ok) {
    res.status(400).json(action.error);
    return;
  }
  const principalId = getAuthedPrincipal(res).id;
  const delivered = deliverA2uiAction({ store: byokSurfaceExchanges, exchangeId: action.exchangeId, principalId, message: action.message });
  if (delivered.ok) {
    res.status(202).json({ delivered: true });
    return;
  }
  if (delivered.reason === "binding-mismatch") {
    res.status(409).json(a2uiNotPendingBody({ reason: delivered.reason }));
    return;
  }
  await proxyPassthrough(req, res, daemon);
}

/** Resolves the local typed-answer target when there is no nonempty explicit id.
 * Returns the typed target or the original correlation value; principal binding stays store-owned.
 * @complexity O(open exchanges) for typed lookup, otherwise O(1); no delivery or execution. */
function localMcpUiTarget({ exchangeId, params, toolName, res, byokSurfaceExchanges }: {
  exchangeId: unknown; params: Record<string, unknown>; toolName: string; res: Response; byokSurfaceExchanges: SurfaceExchangeStore;
}, _options: Record<string, never> = {}): unknown {
  // A TYPED answer (prose from the chat composer) names no exchange — the human never saw one. The
  // daemon-side route recovers the correlation from its own store; this hop does the same against
  // the BYOK store first, for the identical reason the exchange-id branch tries local first: a
  // Local-CLI run's exchange lives HERE and the daemon cannot see it. An unmatched typed answer
  // falls through below exactly like an unknown exchange id does, so the daemon still answers
  // authoritatively for every run it owns.
  const namesAnExchange = typeof exchangeId === "string" && exchangeId.length > 0;
  const typedTarget =
    !namesAnExchange && isTypedSurfaceAnswer({ params })
      ? byokSurfaceExchanges.findTypedAnswerTarget({ principalId: getAuthedPrincipal(res).id, toolId: toolName })
      : undefined;
  return typedTarget ?? exchangeId;
}

/** Admit answers only from an active person's browser session, before either exchange store sees them.
 * Session authentication alone can resolve a nonhuman principal, so both facts are required.
 * @returns False after sending the refusal; no delivery or daemon call occurs.
 * @complexity O(1), using the identity freshly resolved by requireAdminSession. */
function admitHumanSurfaceAnswer({ res }: { res: Response }, _optional = {}): boolean {
  if (!rejectUnlessSessionCredential({ res,
    message: "Answer this dialog from your signed-in browser session. Nothing was changed.",
    permission: "assistant.confirm",
  })) return false;
  const principal = getAuthedPrincipal(res);
  if (principal.kind === "user" && principal.status === "active") return true;
  res.status(403).json({ error: "An active, signed-in person must answer this dialog. Nothing was changed.", code: "FORBIDDEN" });
  return false;
}

/** Validate with the same published policy parser as the daemon, before any exchange lookup. */
function readAllowedMcpUiCallback({ body, res }: { body: unknown; res: Response }, _optional = {}) {
  const parsed = parseSurfaceCallbackRequest({ body,
    admit: ({ toolName, answersAnExchange, typedAnswer }) => isMcpUiToolCallPermitted({ toolName, answersAnExchange }, { typedAnswer }),
  });
  if (parsed.ok) return parsed.request;
  res.status(parsed.reply.status).json(parsed.reply.body);
  return undefined;
}

async function proxyMcpUiToolCall(req: Request, res: Response, byokSurfaceExchanges: SurfaceExchangeStore, daemon: DaemonCallOptions): Promise<void> {
  if (!admitHumanSurfaceAnswer({ res })) return;
  const callback = readAllowedMcpUiCallback({ body: req.body ?? {}, res });
  if (!callback) return;
  const { toolName, params, exchangeId } = callback;
  const target = localMcpUiTarget({ exchangeId, params, toolName, res, byokSurfaceExchanges });
  const restoreOnly = (req.body as { restore?: unknown } | undefined)?.restore === true;
  if (!restoreOnly && tryLocalMcpUiDelivery({ res, byokSurfaceExchanges, exchangeId: target, params, toolName })) return;
  if (typeof target === 'string' && await answerSurface({ res, produce: async ({ signal }) => {
    const restored = await restoreSurface({
      store: byokSurfaceExchanges, exchangeId: target, principalId: getAuthedPrincipal(res).id, toolId: toolName, scheduler: nodeIntervalScheduler, signal,
    }, restoreOnly ? {} : { params });
    return restored.handled ? restored.response : undefined;
  } })) return;

  // `fetchAgentDaemon` deliberately does NOT relay (see its doc comment) — each caller relays
  // for itself. Without the relay in `proxyPassthrough` this route fetches the daemon's answer and
  // then never writes to `res`, so the fall-through above hangs the browser until it times out and
  // the MCP-UI confirmation dialog never resolves.
  await proxyPassthrough(req, res, daemon);
}

/**
 * `POST /api/attachments`'s dedicated proxy — every other route in this module forwards through
 * `fetchAgentDaemon`'s `JSON.stringify(req.body)` path, which is wrong here on purpose: the
 * real (and only) client, `@jini-ai/chat/react`'s `createDaemonAttachmentUploader`, always sends
 * `content-type: application/octet-stream` with the raw file bytes as the body — re-serializing
 * `req.body` as JSON would send `"{}"` (an empty object, `express.json()`'s default for a body it
 * did not parse) instead of the file.
 *
 * That `content-type` mismatch is exactly what keeps this safe to read directly: Tovu's app-wide
 * `app.use(express.json({limit:"15mb"}))` (`apps/website/src/server/inbound/shared/json-body-parsers.ts`) only consumes a request whose
 * `content-type` it recognizes as JSON — for anything else it calls `next()` without touching the
 * stream at all, so `req` (a `http.IncomingMessage`, itself an async-iterable readable stream)
 * reaches this handler completely intact regardless of where in the middleware stack this route
 * was registered relative to that parser. `@jini-ai/http-kit`'s `attachments.ts` module doc calls
 * out exactly this class of bug ("a dropped `.json` file... `express.json()` eats the body") for
 * the daemon's OWN mount of this route pack — the same reasoning applies one hop earlier, here.
 *
 * `RUN_PRINCIPAL_HEADER` IS stamped here, even though (unlike every other forwarded route) an
 * attachment upload has no `runId` yet to compare it against (a run doesn't exist until
 * `POST /api/runs`, which happens after the composer has already staged its uploads) — so it is not
 * for `apps/website/src/assistant/daemon-access.ts`'s own check. `agent-daemon-server.ts` instead reads it via
 * `AttachmentsHttpDeps.resolveOwnerId` and records it as the attachment's `ownerId`
 * (`@jini-ai/http-kit`'s `attachments.ts`), which is what lets `chat_list_pending_attachments`
 * later find an attachment the model was never told about in-run. Safe to assert here for the same
 * reason `outboundHeaders` already asserts it for every JSON-proxied route: this function is only
 * ever reached downstream of `requireAdminSession` (mounted on this whole path below), so the value
 * is always a server-verified session principal, never anything the browser chose. Authentication
 * is still enforced twice: `requireAdminSession` (browser session) and the bearer token this
 * function still attaches (proves the call came from Tovu's own proxy, not an arbitrary local
 * process) — see `apps/website/src/assistant/daemon-access.ts`.
 */
async function forwardAttachmentUpload(req: Request, res: Response, daemon: DaemonCallOptions): Promise<void> {
  if (!(await awaitDaemonForResponse({ res }, daemon))) return;
  const target = `${getAgentDaemonUrl()}${req.originalUrl}`;
  const headers: Record<string, string> = {
    "content-type": req.get("content-type") ?? "application/octet-stream",
    ...assistantDaemonIdentityHeaders({ principalId: getAuthedPrincipal(res).id }),
  };

  let upstream: globalThis.Response;
  try {
    upstream = await daemonFetch(daemon)(target, {
      method: "POST",
      headers,
      // `req` is a Node `Readable` (an `IncomingMessage`), which Node's `fetch` accepts directly as
      // a streaming request body — `duplex: "half"` is what the Fetch spec requires to opt into
      // that; omitting it throws synchronously before any request is even sent.
      body: req as unknown as BodyInit,
      duplex: "half",
    } as RequestInit);
  } catch (error) {
    console.error(`[assistant] agent daemon unreachable at ${getAgentDaemonUrl()}`, error);
    respondToApiError({ res, code: "BAD_GATEWAY", message: DAEMON_NOT_RESPONDING }, { status: 502 });
    return;
  }
  await relayResponse({ upstream, res });
}

/** What each route-group mounter of the assistant module needs; one object so every group sees the same daemon and stores. */
interface AssistantMountContext {
  readonly app: Express;
  readonly routeDeps: AssistantRouteDeps;
  readonly daemon: DaemonCallOptions;
  readonly liveModels: ReturnType<typeof createLiveModelDiscovery>;
  readonly byokSurfaceExchanges: SurfaceExchangeStore;
  /** The AG-UI approval table, when the AG-UI resume path is composed; absent, Stop is unchanged. */
  readonly approvals?: StopSettlesApprovals;
}

/** The chat-run proxy routes, each behind the admin session. */
function mountRunRoutes(required: AssistantMountContext, _optional = {}): void {
  const { app, routeDeps, daemon, approvals } = required;
  app.use("/api/runs", requireAdminSession(routeDeps));
  app.post("/api/runs", (req: Request, res: Response, next: NextFunction) => {
    proxyRunStart(req, res, daemon, routeDeps).catch((error: unknown) => {
      if (error instanceof RunInputConflictError) {
        respondToApiError({ res, code: error.code, message: error.message }, { status: 409 });
        return;
      }
      if (error instanceof RunSlotBusyError) { res.status(409).json({ error: error.message, code: "CHAT_RUN_BUSY" }); return; }
      next(error);
    });
  });
  // `@jini-ai/daemon`'s `runRoutes` lists `GET /api/runs` (list runs, optionally
  // filtered by `?contextRef=`) on the daemon alongside the `:runId` routes. It was missing
  // here, so the daemon's list endpoint was unreachable and 404'd at Tovu's own router.
  // Registered ahead of `GET /api/runs/:runId` to keep the exact-path match unambiguous.
  // The daemon answers it with the caller's own runs only — http-kit's version lists every
  // run on the box, which would hand one admin the ids of every other admin's runs.
  app.get("/api/runs", (req, res, next) => proxyPassthrough(req, res, daemon).catch(next));
  app.post("/api/runs/:runId/recover", (req, res, next) => recoverDurableRun({ req, res, deps: routeDeps }, {}).catch(next));
  app.get("/api/runs/:runId/checkpoint", (req, res, next) => readDurableCheckpoint({ req, res, deps: routeDeps }, {}).catch(next));
  app.get("/api/runs/:runId", (req, res, next) => proxyPassthrough(req, res, daemon).catch(next));
  app.get("/api/runs/:runId/events", (req, res, next) => proxyPassthrough(req, res, daemon).catch(next));
  // An offloaded tool-result screenshot (`{type:"image", url}` in the event stream). Same admin
  // session as the rest; the <img> sends its cookie, so no header is needed.
  app.get("/api/runs/:runId/media/:mediaId", (req, res, next) => proxyPassthrough(req, res, daemon).catch(next));
  app.post("/api/runs/:runId/cancel", (req, res, next) => cancelDurableRun({ req, res, deps: routeDeps, daemon }, { approvals }).catch(next));
  // A message the operator sent mid-run, for the live agent (`@jini-ai/daemon`'s run-messages
  // route). Passed through untouched: the daemon's 202 / 409 `details.delivery` tells the chat
  // pane whether to deliver live or queue the text after the current run. A durable run's id is the
  // daemon's own (`launch` hands it over), so no ledger lookup is needed.
  app.post("/api/runs/:runId/messages", (req, res, next) => proxyPassthrough(req, res, daemon).catch(next));
}

/** The agent list and read-only tool-catalog routes, each behind the admin session. */
function mountAgentAndToolRoutes(required: AssistantMountContext, _optional = {}): void {
  const { app, routeDeps, daemon, liveModels } = required;
  app.use("/api/agents", requireAdminSession(routeDeps));
  app.get("/api/agents", (req, res, next) => respondWithEnrichedAgentList({ req, res, routeDeps, liveModels }).catch(next));
  app.post("/api/agents/rescan", (req, res, next) => respondWithEnrichedAgentList({ req, res, routeDeps, liveModels }).catch(next));

  // Browser-reachable tool CATALOG enumeration — `search`/`describe` over the same 131-tool
  // registry `buildAssistantToolRegistrations` populates (`tool-catalog-query.ts`), proxied
  // from `@jini-ai/daemon`'s `toolCatalogRoutes` (mounted daemon-side by
  // `agent-daemon-server.ts`). That daemon route is `requireSameOrigin`-gated and, before this,
  // reachable only by the spawned `jini-mcp` subprocess's own loopback `fetch` (no `Origin`
  // header, so it passes the daemon's same-origin check the way a browser's cross-origin
  // request never could) plus the daemon bearer token. `proxyPassthrough` satisfies both of
  // those the identical way that subprocess does: `fetchAgentDaemon`'s outbound `fetch`
  // carries no `Origin` header either (Node's `fetch`, not a browser's) and attaches the same
  // bearer token every other route in this module does — so this proxy reaches the daemon route
  // exactly like its one existing legitimate caller, without loosening `requireSameOrigin`
  // itself by one bit. `requireAdminSession` below is the ONLY new gate a browser caller must
  // pass, replacing "must be that subprocess" with "must be a signed-in admin".
  //
  // BOUNDARY, stated plainly because the next reader will otherwise conflate it with item 1's
  // MCP-UI allowlist: this exposes tool **names and descriptions** to an authenticated admin
  // session, in the admin's own page. It is **read-only enumeration, never execution** — no
  // `toolName`/`params` body is accepted here, there is no POST/PUT/DELETE mounted on this
  // path, and nothing on this path can reach `ToolExecutor.execute`. A tool becomes callable
  // from the browser only through `MCP_UI_TOOL_CALLS_PATH`'s own allowlist
  // (`mcp-ui-tool-calls.ts`) — a completely separate trust decision this route does not make or
  // widen.
  //
  // Proxy failure remains bounded: known-failed daemon boots return 503 without a fetch,
  // and unreachable daemons return 502. Enumeration cannot hang on an unavailable daemon.
  app.use("/api/tools", requireAdminSession(routeDeps));
  app.get("/api/tools/search", (req, res, next) => proxyPassthrough(req, res, daemon).catch(next));
  app.get("/api/tools/:id", (req, res, next) => proxyPassthrough(req, res, daemon).catch(next));
}

/** The agent-driven control routes for the admin's own tab. */
function mountFrontendSessionRoutes(required: AssistantMountContext, _optional = {}): void {
  const { app, routeDeps, daemon } = required;
  // Agent-driven control of the admin's own tab (`page.navigate`, `page.scroll_to`, …). The
  // stream carries invocations down to the browser and the response route carries answers
  // back; both are `@jini-ai/http-kit`'s, mounted on the daemon by `agent-daemon-server.ts`.
  //
  // Proxied rather than reached directly for the same reason every other route here is: the
  // daemon requires a bearer token the browser must never hold, and `requireAdminSession`
  // is what proves a caller is an admin at all. The stream in particular depends on
  // `relayResponse` above streaming rather than buffering — it is SSE, exactly like
  // `/api/runs/:runId/events`, and buffering it would mean the tab never receives an
  // invocation until the connection closed.
  app.use("/api/frontend-sessions", requireAdminSession(routeDeps));
  // Session-gated like every other chat POST (POST /api/runs wakes the daemon the same way).
  app.post("/api/frontend-sessions/activate", (req, res, next) => {
    activateFrontendDaemon({ req, res }, daemon).catch(next);
  });
  app.post("/api/frontend-sessions/request", (req, res, next) => {
    proxyPassthrough(req, res, daemon).catch(next);
  });
  app.get("/api/frontend-sessions/stream", (req, res, next) => {
    if (parkColdFrontendStream({ res, isReady: routeDeps.assistantDaemonDemand?.isReady ?? isAssistantDaemonReady }, {})) return;
    proxyPassthrough(req, res, { ...daemon, passive: true }).catch(next);
  });
  app.post("/api/frontend-sessions/:sessionId/responses", (req, res, next) =>
    proxyPassthrough(req, res, daemon).catch(next),
  );
}

/** Composer attachments plus the MCP-UI and A2UI inbound action endpoints. */
function mountAttachmentAndActionRoutes(required: AssistantMountContext, _optional = {}): void {
  const { app, routeDeps, daemon, byokSurfaceExchanges } = required;
  // Composer image/file uploads (`@jini-ai/chat/react`'s `uploadAttachments` prop,
  // `AssistantDock.tsx`). Same session-auth requirement as every other route in this module —
  // an unauthenticated upload endpoint is an arbitrary-file-write primitive reachable by
  // anyone who can reach this port, so this gate is not optional. `POST` needs the dedicated
  // raw-stream proxy above; `DELETE`'s body is real small JSON
  // (`{batchId, paths}` — `create-daemon-attachment-uploader.ts`'s `deletePartialUpload`), so
  // the ordinary `proxyPassthrough` JSON path is correct for it unchanged.
  app.use("/api/attachments", requireAdminSession(routeDeps));
  app.post("/api/attachments", (req: Request, res: Response, next: NextFunction) => {
    forwardAttachmentUpload(req, res, daemon).catch(next);
  });
  app.delete("/api/attachments", (req, res, next) => proxyPassthrough(req, res, daemon).catch(next));

  // Reading a staged attachment's bytes BACK — the half `@jini-ai/http-kit`'s route pack never
  // had, so until now bytes could be uploaded and never fetched again and the admin's preview
  // modal could only show attachments from the current session out of a client-side `File`
  // cache. See `@jini-ai/cms/admin-http/routes/assistant/get-chat-attachment` (bound in `assistant-attachment-read.ts`) for the security model and
  // `features/media/chat-attachment-reader-host.ts` for the authorization rule (owner-scoped, and an
  // attachment with no recorded owner is readable by nobody).
  //
  // Deliberately NOT a proxy, unlike the two routes above, and this is the one thing about it
  // that will surprise the next reader: the daemon owns the live `AttachmentStore`, but that
  // port exposes no non-mutating owner-scoped read (`resolveForRun` CLAIMS what it resolves,
  // and `listPendingForOwner` returns no path and excludes exactly the already-claimed
  // attachments this feature exists for). Serving it here instead also means the principal is
  // compared in the same process that mints it, with no trusted-header hop between the check
  // and the value being checked.
  //
  // Registered inside this module rather than as its own, for the `app.use` two lines above:
  // Express matches that session gate on the `/api/attachments` prefix AND every subpath, so
  // this route is covered by the same mount that covers the upload it reads back. A separate
  // module would have to re-mount the same guard, which is a second thing to keep in sync.
  registerAdminChatAttachmentReadRoute({ app, deps: { uploadDirectory: routeDeps.siteStoragePaths.chatAttachmentsDir } });

  // The MCP-UI confirmation redemption endpoint (ADR-053 Decision 3) — see
  // `proxyMcpUiToolCall`'s own doc. Session-gated like every route above; distinct from
  // `/api/delegated-tool-calls`, which is intentionally NOT mounted in this module at all (see
  // this file's header) and whose trust boundary this endpoint does not reuse or widen.
  app.use(MCP_UI_TOOL_CALLS_PATH, requireAdminSession(routeDeps));
  app.post(MCP_UI_TOOL_CALLS_PATH, (req: Request, res: Response, next: NextFunction) => {
    proxyMcpUiToolCall(req, res, byokSurfaceExchanges, daemon).catch(next);
  });

  // A2UI's own inbound endpoint (`a2ui-actions-route.ts`) — BYOK store first, then the daemon;
  // see `proxyA2uiAction`'s doc. No allowlist: there is no `toolName` on an A2UI action (the
  // daemon-side route has none either — A2UI has no execution surface to allowlist).
  app.use(A2UI_ACTIONS_PATH, requireAdminSession(routeDeps));
  app.post(A2UI_ACTIONS_PATH, (req: Request, res: Response, next: NextFunction) => {
    proxyA2uiAction(req, res, byokSurfaceExchanges, daemon).catch(next);
  });
}

/**
 * @param byokSurfaceExchanges - The SAME `SurfaceExchangeStore` `modules/assistant-byok.ts`'s tool
 * surface was composed with (`AdminCommandSurface.surfaceExchanges`), built once by `app.ts` and passed
 * to both modules. Required, not defaulted: a locally-constructed fallback here would silently
 * diverge from the BYOK module's own store the first time someone forgot to thread it through, and
 * every confirmation would 404/409 against an exchange this store never opened.
 */
export function createAssistantModule(
  { routeDeps, byokSurfaceExchanges }: { routeDeps: AssistantRouteDeps; byokSurfaceExchanges: SurfaceExchangeStore },
  { approvals }: { approvals?: StopSettlesApprovals } = {},
): ServerModuleHandle {
  // Every proxied daemon call is an outbound span under the admin request that caused it.
  const daemon: DaemonCallOptions = { observability: routeDeps.observability, ensureReady: routeDeps.assistantDaemonDemand?.ensureReady };
  // Each host owns its cache for its lifetime; unrelated applications cannot share a model slot.
  const liveModels = createLiveModelDiscovery({
    resolveCredential: input => resolveExecutionCredential({
      deps: { repo: routeDeps.adminExecutionCredentialRepo, sealer: routeDeps.siteAssistantSecretSealer }, input,
    }),
    defaultBaseUrl: VENDOR_API_BASE_URLS.anthropic,
    clock: routeDeps.clock,
    discover: (required) => fetchLiveClaudeModels({ ...required, warn: (message) => console.warn(`[assistant] ${message}`) }),
  });
  return {
    name: "assistant",
    registerRoutes: ({ app }, _options = {}) => {
      const mount: AssistantMountContext = { app, routeDeps, daemon, liveModels, byokSurfaceExchanges, ...(approvals ? { approvals } : {}) };
      mountRunRoutes(mount);
      mountAgentAndToolRoutes(mount);
      mountFrontendSessionRoutes(mount);
      mountAttachmentAndActionRoutes(mount);
    },
  };
}
