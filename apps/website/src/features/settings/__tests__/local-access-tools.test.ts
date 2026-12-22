import "../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { META_TOOLS, scriptedCall } from "@jini-ai/mcp";
import express from "express";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createRouteDeps } from "#src/server/runtime/composition/app";
import { createAssistantByokModule } from "#src/server/runtime/composition/modules/assistant-byok";

const get = "settings.local_access.get";
const set = "settings.local_access.set";
const proof = ["shell", "proof"].join("-");
type Mode = "open" | "locked";

async function fixture() {
  const deps = createRouteDeps();
  await deps.identityReady;
  const owner = await deps.ownerPrincipalId;
  const { errors } = createRouteIncidentReporter();
  let mode: Mode = "open";
  const writes: Mode[] = [];
  const mod = createAssistantByokModule({ routeDeps: deps, reporter: errors.reporter }, {
    localAccess: {
      mode: () => mode,
      set: async ({ localAccess }) => {
        if (mode !== localAccess) writes.push(localAccess);
        mode = localAccess;
        return { localAccess };
      },
      acceptsCapability: ({ req }) => req.headers["x-tovu-desktop-owner-signin"] === proof,
      appendCookie: ({ res }) => res.setHeader("Set-Cookie", "test=issued; HttpOnly"),
    },
  });
  const { toolSurface: surface } = mod;
  const list = async (principalId: string) => (await surface.daemonCalls.listToolsFor({ principalId }))
    .filter(tool => tool.id === get || tool.id === set);
  const run = { id: "settings" };
  const exec = (id: string, toolId: string, input = {}) =>
    surface.daemonCalls.executor.execute({ principal: { id }, run, toolId, input });
  const describe = (id: string, toolId: string) =>
    surface.executeTool({ principal: { id }, run, call: { name: META_TOOLS.describe, input: { id: toolId } } });
  return { mod, deps, errors, owner, surface, list, exec, describe, writes, run };
}

/** A real principal holding the built-in admin role, which is not site ownership. */
async function addBuiltinAdmin(deps: Awaited<ReturnType<typeof fixture>>["deps"]): Promise<string> {
  const { workspaceId } = deps;
  const id = "built-in-admin";
  const role = await deps.roleRepo.findByName({ workspaceId, name: "admin" });
  assert.ok(role);
  await deps.principalRepo.save({ id, workspaceId, kind: "user", displayName: id, status: "active", createdAt: new Date().toISOString() });
  await deps.principalRoleRepo.save({ id: `pr-${id}`, workspaceId, principalId: id, roleId: role.id });
  return id;
}

test("a built-in admin holding the tools' declared permission is still refused local access, get and set", async () => {
  const { deps, list, exec, describe, writes } = await fixture();
  const admin = await addBuiltinAdmin(deps);
  assert.equal((await deps.authorize({ workspaceId: deps.workspaceId, principalId: admin, permission: "admin.assistant.use" })).allowed, true);
  assert.deepEqual(await list(admin), []);
  for (const toolId of [get, set]) {
    assert.equal((await describe(admin, toolId)).isError, true);
    assert.notEqual((await exec(admin, toolId, toolId === get ? {} : { localAccess: "locked" })).status, "completed");
  }
  assert.deepEqual(writes, []);
});

test("the owner discovers both direct controls and changes both ways without a card", async () => {
  const { owner, list, exec, describe, surface, run, writes } = await fixture();
  const tools = await list(owner);
  assert.deepEqual(tools.map(tool => tool.id).sort(), [get, set]);
  for (const tool of tools) {
    assert.equal(tool.metadata?.approval?.confirmation, "direct");
    assert.equal((await describe(owner, tool.id)).isError, undefined);
  }
  assert.deepEqual((await exec(owner, get)).output, { localAccess: "open" });
  for (const localAccess of ["locked", "locked", "open"]) {
    assert.deepEqual((await exec(owner, set, { localAccess })).output, { localAccess });
  }
  const byok = await surface.executeTool({ principal: { id: owner }, run, call: scriptedCall(set, { localAccess: "locked" }) });
  assert.equal(byok.isError, undefined, JSON.stringify(byok.content));
  assert.deepEqual(writes, ["locked", "open", "locked"]);
  for (const input of [{}, { localAccess: "invalid" }, { localAccess: "open", workspace: "foreign" }]) {
    assert.notEqual((await exec(owner, set, input)).status, "completed");
  }
  assert.notEqual((await exec(owner, get, { extra: true })).status, "completed");
});

