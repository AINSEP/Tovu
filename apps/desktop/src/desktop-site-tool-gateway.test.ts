import test from "node:test";
import assert from "node:assert/strict";
import { createDesktopSiteToolGateway } from "./desktop-site-tool-gateway.ts";

function harness(options: Parameters<typeof createDesktopSiteToolGateway>[1] = {}) {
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
  }, { timeoutMs: 20, ...options });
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

test("a refused site execution keeps its status and redacted reason", async () => {
  const h = harness({ scheduleDeadline: () => () => {} });
  const view = (await h.prepare())!;
  const fixtureToken = "sk-ant-api03-" + "a".repeat(40);
  h.respond(async () => Response.json({ error: { message: `Reopen the site and sign in again. ${fixtureToken}` } }, { status: 403 }));
  await assert.rejects(view.executor.execute(call), (error: Error & { code?: string }) =>
    error.code === "TOOL_NOT_DISPATCHED" &&
    error.message.includes("HTTP 403") &&
    error.message.includes("Reopen the site and sign in again.") &&
    !error.message.includes(fixtureToken));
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

test("preserves validated record IDs from the authenticated site's execution stream", async () => {
  const h = harness({ scheduleDeadline: () => () => {} });
  const view = (await h.prepare())!;
  try {
    h.respond(async ({ path }) => {
      if (!path.endsWith("/executions")) return new Response(null, { status: 204 });
      const result = { executionId: "e", status: "failed", errorKind: "validation", error: "Unknown record",
        recordIds: ["page-1", "page-1", "invalid id"] };
      return new Response(JSON.stringify({ type: "result", result }) + "\n");
    });
    const result = await view.executor.execute(call);
    assert.equal(result.status, "failed");
    assert.deepEqual(result.recordIds, ["page-1"]);
  } finally { await view.release({}); }
});

test("rejects calls from another run and execution after release before dispatch", async () => {
  const h = harness();
  const view = (await h.prepare())!;
  await assert.rejects(view.executor.execute({ ...call, run: { id: "other" } }), { message: "Foreign site tool call" });
  assert.equal(h.requests.filter(row => row.path.endsWith("/executions")).length, 0);
  await view.release?.({});
  await assert.rejects(view.executor.execute(call), { message: "Site stopped or restarted; tools unavailable for this run" });
  assert.equal(h.requests.filter(row => row.path.endsWith("/executions")).length, 0);
});

test("aborting an in-flight mutation keeps its unknown outcome and disposes the reader and deadline", async () => {
  const deadlines = new Set<() => void>();
  const h = harness({ scheduleDeadline: ({ expire }) => {
    deadlines.add(expire);
    return () => { deadlines.delete(expire); };
  } });
  const view = (await h.prepare())!;
  const emission = { channel: "mcp-ui", payload: { params: { __exchangeId: "approval-1" } } };
  let canceled = 0;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify({ type: "surface", emission }) + "\n")); },
    cancel() { canceled++; },
  });
  h.respond(async ({ path }) => path.endsWith("/executions") ? new Response(stream) : Response.json({ delivered: true }, { status: 202 }));
  const controller = new AbortController();
  const reason = new Error("operator left the conversation");
  let shown!: () => void;
  const visible = new Promise<void>(resolve => { shown = resolve; });
  const execution = view.executor.execute(call, { signal: controller.signal, emitSurface: async () => { shown(); } });
  const rejected = assert.rejects(execution, (error: unknown) =>
    error instanceof Error && (error as Error & { code?: string }).code === "TOOL_OUTCOME_UNKNOWN" && error.cause === reason);
  await visible;
  assert.equal(deadlines.size, 1);
  await assert.rejects(h.gateway.answerSurface({ toolName: "other", params: { __exchangeId: "approval-1" } }), { message: "Unknown or expired site approval" });
  await h.gateway.answerSurface({ toolName: "content.read", params: { __exchangeId: "approval-1", decision: "confirm" } });
  assert.equal(h.requests.at(-1)!.path, "/api/admin/v1/mcp-ui/tool-calls");
  controller.abort(reason);
  await rejected;
  assert.equal(canceled, 1);
  assert.equal(stream.locked, false);
  assert.equal(deadlines.size, 0);
  await assert.rejects(h.gateway.answerSurface({ toolName: "content.read", params: { __exchangeId: "approval-1" } }), { message: "Unknown or expired site approval" });
  assert.equal(h.requests.filter(row => row.path.endsWith("/executions")).length, 1);
});

