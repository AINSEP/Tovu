import test from "node:test";
import assert from "node:assert/strict";
import { createDesktopSiteToolGateway } from "./desktop-site-tool-gateway.ts";

function harness() {
  let target: { origin: string; workspaceId: string; generation: object } | undefined = {
    origin: "http://127.0.0.1:3001", workspaceId: "a", generation: {},
  };
  const requests: Array<{ target: unknown; path: string; init: RequestInit }> = [];
  let respond = async ({ path }: { path: string }): Promise<Response> => {
    if (path.endsWith("/executions")) return new Response(JSON.stringify({ type: "result", result: { executionId: "e", status: "completed", output: "done" } }) + "\n");
    if (path.includes("/tools?")) return Response.json({ tools: [{ id: "content.read", description: "Read", readOnly: true }] });
    if (path.includes("?")) return new Response(null, { status: 204 });
    return Response.json({ id: "grant", runId: "r", workspaceId: "a", expiresAt: Date.now() + 60_000 });
  };
  const gateway = createDesktopSiteToolGateway({
    resolveSite: () => target,
    request: async args => { requests.push(args); return respond(args); },
  }, { timeoutMs: 20 });
  const prepare = () => gateway.prepareRun({ runId: "r", scope: { siteDir: "/a", name: "A" }, principal: { id: "desktop-operator" } });
  return { gateway, prepare, requests, current: () => target!, setTarget: (next: typeof target) => { target = next; },
    respond: (next: typeof respond) => { respond = next; } };
}
const call = { principal: { id: "desktop-operator" }, run: { id: "r" }, toolId: "content.read", input: {} };

test("captures the authenticated site target and publishes actual descriptors without wrappers", async () => {
  const h = harness();
  const view = (await h.prepare())!;
  assert.deepEqual(view.descriptors.map(tool => tool.id), ["content.read"]);
  assert.deepEqual(h.requests[0]!.target, h.current());
  assert.deepEqual(JSON.parse(h.requests[0]!.init.body as string), { workspaceId: "a", runId: "r" });
  assert.equal((await view.executor.execute(call)).output, "done");
  await view.release?.({});
  assert.equal(h.requests.at(-1)!.init.method, "DELETE");
});

test("no active site keeps desktop-only operation; stopped site gives an explicit unavailable result", async () => {
  const h = harness();
  assert.equal(await h.gateway.prepareRun({ runId: "r", scope: null, principal: call.principal }), undefined);
  assert.equal(h.requests.length, 0);
  h.setTarget(undefined);
  const view = (await h.prepare())!;
  assert.deepEqual(view.descriptors.map(tool => tool.id), ["site.tools_unavailable"]);
  assert.match(JSON.stringify(await view.executor.execute({ ...call, toolId: "site.tools_unavailable" })), /A.*unavailable/);
});

test("stopping or restarting the selected server cannot retarget an existing run", async () => {
  for (const stopped of [false, true]) {
    const h = harness();
    const view = (await h.prepare())!;
    h.setTarget(stopped ? undefined : { ...h.current(), generation: {} });
    await assert.rejects(view.executor.execute(call), /stopped|restarted|unavailable/);
    assert.equal(h.requests.length, 2, "no execution on the replacement server");
  }
});

test("catalog failure revokes the partially prepared grant and returns unavailable", async () => {
  const h = harness();
  h.respond(async ({ path }) => path.includes("/tools?") ? new Response(null, { status: 401 }) :
    path.includes("?") ? new Response(null, { status: 204 }) : Response.json({ id: "grant", workspaceId: "a", runId: "r", expiresAt: Date.now() + 1000 }));
  const view = (await h.prepare())!;
  assert.equal(view.descriptors[0]!.id, "site.tools_unavailable");
  assert.equal(h.requests.at(-1)!.init.method, "DELETE");
});

