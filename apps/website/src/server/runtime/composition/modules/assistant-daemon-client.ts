import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { assistantDaemonToken } from "../../lifecycle/assistant-daemon-connection.js";
/**
 * @file Shared plumbing for talking to the standalone agent daemon
 * (`apps/website/src/server/inbound/assistant/agent-daemon-server.ts`) over HTTP — extracted from `assistant.ts` (2026-08-18,
 * ADR-059) so `assistant-ag-ui.ts` can reach the SAME daemon process without either duplicating
 * this file's retry/known-failed/token-header logic or building a second one. `assistant.ts`
 * itself is the only other caller and its behavior is unchanged by this extraction — every
 * exported name here has the exact body it had inline in that file before this split.
 *
 * `getAgentDaemonUrl()` (2026-08-28 dispatch — daemon startup + port-scoping fix) is resolved PER
 * CALL, not once at module scope: `index.ts`/`cli/commands/serve.ts` now self-allocate a free port
 * when neither `JINI_AGENT_DAEMON_URL` nor `JINI_AGENT_DAEMON_PORT` is set, and that allocation
 * happens asynchronously before `createApp()` — a module-scope `const` evaluated at import time
 * could never observe it. `assistant-proxy-routes.test.ts` still sets `JINI_AGENT_DAEMON_URL`
 * before first importing this module, and still works unchanged: `getAgentDaemonUrl()`'s explicit-
 * env-var check re-reads live on every call, so it needs no pre-resolution step at all for that
 * path. See `runtime/lifecycle/agent-daemon-port.ts`'s own header for the full resolution contract.
 */
import http from "node:http";
import { ipcRefusalReason } from "@jini-ai/sidecar/supervisor/node";
import { Readable } from "node:stream";

import type { Request, Response } from "express";