test("an abort before dispatch preserves the reason and sends zero execution posts", async () => {
  const h = harness();
  const view = (await h.prepare())!;
  const reason = new Error("turn already closed");
  await assert.rejects(view.executor.execute(call, { signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.equal(h.requests.filter(row => row.path.endsWith("/executions")).length, 0);
});

test("approval replies preserve upstream references and handle malformed failure bodies", async () => {
  const h = harness({ scheduleDeadline: () => () => {} });
  const view = (await h.prepare())!;
  const approval = { toolName: call.toolId, params: { __exchangeId: "approval-1" } };
  const emission = { channel: "mcp-ui", payload: approval };
  const errorId = "ERR-0000-0000-0000-0001";
  const replies = [
    Response.json({ errorId }, { status: 500 }),
    Response.json({ error: { errorId } }, { status: 500 }),
    Response.json({ code: "SURFACE_NOT_PENDING" }, { status: 409 }),
    Response.json({ errorId: 7, error: { errorId } }, { status: 500 }),
    Response.json({ error: null }, { status: 500 }),
    new Response("invalid json", { status: 500 }),
  ];
  h.respond(async ({ path }) => path.endsWith("/executions") ? new Response([
    { type: "surface", emission }, { type: "result", result: { executionId: "e", status: "confirmation-denied" } },
  ].map(line => JSON.stringify(line)).join("\n") + "\n") : replies.shift()!);
  const result = await view.executor.execute(call, { emitSurface: async () => {
    await assert.rejects(h.gateway.answerSurface(approval), { errorId });
    await assert.rejects(h.gateway.answerSurface(approval), { errorId });
    await assert.rejects(h.gateway.answerSurface(approval), { message: "Unknown or expired site approval" });
    await assert.rejects(h.gateway.answerSurface(approval), { errorId });
    await assert.rejects(h.gateway.answerSurface(approval), { message: "Could not deliver site approval (HTTP 500)" });
    await assert.rejects(h.gateway.answerSurface(approval), {
      message: "Could not deliver site approval (HTTP 500): The site returned invalid JSON. Try again from the site's admin screen.",
    });
  } });
  assert.equal(result.status, "confirmation-denied");
});

test("a refused approval keeps the site's code and message beside the status, with secrets masked", async () => {
  const h = harness({ scheduleDeadline: () => () => {} });
  const view = (await h.prepare())!;
  const approval = { toolName: call.toolId, params: { __exchangeId: "approval-1" } };
  const emission = { channel: "mcp-ui", payload: approval };
  const secret = "sk-ant-api03-" + "a".repeat(40);
  const replies = [
    Response.json({ code: "SURFACE_CLOSED", message: "This card was already answered" }, { status: 409 }),
    Response.json({ error: { code: "BAD_ANSWER", message: `rejected ${secret}` } }, { status: 400 }),
  ];
  h.respond(async ({ path }) => path.endsWith("/executions") ? new Response([
    { type: "surface", emission }, { type: "result", result: { executionId: "e", status: "confirmation-denied" } },
  ].map(line => JSON.stringify(line)).join("\n") + "\n") : replies.shift()!);
  await view.executor.execute(call, { emitSurface: async () => {
    await assert.rejects(h.gateway.answerSurface(approval), { message: "Could not deliver site approval (HTTP 409): SURFACE_CLOSED: This card was already answered" });
    await assert.rejects(h.gateway.answerSurface(approval), (error: Error) => error.message.includes("(HTTP 400): BAD_ANSWER: rejected ") && !error.message.includes(secret));
  } });
});

test("a refusal body that cannot be read keeps why, redacted, and is logged", async t => {
  const h = harness({ scheduleDeadline: () => () => {} });
  const view = (await h.prepare())!;
  const approval = { toolName: call.toolId, params: { __exchangeId: "approval-1" } };
  const emission = { channel: "mcp-ui", payload: approval };
  const secret = "sk-ant-api03-" + "a".repeat(40);
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args.join(" ")); });
  const cutOff = () => new Response(new ReadableStream({ start(controller) {
    controller.error(new TypeError(`connection reset by the site ${secret}`));
  } }), { status: 502 });
  h.respond(async ({ path }) => path.endsWith("/executions") ? new Response([
    { type: "surface", emission }, { type: "result", result: { executionId: "e", status: "confirmation-denied" } },
  ].map(line => JSON.stringify(line)).join("\n") + "\n") : cutOff());
  await view.executor.execute(call, { emitSurface: async () => {
    await assert.rejects(h.gateway.answerSurface(approval), (error: Error) =>
      error.message.includes("(HTTP 502): The site response could not be read (TypeError: connection reset by the site") && !error.message.includes(secret));
  } });
  assert.ok(warnings.some(line => line.includes("TypeError: connection reset by the site")), "the read failure is logged with its class and redacted message");
  assert.ok(warnings.every(line => !line.includes(secret)), "the log never carries the secret");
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

test("a nested approval incident carries its status, reference and redacted reason", async () => {
  const h = harness({ scheduleDeadline: () => () => {} });
  const view = (await h.prepare())!;
  const approval = { toolName: call.toolId, params: { __exchangeId: "approval-1" } };
  const emission = { channel: "mcp-ui", payload: approval };
  const errorId = "ERR-ABCD-EF01-2345-6789";
  h.respond(async ({ path }) => path.endsWith("/executions") ? new Response([
    { type: "surface", emission }, { type: "result", result: { executionId: "e", status: "confirmation-denied" } },
  ].map(line => JSON.stringify(line)).join("\n") + "\n") : Response.json({
    error: { code: "INTERNAL_ERROR", message: "Could not store the approval", details: { errorId } },
  }, { status: 503 }));
  await view.executor.execute(call, { emitSurface: async () => {
    await assert.rejects(h.gateway.answerSurface(approval), {
      errorId, status: 503, message: `Could not deliver site approval (HTTP 503): INTERNAL_ERROR: Could not store the approval (ID ${errorId})`,
    });
  } });
});