test("hung preparation is bounded even if its request port ignores abort", async () => {
  const h = harness();
  h.respond(() => new Promise(() => {}));
  assert.equal((await h.prepare())!.descriptors[0]!.id, "site.tools_unavailable");
});

test("a lost mutation response reports an uncertain outcome and never retries", async () => {
  const h = harness();
  const view = (await h.prepare())!;
  h.respond(async () => { throw new Error("connection reset after write"); });
  await assert.rejects(view.executor.execute(call), { code: "TOOL_OUTCOME_UNKNOWN" });
  assert.equal(h.requests.filter(row => row.path.endsWith("/executions")).length, 1);
});

test("forwards approval surfaces in order and preserves terminal denial", async () => {
  const h = harness();
  const view = (await h.prepare())!;
  const emission = { channel: "mcp-ui", payload: { resource: { text: "approval" } } };
  h.respond(async () => new Response([
    { type: "surface", emission }, { type: "result", result: { executionId: "e", status: "confirmation-denied" } },
  ].map(line => JSON.stringify(line)).join("\n") + "\n"));
  const surfaces: unknown[] = [];
  const result = await view.executor.execute(call, { emitSurface: async value => { surfaces.push(value); } });
  assert.deepEqual(surfaces, [emission]);
  assert.equal(result.status, "confirmation-denied");
});

test("rejects calls from another run and execution after release before dispatch", async () => {
  const h = harness();
  const view = (await h.prepare())!;
  await assert.rejects(view.executor.execute({ ...call, run: { id: "other" } }));
  await view.release?.({});
  await assert.rejects(view.executor.execute(call));
  assert.equal(h.requests.filter(row => row.path.endsWith("/executions")).length, 0);
});

test("approval answers are correlated to their originating run and call", async () => {
  const h = harness();
  const view = (await h.prepare())!;
  const emission = { channel: "mcp-ui", payload: { params: { __exchangeId: "approval-1" } } };
  h.respond(async ({ path }) => {
    if (path.endsWith("/executions")) return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "surface", emission }) + "\n"));
    } }));
    return Response.json({ delivered: true }, { status: 202 });
  });
  const controller = new AbortController();
  let shown!: () => void;
  const visible = new Promise<void>(resolve => { shown = resolve; });
  const execution = view.executor.execute(call, { signal: controller.signal, emitSurface: async () => { shown(); } });
  await visible;
  await assert.rejects(h.gateway.answerSurface({ toolName: "other", params: { __exchangeId: "approval-1" } }));
  await h.gateway.answerSurface({ toolName: "content.read", params: { __exchangeId: "approval-1", decision: "confirm" } });
  assert.equal(h.requests.at(-1)!.path, "/api/admin/v1/mcp-ui/tool-calls");
  controller.abort();
  await assert.rejects(execution);
  await assert.rejects(h.gateway.answerSurface({ toolName: "content.read", params: { __exchangeId: "approval-1" } }));
});

test("server errors retain their machine code rather than becoming an uncertain transport failure", async () => {
  const h = harness();
  const view = (await h.prepare())!;
  h.respond(async () => new Response(JSON.stringify({ type: "throw", error: { name: "Error", message: "Permission removed", code: "FORBIDDEN" } }) + "\n"));
  await assert.rejects(view.executor.execute(call), { code: "FORBIDDEN", message: "Permission removed" });
});

test("a restarted site during discovery cannot finish preparing the old grant", async () => {
  const h = harness();
  h.respond(async ({ path }) => {
    if (!path.includes("/tools?")) return Response.json({ id: "grant", workspaceId: "a", runId: "r", expiresAt: Date.now() + 1000 });
    h.setTarget({ ...h.current(), generation: {} });
    return Response.json({ tools: [{ id: "content.read" }] });
  });
  assert.equal((await h.prepare())!.descriptors[0]!.id, "site.tools_unavailable");
  assert.equal(h.requests.length, 2, "no grant revocation request to the new process");
});
