import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { Request, Response, NextFunction } from "express";
import type { RouteDeps } from "#src/server/routes/types";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createAssistantChatsModule } from "../assistant-chats.js";

type Handler = (req: Request, res: Response, next: NextFunction) => void;

function mountedChat({ deps, finalizer = {} }: { deps: object; finalizer?: object }, _optional: Record<string, never> = {}) {
  const routes = new Map<string, Handler>();
  const app = new Proxy({}, { get: (_target, method) => (path: string, handler: Handler) => {
    routes.set(`${String(method)} ${path}`, handler);
    return app;
  } });
  createAssistantChatsModule({ workspaceId: "ws", ...deps } as RouteDeps,
    { finalizer: finalizer as NonNullable<NonNullable<Parameters<typeof createAssistantChatsModule>[1]>["finalizer"]> })
    .registerRoutes!({ errors: createRouteIncidentReporter().errors, app: app as never });
  return (key: string) => { const route = routes.get(key); assert.ok(route, key); return route; };
}

async function invokeChat({ route, request }: { route: Handler; request: object }, _optional: Record<string, never> = {}) {
  let status = 200;
  const body = await new Promise<unknown>((resolve, reject) => {
    const res = { locals: { principal: { id: "owner" } },
      status(code: number) { status = code; return this; }, json: resolve, end: () => resolve(undefined) };
    route(request as Request, res as unknown as Response, reject);
  });
  return { status, body };
}

test("deleting a conversation cancels and recovers only its unfinished runs before deleting history", async () => {
  const calls: unknown[] = [];
  const route = mountedChat({ deps: {
    chatHistory: (scope: unknown) => {
      assert.deepEqual(scope, { kind: "user", workspaceId: "ws", userId: "owner" });
      return { messages: async (...args: unknown[]) => {
        assert.deepEqual(args, [{ conversationId: "chat-7" }, { includeEvents: false }]);
        return [{ id: "no-run", runStatus: "running" }, { id: "no-status", runId: "r-unknown" },
          { id: "done", runId: "r-done", runStatus: "succeeded" },
          { id: "queued", runId: "r-queued", runStatus: "queued" }, { id: "active", runId: "r-active", runStatus: "running" }];
      }, delete: async (input: unknown) => { calls.push(["delete", input]); } };
    }, chatRunLedger: { durable: { cancel: async (...args: unknown[]) => { calls.push(["cancel", ...args]); } } },
  }, finalizer: { recover: async (...args: unknown[]) => { calls.push(["recover", ...args]); } } })("delete /api/assistant/chats/:id");
  assert.deepEqual(await invokeChat({ route, request: { params: { id: "chat-7" } } }), { status: 204, body: undefined });
  assert.deepEqual(calls, [
    ["cancel", { runId: "r-queued", reason: "conversation-deleted" }, {}], ["recover", { messageId: "queued", trigger: "browser" }, {}],
    ["cancel", { runId: "r-active", reason: "conversation-deleted" }, {}], ["recover", { messageId: "active", trigger: "browser" }, {}],
    ["delete", { id: "chat-7" }],
  ]);
});

test("deleting an owned chat removes its private Codex rollout", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "chat-codex-delete-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sessions = join(root, "ops", "codex-state", "sessions");
  await mkdir(sessions, { recursive: true });
  const owned = "00000000-0000-4000-8000-000000000001";
  const other = "00000000-0000-4000-8000-000000000002";
  const rollout = (id: string) => `rollout-2026-01-01T01-00-00-${id}.jsonl`;
  for (const id of [owned, other]) await writeFile(join(sessions, rollout(id)), "{}\n");
  const route = mountedChat({ deps: {
    siteStoragePaths: { contentDbPath: join(root, "content.db") },
    agentSessions: { getSessionId: async ({ conversationId }: { conversationId: string }) => conversationId },
    chatHistory: () => ({
      messages: async () => [],
      get: async ({ id }: { id: string }) => id === owned ? { id } : null,
      delete: async () => {},
    }),
    chatRunLedger: {},
  } })("delete /api/assistant/chats/:id");
  await invokeChat({ route, request: { params: { id: other } } });
  assert.deepEqual((await readdir(sessions)).sort(), [rollout(owned), rollout(other)]);
  await invokeChat({ route, request: { params: { id: owned } } });
  assert.deepEqual(await readdir(sessions), [rollout(other)]);
});

