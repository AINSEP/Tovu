import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { LOCAL_ACCESS_GET, LOCAL_ACCESS_SET } from "#src/contracts/core/tool-metadata/local-access";
import { registerAdminToolCallRoute, toolCallRoute, type AdminToolCallDeps } from "../call.js";

/**
 * @file The branches of the admin tool-call route that the redirect-focused suites do not reach: the
 * plain-words refusals for a malformed call, the allowlisted copy for every way the executor can refuse
 * or fail a redirect edit, the owner-only local access switch with its launch cookie, and the contract
 * when the host hands the handler no caller, signal or authorizer. Real HTTP; the executor is a fake
 * that records exactly what the route asked it to run.
 */
const rule = { matchType: "exact", fromPattern: "/old", toTarget: "/new", statusCode: 301 };
type Executed = Parameters<AdminToolCallDeps["execute"]>;
type Result = Awaited<ReturnType<AdminToolCallDeps["execute"]>>;

async function mount(t: TestContext, { execute, localAccess }: { execute: (...call: Executed) => Promise<Result>; localAccess?: AdminToolCallDeps["localAccess"] }) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.principal = { id: req.get("test-caller") ?? "owner", kind: "user" };
    res.locals.authCredentialKind = "session";
    next();
  });
  registerAdminToolCallRoute({ app, errors: createRouteIncidentReporter().errors, deps: {
    workspaceId: "local", authorize: async () => ({ allowed: true, reason: "test grant" }), execute, localAccess,
    mintOperationId: () => "op-1",
    describe: ({ toolId }) => ({ id: toolId, readOnly: false, sideEffects: "mutates-durable-state", metadata: { approval: { class: "edit", confirmation: "direct" } } }),
  } });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>(resolve => server.once("listening", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (body: unknown, headers: Record<string, string> = {}) => fetch(`${origin}/api/admin/v1/workspaces/local/tools/call`, {
    method: "POST", headers: { "content-type": "application/json", origin, ...headers }, body: JSON.stringify(body),
  });
}

const refuseExecution = async (): Promise<Result> => assert.fail("a refused call must not execute");

test("a call that is not a {toolId, input} object is refused in plain words before anything runs", async t => {
  const post = await mount(t, { execute: refuseExecution });
  for (const [body, message] of [
    [[], /Send only toolId and input/],
    [{ input: rule }, /Enter a tool ID and send its input as an object/],
    [{ toolId: "redirects_create" }, /Enter a tool ID and send its input as an object/],
    [{ toolId: 7, input: rule }, /Enter a tool ID and send its input as an object/],
    [{ toolId: "redirects_create", input: [rule] }, /Enter a tool ID and send its input as an object/],
  ] as const) {
    const response = await post(body);
    assert.equal(response.status, 400);
    assert.match(await response.text(), message);
  }
});

const REFUSALS: Array<{ name: string; result: Result; status: number; code: string; copy: RegExp }> = [
  { name: "a denied call", result: { executionId: "e", status: "denied" }, status: 403, code: "FORBIDDEN", copy: /does not have permission to manage redirects/ },
  { name: "a declined confirmation", result: { executionId: "e", status: "confirmation-denied" }, status: 403, code: "FORBIDDEN", copy: /does not have permission to manage redirects/ },
  { name: "a missing redirect", result: { executionId: "e", status: "failed", errorKind: "validation", error: "REDIRECTS_NOT_FOUND: id r-secret-1" }, status: 404, code: "NOT_FOUND", copy: /no longer exists/ },
  { name: "a duplicate source", result: { executionId: "e", status: "failed", errorKind: "validation", error: "REDIRECTS_CONFLICT: /old" }, status: 409, code: "CONFLICT", copy: /already uses this source/ },
  { name: "a redirect loop", result: { executionId: "e", status: "failed", errorKind: "validation", error: "REDIRECTS_LOOP: /old" }, status: 422, code: "VALIDATION_FAILED", copy: /redirect loop/ },
  { name: "a destination that is not allowed", result: { executionId: "e", status: "failed", errorKind: "validation", error: "REDIRECTS_TARGET_NOT_ALLOWED: https://elsewhere.example" }, status: 422, code: "VALIDATION_FAILED", copy: /allowed redirect destination/ },
  { name: "a code this route does not know", result: { executionId: "e", status: "failed", errorKind: "validation", error: "REDIRECTS_FUTURE_RULE: detail" }, status: 422, code: "VALIDATION_FAILED", copy: /Check the redirect match type/ },
  { name: "a validation failure without any text", result: { executionId: "e", status: "failed", errorKind: "validation" }, status: 422, code: "VALIDATION_FAILED", copy: /Check the redirect match type/ },
  { name: "a failure that is not a validation", result: { executionId: "e", status: "failed", errorKind: "internal", error: "disk detail" }, status: 503, code: "SERVICE_UNAVAILABLE", copy: /did not return a result\. Check the redirect list before submitting again\./ },
];

for (const { name, result, status, code, copy } of REFUSALS) {
  test(`${name} is answered with the route's own copy and never the executor's text`, async t => {
    const post = await mount(t, { execute: async () => result });
    const response = await post({ toolId: "redirects_create", input: rule });
    assert.equal(response.status, status);
    const text = await response.text();
    assert.match(text, copy);
    assert.equal((JSON.parse(text) as { code?: string; error?: { code: string } }).code ?? JSON.parse(text).error?.code, code);
    assert.doesNotMatch(text, /r-secret-1|elsewhere\.example|disk detail|REDIRECTS_/);
  });
}

function localAccessHost(log: string[]): NonNullable<AdminToolCallDeps["localAccess"]> {
  return {
    mode: () => "open", set: async ({ localAccess }) => ({ localAccess }),
    isOwner: async ({ principalId }) => principalId === "owner",
    acceptsCapability: ({ req }) => req.headers["x-desktop-proof"] === "proof",
    appendCookie: ({ res }) => { log.push("cookie"); res.setHeader("Set-Cookie", "launch=issued; HttpOnly"); },
  };
}

test("only the owner inside the desktop shell can reach local access, and everyone else gets the same plain refusal", async t => {
  const cookies: string[] = [];
  const post = await mount(t, { execute: refuseExecution, localAccess: localAccessHost(cookies) });
  const call = { toolId: LOCAL_ACCESS_SET, input: { localAccess: "locked" } };
  const callers: Array<Record<string, string>> = [{}, { "x-desktop-proof": "proof", "test-caller": "editor" }];
  for (const headers of callers) {
    const response = await post(call, headers);
    assert.equal(response.status, 403);
    assert.match(await response.text(), /Open this site as the owner in Tovu Desktop/);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.deepEqual(cookies, []);
});

test("with no local access host at all, the switch is refused rather than reaching the executor", async t => {
  const post = await mount(t, { execute: refuseExecution });
  const response = await post({ toolId: LOCAL_ACCESS_GET, input: {} }, { "x-desktop-proof": "proof" });
  assert.equal(response.status, 403);
  assert.match(await response.text(), /Open this site as the owner in Tovu Desktop/);
});

test("locking from the owning shell is run as an operator session and hands back the launch cookie; reading and opening do not", async t => {
  const cookies: string[] = [];
  const calls: Array<{ toolId: string; input: unknown; principal: unknown; run: unknown }> = [];
  const post = await mount(t, { localAccess: localAccessHost(cookies), execute: async call => {
    calls.push({ toolId: call.toolId, input: call.input, principal: call.principal, run: call.run });
    return { executionId: `exec-${calls.length}`, status: "completed", output: { localAccess: call.toolId === LOCAL_ACCESS_SET ? (call.input as { localAccess: string }).localAccess : "locked" } };
  } });
  const shell = { "x-desktop-proof": "proof" };
  const locked = await post({ toolId: LOCAL_ACCESS_SET, input: { localAccess: "locked" } }, shell);
  assert.equal(locked.status, 200);
  assert.deepEqual(await locked.json(), { data: { localAccess: "locked" }, executionId: "exec-1" });
  assert.match(locked.headers.get("set-cookie") ?? "", /HttpOnly/);
  const opened = await post({ toolId: LOCAL_ACCESS_SET, input: { localAccess: "open" } }, shell);
  assert.deepEqual((await opened.json()).data, { localAccess: "open" });
  assert.equal(opened.headers.get("set-cookie"), null, "opening issues no launch cookie");
  const read = await post({ toolId: LOCAL_ACCESS_GET, input: {} }, shell);
  assert.deepEqual((await read.json()).data, { localAccess: "locked" });
  assert.equal(read.headers.get("set-cookie"), null, "reading issues no launch cookie");
  assert.deepEqual(cookies, ["cookie"]);
  assert.deepEqual(calls.map(call => [call.toolId, call.principal, call.run]), [
    [LOCAL_ACCESS_SET, { id: "owner" }, { id: "operator-session:op-1" }],
    [LOCAL_ACCESS_SET, { id: "owner" }, { id: "operator-session:op-1" }],
    [LOCAL_ACCESS_GET, { id: "owner" }, { id: "operator-session:op-1" }],
  ]);
});

test("a local access change the executor cannot confirm is reported as unconfirmed, and bad input as a field check", async t => {
  const outcomes: Result[] = [
    { executionId: "e", status: "failed", errorKind: "validation", error: "private detail" },
    { executionId: "e", status: "failed", errorKind: "internal", error: "private detail" },
    { executionId: "e", status: "completed", output: { localAccess: "ajar" } },
    { executionId: "e", status: "completed", output: "locked" },
  ];
  const post = await mount(t, { localAccess: localAccessHost([]), execute: async () => outcomes.shift()! });
  const shell = { "x-desktop-proof": "proof" };
  const invalid = await post({ toolId: LOCAL_ACCESS_SET, input: { localAccess: "ajar" } }, shell);
  assert.equal(invalid.status, 400);
  assert.match(await invalid.text(), /Check the local access mode and input fields/);
  for (const _ of [0, 1, 2]) {
    const response = await post({ toolId: LOCAL_ACCESS_SET, input: { localAccess: "locked" } }, shell);
    assert.equal(response.status, 503);
    const text = await response.text();
    assert.match(text, /Local access could not be confirmed\. Check Tovu Desktop and retry\./);
    assert.doesNotMatch(text, /private detail/);
  }
});

test("a handler the host calls with no caller refuses to run, and one called with no signal or authorizer passes neither on", async () => {
  const seen: unknown[] = [];
  const executeOptions: unknown[] = [];
  const deps = {
    workspaceId: "local", authorize: async () => ({ allowed: true, reason: "test" }),
    execute: async (_call: unknown, options?: unknown) => { executeOptions.push(options); return { executionId: "e", status: "completed", output: { saved: true } } as Result; },
    operatorWrites: new Map([["plugins_uninstall", async (required: object, optional?: object) => { seen.push([required, optional]); return { ok: true as const, value: { done: true } }; }]]),
    describe: ({ toolId }: { toolId: string }) => ({ id: toolId, readOnly: false, sideEffects: "mutates-durable-state", metadata: { approval: { class: "edit", confirmation: "direct" } } }),
    mintOperationId: () => "op-2",
  } as unknown as AdminToolCallDeps;
  const input = (toolId: string, body: Record<string, unknown>) => ({ toolId, input: body, raw: {} as never });
  const anonymous = await toolCallRoute.handle({ input: input("redirects_create", rule), deps, context: undefined } as never);
  assert.deepEqual(anonymous, { ok: false, error: { code: "UNAUTHORIZED", message: "Sign in to the admin to use admin tools." } });
  assert.deepEqual(executeOptions, [], "an unidentified caller never reaches the executor");

  const operator = { id: "owner", kind: "user" };
  const written = await toolCallRoute.handle({ input: input("plugins_uninstall", {}), deps, context: operator } as never);
  assert.equal(written.ok, true);
  assert.deepEqual(Object.keys((seen[0] as [object, object])[0]).sort(), ["context", "input"], "no authorizer key is invented for the operator write");
  const edited = await toolCallRoute.handle({ input: input("redirects_create", rule), deps, context: operator } as never);
  assert.equal(edited.ok, true);
  assert.deepEqual(executeOptions, [{}], "the executor is given no signal when the host has none");

  const cookies: string[] = [];
  const shellDeps = { ...deps, localAccess: localAccessHost(cookies), trustedShell: { appendCookie: () => { cookies.push("cookie"); } } } as unknown as AdminToolCallDeps;
  const locked = await toolCallRoute.handle({ input: input(LOCAL_ACCESS_SET, { localAccess: "locked" }), deps: shellDeps, context: operator } as never);
  assert.equal(locked.ok, false, "this executor's output carries no localAccess value to confirm");
  assert.deepEqual(executeOptions, [{}, {}], "local access is run with no signal either");
});
