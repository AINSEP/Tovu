import "../../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import express from "express";
import { createRouteDeps } from "../../app.js";
import { registerAuthRoutes } from "#src/server/inbound/admin-http/dev-auth";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { assertRecordedIncidentId, createComposedIncidentReporter, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import assert from "node:assert/strict";
import test from "node:test";

import { createAssistantChatsModule } from "../assistant-chats.js";

/** The serving boot's repair of interrupted chat turns: its outcome is logged (count or failure),
 * handed to the boot-work tracker, and a failed repair never takes the chat routes down with it. */

function fakeApp() {
  const mounted: string[] = [];
  const app = new Proxy({}, { get: (_target, method) => (path: unknown) => { mounted.push(`${String(method)} ${String(path)}`); return app; } });
  return { app: app as never, mounted };
}

function module(reconcile: () => Promise<number>, onBootWork?: ({ work }: { work: Promise<void> }) => void) {
  const finalizer = { reconcileInterrupted: reconcile } as never;
  return createAssistantChatsModule({ workspaceId: "ws" } as never, { finalizer, recoverInterrupted: true, ...(onBootWork ? { onBootWork } : {}) });
}

test("a repair that dispatched turns logs the count and is reported as boot work", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "log", (...args: unknown[]) => { logs.push(args); });
  const work: Promise<void>[] = [];
  const { app, mounted } = fakeApp();
  module(async () => 2, ({ work: pending }) => { work.push(pending); }).registerRoutes!({ errors: createRouteIncidentReporter().errors, app });
  assert.equal(work.length, 1);
  await work[0];
  assert.deepEqual(logs, [["[assistant-chats] dispatched 2 unfinished chat turn(s) to recovery"]]);
  assert.ok(mounted.length > 0, "the chat routes are mounted regardless of the repair outcome");
});

test("failed boot recovery carries one reference on history reads and preserves a concurrently completed attempt", async t => {
  const deps = createRouteDeps();
  const owner = await deps.ownerPrincipalId;
  const history = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: owner });
  await history.create({ id: "boot-repair-chat" });
  const incidents = createComposedIncidentReporter({ clock: deps.clock });
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: incidents.errors });
  const finalizer = { reconcileInterrupted: async () => {
    await history.appendMessage({ conversationId: "boot-repair-chat", message: { id: "finished", role: "assistant", content: "Kept.", runStatus: "succeeded" } });
    throw new Error("private ledger outage");
  } } as never;
  const chatHistory = deps.chatHistory;
  let storeOffline = false;
  deps.chatHistory = owner => {
    if (storeOffline) throw new Error("private chat store outage");
    return chatHistory(owner);
  };
  createAssistantChatsModule(deps, { finalizer, recoverInterrupted: true }).registerRoutes!({ app, errors: incidents.errors });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const read = () => fetch(`${baseUrl}/api/assistant/chats/boot-repair-chat/messages`, { headers: { cookie } });
  const response = await read();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.messages[0]?.runStatus, "succeeded");
  assert.equal(body.messages[0]?.content, "Kept.");
  assert.equal(body.recovery.status, "unavailable");
  const errorId = assertRecordedIncidentId({ report: incidents.reports[0] });
  assert.equal(body.recovery.errorId, errorId);
  storeOffline = true;
  const unavailable = await read();
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).error.details.errorId, errorId);
  assert.equal(incidents.reports.length, 1);
  assert.equal(incidents.forwarded.length, 1);
  assert.equal(incidents.forwarded[0]?.context?.operation, "assistant.chat-recovery");
  assert.equal(incidents.forwarded[0]?.context?.attributes?.incidentId, errorId);
});

test("history reads during a failed recovery are streamed, never loaded whole, and keep their events", async t => {
  const deps = createRouteDeps();
  const owner = await deps.ownerPrincipalId;
  const history = deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: owner });
  await history.create({ id: "boot-stream-chat" });
  const events = [{ kind: "text" as const, text: "Kept." }];
  await history.appendMessage({ conversationId: "boot-stream-chat", message: { id: "one", role: "assistant", content: "Kept.", runStatus: "succeeded", events } });
  await history.appendMessage({ conversationId: "boot-stream-chat", message: { id: "two", role: "user", content: "Again." } });
  const incidents = createComposedIncidentReporter({ clock: deps.clock });
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: incidents.errors });
  const chatHistory = deps.chatHistory;
  deps.chatHistory = owner => ({ ...chatHistory(owner), messages: async () => { throw new Error("the whole history was loaded"); } });
  const finalizer = { reconcileInterrupted: async () => { throw new Error("private ledger outage"); } } as never;
  createAssistantChatsModule(deps, { finalizer, recoverInterrupted: true }).registerRoutes!({ app, errors: incidents.errors });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const response = await fetch(`${baseUrl}/api/assistant/chats/boot-stream-chat/messages`, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const body = await response.json();
  assert.deepEqual(body.messages.map((message: { id: string }) => message.id), ["one", "two"]);
  assert.deepEqual(body.messages[0]?.events, events);
  assert.equal(body.recovery.status, "unavailable");
});

test("the routine lease owner's interruption is awaited before repair; a failed interruption still lets the repair run; a passive window never waits", async () => {
  const order: string[] = [];
  let failInterruption!: (error: Error) => void;
  const work: Promise<void>[] = [];
  const finalizer = { reconcileInterrupted: async () => { order.push("repair"); return 0; } } as never;
  const routineBoot = { isLeaseOwner: () => true, whenInterrupted: () => { order.push("interrupt"); return new Promise<void>((_resolve, reject) => { failInterruption = reject; }); } };
  createAssistantChatsModule({ workspaceId: "ws" } as never, { finalizer, recoverInterrupted: true, routineBoot, onBootWork: ({ work: pending }) => { work.push(pending); } })
    .registerRoutes!({ errors: createRouteIncidentReporter().errors, app: fakeApp().app });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["interrupt"], "repair waits for the routine side to settle");
  failInterruption(new Error("interruption write failed"));
  await work[0];
  assert.deepEqual(order, ["interrupt", "repair"]);

  const passive: string[] = [];
  const passiveWork: Promise<void>[] = [];
  const passiveBoot = { isLeaseOwner: () => false, whenInterrupted: () => { passive.push("interrupt"); return Promise.resolve(); } };
  createAssistantChatsModule({ workspaceId: "ws" } as never, {
    finalizer: { reconcileInterrupted: async () => { passive.push("repair"); return 0; } } as never,
    recoverInterrupted: true, routineBoot: passiveBoot, onBootWork: ({ work: pending }) => { passiveWork.push(pending); },
  }).registerRoutes!({ errors: createRouteIncidentReporter().errors, app: fakeApp().app });
  await passiveWork[0];
  assert.deepEqual(passive, ["repair"], "only the lease owner waits for the routine interruption");
});
