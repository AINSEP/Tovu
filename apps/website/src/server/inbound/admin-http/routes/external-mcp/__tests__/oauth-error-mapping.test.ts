import type { RateLimitResult } from "@jini-ai/core/contracts/server";
import { assertIncidentDiagnostics, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import type { NextFunction, Request, Response } from "express";

import { ExternalMcpReauthRequiredError } from "../../../../../../features/external-mcp/external-mcp-oauth.js";
import { ExternalMcpSecretStoreUnconfiguredError, ExternalMcpValidationError } from "@jini-ai/mcp/federation/hosted";
import type { ExternalMcpOAuthService } from "@jini-ai/integrations/api-connections/hosted-mcp";
import { OAuthError } from "@jini-ai/oauth";
import type { RateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { startTestServer } from "#src/server/__tests__/helpers/http-test-server";
import { dispatchHttpRequest, dispatchJsonRequest } from "#src/server/__tests__/helpers/in-process-http";
import {
  registerAdminExternalMcpOAuthConnectRoute,
  registerAdminExternalMcpOAuthDevicePollRoute,
} from "#src/server/runtime/composition/admin-http/external-mcp-oauth";
import type { ExternalMcpOAuthRouteDeps } from "../deps.js";
import { registerAdminExternalMcpOAuthDisconnectRoute } from "#src/server/runtime/composition/modules/external-mcp";

/**
 * @file The parts of `oauth.ts` that `admin-external-mcp-oauth-routes.test.ts` (real service,
 * scripted provider) never reaches: the per-IP rate limit and its ordering IN FRONT of the auth
 * check, and every branch of `sendExternalMcpOAuthError` other than the provider 400/502 split —
 * the reauth 409, the unconfigured-secret-store 503, the validation 400 and the catch-all 500.
 *
 * The OAuth service is a double here on purpose: these branches are the route's mapping of errors
 * the service raises, and the real service cannot be made to raise most of them on demand.
 */

const WORKSPACE_ID = "workspace-local";
const BASE = `/api/admin/v1/workspaces/${WORKSPACE_ID}/mcp-servers/higgs/oauth`;

function limiterOf(result: RateLimitResult): RateLimiter & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    async check({ key }: { key: string }) {
      keys.push(key);
      return result;
    },
  };
}

function buildApp(options: {
  service?: Partial<ExternalMcpOAuthService>;
  limiter?: RateLimiter;
  allowed?: boolean;
}): { app: express.Express; authorizeCalls: unknown[]; incidents: ReturnType<typeof createRouteIncidentReporter> } {
  const incidents = createRouteIncidentReporter();
  const routeErrors = incidents.errors;
  const base = createRouteDeps();
  const authorizeCalls: unknown[] = [];
  const deps = {
    ...base,
    authorize: async (input: unknown) => {
      authorizeCalls.push(input);
      return options.allowed === false ? { allowed: false, reason: "no_grant" } : { allowed: true, reason: "matched" };
    },
    externalMcpOAuth: {
      beginConnect: async () => {
        throw new Error("beginConnect not scripted");
      },
      pollDeviceAuthorization: async () => {
        throw new Error("pollDeviceAuthorization not scripted");
      },
      disconnect: async () => {
        throw new Error("disconnect not scripted");
      },
      ...options.service,
    },
  } as unknown as ExternalMcpOAuthRouteDeps;
  const limiter = options.limiter ?? limiterOf({ allowed: true });

  const app = express();
  app.use(express.json());
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.locals.principal = { id: "test-principal" };
    res.locals.authCredentialKind = "session";
    next();
  });
  registerAdminExternalMcpOAuthConnectRoute({ errors: routeErrors, app, deps, limiter });
  registerAdminExternalMcpOAuthDevicePollRoute({ errors: routeErrors, app, deps, limiter });
  registerAdminExternalMcpOAuthDisconnectRoute({ errors: routeErrors, app, deps });
  return { app, authorizeCalls, incidents };
}

const post = (baseUrl: string, path: string) => fetch(`${baseUrl}${BASE}${path}`, { method: "POST" });

