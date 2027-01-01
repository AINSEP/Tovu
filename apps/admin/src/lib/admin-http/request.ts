import { shouldRetryAfterReconnect } from "@jini-ai/admin/browser/server-reconnect";
import { decodeApiError } from "@jini-ai/protocol";
import { redactPageMessage, redactSecretShapes } from "@tovu/contracts/secret-redaction";
import { createAdminHttp } from "@jini-ai/admin/shell/lib/admin-http/request";
import { AdminApiError } from "@jini-ai/core/admin-runtime";
import type { AdminHttpOptions } from "@jini-ai/core/admin-runtime";

import { adminFailureChannel, isPageWideFailure, publishAdminFailure, reportReadFailure } from "../admin-failure-channel";
import { isPageUnloading } from "@jini-ai/admin/shell/lib/page-lifecycle";
import { serverReconnect } from "../server-reconnect";
import { errorIdOfBody, withNextAction } from "./next-action";
import { UPSTREAM_REFUSED_HEADER, UPSTREAM_REFUSED_VALUE } from "../../../dev-proxy-delivery-proof";
import { BASE } from "@jini-ai/admin/shell/lib/admin-http/config";


export class ApiError extends Error {
  readonly status: number;
  /** Canonical error `code` from the response body (`FORBIDDEN`, `GRANT_EXCEEDS_ISSUER`,
   * `VALIDATION_ERROR`, `RESOURCE_CONFLICT`, ...) when the server sent one — SPEC-006 errors.spec.md. */
  readonly code?: string;
  /** Raw parsed JSON error body, when present — lets a caller read route-specific fields beyond
   * `code`/`message` (e.g. the comments moderation routes' 409 `currentVersion`, SPEC-036 REQ-07)
   * without a bespoke `ApiError` subclass per route. */
  readonly body?: Record<string, unknown>;
  constructor({ message, status }: { message: string; status: number }, { code, body }: { code?: string; body?: Record<string, unknown> } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** Jini recognizes its own error class; preserve the host's decoded fields and rethrow anything else. */
export function toAdminApiError({ error }: { error: unknown }, _optional: Record<string, never> = {}): never {
  if (error instanceof ApiError) throw new AdminApiError({ message: error.message, status: error.status }, { code: error.code, body: error.body });
  throw error;
}

/**
 * `ApiError.code` for "no Tovu API answered this request" — client-synthesized, not a server code
 * (the server never sent one, which is the whole point). Lets a screen branch on the condition
 * without string-matching the operator copy below.
 */
export const API_UNREACHABLE_CODE = "API_UNREACHABLE";

/**
 * `ApiError.code` for "no response arrived within {@link DEFAULT_REQUEST_TIMEOUT_MS}" —
 * client-synthesized, like {@link API_UNREACHABLE_CODE} above, for the sibling failure mode that
 * code cannot cover: `fetch` only rejects when the origin itself refuses the connection. It does
 * NOT reject when the origin is reachable but the browser has no free connection to send the
 * request on at all — every open admin tab keeps one `EventSource` connection to
 * `.../settings/events` open for its entire life (`lib/settings-events.ts`, "deliberately not
 * closed"), and this app is served over plain HTTP/1.1 in both dev and production, where Chrome caps
 * concurrent connections to one origin at 6. Enough long-lived tabs/streams against the same origin
 * exhausts that budget, and any OTHER request — reachable server, correct auth, nothing wrong with
 * either side — then queues in the browser forever with no error to catch (live-found 2026-08-17: the
 * Themes screen's `getPresentation()` call hung indefinitely with no server-side activity and no
 * client-side rejection). Bounding every request here converts that silent, permanent hang into a
 * visible, retriable one.
 */
export const REQUEST_TIMEOUT_CODE = "REQUEST_TIMEOUT";

/** How long a request may go unanswered before {@link fetchOrThrowUnreachable} gives up on it.
 *  Ordinary calls are CRUD round trips of tens of milliseconds locally, and static export/publish is
 *  start/poll, so 60s is far beyond any healthy answer while still short of "hangs forever".
 *  Uploads are the exception: see {@link UPLOAD_BODY_BYTES}. */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** A body over this is an upload and gets no deadline: `fetch` reports no upload progress, so a
 *  fixed one cuts off a large file on a slow link while its bytes are still moving. Sized by the
 *  body rather than by caller so uploads bound inside `@jini-ai` screens are covered too. */
const UPLOAD_BODY_BYTES = 1024 * 1024;

/** Deadlines this client made itself: an upload drops ours, never a caller's own signal. */
const ownDeadlines = new WeakSet<AbortSignal>();

/** @complexity O(1): a Blob's size or a string's length, neither copied. */
function withoutUploadDeadline({ init }: { init: RequestInit }, _optional: Record<string, never> = {}): RequestInit {
  const { body, signal } = init;
  const bytes = body instanceof Blob ? body.size : typeof body === "string" ? body.length : 0;
  return bytes > UPLOAD_BODY_BYTES && signal && ownDeadlines.has(signal) ? { ...init, signal: null } : init;
}

function timeoutApiMessage({ ms }: { ms: number }): string {
  return `The Tovu API did not respond within ${ms / 1000}s — the browser may be out of free connections for this origin (try closing other admin tabs) or the server is unresponsive`;
}

/**
 * Operator copy for a request that never reached a Tovu API able to answer it.
 *
 * Replaces the old `request failed (500)`, which cost a real debugging hour on 2026-08-06: a bare
 * status *asserts a server exists and returned a server error*, so the operator reads it as "the
 * API crashed" and goes looking at application code, when in fact nothing was listening at all.
 * The status is kept in the message when we have one, because that is the only thing that
 * distinguishes the two routes described on {@link request} for a human reading the screen.
 *
 * @complexity O(1).
 * @overallScore 100
 */
function unreachableApiMessage(_required: Record<string, never>, { status }: { status?: number } = {}): string {
  const detail = status === undefined ? "" : ` (HTTP ${status})`;
  return `cannot reach the Tovu API${detail} — is the server running?`;
}

/** The server's per-response correlation header (`observability-middleware.ts`); every answer carries it, a 404 too. */
const REQUEST_ID_HEADER = "x-request-id";

/**
 * Copy for an application that answered with an empty error. A read changed nothing, so telling the
 * operator to "check whether your change was saved" after a failed page load sends them hunting for a
 * write that never happened (live-found on the Storage page, 2026-11-25); a read says nothing changed.
 * Both name the response's request ID when it has one, since that is what makes a report findable.
 * @complexity O(1).
 */
function requestFailedMessage(
  { method, path, status }: { method: string; path: string; status: number },
  { requestId }: { requestId?: string } = {},
): string {
  const report = requestId ? `report error ID ${requestId}.` : "report this problem.";
  if (method === "GET" || method === "HEAD") {
    return `The API could not load ${method} ${path} (HTTP ${status}). Nothing was changed. Try again; if it keeps failing, ${report}`;
  }
  return `The API could not finish ${method} ${path} (HTTP ${status}). Check whether your change was saved before trying again. Copy details and ${report}`;
}

type UnauthenticatedListener = () => void;
const unauthenticatedListeners = new Set<UnauthenticatedListener>();

/**
 * Subscribe to "the server just told us this tab's session is no longer valid" — a real 401 from
 * `request()` below, carrying `code: "UNAUTHENTICATED"`, not a client-side guess. Returns an
 * unsubscribe function.
 *
 * Exists because `apps/admin/src/App.hooks.ts`'s `useAdminSession` only ever checked auth ONCE, at boot
 * (`api.me()` on mount) — a session that expires or is invalidated (server restart, admin revoke)
 * mid-tab left `user` stuck non-null forever, so `App.tsx`'s `if (!user) return <Login .../>` gate
 * never re-fired. Every OTHER screen's own `request()` call kept 401ing silently instead — the
 * live bug (2026-08-17): source control, deployments, assistant, and recovery all "loading forever"
 * with no indication of why, because none of those screens' own error handling was built to
 * recognize "you're logged out" as distinct from "the network/server is having a problem."
 * `useAdminSession` is the single subscriber (see that file) — it calls its own `setUser(null)` on
 * notification, which re-triggers the EXISTING `<Login>` gate rather than adding a second one.
 *
 * Gated on `code === "UNAUTHENTICATED"`, not bare `status === 401`, since found by adversarial
 * review the same day: 401 is not exclusively "this session is invalid": a route that relays a
 * third-party service's own 401 (a bad vendor key) returns one too — the removed Composio connector
 * routes did exactly that. Treating every 401 as a logout would silently log the whole tab out over
 * one bad vendor key. Every genuine session-invalidity 401 (`dev-auth.ts`) sets
 * `code: "UNAUTHENTICATED"`; a relayed vendor error does not.
 */
export function onUnauthenticated(listener: UnauthenticatedListener): () => void {
  unauthenticatedListeners.add(listener);
  return () => unauthenticatedListeners.delete(listener);
}

/**
 * The Fetch standard's ceiling on the combined body size of all in-flight `keepalive` requests
 * (64 KiB). A `fetch` whose keepalive body exceeds it rejects rather than being sent.
 */
export const KEEPALIVE_MAX_BODY_BYTES = 64 * 1024;

/**
 * Whether `body` is small enough to ride a `keepalive` fetch — measured in BYTES, not characters:
 * the ceiling is on the encoded payload, and a body of astral-plane characters is up to four bytes
 * each, so a `length` check would wave through a body four times over the limit.
 *
 * Conservative on purpose. The ceiling is shared across every in-flight keepalive request, so a
 * body at exactly the limit can still be refused when something else is in flight; being under it
 * is necessary, not sufficient. That is acceptable here because the fallback is an ordinary fetch,
 * which is what this path did before keepalive existed.
 *
 * @complexity Time O(n) in body length; space O(n) for the encoded copy.
 */
export function bodyFitsKeepalive({ body }: { body: string }, _optional: Record<string, never> = {}): boolean {
  return new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BODY_BYTES;
}

/** The local API owners this admin may send its cookies to; never a provider URL. */
type AdminApiBasePath = "/api/admin/v1" | "/api/admin/storage" | "/api/assistant/chats" | "/api/agents" | "/api/admin/assistant/routines";

/** Per-call options for {@link request}, {@link requestOnce} and {@link authenticatedAdminRequest}. */
export type AuthenticatedAdminRequestOptions = AdminHttpOptions<ApiError, AdminApiBasePath, "page">;

/** A host that makes no sites answers the import history read this way. The Import tab says so
 * itself, so it is not an incident; a busy or damaged history has its own code and still reports.
 * A plugin that cannot start returns PLUGIN_LOAD_FAILED with a reason for the row. A page
 * failure would cover that reason with a generic notice.
 * @complexity O(path length). */
function isExpectedRefusal({ method, path, status, code }: { method: string; path: string; status: number; code?: string }): boolean {
  if (method === "PATCH" && status === 500 && code === "PLUGIN_LOAD_FAILED") {
    return /^\/workspaces\/[^/]+\/plugins\/[^/?]+$/.test(path);
  }
  return method === "GET" && status === 503 && code === "UNAVAILABLE" && /\/site-imports(\?|$)/.test(path);
}

/**
 * The one composed session client (`createAdminHttp`, `@jini-ai/admin`). Every behaviour rule lives
 * there; this host binds Tovu's error class, copy, reconnect policy, failure channel and session
 * listeners. The bound operations below keep their existing names and shapes, so no importer
 * changes.
 *
 * Copy bindings (moved here from the old in-file request stages):
 * - `unreachable`: no Tovu API answered. A bare `request failed (500)` once cost a debugging hour
 *   (2026-08-06) because a status asserts a server exists. In dev, Vite's `/api` proxy answers an
 *   unreachable target with a bare text `500`; production proxies answer 502/503/504.
 * - `requestFailed`: an application answered with an empty error. It names the request and status
 *   and is passed through `redactSecretShapes`, since a path can carry a secret-shaped segment.
 *
 * Session invalidation resets the failure channel BEFORE notifying listeners, so a stale notice
 * from the old session is never shown on the login screen.
 */
const bindAdminHttp = (timeoutMs: number) => createAdminHttp<ApiError, AdminApiBasePath, "page">({
  timeoutMs,
  ports: {
    // Resolved at call time, so a test's stubbed global fetch/AbortSignal is the one used.
    fetch: ({ url, init }) => fetch(url, withoutUploadDeadline({ init })),
    timeoutSignal: ({ ms }) => {
      const signal = AbortSignal.timeout(ms);
      ownDeadlines.add(signal);
      return signal;
    },
    isPageUnloading: () => isPageUnloading(),
    resolveBasePath: ({ basePath }) => basePath ?? BASE,
    isUpstreamRefused: ({ response }) => response.headers.get(UPSTREAM_REFUSED_HEADER) === UPSTREAM_REFUSED_VALUE,
    decodeApiError: (required, optional) => decodeApiError(required, optional),
    createError: (required, optional) => new ApiError({ ...required, message: withNextAction({ message: required.message, body: optional?.body }) }, optional),
    isRequestError: (required): required is { error: ApiError } => required.error instanceof ApiError,
    messages: {
      timeout: timeoutApiMessage,
      unreachable: ({ status }) => unreachableApiMessage({}, status === undefined ? {} : { status }),
      requestFailed: ({ method, path, status }, { headers } = {}) => redactSecretShapes({ text: requestFailedMessage({ method, path, status }, { requestId: headers?.get(REQUEST_ID_HEADER) ?? undefined }) }).text,
    },
    reconnect: serverReconnect,
    shouldRetry: (required) => shouldRetryAfterReconnect(required),
    sessionInvalidated: () => {
      adminFailureChannel.reset();
      for (const listener of unauthenticatedListeners) listener();
    },
    getFailureGeneration: () => adminFailureChannel.getGeneration(),
    reportFailure: ({ error, path, method, generation, basePath, failureEntry }) => {
      // Diagnostic uploads are best effort, so their delivery failures should stay in the collector.
      if (basePath === BASE && method === "POST" && path === "/telemetry") return;
      // A 4xx is the caller's to explain; only a final 5xx or no-response failure is page-wide.
      if (isExpectedRefusal({ method, path, status: error.status, code: error.code })) return;
      if (!isPageWideFailure({ status: error.status, method, code: error.code })) return;
      const report = () => publishAdminFailure({ body: error.body, path, method, status: error.status, generation, ...(failureEntry ? { entry: failureEntry } : {}) }, { basePath });
      if ((method ?? "GET") === "GET") reportReadFailure({ path, report }, { startupId: error.code === "AGENT_DAEMON_KNOWN_FAILED" ? errorIdOfBody({ body: error.body }) : undefined });
      else report();
    },
  },
});
const adminHttp = bindAdminHttp(DEFAULT_REQUEST_TIMEOUT_MS);

/** The dev-only “Switch” action must outlast the warm site's host and control relay. */
export const requestDevSiteSwitch = bindAdminHttp(120_000).request;

/** `fetch` bounded by the request deadline; a rejection becomes an {@link ApiError} (or AbortError). */
export const fetchOrThrowUnreachable = adminHttp.fetchOrThrowUnreachable;
/** One send through the seam, no restart retry. Exported for `server-reconnect` tests and the
 *  owner-auth clients that must not retry. */
export const requestOnce = adminHttp.requestOnce;
/** Sends once, then once more after `/readyz` answers when the first send never reached the server. */
export const requestRidingOutRestart = adminHttp.requestRidingOutRestart;
/** The single fetch seam every `api.*` call goes through; publishes only the final failure. */
export const request = adminHttp.request;
/** Authenticated package adapters share cookies, bounded requests and session invalidation with
 *  every native screen; paths are relative to the explicitly selected local API prefix. */
export const authenticatedAdminRequest = adminHttp.authenticatedAdminRequest;


/** Screen diagnostics need to mask short credential values as well as host-specific keys. */
export function redactAdminErrorText({ text }: { text: string }, _optional = {}): string {
  return redactPageMessage({ text: redactSecretShapes({ text }).text, limit: 4096 });
}

/**
 * Shared translation from a thrown request error to operator-facing copy — the "opt-out by
 * default" base every screen should build on, instead of each one copy-pasting this exact base
 * case under its own locally-defined `describeApiError` (audit cross-cutting finding #2,
 * `ADS-memory/reports/audits/20260801-admin-adversarial-ux-audit.md`: `request()` above throws
 * `body.error` verbatim with no shared translation layer, so operator-quality copy was opt-in per
 * screen — roughly two dozen screens had independently rebuilt this exact fallback chain, and any
 * screen whose author forgot would show the operator a raw server/developer string). An
 * `ApiError` already carries the server's own message; this only decides what to show when that
 * message is empty, or when `e` isn't an `ApiError` at all (a network failure, a thrown non-Error
 * value, …).
 *
 * A screen with real per-`code` handling should check its own codes first and fall through to
 * this for the rest, rather than reimplementing the base case:
 *
 * ```ts
 * import { describeApiError as describeApiErrorDefault } from "../lib/api";
 *
 * function describeApiError({ e, fallback }: { e: unknown; fallback: string }, _optional: Record<string, never> = {}): string {
 *   if (e instanceof ApiError && e.code === "MY_SCREEN_SPECIFIC_CODE") return "...";
 *   return describeApiErrorDefault({ e, fallback });
 * }
 * ```
 *
 * Deliberately NOT a single shared code→message table covering every screen's codes: the same
 * `code` means different things in different domains here (`RESOURCE_CONFLICT` is "still
 * referenced elsewhere" on `Roles.tsx`, "that slug is already taken" on `Workspace.tsx`, "that
 * username is already in use" on `Users.tsx` — three genuinely different operator-facing meanings
 * for one code, not a divergence a shared table could resolve without a screen-specific parameter
 * every caller would have to thread through anyway). Consolidating those into one wrong answer
 * would be a regression, not a fix — see the audit fix's own instruction to preserve each
 * screen's existing per-code copy rather than picking one.
 *
 * The diagnostic form includes the wire code and redacts the combined text before display.
 * @complexity O(1) by default, O(n) in the diagnostic text length otherwise.
 */
export function describeApiError({ e, fallback }: { e: unknown; fallback: string }, { includeCode = false }: { includeCode?: boolean } = {}): string {
  if (!(e instanceof ApiError)) return fallback;
  const message = e.message || fallback;
  if (!includeCode) return message;
  const safeMessage = redactAdminErrorText({ text: message });
  const safeCode = e.code && redactAdminErrorText({ text: e.code });
  return safeCode ? `${safeMessage} (${safeCode})` : safeMessage;
}

/** The server incident reference, available only on a host API error that carries one. */
export function apiErrorIdOf({ error }: { error: unknown }, _optional: Record<string, never> = {}): string | undefined {
  return error instanceof ApiError ? errorIdOfBody({ body: error.body }) : undefined;
}
