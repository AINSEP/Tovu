import type { HttpClientPort, HttpRequest, HttpResponse } from "@jini-ai/core/primitives";
import { createOAuthUrlGuard, defaultOAuthMessages, OAuthError as JiniOAuthError, type OAuthDiscoveryPolicy, type OAuthFetch, type OAuthHttpPorts, type OAuthUrlGuard } from "@jini-ai/oauth";
import { isBlockedExternalApiHostname, isLoopbackApiHost } from "@jini-ai/core/net";
import { EXTERNAL_MCP_SCREEN } from "#src/contracts/core/external-mcp-screen";

/** Operator-configured endpoints use the host guard; provider-supplied links also pass Jini's
 * credential-in-link gate. Production HTTP pins DNS at connection time through the guarded port. */

/** Tovu endpoint policy for Jini OAuth. The guard and pinned transport are separate ports because
 * a synchronous hostname check cannot prevent DNS rebinding at connection time.
 * Local plaintext OAuth is an explicit development choice, never a library fallback.
 * @complexity O(n) in URL length; no I/O.
 */
export function createTovuOAuthGuard(_required: Record<string, never>, optional: { allowLoopbackHttp?: boolean } = {}): OAuthUrlGuard {
  return createOAuthUrlGuard({
    assertAllowed({ url, label }) {
      const hostname = url.hostname.toLowerCase();
      if (!isLoopbackApiHost({ hostname }) && isBlockedExternalApiHostname({ hostname })) {
        throw new JiniOAuthError({ code: "OAUTH_UNSAFE_ENDPOINT",
          message: `${label}: provider endpoint resolves to an internal address, which is not allowed`,
          operatorAction: "Point this provider at a publicly reachable authorization server." });
      }
    },
  }, { allowLoopbackHttp: optional.allowLoopbackHttp === true });
}

/** Adapts r01's canonical guarded HTTP port to OAuth's fetch ABI. Redirects fail before credentials
 * cross origins; caller cancellation and the 15-second idle budget cover the complete body read.
 * A clipped body is refused rather than parsed as a complete token or metadata response.
 * The transport and response bounds rationale lives in Jini/packages/platform/src/http/guarded/.
 * @complexity O(n) in the bounded response body; one guarded outbound request.
 */
export function createTovuOAuthHttpPorts(
  { http }: { http: HttpClientPort },
  optional: { allowLoopbackHttp?: boolean } = {},
): OAuthHttpPorts {
  return {
    guard: createTovuOAuthGuard({}, optional),
    async fetchFn({ url }, init = {}) {
      const response = await http.send({ request: toGuardedOAuthRequest({ url, init }) }, { redirect: "error" });
      return toOAuthFetchResponse({ response });
    },
  };
}

/** Translates one OAuth fetch call into the guarded port's request, refusing shapes OAuth never emits.
 * @throws {TypeError} On a method other than GET/POST, a non-string body, or a `Request` URL.
 * @complexity O(h) in the header count; no I/O. */
function toGuardedOAuthRequest({ url, init }: { readonly url: Parameters<OAuthFetch>[0]["url"]; readonly init: RequestInit }): HttpRequest {
  // OAuth emits only GET/POST and string form/JSON bodies. Refuse unsupported requests so an
  // accidental new caller cannot silently drop a method or credential-bearing body.
  const method = init.method ?? "GET";
  if (method !== "GET" && method !== "POST") throw new TypeError("unsupported OAuth request method");
  const { body } = init;
  if (body !== undefined && typeof body !== "string") throw new TypeError("OAuth request body must be a string");
  if (url instanceof Request) throw new TypeError("OAuth URL must be an explicit URL");
  return {
    url: String(url), method, headers: Object.fromEntries(new Headers(init.headers).entries()),
    idleTimeoutMs: 15_000, maxResponseBytes: 64 * 1024,
    ...(body === undefined ? {} : { body }),
    ...(init.signal == null ? {} : { signal: init.signal }),
  };
}

/** Builds the fetch `Response` OAuth parses from a guarded-port response.
 * @throws {JiniOAuthError} `OAUTH_MALFORMED_RESPONSE` when the port clipped the body.
 * @complexity O(n) in the bounded body plus header count; no I/O. */
