import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { InMemoryAdminExecutionCredentialRepo } from "#src/assistant/execution-credential-store.memory";
import { InMemorySiteAssistantCredentialRepo } from "#src/assistant/site-credential-store.memory";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { createCapturingResponse, extractRouteHandler } from "#src/server/__tests__/helpers/http-test-server";
import { registerAdminAssistantTestConnectionRoute } from "#src/server/runtime/composition/modules/assistant-execution";

test("test-connection returns a validation error for an absent or null request body", async () => {
  const app = express();
  registerAdminAssistantTestConnectionRoute({ errors: createRouteIncidentReporter().errors, app, deps: {
    adminExecutionCredentialRepo: new InMemoryAdminExecutionCredentialRepo(),
    siteAssistantCredentialRepo: new InMemorySiteAssistantCredentialRepo(),
    siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring: new InMemoryKeyring() }),
    workspaceId: "workspace-test",
    authorize: async () => ({ allowed: true, reason: "granted" }),
  } });
  const run = extractRouteHandler(app, "post", "/api/admin/v1/workspaces/:workspaceId/assistant/execution/test-connection");
  // Invoke the handler directly: body parsers can normalize an absent body before it reaches us.
  for (const body of [undefined, null]) {
    const { res, capture } = createCapturingResponse();
    res.locals.principal = { id: "principal-test" };
    await run({ params: { workspaceId: "workspace-test" }, body }, res);
    assert.equal(capture.statusCode, 400);
    assert.deepEqual(capture.jsonBody, {
      error: "protocol must be one of anthropic|openai|azure|google",
      code: "VALIDATION_ERROR",
    });
  }
});

function buildConnectionRoute(overrides: Partial<Parameters<typeof registerAdminAssistantTestConnectionRoute>[0]["deps"]> = {}) {
  const routeErrors = createRouteIncidentReporter().errors;
  const app = express();
  registerAdminAssistantTestConnectionRoute({ errors: routeErrors, app, deps: {
    adminExecutionCredentialRepo: new InMemoryAdminExecutionCredentialRepo(),
    siteAssistantCredentialRepo: new InMemorySiteAssistantCredentialRepo(),
    siteAssistantSecretSealer: new AesGcmSecretSealer({ keyring: new InMemoryKeyring() }),
    workspaceId: "workspace-test",
    authorize: async () => ({ allowed: true, reason: "granted" }),
    ...overrides,
  } });
  return extractRouteHandler(app, "post", "/api/admin/v1/workspaces/:workspaceId/assistant/execution/test-connection");
}

test("test-connection reports a successful probe that carries no detail as 'Connection succeeded', probing with redirects refused", async () => {
  const probes: unknown[][] = [];
  const run = buildConnectionRoute({
    testProviderConnection: async (...args) => {
      probes.push(args);
      return { ok: true, kind: "success", latencyMs: 5, model: "guard-model", status: 200 };
    },
  });
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "principal-test" };
  await run({
    params: { workspaceId: "workspace-test" },
    body: { protocol: "openai", baseUrl: "https://provider.example", apiKey: "typed-key", model: "guard-model" },
  }, res);

  assert.equal(capture.statusCode, 200);
  assert.deepEqual(capture.jsonBody, { ok: true, message: "Connection succeeded" });
  assert.equal(probes.length, 1);
  const [request, options] = probes[0] as [Record<string, unknown>, { requestInit: { redirect: string } }];
  assert.deepEqual(request, { protocol: "openai", baseUrl: "https://provider.example", apiKey: "typed-key", model: "guard-model" });
  assert.equal(options.requestInit.redirect, "error");
});

test("test-connection answers an unexpected failure with a private 500, never the thrown message", async () => {
  const run = buildConnectionRoute({ authorize: async () => { throw new Error("private credential detail"); } });
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "principal-test" };
  await run({ params: { workspaceId: "workspace-test" }, body: {} }, res);
  assert.equal(capture.statusCode, 500);
  assertAdminResponse({ actual: capture.jsonBody, expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: {"message":"The assistant task operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"assistant task operation"} });
});

test("a refused provider connection keeps the existing public message without transport details", async () => {
  const run = buildConnectionRoute({
    testProviderConnection: async () => ({
      ok: false, kind: "invalid_base_url", latencyMs: 1, detail: "connect ECONNREFUSED [REDACTED:ipv4]:1 private-fixture",
    }),
  });
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "principal-test" };
  await run({
    params: { workspaceId: "workspace-test" },
    body: { protocol: "azure", baseUrl: "https://provider.example", apiKey: "private-fixture", model: "deployment" },
  }, res);
  assert.equal(capture.statusCode, 200, "a completed probe reports its outcome in the response body");
  assert.deepEqual(capture.jsonBody, { ok: false, message: "fetch failed" }, "the response contains only the public failure message");
});