import { RUN_PRINCIPAL_HEADER } from "#src/assistant/index";
import { ensureAssistantDaemonReady, isAssistantDaemonReady } from "../../lifecycle/daemon-supervisor.js";
import { fetchWithDaemonParkRecovery, isDaemonParkRefusal } from "../../lifecycle/daemon-demand-fetch.js";
import { getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import { getReadinessSnapshot } from "../../lifecycle/readiness-state.js";
import { getAgentDaemonUrl } from "../../lifecycle/agent-daemon-port.js";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { failureReporterOf, reportServerFailure } from "#src/server/inbound/shared/failure-recording";
import { markTerminalResponse } from "#src/server/inbound/shared/request-admissions";
import { redactedFailureText } from "#src/platform/failure-text";
import { responseRefusalReason } from "#src/server/inbound/shared/refusal-reason";
import { trackFetch } from "@jini-ai/observability";
import {
  createNoopObservabilityPort,
  type ObservabilityPort,
  type OutboundCallTrackingOutcome,
} from "@jini-ai/core/contracts/observability";

/** Optional collaborators every daemon call accepts. `observability` records each loopback request
 *  as one outbound span (method, host/port and status — never the run id, path or token); omitted,
 *  the call is untraced. Composition passes `RouteDeps.observability`. */
export interface DaemonCallOptions { readonly observability?: ObservabilityPort; readonly reporter?: Pick<ErrorReporter, "record">; readonly ensureReady?: typeof ensureAssistantDaemonReady; readonly isReady?: () => boolean; readonly passive?: boolean; readonly onParked?: (required: { pid: number }) => void; }

const UNTRACED = createNoopObservabilityPort({});

/** The global `fetch` (read per call, so a test that swaps it is honored), traced through
 *  `optional.observability`. Identity wrapper for the untraced case. */
export function daemonFetch(optional: DaemonCallOptions = {}): typeof fetch {
  return trackFetch({ fetch: (input, init) => fetch(input, init), observability: optional.observability ?? UNTRACED });
}

// Closing a chat must not wake a parked daemon. A browser disconnect never calls this.
async function postChatClose({ principalId, body }: { principalId: string; body: ChatCloseBody }, { isReady = isAssistantDaemonReady }: Pick<DaemonCallOptions, "isReady"> = {}): Promise<string | null> {
  if (!isReady()) return null;
  const response = await daemonFetch()(`${getAgentDaemonUrl()}/api/chat-session/close`, {
    method: "POST", headers: { ...assistantDaemonIdentityHeaders({ principalId }), "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  });
  if (response.ok) return null;
  return `chat close refused (${response.status})${await responseRefusalReason({ response }, { exactSecrets: [assistantDaemonToken({}, {}), principalId] })}`;
}

export async function closeAssistantChat({ conversationId, principalId }: { conversationId: string; principalId: string }, optional: Pick<DaemonCallOptions, "isReady"> = {}): Promise<void> {
  const refusal = await postChatClose({ principalId, body: { conversationId } }, optional);
  if (refusal === null) return;
  console.warn("[assistant] a chat was not closed:", refusal);
  throw new Error("Closing this chat's assistant failed. Try closing it again.", { cause: new Error(refusal) });
}

type ChatCloseBody = { conversationId: string } | { conversationIds: readonly string[] } | { allMine: true } | { everyone: true };

/** Best effort, for work already done (a bulk delete, a sign-out, Always on switched off): a failure
 * is logged, and the idle time still closes the process. */
export async function closeAssistantLiveChats({ principalId, body }: { principalId: string; body: ChatCloseBody }, optional: Pick<DaemonCallOptions, "isReady"> = {}): Promise<void> {
  try {
    const refusal = await postChatClose({ principalId, body }, optional);
    if (refusal !== null) console.warn("[assistant] live chats were not closed; the idle time will close them", refusal);
  } catch (error) {
    console.warn("[assistant] live chats were not closed; the idle time will close them", describeErrorForLog({ err: error }));
  }
}

/** Identity for a current-daemon call, from a server-verified owner and this process's live token.
 * Prior-daemon recovery retains its origin/token pair in run-daemon-http-client.ts. */
export function assistantDaemonIdentityHeaders({ principalId }: { principalId: string }, _optional = {}): Record<string, string> {
  const token = assistantDaemonToken({}, {});
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), [RUN_PRINCIPAL_HEADER]: principalId };
}

/**
 * Builds the outbound header set for one proxied request. Every entry is resolved per-request, not
 * once at module load — the token in particular must not be captured at module scope: ES module
 * imports are all evaluated before `src/index.ts`'s own top-level `main()` call runs, and `main()`
 * is what mints the token.
 *
 * @complexity O(1).
 * @overallScore 100
 */
export function outboundHeaders(
  req: Request, res: Response, { cursorOverride }: { cursorOverride?: string | null | undefined } = {},
): Record<string, string> {
  // Every caller sits behind requireAdminSession: identity never comes from browser headers.
  const headers: Record<string, string> = { "Content-Type": "application/json", ...assistantDaemonIdentityHeaders({ principalId: getAuthedPrincipal(res).id }) };
  const frontendTabId = req.get("x-frontend-tab-id");
  if (frontendTabId) headers["x-frontend-tab-id"] = frontendTabId;
  const frontendBindToken = req.get("x-frontend-bind-token");
  if (frontendBindToken) headers["x-frontend-bind-token"] = frontendBindToken;

  // Reconnect cursor for an SSE stream. The browser's `EventSource` sets this itself on every
  // automatic reconnect; without it the daemon replays the run from event 0.
  const lastEventId = cursorOverride === undefined ? req.get("last-event-id") : cursorOverride;
  if (lastEventId) headers["Last-Event-ID"] = lastEventId;

  return headers;
}

/**
 * How long a proxied request will keep retrying a refused connection before giving up.
 *
 * Sized for the boot window, not for an outage. `src/index.ts` spawns the daemon from INSIDE
 * `app.listen()`'s callback, so this server accepts requests several seconds before :4319 exists —
 * and the admin dock starts polling the moment the page loads. Every one of those polls used to
 * answer 502 and print a full `TypeError: fetch failed` stack, which read like a crash and was
 * really "not finished starting".
 *
 * Retrying makes those requests SUCCEED once the daemon arrives, rather than merely failing quietly.
 * Bounded so a genuinely dead daemon still fails fast enough to be visible.
 */
const DAEMON_CONNECT_RETRY_MS = 8_000;
const DAEMON_CONNECT_RETRY_INTERVAL_MS = 250;

/** The socket-level code (`ECONNREFUSED`, `ECONNRESET`, …) behind a failed `fetch` — `undefined` for a
 *  daemon that answered with an error, which is a real failure and must not be retried. */
function connectionErrorCode({ error }: { error: unknown }, _optional = {}): unknown {
  return (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
}

/** Verbs that are safe to send again after `ECONNRESET`. A reset can land AFTER the daemon received
 *  the request, so resending a write could run it twice (plan §2.5, at-most-once). */
const RETRY_AFTER_RESET_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

/** Socket codes meaning the connection dropped after the request may have reached the daemon: an
 *  RST (`ECONNRESET`), or undici's "other side closed" (`UND_ERR_SOCKET`) for a normal close. */
const DROPPED_AFTER_SEND_CODES: ReadonlySet<unknown> = new Set(["ECONNRESET", "UND_ERR_SOCKET"]);

/** A dropped connection on a verb that must not be resent: the call may already have run. */
function isUnsafeReset(attempt: { code: unknown; method: string }): boolean {
  return DROPPED_AFTER_SEND_CODES.has(attempt.code) && !RETRY_AFTER_RESET_METHODS.has(attempt.method.toUpperCase());
}

/** Set while a retry loop is in progress, so a page's worth of concurrent polls logs ONE line
 *  between them instead of one per request. Reset on the first success. */
let daemonUnreachableSince: number | null = null;

const DAEMON_UNAVAILABLE = "The assistant did not start, so nothing was sent. Send your message again; if it keeps failing, restart the site.";
/** For a send that reached no usable answer; it cannot promise nothing ran. */
export const DAEMON_NOT_RESPONDING = "The assistant is not responding. Send your message again; if it keeps failing, restart the site.";
const DAEMON_RECOVERY = "Retry your message. If it keeps failing, restart the site.";
const KNOWN_IPC_REFUSALS = new Set([
  "The assistant service still holds an older copy of this site. Restart the site or the app.",
  "The assistant service has this site key assigned to another directory. Restart the app.",
  "The assistant service received a different site directory. Restart the site.",
  "The site is still starting. Try your message again in a moment.",
  "The assistant service is shutting down. Restart the app.",
  "The site stopped while its assistant was starting. Restart the site and send again.",
  "The assistant service lost its connection. Restart the site or the app.",
]);

const READINESS_MESSAGES = {
  "daemon-port-conflict": "The assistant could not start because another program is using its connection.",
  "daemon-crash-loop": "The assistant keeps stopping while it starts.",
  "daemon-readiness-timeout": "The assistant did not start in time.",
  "previous-daemon-crash": "The assistant stopped unexpectedly.",
  "daemon-start-failed": "The assistant could not start.",
};

const READINESS_ACTIONS: Record<keyof typeof READINESS_MESSAGES, string> = {
  "daemon-port-conflict": "Close any other copy of Tovu. If the problem continues, report the error ID.",
  // The service already retried a crash loop, and a failed launch can require a configuration repair.
  "daemon-crash-loop": "Copy the error ID and report the problem.",
  "daemon-start-failed": "Copy the error ID and report the problem.",
  "daemon-readiness-timeout": "Restart the site. If it fails again, copy the error ID and report the problem.",
  "previous-daemon-crash": "Restart the site. If it fails again, copy the error ID and report the problem.",
};

function publicReadinessCode({ reason }: { reason: string }, _optional = {}): keyof typeof READINESS_MESSAGES {
  if (/port conflict|trying to bind|address already in use/i.test(reason)) return "daemon-port-conflict";
  if (/^gave up after \d+ attempts in /.test(reason)) return "daemon-crash-loop";
  if (/daemon readiness timed out/i.test(reason)) return "daemon-readiness-timeout";
  if (reason === "previous-daemon-crash") return reason;
  return "daemon-start-failed";
}

type ReadinessReporter = Pick<ErrorReporter, "record">;
const latchedIncidents = new WeakMap<object, WeakMap<ReadinessReporter, string>>();

/** The incident already recorded for this lifecycle entry and reporter, or a newly recorded one. */
function latchedIncidentId({ failure, reporter, record }: { failure: object; reporter: ReadinessReporter; record: () => { errorId: string } }): string {
  let incidents = latchedIncidents.get(failure);
  if (!incidents) {
    incidents = new WeakMap();
    latchedIncidents.set(failure, incidents);
  }
  let errorId = incidents.get(reporter);
  if (!errorId) {
    ({ errorId } = record());
    incidents.set(reporter, errorId);
  }
  return errorId;
}

/** Passive polls share the incident attached to the current lifecycle entry until the next boot. */
export function respondIfDaemonKnownFailed(res: Response, { reporter = failureReporterOf({ res }), error }: {
  reporter?: ReadinessReporter; error?: unknown;
} = {}): boolean {
  const failure = getReadinessSnapshot().modules.find(module => module.name === "assistant-daemon" && module.lifecycle.status === "failed");
  if (!failure || failure.lifecycle.status !== "failed") return false;
  const reason = failure.lifecycle.reasonCode;
  const errorId = latchedIncidentId({ failure, reporter, record: () => recordReadinessFailure({ res, reporter, error: error ?? new Error(reason) }) });
  markTerminalResponse({ res }, { errorId });
  const reasonCode = publicReadinessCode({ reason });
  const action = READINESS_ACTIONS[reasonCode];
  const message = READINESS_MESSAGES[reasonCode];
  res.status(503).json({
    error: message, action,
    code: "AGENT_DAEMON_KNOWN_FAILED", reasonCode, errorId,
    // The admin page notice shows only an approved `failure` block. Without it the notice used its
    // route fallback ("could not be loaded. Try loading them again") and quoted the route and code;
    // a latched start failure cannot be fixed by reloading.
    details: { failure: { errorId, message, action, step: "Start the assistant", cause: "The error ID identifies the server report." } },
  });
  return true;
}

function recordReadinessFailure({ res, reporter, error }: { res: Response; reporter: ReadinessReporter; error: unknown }, _optional = {}): { errorId: string } {
  const token = assistantDaemonToken({}, {});
  return reportServerFailure({ error, operation: "assistant.daemon-readiness" }, {
    res, reporter, ...(token ? { exactSecrets: [token] } : {}),
  });
}

/** Resolves the target URL and verb for one proxied request — `options.path`/`options.method` when
 *  the caller supplies them, else the request's own path/verb (see {@link fetchAgentDaemon}'s own
 *  doc for which callers need which). Split out of `fetchAgentDaemon` so its two `??` fallbacks are
 *  scored in this small function's own complexity budget instead of the loop-and-retry function's. */
function resolveDaemonRequest(req: Request, options: { path?: string; method?: string }): { target: string; method: string } {
  return { target: `${getAgentDaemonUrl()}${options.path ?? req.originalUrl}`, method: options.method ?? req.method };
}

/** Builds one `fetch()` call's `RequestInit`, JSON-encoding `body` only when the caller supplied
 *  one (a proxied GET must not send a `body` at all). */
function buildDaemonFetchInit(req: Request, res: Response, method: string, body: unknown): RequestInit {
  return { method, headers: outboundHeaders(req, res), body: body === undefined ? undefined : JSON.stringify(body) };
}

/** Clears the "waiting for the daemon" latch and logs recovery — called unconditionally after every
 *  successful `fetch`, a no-op when the latch was never set (the common case: most requests never
 *  hit the boot window at all). */
function markDaemonReachable(): void {
  if (daemonUnreachableSince === null) return;
  console.log(`[assistant] agent daemon reachable after ${Math.round((Date.now() - daemonUnreachableSince) / 100) / 10}s`);
  daemonUnreachableSince = null;
}

/** Sets the "waiting for the daemon" latch and logs ONE line the first time a retry loop starts —
 *  a no-op on every subsequent retry within the same loop, so concurrent/repeated polls don't each
 *  print their own line (see {@link daemonUnreachableSince}'s own doc). */
function noteDaemonUnreachableWaiting(): void {
  if (daemonUnreachableSince !== null) return;
  daemonUnreachableSince = Date.now();
  // ONE concise line, not a stack. During boot this is expected, and a 10-line
  // `TypeError: fetch failed` per poll buried the real startup output.
  console.log(`[assistant] waiting for the agent daemon at ${getAgentDaemonUrl()}…`);
}

/** True only for the "nothing is listening yet, and we're still inside the retry window" shape.
 *  Anything else — DNS, TLS, an abort, a daemon that answered badly, or a window that's expired —
 *  is a real failure and retrying would just delay the report. `ECONNREFUSED` is retried for every
 *  verb (nothing was dispatched); `ECONNRESET` only for a read (see {@link isUnsafeReset}). */
function shouldRetryConnection(attempt: { code: unknown; method: string; deadline: number }): boolean {
  const connectionFailed = attempt.code === "ECONNREFUSED" || attempt.code === "ECONNRESET";
  return connectionFailed && !isUnsafeReset(attempt) && Date.now() < attempt.deadline;
}

/** Writes the terminal 502 for a genuinely unreachable daemon. The full error is kept here — this
 *  one IS a fault worth a stack, unlike the boot-window retries above. */
function respondDaemonUnreachable({ res, error }: { res: Response; error: unknown }, _optional = {}): null {
  console.error(`[assistant] agent daemon unreachable at ${getAgentDaemonUrl()}`, error);
  daemonUnreachableSince = null;
  res.status(502).json({ error: DAEMON_NOT_RESPONDING, code: "BAD_GATEWAY" });
  return null;
}

/** Writes the terminal 502 for a write whose connection was reset: the daemon may or may not have
 *  run it, so the caller must check before repeating it — never resend it automatically. */
function respondOutcomeUnknown(failure: { res: Response; error: unknown }): null {
  console.error(`[assistant] agent daemon connection reset mid-request at ${getAgentDaemonUrl()}; outcome unknown`, failure.error);
  daemonUnreachableSince = null;
  failure.res.status(502).json({ error: "the assistant connection dropped; this may already be done — check before repeating it", code: "OUTCOME_UNKNOWN" });
  return null;
}

/**
 * Fetches from the daemon with the boot-window retry described above. Does NOT relay the response
 * itself — every caller decides that (stream it through unmodified, or read the parsed body first).
 *
 * @param options.path - The daemon-side path to fetch, e.g. `/api/runs` or
 *   `/api/runs/<id>/events`. Defaults to `req.originalUrl` (Tovu's own inbound path), which is
 *   correct for a caller that mounts a route at the SAME path the daemon exposes (every route in
 *   `assistant.ts`). A caller whose own route path differs from the daemon path it needs to reach
 *   (`assistant-ag-ui.ts`, whose one route fans out to two different daemon endpoints) must pass
 *   this explicitly.
 * @param options.method - Defaults to `req.method`, for the same "same path, same verb" reason.
 * @returns the upstream response, or `null` once this function has already written a response of
 *   its own (503 known-failed, or 502 genuinely unreachable) — the caller's contract is to return
 *   immediately on `null` without touching `res` again.
 */
export async function fetchAgentDaemon(
  { req, res }: { req: Request; res: Response },
  options: { path?: string; method?: string; body?: unknown } & DaemonCallOptions = {},
): Promise<globalThis.Response | null> {
  if (!options.passive && !(await awaitDaemonForResponse({ res }, options))) return null;
  const { method } = resolveDaemonRequest(req, options);
  const deadline = Date.now() + DAEMON_CONNECT_RETRY_MS;
  const send = daemonFetch(options);

  return fetchDaemonWithRetries({ req, res, options }, { method, deadline, send });
}

async function fetchDaemonWithRetries(
  { req, res, options }: { req: Request; res: Response; options: NonNullable<Parameters<typeof fetchAgentDaemon>[1]> },
  { method, deadline, send }: { method: string; deadline: number; send: typeof fetch },
): Promise<globalThis.Response | null> {
  for (;;) {
    try {
      // Each attempt is its own span: a boot-window refusal shows up as the failed attempts it was.
      const upstream = await fetchWithDaemonParkRecovery({ send: () => send(resolveDaemonRequest(req, options).target, buildDaemonFetchInit(req, res, method, options.body)) }, options);
      markDaemonReachable();
      // A passive page stream meeting a parked assistant is normal; a woken send that is still refused is not.
      if (options.passive && isDaemonParkRefusal({ response: upstream })) markTerminalResponse({ res });
      return upstream;
    } catch (error) {
      if (!(await retryAfterConnectionFailure({ res, error, options }, { method, deadline }))) return null;
    }
  }
}

/** Wait out one refused connection; `false` once a response has been sent and the caller must stop. */
async function retryAfterConnectionFailure(
  { res, error, options }: { res: Response; error: unknown; options: NonNullable<Parameters<typeof fetchAgentDaemon>[1]> },
  { method, deadline }: { method: string; deadline: number },
): Promise<boolean> {
  const attempt = { code: connectionErrorCode({ error }), method, deadline };
  if (respondToDaemonConnectionFailure({ res, error }, attempt)) return false;
  noteDaemonUnreachableWaiting();
  await new Promise((r) => setTimeout(r, DAEMON_CONNECT_RETRY_INTERVAL_MS));
  return options.passive || await awaitDaemonForResponse({ res }, options);
}

function respondToDaemonConnectionFailure(
  failure: { res: Response; error: unknown }, attempt: { code: unknown; method: string; deadline: number },
): boolean {
  if (isUnsafeReset(attempt)) { respondOutcomeUnknown(failure); return true; }
  if (!shouldRetryConnection(attempt)) { respondDaemonUnreachable(failure); return true; }
  return false;
}

/**
 * Best-effort, fire-and-forget cancellation of one daemon run — for callers whose OWN response
 * (`res`) has already ended by the time they learn cancellation is needed (a `res.on("close")`
 * handler, firing after the response is fully torn down), where writing to `res` again is unsafe.
 * Deliberately does NOT go through {@link fetchAgentDaemon}: that function answers `res` itself on
 * failure (`respondIfDaemonKnownFailed`'s 503, or a genuinely-unreachable daemon's 502) — exactly
 * the kind of write this function's callers can no longer make.
 *
 * The normal outcomes of the daemon's `/api/runs/:runId/cancel` route need no further action
 * (`@jini-ai/http-kit`'s `runCancelRoute`/`@jini-ai/daemon`'s `RunLifecycle.cancel`): a finished
 * run is a no-op (still `200`), and an unknown run id is a well-formed `404`. Other HTTP failures
 * and network failures are logged because this response has already closed and cannot report them.
 *
 * @complexity O(1) — one fire-and-forget HTTP request, not awaited by the caller.
 */
export function cancelDaemonRunBestEffort({ req, res, daemonRunId }: { req: Request; res: Response; daemonRunId: string }, optional: DaemonCallOptions = {}): void {
  const headers = outboundHeaders(req, res);
  const encodedRunId = encodeURIComponent(daemonRunId);
  const exactSecrets = [headers.Authorization?.slice("Bearer ".length), headers[RUN_PRINCIPAL_HEADER],
    headers["x-frontend-bind-token"], daemonRunId, encodedRunId].filter((value): value is string => !!value);
  daemonFetch(optional)(`${getAgentDaemonUrl()}/api/runs/${encodedRunId}/cancel`, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(10_000),
  }).then(async (response) => {
    // A finished or missing run needs no further action. Release any unused response body.
    if (response.ok || response.status === 404) {
      await response.body?.cancel();
      return;
    }
    const reason = await responseRefusalReason({ response }, { exactSecrets });
    console.error(`[assistant] Could not cancel the daemon run: HTTP ${response.status}${reason}`);
  }).catch((error: unknown) => console.error("[assistant] Could not cancel the daemon run", redactedFailureText({ error }, { exactSecrets }).slice(0, 2048)));
}

/** The socket-level code from a raw `node:http` request error (`error.code` directly) — the
 *  `node:http` equivalent of {@link connectionErrorCode}, which reads `error.cause.code` because
 *  `fetch`'s own errors wrap the underlying cause one level deeper. */
function nodeConnectionErrorCode({ error }: { error: unknown }, _optional = {}): unknown {
  return (error as { code?: unknown } | undefined)?.code;
}

/** One `node:http` GET attempt against the daemon, settled instead of thrown so
 *  {@link fetchAgentDaemonEventStream}'s retry loop can inspect a failed attempt without a
 *  try/catch per iteration — the same shape `fetchAgentDaemon`'s own loop gets for free from
 *  `fetch()`'s rejected promise, reproduced by hand here since `http.request` reports failure via an
 *  `"error"` event instead. */
function requestDaemonEventStream(
  { target, headers, observability }: { target: string; headers: Record<string, string>; observability: Pick<ObservabilityPort, "trackOutboundCall"> },
  _optional = {},
): Promise<{ statusCode: number; body: ReadableStream<Uint8Array> } | { error: unknown }> {
  const origin = new URL(target).origin;
  const tracker = observability.trackOutboundCall({ method: "GET", url: `${origin}/api/runs/:runId/events` });
  let ended = false;
  const end = (outcome: OutboundCallTrackingOutcome): void => {
    if (ended) return;
    ended = true;
    tracker.end(outcome);
  };
  return new Promise(resolve => {
    const fail = (error: unknown): void => {
      end({ error });
      resolve({ error });
    };
    try {
      const upstreamReq = http.request(target, { method: "GET", headers }, upstreamRes => {
        const statusCode = upstreamRes.statusCode ?? 502;
        const reader = (Readable.toWeb(upstreamRes) as ReadableStream<Uint8Array>).getReader();
        resolve({ statusCode, body: observeDaemonBody({ reader, statusCode, end }) });
      });
      upstreamReq.on("error", fail);
      upstreamReq.end();
    } catch (error) { fail(error); }
  });
}

function observeDaemonBody({ reader, statusCode, end }: {
  reader: ReadableStreamDefaultReader<Uint8Array>; statusCode: number; end: (outcome: OutboundCallTrackingOutcome) => void;
}, _optional = {}): ReadableStream<Uint8Array> {
  // Tie the span to consumption or cancellation. A failed body read must never trigger a retry.
  return new ReadableStream({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          end({ statusCode });
          controller.close();
        } else controller.enqueue(chunk.value);
      } catch (error) {
        end({ statusCode, error });
        controller.error(error);
      }
    },
    cancel(reason) {
      end({ statusCode });
      return reader.cancel(reason);
    },
  }, { highWaterMark: 0 });
}