function toOAuthFetchResponse({ response }: { readonly response: HttpResponse }): Response {
  if (response.bodyTruncated) throw new JiniOAuthError({ code: "OAUTH_MALFORMED_RESPONSE",
    message: "the OAuth response exceeded the outbound response limit",
    operatorAction: "This provider's OAuth endpoint returned an oversized response." });
  // Fetch forbids bodies on 204/205/304, even when the native port returns an empty string.
  return new Response([204, 205, 304].includes(response.status) ? null : response.bodyText,
    { status: response.status, headers: { ...response.headers } });
}

/** Tovu copy; the protocol and reserved-parameter protections live in Jini's OAuth package. */
export const tovuOAuthMessages = {
  ...defaultOAuthMessages,
  reservedAuthorizationParameter: ({ parameter }: { readonly parameter: string }) =>
    `'${parameter}' is set by Tovu and cannot be overridden for this provider`,
  registrationRejectedAction: "This server refused to register Tovu as a client — check its OAuth requirements, or supply a client id by hand.",
};

/** Bind discovered endpoints to the exact issuer while retaining the host's explicit loopback
 * development exception. Safe URL syntax alone cannot prevent credential exfiltration to a
 * different public origin. The scheme and private-host decisions still belong to the guard. */
export function createTovuIssuerBoundDiscoveryPolicy({ guard }: { readonly guard: OAuthUrlGuard }): OAuthDiscoveryPolicy {
  return {
    assertMetadata({ issuer, document }) {
      if (document.issuer !== undefined && document.issuer !== issuer)
        rejectDiscoveredMetadata({ message: "OAuth metadata issuer does not equal the requested issuer" });
      const origin = guard.assertSafeUrl({ raw: issuer, label: "authorization server issuer" }).origin;
      for (const key of ["authorization_endpoint", "token_endpoint", "registration_endpoint", "device_authorization_endpoint"]) {
        const raw = document[key];
        if (raw === undefined || raw === null) continue;
        if (typeof raw !== "string") rejectDiscoveredMetadata({ message: `OAuth metadata ${key} is not an absolute URL` });
        const endpoint = guard.assertSafeUrl({ raw, label: `discovered ${key.replace(/_/g, " ")}` });
        if (endpoint.origin !== origin || endpoint.username || endpoint.password)
          rejectDiscoveredMetadata({ message: `OAuth metadata ${key} does not share the issuer's origin` });
      }
    },
  };
}

/** A declaration, not a const arrow, so TypeScript narrows on its `never` return without a dead
 * `continue` after each call.
 * @throws {JiniOAuthError} Always `OAUTH_UNSAFE_ENDPOINT`. */
function rejectDiscoveredMetadata({ message }: { message: string }, _optional = {}): never {
  throw new JiniOAuthError({ code: "OAUTH_UNSAFE_ENDPOINT", message,
    operatorAction: "Check the authorization server issuer and discovery endpoints before connecting." });
}

/** Keep Tovu's Settings route wording while retaining Jini's typed terminal/retryable errors.
 * Provider bodies are never copied into an operator action; only fixed library copy is adapted. */
export async function withTovuOAuthCopy<T>({ call }: { readonly call: () => Promise<T> }): Promise<T> {
  try { return await call(); }
  catch (caught) {
    // Guarded transport clipping is already a structured protocol error. Jini wraps fetch
    // failures as unreachable, so retain the bounded-response verdict rather than its wrapper.
    let error = caught;
    if (caught instanceof JiniOAuthError && caught.code === "OAUTH_PROVIDER_UNREACHABLE"
      && caught.cause instanceof JiniOAuthError && caught.cause.code === "OAUTH_MALFORMED_RESPONSE") error = caught.cause;
    if (!(error instanceof JiniOAuthError)) throw error;
    const operatorAction = error.operatorAction.replace("the connection settings", EXTERNAL_MCP_SCREEN);
    if (operatorAction === error.operatorAction) throw error;
    throw new JiniOAuthError({ code: error.code, message: error.message, operatorAction }, {
      cause: error.cause, providerErrorCode: error.providerErrorCode, retryAfterSeconds: error.retryAfterSeconds,
    });
  }
}
