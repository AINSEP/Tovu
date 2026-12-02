import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { assertAdminResponse } from "#src/server/inbound/admin-http/http/__tests__/assert-admin-response";
import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";
import type { DetectedAgent } from "@jini-ai/core/contracts/site/agent-runtime";

import type { AssistantExecutionRouteDeps } from "#src/server/runtime/composition/modules/assistant-execution";
import { createCapturingResponse, extractRouteHandler } from "#src/server/__tests__/helpers/http-test-server";

/**
 * @file Exercises the real route with an injected detector, without a host-dependent CLI probe
 * or experimental module-mocking flags.
 *
 * `test-agent.ts` previously called `detectAgents()` from `@jini-ai/agent-runtime` as a direct static
 * import with no injectable dep, which is why `admin-assistant-execution-routes.test.ts` and
 * `resolve-test-agent-outcome.ts` documented the installed/authenticated/model-mismatch/success
 * branches as reachable only via a real, host-dependent CLI probe, or via `mock.module()`.
 *
 * This file deliberately does NOT build its Express app through `createRouteDeps()`
 * (`../../../../app.js`), keeping its dependencies narrow. `app.ts` statically imports
 * `createAssistantExecutionModule`, which statically imports `test-agent.ts`, which statically
 * imports `@jini-ai/agent-runtime` -- so importing anything from `app.js` (even just for its
 * `createRouteDeps` export) loaded the REAL `detectAgents` and bound `test-agent.ts`'s copy to it
 * before a test body ever runs. `mock.module()` cannot retroactively change a binding a module
 * already resolved at its first load, so registering the mock inside the test and then re-importing
 * `test-agent.js` still returns the same already-loaded module with the real dependency baked in --
 * this was confirmed by hand while building this test (a mock through the `app.js`/`createRouteDeps`
 * path silently no-ops: no error, but the route still calls the real `detectAgents`).
 *
 * So this test builds the dependencies `test-agent.ts` needs by hand -- a session principal,
 * authorization and detector -- instead of the full `RouteDeps` bag. The route now accepts the
 * detector as a dependency, so module load order no longer affects the seam. The hand-built deps
 * still isolate this route from unrelated composition.
 */

const WORKSPACE_ID = "workspace-local";
const TEST_AGENT_PATH = `/api/admin/v1/workspaces/${WORKSPACE_ID}/assistant/execution/test-agent`;