test("a failed run cancellation leaves conversation history intact and reaches the error handler", async () => {
  const failure = new Error("cancel storage unavailable");
  const effects: string[] = [];
  const route = mountedChat({ deps: { chatHistory: () => ({
    messages: async () => [{ id: "m", runId: "r", runStatus: "running" }], delete: async () => { effects.push("delete"); },
  }), chatRunLedger: { durable: { cancel: async () => { throw failure; } } } },
  finalizer: { recover: async () => { effects.push("recover"); } } })("delete /api/assistant/chats/:id");
  await assert.rejects(invokeChat({ route, request: { params: { id: "c" } } }), error => error === failure);
  assert.deepEqual(effects, []);
});

test("a saved user message still succeeds when fallback naming fails and forwards the durable attempt base", async () => {
  const saved = { id: "m", role: "user", content: "Release checklist" };
  const calls: unknown[] = [];
  const route = mountedChat({ deps: {
    chatHistory: () => ({ appendMessage: async (input: unknown) => { calls.push(["append", input]); return saved; },
      get: async () => ({ title: "" }), rename: async (...args: unknown[]) => { calls.push(["rename", ...args]); throw new Error("title write failed"); } }),
    tracker: { capture: (...args: unknown[]) => { calls.push(["capture", ...args]); } },
    chatRunLedger: { durable: { load: async (...args: unknown[]) => { calls.push(["load", ...args]); return { attemptBase: [{ kind: "text", text: "Earlier segment" }] }; } } },
  }, finalizer: { watch: (...args: unknown[]) => { calls.push(["watch", ...args]); } } })("put /api/assistant/chats/:id/messages/:messageId");
  assert.deepEqual(await invokeChat({ route, request: { params: { id: "c", messageId: "m" }, body: saved } }), { status: 200, body: { message: saved } });
  assert.deepEqual(calls, [
    ["append", { conversationId: "c", message: saved }],
    ["capture", { name: "assistant_message_sent", userId: "owner" }, { properties: { chatSurface: "admin", conversationId: "c", inputKind: "text", eventId: "assistant-message:m" } }],
    ["rename", { id: "c", title: "Release checklist" }, { source: "fallback" }],
    ["load", { messageId: "m" }, { events: false }],
    ["watch", { principalId: "owner", conversationId: "c", message: saved }, { attemptBase: [{ kind: "text", text: "Earlier segment" }] }],
  ]);
});

test("an assistant save without a durable store watches with an empty attempt base and never names the chat", async () => {
  const message = { id: "m", role: "assistant", content: "Saved answer" };
  const watches: unknown[] = [];
  const lookups: unknown[] = [];
  const route = mountedChat({ deps: { chatRunLedger: {}, chatHistory: () => ({
    appendMessage: async () => message, get: async (...args: unknown[]) => { lookups.push(args); return { title: 'Existing title' }; },
  }) }, finalizer: { watch: (...args: unknown[]) => { watches.push(args); } } })("put /api/assistant/chats/:id/messages/:messageId");
  assert.deepEqual(await invokeChat({ route, request: { params: { id: "c", messageId: "m" }, body: message } }), { status: 200, body: { message } });
  assert.deepEqual(watches, [[{ principalId: "owner", conversationId: "c", message }, { attemptBase: [] }]]);
  assert.deepEqual(lookups, [], 'assistant replies do not enter fallback naming');
});

test("a history source failure is passed to the error handler instead of being treated as a client disconnect", async () => {
  const failure = new Error("history read failed");
  const route = mountedChat({ deps: { chatHistory: () => ({
    messagesJson: async () => (async function* () { yield '{"messages":['; throw failure; })(),
  }) } })("get /api/assistant/chats/:id/messages");
  const res = Object.assign(new PassThrough(), { locals: { principal: { id: "owner" } }, type() { return this; } });
  res.resume();
  const error = await new Promise<unknown>(resolve => route({ params: { id: "c" } } as unknown as Request, res as unknown as Response, resolve));
  assert.equal(error, failure);
  assert.equal(res.destroyed, true);
});

test("a composition without bulk deletion refuses both cleanup preview and selected deletion", async () => {
  const routeFor = mountedChat({ deps: { chatHistory: () => ({
    updateConversation: async () => assert.fail('cleanup must not update a conversation'),
  }) } });
  for (const [suffix, body] of [['cleanup/preview', { before: 123 }], ['delete-selected', { ids: ['c-7'], confirm: true }]] as const) {
    const result = await invokeChat({ route: routeFor(`post /api/assistant/chats/${suffix}`), request: {
      method: 'POST', params: {}, query: {}, headers: { origin: 'http://site.test', host: 'site.test' }, body,
    } });
    assert.deepEqual(result, { status: 503, body: { error: 'Chat cleanup is not available on this site.', code: 'NOT_CONFIGURED' } });
  }
});