test("connect and device poll: an exhausted limiter is a 429 with Retry-After, answered BEFORE the auth check runs", async (t) => {
  let serviceCalls = 0;
  const { app, authorizeCalls } = buildApp({
    limiter: limiterOf({ allowed: false, retryAfterSeconds: 42 }),
    service: {
      beginConnect: async () => {
        serviceCalls += 1;
        return { kind: "redirect_required", url: "https://auth.example.com" } as never;
      },
      pollDeviceAuthorization: async () => {
        serviceCalls += 1;
        return { status: "pending", retryAfterSeconds: 5 } as never;
      },
    },
  });
  const baseUrl = await startTestServer(app, t);

  for (const path of ["/connect", "/device/poll"]) {
    const res = await post(baseUrl, path);
    assert.equal(res.status, 429, path);
    assert.equal(res.headers.get("retry-after"), "42", path);
    assert.deepEqual(
      await res.json(),
      { error: "too many OAuth attempts", code: "RATE_LIMIT_EXCEEDED", details: { retryAfterSeconds: 42 } },
      path
    );
  }
  assert.equal(authorizeCalls.length, 0, "the limiter must sit in front of authorize()");
  assert.equal(serviceCalls, 0);
});

test("disconnect is not rate-limited: an exhausted limiter does not block it", async (t) => {
  const limiter = limiterOf({ allowed: false, retryAfterSeconds: 42 });
  const disconnected: unknown[] = [];
  const { app } = buildApp({
    limiter,
    service: {
      disconnect: async (input: unknown) => {
        disconnected.push(input);
      },
    } as Partial<ExternalMcpOAuthService>,
  });
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${BASE}`, { method: "DELETE" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { disconnected: true, restartRequired: true });
  assert.deepEqual(disconnected, [{ serverId: "higgs" }]);
  assert.equal(limiter.keys.length, 0);
});

test("all three routes refuse a principal without admin.integrations.manage with 403, before the service is called", async (t) => {
  let serviceCalls = 0;
  const count = async () => {
    serviceCalls += 1;
    return {} as never;
  };
  const { app } = buildApp({
    allowed: false,
    service: { beginConnect: count, pollDeviceAuthorization: count, disconnect: count } as Partial<ExternalMcpOAuthService>,
  });
  const baseUrl = await startTestServer(app, t);

  const responses = [
    await post(baseUrl, "/connect"),
    await post(baseUrl, "/device/poll"),
    await fetch(`${baseUrl}${BASE}`, { method: "DELETE" }),
  ];
  for (const res of responses) {
    assert.equal(res.status, 403);
    const body = (await res.json()) as { code: string; details: { permission: string; reason: string } };
    assert.equal(body.code, "FORBIDDEN");
    assert.deepEqual(body.details, { permission: "admin.integrations.manage", reason: "no_grant" });
  }
  assert.equal(serviceCalls, 0);
});

test("a revoked authorization is a 409 carrying the reauth code, retryable:false and the settings deep link", async (t) => {
  const error = new ExternalMcpReauthRequiredError({ serverId: "higgs", label: "Higgs" });
  const { app } = buildApp({
    service: {
      pollDeviceAuthorization: async () => {
        throw error;
      },
    },
  });
  const baseUrl = await startTestServer(app, t);

  const res = await post(baseUrl, "/device/poll");
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), {
    error: error.message,
    code: "EXTERNAL_MCP_REAUTH_REQUIRED",
    details: { retryable: false, settingsLink: error.settingsLink },
  });
  assert.ok(error.settingsLink.length > 0);
});

test("an unconfigured secret store is a 503 SECRET_STORE_UNCONFIGURED, the same contract put.ts answers with", async (t) => {
  const { app } = buildApp({
    service: {
      beginConnect: async () => {
        throw new ExternalMcpSecretStoreUnconfiguredError("no site key is configured");
      },
    },
  });
  const baseUrl = await startTestServer(app, t);

  const res = await post(baseUrl, "/connect");
  assert.equal(res.status, 503);
  // Jini 0.7.43 answers with a fixed sentence naming the fix; the error's own text never reaches the caller.
  assert.deepEqual(await res.json(), { error: "Set up or restore the site key before reconnecting.", code: "SECRET_STORE_UNCONFIGURED" });
});

test("a validation error is a 400 INVALID_MCP_SERVER naming the offending field", async (t) => {
  const { app } = buildApp({
    service: {
      beginConnect: async () => {
        throw new ExternalMcpValidationError("authMode must be oauth", "authMode");
      },
    },
  });
  const baseUrl = await startTestServer(app, t);

  const res = await post(baseUrl, "/connect");
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), {
    error: "authMode must be oauth",
    code: "INVALID_MCP_SERVER",
    details: { field: "authMode" },
  });
});

test("browser sign-in builds the configured callback and preserves provider validation refusals", async t => {
  const original = process.env.TOVU_PUBLIC_URL;
  process.env.TOVU_PUBLIC_URL = "https://work.example:8443/ignored-path";
  t.after(() => {
    if (original === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = original;
  });
  const seen: Parameters<ExternalMcpOAuthService["beginConnect"]>[0][] = [];
  const { app, authorizeCalls } = buildApp({ service: { beginConnect: async input => {
    seen.push(input);
    throw new ExternalMcpValidationError("The connection needs OAuth configuration.", "authMode");
  } } });
  const base = await startTestServer(app, t);
  const response = await fetch(`${base}${BASE}/sign-in`, { redirect: "manual" });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.deepEqual(await response.json(), { error: "The connection needs OAuth configuration.", code: "INVALID_MCP_SERVER", details: { field: "authMode" } });
  assert.deepEqual(authorizeCalls, [{ principalId: "test-principal", permission: "admin.integrations.manage", workspaceId: WORKSPACE_ID, entityType: "integration" }]);
  assert.equal(seen.length, 1);
  const { browserBinding, ...request } = seen[0]!;
  assert.match(browserBinding ?? "", /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(request, { actorId: "test-principal", serverId: "higgs", redirectUri: "https://work.example:8443/api/mcp-servers/oauth/callback/higgs" });
});

test("an OAuth slow_down forwards retryable:true and retryAfterSeconds; one without an interval omits the key", async (t) => {
  let call = 0;
  const { app } = buildApp({
    service: {
      pollDeviceAuthorization: async () => {
        call += 1;
        throw call === 1
          ? new OAuthError({ code: "OAUTH_SLOW_DOWN", message: "polling too fast", operatorAction: "Wait, then poll again." }, { retryAfterSeconds: 15 })
          : new OAuthError({ code: "OAUTH_ACCESS_DENIED", message: "access denied", operatorAction: "Start again." });
      },
    },
  });
  const baseUrl = await startTestServer(app, t);

  const slow = await post(baseUrl, "/device/poll");
  assert.equal(slow.status, 400);
  assert.deepEqual(await slow.json(), {
    error: "polling too fast",
    code: "OAUTH_SLOW_DOWN",
    details: { retryable: true, operatorAction: "Wait, then poll again.", retryAfterSeconds: 15 },
  });

  const denied = await post(baseUrl, "/device/poll");
  assert.equal(denied.status, 400);
  assert.deepEqual(await denied.json(), {
    error: "access denied",
    code: "OAUTH_ACCESS_DENIED",
    details: { retryable: false, operatorAction: "Start again." },
  });
});

test("an unexpected error is a 500 INTERNAL_ERROR on every route, never the raw message", async (t) => {
  const boom = async () => {
    throw new Error("token=SECRET-ABC leaked");
  };
  const { app } = buildApp({
    service: { beginConnect: boom, pollDeviceAuthorization: boom, disconnect: boom } as Partial<ExternalMcpOAuthService>,
  });
  const baseUrl = await startTestServer(app, t);
  const originalError = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = originalError;
  });

  const responses = [
    await post(baseUrl, "/connect"),
    await post(baseUrl, "/device/poll"),
    await fetch(`${baseUrl}${BASE}`, { method: "DELETE" }),
  ];
  for (const [index, res] of responses.entries()) {
    assert.equal(res.status, 500);
    assertAdminResponse({ actual: await res.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: index === 2 ? {"message":"The tool connection removal could not be confirmed.","action":"Check the list before repeating the removal. Copy details and report this problem.","step":"Remove tool connection"} : {"message":"The tool connection operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"tool connection operation"} });
  }
});

for (const destination of [null, false, 7, {}, [], "", "local"]) {
  test(`connect rejects unsupported destination ${JSON.stringify(destination)} before starting OAuth`, async () => {
    // The fixture's unscripted beginConnect throws: reaching it would change this refusal to a 500.
    const { app, incidents, authorizeCalls } = buildApp({});

    assert.deepEqual(await dispatchJsonRequest(app, "POST", `${BASE}/connect`, { destination }), {
      status: 400,
      body: { error: "Choose local sign-in or save the connection on this Mac.", code: "INVALID_MCP_SERVER", details: { field: "destination" } },
    });
    assert.deepEqual(authorizeCalls, [{ principalId: "test-principal", permission: "admin.integrations.manage", workspaceId: WORKSPACE_ID, entityType: "integration" }]);
    assert.equal(incidents.entries.length, 0, "invalid input is an expected refusal");
  });
}

test("switching to local sign-in reports unavailable shared support as a credential refusal", async () => {
  const { app, incidents } = buildApp({ service: { useLocalConnection: undefined } });

  assert.deepEqual(await dispatchJsonRequest(app, "DELETE", `${BASE}/shared`), {
    status: 400,
    body: { error: "Shared connections are unavailable in this profile.", code: "INVALID_MCP_SERVER", details: { field: "credentialId" } },
  });
  assert.equal(incidents.entries.length, 0, "an unsupported profile is not a server incident");
});

test("selecting a valid saved credential reports missing owner-profile support", async () => {
  const { app, incidents } = buildApp({ service: { useSharedConnection: undefined } });

  assert.deepEqual(await dispatchJsonRequest(app, "POST", `${BASE}/shared`, { credentialId: "saved-owner-connection" }), {
    status: 400,
    body: { error: "Shared connections are available only in this Mac owner profile.", code: "INVALID_MCP_SERVER", details: { field: "credentialId" } },
  });
  assert.equal(incidents.entries.length, 0, "a profile refusal must not become an internal error");
});

for (const cause of [new Error("private browser connect failure"), "private browser connect failure"]) {
  test(`browser sign-in redacts an unexpected ${typeof cause} and correlates one incident without a cookie or redirect`, async t => {
    const original = process.env.TOVU_PUBLIC_URL;
    process.env.TOVU_PUBLIC_URL = "https://work.example:8443/ignored-path";
    t.after(() => {
      if (original === undefined) delete process.env.TOVU_PUBLIC_URL;
      else process.env.TOVU_PUBLIC_URL = original;
    });
    const seen: Parameters<ExternalMcpOAuthService["beginConnect"]>[0][] = [];
    const { app, incidents } = buildApp({ service: { beginConnect: async input => {
      seen.push(input);
      throw cause;
    } } });

    const response = await dispatchHttpRequest({ app, method: "GET", url: `${BASE}/sign-in` });
    const body = JSON.parse(response.body) as { errorId: string };
    assert.equal(response.status, 500);
    assertAdminResponse({ actual: body, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, {
      failure: { message: "The tool connection operation could not be completed.", action: "Check the result before repeating this operation. Copy details and report this problem.", step: "tool connection operation" },
    });
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["referrer-policy"], "no-referrer");
    assert.equal(response.headers["set-cookie"], undefined);
    assert.equal(response.headers.location, undefined);
    assert.equal(response.body.includes("private browser connect failure"), false);
    const errorIds = assertIncidentDiagnostics({ incidents, step: "routes/external-mcp/oauth", diagnostics: [/private browser connect failure/] });
    assert.deepEqual(errorIds, [body.errorId]);
    assert.equal(seen.length, 1, "a failed browser hop must not retry authorization");
    const { browserBinding, ...request } = seen[0]!;
    assert.match(browserBinding ?? "", /^[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(request, { serverId: "higgs", actorId: "test-principal", redirectUri: "https://work.example:8443/api/mcp-servers/oauth/callback/higgs" });
  });
}