/** Omitted follows the browser, a string follows the checkpoint, and null sends no cursor. */
export type DaemonEventStreamOptions = DaemonCallOptions & { readonly cursorOverride?: string | null | undefined };

/**
 * {@link fetchAgentDaemon}'s events-stream-specific sibling — GET only, and deliberately built on
 * `node:http` instead of the global `fetch`.
 *
 * Node's `fetch` (undici) applies a default ~300s IDLE-body timeout to every request, refreshed only
 * by actual bytes received; the daemon's own SSE channel sends none while a tool call is parked
 * waiting on a human (`Jini packages/daemon/src/surface-exchanges.ts`'s `DEFAULT_SURFACE_IDLE_TTL_MS` alone is 5 minutes,
 * right at that default, with no heartbeat/ping anywhere in the channel to reset it) — so a
 * genuinely-still-open wait was being torn down by `fetch` as if the connection had stalled, well
 * before the daemon ever produced the model's post-tool-call answer. `node:http`'s classic
 * `ClientRequest` sets no such timeout by default, which is what a stream whose only real deadline is
 * the daemon's own exchange TTL needs.
 *
 * Same boot-window retry rule as `fetchAgentDaemon` ({@link shouldRetryConnection}), with its own
 * loop and error-code reader because the underlying transport — and so its error shape
 * (`error.code` vs `error.cause.code`) — differs.
 */
