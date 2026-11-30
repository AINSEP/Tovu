import assert from "node:assert/strict";
import test from "node:test";
import { createCapturingResponse } from "#src/server/__tests__/helpers/http-test-server";
import { guardExternalMcpRequest } from "../guard.js";
import type { ExternalMcpRouteDeps } from "../deps.js";

for (const requestedWorkspaceId of [undefined, null, "", "foreign-workspace", 7]) {
  test(`external MCP workspace ${String(requestedWorkspaceId)} is refused before principal or permission lookup`, async () => {
    const { res, capture } = createCapturingResponse();
    const calls: unknown[] = [];
    const deps = { workspaceId: "site-workspace", authorize: async (input: unknown) => {
      calls.push(input); return { allowed: true, reason: "grant" };
    } } as ExternalMcpRouteDeps;
    assert.equal(await guardExternalMcpRequest({ deps, requestedWorkspaceId, res }), false);
    assert.deepEqual(capture, { statusCode: 404, jsonBody: { error: "workspace was not found" } });
    assert.deepEqual(calls, []);
  });
}

test("external MCP denial asks ambient authorization for the exact integration scope", async () => {
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "operator-7" };
  res.locals.publishTrust = { capabilities: ["admin.integrations.manage"] };
  const calls: unknown[] = [];
  const deps = { workspaceId: "site-workspace", authorize: async (input: unknown) => {
    calls.push(input); return { allowed: false, reason: "no_grant" };
  } } as ExternalMcpRouteDeps;
  assert.equal(await guardExternalMcpRequest({ deps, requestedWorkspaceId: "site-workspace", res }), false);
  assert.deepEqual(calls, [{ principalId: "operator-7", workspaceId: "site-workspace",
    permission: "admin.integrations.manage", entityType: "integration" }]);
  assert.deepEqual(capture, { statusCode: 403, jsonBody: {
    error: "principal 'operator-7' is not authorized for 'admin.integrations.manage' (no_grant)", code: "FORBIDDEN",
    details: { permission: "admin.integrations.manage", reason: "no_grant" },
  } });
});

test("external MCP permission grant returns true without answering the response", async () => {
  const { res, capture } = createCapturingResponse();
  res.locals.principal = { id: "operator-7" };
  const calls: unknown[] = [];
  const deps = { workspaceId: "site-workspace", authorize: async (input: unknown) => {
    calls.push(input); return { allowed: true, reason: "grant" };
  } } as ExternalMcpRouteDeps;
  assert.equal(await guardExternalMcpRequest({ deps, requestedWorkspaceId: "site-workspace", res }), true);
  assert.deepEqual(calls, [{ principalId: "operator-7", workspaceId: "site-workspace",
    permission: "admin.integrations.manage", entityType: "integration" }]);
  assert.deepEqual(capture, { statusCode: 200, jsonBody: undefined });
});

test("external MCP requires an authenticated principal for the matching workspace", async () => {
  const { res, capture } = createCapturingResponse();
  const calls: unknown[] = [];
  const deps = { workspaceId: "site-workspace", authorize: async (input: unknown) => {
    calls.push(input); return { allowed: true, reason: "grant" };
  } } as ExternalMcpRouteDeps;
  await assert.rejects(guardExternalMcpRequest({ deps, requestedWorkspaceId: "site-workspace", res }), {
    name: "Error", message: "getAuthedPrincipal: no principal on res.locals — requireAdminSession must run before this route",
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(capture, { statusCode: 200, jsonBody: undefined });
});

for (const error of [new Error("permission store unavailable"), "permission store unavailable"]) {
  test(`external MCP authorization ${typeof error === "string" ? "non-Error" : "Error"} failure propagates without granting access or writing a refusal`, async () => {
    const { res, capture } = createCapturingResponse();
    res.locals.principal = { id: "operator-7" };
    const deps = { workspaceId: "site-workspace", authorize: async () => { throw error; } } as unknown as ExternalMcpRouteDeps;
    await assert.rejects(guardExternalMcpRequest({ deps, requestedWorkspaceId: "site-workspace", res }), received => {
      assert.strictEqual(received, error); return true;
    });
    assert.deepEqual(capture, { statusCode: 200, jsonBody: undefined });
  });
}
