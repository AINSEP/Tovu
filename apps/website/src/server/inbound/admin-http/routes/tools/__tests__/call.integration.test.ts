import "../../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { createAssistantByokModule } from "#src/server/runtime/composition/modules/assistant-byok";
import { registerAdminToolCallRoute, type AdminToolCallDeps } from "../call.js";

const rule = { matchType: "exact", fromPattern: "/pilot-old", toTarget: "/pilot-new", statusCode: 301 };

function fixture(_required: Record<string, never> = {}, { canManage = true } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.principal = { id: "redirect-operator", kind: "user" };
    res.locals.authCredentialKind = req.get("authorization") ? "api_key" : "session";
    next();
  });
  const { errors } = createRouteIncidentReporter();
  const deps = createRouteDeps();
  deps.authorize = async ({ permission }) => ({
    allowed: canManage && permission === "admin.redirects.manage", reason: "test grant",
  });
  return { app, errors, deps };
}

async function listen({ t, app, workspace }: { t: TestContext; app: express.Express; workspace: string }) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>(resolve => server.once("listening", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (body: unknown, options: { origin?: string; workspace?: string; machine?: boolean; query?: string } = {}) =>
    fetch(`${origin}/api/admin/v1/workspaces/${options.workspace ?? workspace}/tools/call${options.query ?? ""}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: options.origin ?? origin,
        ...(options.machine ? { authorization: "Bearer machine" } : {}) },
      body: JSON.stringify(body),
    });
}

function registerWithExecutor({ app, errors, deps, execute }: ReturnType<typeof fixture> & {
  execute: AdminToolCallDeps["execute"];
}, _optional = {}): void {
  registerAdminToolCallRoute({ app, errors, deps: {
    workspaceId: deps.workspaceId, authorize: deps.authorize, execute, mintOperationId: () => "unused",
    describe: ({ toolId }) => ({
      id: toolId, readOnly: false, sideEffects: "mutates-durable-state",
      metadata: { approval: { class: "edit", confirmation: "direct" } },
    }),
  } });
}

test("rejects invalid origin, machine credentials, foreign workspace and caller overrides before execution", async t => {
  const mounted = fixture();
  const calls: unknown[] = [];
  registerWithExecutor({ ...mounted, execute: async call => {
    calls.push(call);
    return { status: "completed", executionId: "unused", output: {} };
  } });
  const { app, deps } = mounted;
  const post = await listen({ t, app, workspace: deps.workspaceId });
  const input = { toolId: "redirects_create", input: rule };
  for (const [body, options, status, copy] of [
    [input, { origin: "https://outside.example" }, 403, /cross-origin/],
    [input, { machine: true }, 403, /operator session/],
    [input, { workspace: "foreign" }, 404, /workspace/],
    [{ ...input, caller: "owner" }, {}, 400, /only toolId and input/],
    [input, { query: "?site=peer" }, 400, /without query parameters/],
    [{ ...input, input: { ...rule, site: "peer" } }, {}, 400, /redirect fields/],
  ] as const) {
    const response = await post(body, options);
    assert.equal(response.status, status);
    assert.match(await response.text(), copy);
  }
  assert.deepEqual(calls, []);
});

test("the tool-call route supplies redirect-specific guidance if the executor throws", async t => {
  const mounted = fixture();
  registerWithExecutor({ ...mounted, execute: async () => { throw new TypeError("private executor failure"); } });
  const post = await listen({ t, app: mounted.app, workspace: mounted.deps.workspaceId });
  const response = await post({ toolId: "redirects_create", input: rule });
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.match(body.error, /The redirect edit did not return a result\. Check the redirect list before submitting again\./);
  assert.equal(body.details.failure.step, "Edit redirect");
  assert.doesNotMatch(JSON.stringify(body), /private executor failure/);
});

test("only admits the two pilot tools and shares one executor with agent calls", async t => {
  const { app, errors, deps } = fixture();
  const mod = createAssistantByokModule({ routeDeps: deps, reporter: errors.reporter });
  mod.registerAdminToolCallRoute({ app, errors });
  const post = await listen({ t, app, workspace: deps.workspaceId });
  for (const toolId of ["redirects_tombstone", "redirects_import", "redirects_list", "mcp__peer__redirects_create"]) {
    const refused = await post({ toolId, input: { id: "unused" } });
    assert.equal(refused.status, 403);
    assert.match(await refused.text(), /Only redirect creation and updates/);
  }

  const created = await post({ toolId: "redirects_create", input: rule });
  assert.equal(created.status, 200, await created.clone().text());
  const { data: { rule: { id, version } }, executionId } = await created.json();
  const { executor } = mod.toolSurface;
  assert.match(executor.getAuditRecord({ executionId })?.runId ?? "", /^operator-session:/);
  const agent = await executor.execute({ run: { id: "agent-run" }, principal: { id: "redirect-operator" },
    toolId: "redirects_update", input: { id, status: "disabled", priority: 7, expectedVersion: version } });
  assert.equal(agent.status, "completed");
  assert.equal(executor.getAuditRecord({ executionId: agent.executionId })?.runId, "agent-run");
  const stale = await post({ toolId: "redirects_update", input: { id, status: "active", expectedVersion: version } });
  assert.equal(stale.status, 409, await stale.clone().text());
  assert.equal((await stale.json()).error.code, "VERSION_CONFLICT");
  const enabled = await post({ toolId: "redirects_update", input: { id, status: "active", expectedVersion: version + 1 } });
  assert.equal(enabled.status, 200, await enabled.clone().text());
  const { data: { rule: updated } } = await enabled.json();
  assert.equal(updated.status, "active");
  assert.equal(updated.version, version + 2);
  assert.equal(updated.priority, 7);
});

test("the redirect handler refuses a session without redirect manage rights", async t => {
  const { app, errors, deps } = fixture({}, { canManage: false });
  createAssistantByokModule({ routeDeps: deps, reporter: errors.reporter }).registerAdminToolCallRoute({ app, errors });
  const post = await listen({ t, app, workspace: deps.workspaceId });
  const refused = await post({ toolId: "redirects_create", input: rule });
  assert.equal(refused.status, 403);
  assert.match(await refused.text(), /permission to manage redirects/);
});