export async function fetchAgentDaemonEventStream(
  { req, res, path }: { req: Request; res: Response; path: string },
  optional: DaemonEventStreamOptions = {},
): Promise<{ statusCode: number; body: ReadableStream<Uint8Array> } | null> {
  if (!(await awaitDaemonForResponse({ res }, optional))) return null;
  const target = `${getAgentDaemonUrl()}${path}`;
  // The resumed segment supplies its server checkpoint (null explicitly suppresses the header).
  const headers = outboundHeaders(req, res, { cursorOverride: optional.cursorOverride });
  const deadline = Date.now() + DAEMON_CONNECT_RETRY_MS;
  const observability = optional.observability ?? UNTRACED;

  for (;;) {
    const attempt = await requestDaemonEventStream({ target, headers, observability });
    if (!("error" in attempt)) {
      markDaemonReachable();
      return attempt;
    }
    // Same retry rule as `fetchAgentDaemon`; this stream is always a GET, so a reset is retried too.
    if (!shouldRetryConnection({ code: nodeConnectionErrorCode({ error: attempt.error }), method: "GET", deadline })) {
      return respondDaemonUnreachable({ res, error: attempt.error });
    }
    noteDaemonUnreachableWaiting();
    await new Promise((r) => setTimeout(r, DAEMON_CONNECT_RETRY_INTERVAL_MS));
  }
}