function post(baseUrl: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("test-agent: an authenticated CLI offering the requested model reports ok:true, via an injected detectAgents() -- no real CLI on PATH required", async (t) => {
  const routeErrors = createRouteIncidentReporter().errors;
  let available = true;
  let detectionFails = false;
  let allowed = true;
  const detectAgents = t.mock.fn(async (_input: { agentIds?: readonly string[] }, options: { force?: boolean } = {}): Promise<DetectedAgent[]> => {
    assert.equal(options.force, true, "an explicit Test must bypass the process detection cache");
    if (detectionFails) throw new Error("probe failed");
    return [
      {
        id: "mocked-cli",
        name: "Mocked CLI",
        bin: "mocked-cli",
        versionArgs: ["--version"],
        streamFormat: "text",
        models: [{ id: "model-a", label: "Model A" }],
        modelsSource: "fallback",
        available,
        authStatus: "ok",
        version: "3.1.4",
      },
    ];
  });
  // The old module mock's `namedExports` REPLACED the whole export set, not just the key(s) given -- so a bare
  // `{ detectAgents }` there broke every OTHER consumer this process still needs
  // `@jini-ai/agent-runtime` for (`test-agent.ts`'s own import chain, through `#src/assistant/index`,
  // reaches `@jini-ai/agent-runtime/providers/tool-turn`, which needs the package's real `runAnthropicToolTurn`). Loading
  // the real module first and spreading it kept everything else real and overrode only the one
  // function this test cares about. DI now preserves those real exports without replacing a module
  // or depending on its first-load ordering -- see this file's header for the original failure.

  const { registerAdminAssistantTestAgentRoute } = await import("#src/server/runtime/composition/modules/assistant-execution");

  const app = express();
  app.use(express.json());
  // Stands in for `requireAdminSession` -- every real caller of this route already passed that
  // middleware first; skipping it here keeps this test isolated to the one thing under test.
  app.use((_req, res, next) => {
    res.locals.principal = { id: "principal-1" };
    next();
  });
  // `test-agent.ts` never reads `siteAssistantCredentialRepo`/`siteAssistantSecretSealer` (confirmed
  // by reading the route -- only `workspaceId`/`authorize` are touched), but `AssistantExecutionRouteDeps`
  // requires every credential member too. Throwing stubs keep this test type-correct without depending on the tsc
  // exclusion for `__tests__`, and turn "the route's contract changed" into a loud test failure
  // instead of a silent gap.
  const unusedByThisRoute = (member: string) => (): never => {
    throw new Error(`test-agent.ts is not expected to call ${member}`);
  };
  const deps: AssistantExecutionRouteDeps = {
    detectAgents,
    workspaceId: WORKSPACE_ID,
    authorize: async () => ({ allowed, reason: "test-only permission" }),
    siteAssistantCredentialRepo: {
      findByWorkspaceId: unusedByThisRoute("siteAssistantCredentialRepo.findByWorkspaceId"),
      upsert: unusedByThisRoute("siteAssistantCredentialRepo.upsert"),
      clearKey: unusedByThisRoute("siteAssistantCredentialRepo.clearKey"),
    },
    siteAssistantSecretSealer: {
      seal: unusedByThisRoute("siteAssistantSecretSealer.seal"),
      open: unusedByThisRoute("siteAssistantSecretSealer.open"),
    },
    adminExecutionCredentialRepo: {
      findByWorkspaceAndPrincipal: unusedByThisRoute("adminExecutionCredentialRepo.findByWorkspaceAndPrincipal"),
      upsert: unusedByThisRoute("adminExecutionCredentialRepo.upsert"),
      clearKey: unusedByThisRoute("adminExecutionCredentialRepo.clearKey"),
    },
  };
  registerAdminAssistantTestAgentRoute({ errors: routeErrors, app, deps });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("test setup: expected a bound TCP address");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const res = await post(baseUrl, TEST_AGENT_PATH, { agentId: "mocked-cli", model: "model-a" });

  assert.equal(res.status, 200, await res.clone().text());
  const body = (await res.json()) as { ok: boolean; message: string };
  assert.equal(body.ok, true);
  assert.equal(body.message, "Mocked CLI 3.1.4 is installed and authenticated, and offers 'model-a'.");
  // Proves the route reached the injected detector rather than a real PATH scan: exactly one call, with no
  // unrelated CLI probes -- the explicit Test scopes discovery and forces fresh evidence.
  assert.equal(detectAgents.mock.callCount(), 1);
  assert.deepEqual(detectAgents.mock.calls[0]?.arguments, [{ agentIds: ["mocked-cli"] }, { force: true }]);

  // Omitted models check CLI readiness without a model mismatch. Keep these requests in the
  // parent's sequence, before its shared detector state changes to unavailable below.
  for (const model of [undefined, null]) {
    const callsBefore = detectAgents.mock.callCount();
    const response = await post(baseUrl, TEST_AGENT_PATH, { agentId: "mocked-cli", model });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      message: "Mocked CLI 3.1.4 is installed and authenticated.",
    });
    assert.equal(detectAgents.mock.callCount(), callsBefore + 1);
    assert.deepEqual(detectAgents.mock.calls[callsBefore]?.arguments, [{ agentIds: ["mocked-cli"] }, { force: true }]);
  }

  await t.test("test-agent: a missing body returns the agentId validation error", async () => {
    const handler = extractRouteHandler(app, "post", "/api/admin/v1/workspaces/:workspaceId/assistant/execution/test-agent");
    const callsBefore = detectAgents.mock.callCount();
    // Exercise absent bodies at the handler seam; express.json() supplies an empty object.
    for (const body of [undefined, null]) {
      const { res, capture } = createCapturingResponse();
      res.locals.principal = { id: "principal-1" };
      await handler({ params: { workspaceId: WORKSPACE_ID }, body }, res);
      assert.equal(capture.statusCode, 400);
      assert.deepEqual(capture.jsonBody, { error: "'agentId' is required", code: "BAD_REQUEST" });
    }
    assert.equal(detectAgents.mock.callCount(), callsBefore);
  });

  available = false;
  const unavailable = await post(baseUrl, TEST_AGENT_PATH, { agentId: "mocked-cli", model: "model-a" });
  assert.equal(unavailable.status, 200);
  assert.deepEqual(await unavailable.json(), { ok: false, message: "'mocked-cli' was not found on this server's PATH." });

  const unknown = await post(baseUrl, TEST_AGENT_PATH, { agentId: "unknown-cli" });
  assert.equal(unknown.status, 200);
  assert.deepEqual(await unknown.json(), { ok: false, message: "'unknown-cli' was not found on this server's PATH." });

  const callsBeforeValidation = detectAgents.mock.callCount();
  assert.equal((await post(baseUrl, TEST_AGENT_PATH, {})).status, 400);
  allowed = false;
  const denied = await post(baseUrl, TEST_AGENT_PATH, { agentId: "mocked-cli" });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).details.permission, "admin.assistant.manage");
  assert.equal(detectAgents.mock.callCount(), callsBeforeValidation);

  allowed = true;
  detectionFails = true;
  const failed = await post(baseUrl, TEST_AGENT_PATH, { agentId: "mocked-cli" });
  assert.equal(failed.status, 500);
  assertAdminResponse({ actual: await failed.json(), expected: { error: "internal error", code: "INTERNAL_ERROR" } }, { failure: {"message":"The assistant task operation could not be completed.","action":"Check the result before repeating this operation. Copy details and report this problem.","step":"assistant task operation"} });
});