test("standalone, non-owners, visitors and demoted owners cannot discover or directly invoke local access", async () => {
  const { deps, errors, owner, list, exec, describe, writes } = await fixture();
  const standalone = createAssistantByokModule({ routeDeps: deps, reporter: errors.reporter }).toolSurface;
  assert.ok(!(await standalone.daemonCalls.listToolsFor({ principalId: owner })).some(tool => tool.id === get || tool.id === set));
  assert.notEqual((await standalone.executor.execute({ principal: { id: owner }, run: { id: "offline" }, toolId: get, input: {} })).status, "completed");
  assert.equal((await list(owner)).length, 2);
  const { workspaceId } = deps;
  for (const { roleId } of await deps.principalRoleRepo.listByPrincipalId({ workspaceId, principalId: owner })) {
    for (const { policyId } of await deps.rolePolicyRepo.listByRoleId({ workspaceId, roleId })) {
      for (const row of await deps.policyPermissionRepo.listByPolicyId({ workspaceId, policyId })) {
        if (row.permission === "*") await deps.policyPermissionRepo.delete({ workspaceId, id: row.id });
      }
    }
  }
  for (const id of [owner, "editor", "anonymous-visitor"]) {
    assert.deepEqual(await list(id), []);
    for (const toolId of [get, set]) {
      assert.equal((await describe(id, toolId)).isError, true);
      assert.notEqual((await exec(id, toolId, toolId === get ? {} : { localAccess: "locked" })).status, "completed");
    }
  }
  assert.deepEqual(writes, []);
});

test("the owning shell alone can switch via its workspace session and receives a launch cookie", async t => {
  const { owner, deps, errors, mod, writes } = await fixture();
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.principal = { id: req.get("test-caller") ?? owner, kind: "user" };
    res.locals.authCredentialKind = req.get("authorization") ? "api_key" : "session";
    next();
  });
  mod.registerAdminToolCallRoute({ app, errors });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>(resolve => server.once("listening", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (headers: Record<string, string>, workspace = deps.workspaceId, toolId = set) =>
    fetch(`${origin}/api/admin/v1/workspaces/${workspace}/tools/call`, {
      method: "POST", headers: { "content-type": "application/json", origin, "x-tovu-desktop-owner-signin": proof, ...headers },
      body: JSON.stringify({ toolId, input: toolId === get ? {} : { localAccess: "locked" } }),
    });
  assert.equal((await post({}, "foreign")).status, 404);
  assert.equal((await post({ "x-tovu-desktop-owner-signin": "" }, deps.workspaceId, get)).status, 403);
  const admin = await addBuiltinAdmin(deps);
  for (const toolId of [get, set]) assert.equal((await post({ "test-caller": admin }, deps.workspaceId, toolId)).status, 403);
  const denied: Record<string, string>[] = [{ "test-caller": "editor" }, { authorization: "machine" }, { "x-tovu-desktop-owner-signin": "" }, { origin: "https://foreign.example" }];
  for (const headers of denied) {
    const response = await post(headers);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.deepEqual(writes, []);
  const response = await post({});
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual((await response.json()).data, { localAccess: "locked" });
  assert.match(response.headers.get("set-cookie") ?? "", /HttpOnly/);
  assert.deepEqual(writes, ["locked"]);
});