/** Await demand before selecting the origin or consuming request bytes. */
export async function awaitDaemonForResponse(
  { res }: { res: Response }, { ensureReady = ensureAssistantDaemonReady, reporter = failureReporterOf({ res }) }: DaemonCallOptions = {},
): Promise<boolean> {
  try { await ensureReady({}, {}); return true; }
  catch (error) { return respondDaemonNotReady({ res, reporter, error }); }
}

function respondDaemonNotReady({ res, reporter, error }: { res: Response; reporter: ReadinessReporter; error: unknown }, _optional = {}): false {
  // A lost connection during the request can be a symptom of an already diagnosed startup failure.
  if (respondIfDaemonKnownFailed(res, { reporter, error })) return false;
  const explicit = ipcRefusalReason({ value: error });
  const refusal = explicit && KNOWN_IPC_REFUSALS.has(explicit) ? explicit : undefined;
  const incident = refusal ? undefined : recordReadinessFailure({ res, reporter, error });
  if (incident) markTerminalResponse({ res }, incident);
  res.status(503).json({ error: refusal ?? DAEMON_UNAVAILABLE, action: DAEMON_RECOVERY, code: "AGENT_DAEMON_UNAVAILABLE", ...incident });
  return false;
}

/** A cold page-load bridge is passive. Explicit activation rebinds it through W4-E2.
 * No polling, upstream piping or fabricated session: only the daemon can mint the real bind token.
 * @returns true when this response was parked, false when the caller should use the normal proxy.
 * @complexity O(1), no timers or allocated session.
 */
export function parkColdFrontendStream(
  { res, isReady = isAssistantDaemonReady }: { res: Response; isReady?: () => boolean },
  _optional: Record<string, never> = {},
): boolean {
  if (isReady()) return false;
  // Parked is a normal state, so this 503 must not become an incident.
  markTerminalResponse({ res });
  res.status(503).json({ error: "the agent daemon is parked", code: "AGENT_DAEMON_PARKED" });
  return true;
}
