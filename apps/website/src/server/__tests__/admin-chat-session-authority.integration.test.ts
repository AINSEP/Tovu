import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";

import { createRemoteToolExecutor } from "@jini-ai/daemon";

import { AGENT_DAEMON_TOKEN_ENV_VAR } from "../../assistant/index.js";
import { recordedAdminSessionChat } from "../../assistant/admin-session-tools.js";
import { ensureAgentDaemonToken, ensureToolExecToken } from "../../assistant/daemon-access.js";
import { createApp, createRouteDeps } from "../runtime/composition/app.js";
import { ownerChatAcceptanceFor } from "../runtime/composition/modules/assistant-run-acceptance.js";
import { resetAssistantDaemonSingletonForTests, startAssistantDaemon } from "../runtime/lifecycle/daemon-supervisor.js";
import { loginAsOwner, startTestServer } from "./helpers/http-test-server.js";

/**
 * @file Which callers may use the access-changing chat commands, through the three real chat
 * ingresses (`/api/runs`, AG-UI and BYOK) and the routine acceptance path. Only the daemon process
 * and the model provider are stand-ins.
 */

const TOOL_TOKEN = ensureToolExecToken({}, {});
ensureAgentDaemonToken({}, {});
const ACCOUNT = "identity_api_key_create_principal";
type Deps = ReturnType<typeof createRouteDeps>;

function frame(runId: string, kind: string, payload: unknown): string {
  return `event: ${kind}\ndata: ${JSON.stringify({ runId, eventId: "e", opaqueCursor: "0", protocolVersion: 1, ts: 0, kind, payload, durability: "durable" })}\n\n`;
}

/** Accepts every launch and leaves its event stream open, so accepted runs stay live. */
async function standInDaemon(t: TestContext): Promise<void> {
  const open = new Map<ServerResponse, string>();
  let ending = false;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const events = /^\/api\/runs\/([^/?]+)\/events/.exec(req.url ?? "");
      if (req.method === "POST" && req.url === "/api/runs") {
        res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ run: { id: "stand-in" } }));
      } else if (events) {
        res.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
        const runId = decodeURIComponent(events[1]!);
        if (ending) res.end(frame(runId, "end", { reason: "stop", status: "canceled" }));
        else open.set(res, runId);
      } else res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const previous = { url: process.env.JINI_AGENT_DAEMON_URL, token: process.env[AGENT_DAEMON_TOKEN_ENV_VAR] };
  process.env.JINI_AGENT_DAEMON_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env[AGENT_DAEMON_TOKEN_ENV_VAR] = "e".repeat(64);
  resetAssistantDaemonSingletonForTests();
  startAssistantDaemon({ workspaceId: "test", siteDir: "/fake-site" }, {
    registerProcessSignalHandlers: false, refreshPort: async () => {},
    spawnDaemonProcess: () => Object.assign(new EventEmitter(), { pid: 321, kill: () => true }),
    readDiscovery: async () => ({ pid: 321, url: "http://127.0.0.1:0" }),
  });
  t.after(async () => {
    // The server's run finalizer keeps re-adopting a dropped stream, so end each run before closing.
    ending = true;
    for (const [res, runId] of open) res.end(frame(runId, "end", { reason: "stop", status: "canceled" }));
    await new Promise(resolve => setTimeout(resolve, 300));
    resetAssistantDaemonSingletonForTests();
    if (previous.url === undefined) delete process.env.JINI_AGENT_DAEMON_URL;
    else process.env.JINI_AGENT_DAEMON_URL = previous.url;
    if (previous.token === undefined) delete process.env[AGENT_DAEMON_TOKEN_ENV_VAR];
    else process.env[AGENT_DAEMON_TOKEN_ENV_VAR] = previous.token;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal) {
  return fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
}

/** A real API key holding the built-in admin policy, issued by the signed-in owner. */
async function apiKeyCaller(deps: Deps, baseUrl: string, cookie: string) {
  const made = await postJson(`${baseUrl}/api/admin/v1/api-keys/principals`, { cookie }, { displayName: "Automation client" });
  assert.equal(made.status, 201, "the owner can create the automation account");
  const principalId = ((await made.json()) as { principal: { id: string } }).principal.id;
  const listed = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/policies`, { headers: { cookie } });
  const policy = ((await listed.json()) as { policies: Array<{ id: string; name: string }> }).policies.find(row => row.name === "admin-builtin-policy");
  assert.ok(policy, "the site seeds the built-in admin policy");
  const issued = await postJson(`${baseUrl}/api/admin/v1/api-keys`, { cookie }, { principalId, label: "Automation client", policyIds: [policy.id] });
  const body = await issued.json() as { rawKey?: string; apiKey?: { rawKey?: string } };
  assert.equal(issued.status, 201, "the owner can issue the key");
  const rawKey = body.rawKey ?? body.apiKey?.rawKey;
  assert.ok(rawKey, "the issued key is returned once");
  return { principalId, headers: { authorization: `Bearer ${rawKey}` } };
}

async function signedIn(deps: Deps, baseUrl: string) {
  const cookie = await loginAsOwner(baseUrl);
  return { principalId: await deps.ownerPrincipalId, headers: { cookie }, cookie };
}

async function conversation(deps: Deps, principalId: string, id: string) {
  await deps.chatHistory({ kind: "user", workspaceId: deps.workspaceId, userId: principalId }).create({ id });
}

async function recordedContext(deps: Deps, messageId: string) {
  const run = await deps.chatRunLedger.durable!.load({ messageId }, {});
  assert.ok(run, "the run was accepted in the real ledger");
  return { run, context: JSON.parse(run.request.contextRef) as Record<string, unknown> };
}

test("the run start route records session authority only for a signed-in operator", async t => {
  await standInDaemon(t);
  const deps = createRouteDeps();
  const baseUrl = await startTestServer(createApp(deps), t);
  const owner = await signedIn(deps, baseUrl);
  const key = await apiKeyCaller(deps, baseUrl, owner.cookie);
  for (const [name, caller, expected] of [["session", owner, true], ["key", key, false]] as const) {
    await conversation(deps, caller.principalId, `runs-${name}`);
    const res = await postJson(`${baseUrl}/api/runs`, caller.headers, { agentId: "claude",
      contextRef: JSON.stringify({ prompt: "List keys", conversationId: `runs-${name}`, assistantMessageId: `runs-answer-${name}`, adminSessionChat: true }) });
    assert.equal(res.status, 201, await res.clone().text());
    const { run } = await recordedContext(deps, `runs-answer-${name}`);
    assert.equal(recordedAdminSessionChat({ contextRef: run.request.contextRef }), expected, `${name} caller`);
  }
});

test("the AG-UI run route records session authority only for a signed-in operator", async t => {
  await standInDaemon(t);
  const deps = createRouteDeps();
  const baseUrl = await startTestServer(createApp(deps), t);
  const owner = await signedIn(deps, baseUrl);
  const key = await apiKeyCaller(deps, baseUrl, owner.cookie);
  for (const [name, caller, expected] of [["session", owner, true], ["key", key, false]] as const) {
    await conversation(deps, caller.principalId, `ag-${name}`);
    const abort = new AbortController();
    const res = await postJson(`${baseUrl}/api/admin/v1/assistant/ag-ui-run`, caller.headers, {
      threadId: "client-thread", runId: "client-segment", messages: [{ role: "user", content: "List keys" }],
      forwardedProps: { agentId: "claude", adminSessionChat: true, durableRun: { conversationId: `ag-${name}`, assistantMessageId: `ag-answer-${name}` } },
    }, abort.signal);
    assert.equal(res.status, 200, "the run is accepted and streaming");
    await res.body!.getReader().read();
    const { run } = await recordedContext(deps, `ag-answer-${name}`);
    abort.abort();
    assert.equal(recordedAdminSessionChat({ contextRef: run.request.contextRef }), expected, `${name} caller`);
  }
});

test("a routine run never gets session authority, so its access commands are refused", async t => {
  await standInDaemon(t);
  const deps = createRouteDeps();
  const baseUrl = await startTestServer(createApp(deps), t);
  const ownerId = (await signedIn(deps, baseUrl)).principalId;
  await conversation(deps, ownerId, "routine-chat");
  const acceptance = ownerChatAcceptanceFor({ deps });
  assert.ok(acceptance, "the real ledger supports owner chat acceptance");
  const accepted = await acceptance.acceptOwnerChatRun({ principalId: ownerId, workspaceId: deps.workspaceId,
    conversationId: "routine-chat", messageId: "routine-answer", context: { prompt: "Create an account", adminSessionChat: true } },
  { adminSessionChat: true, routine: { routineId: "nightly", runId: "nightly-1", catchUp: false, slotAt: 1 } });
  assert.ok(accepted, "the routine run is accepted");
  const { context } = await recordedContext(deps, "routine-answer");
  assert.equal(context.adminSessionChat, undefined, "no session authority is stored for a routine");
  const result = await createRemoteToolExecutor({ baseUrl, token: TOOL_TOKEN }).execute(
    { principal: { id: ownerId }, run: { id: accepted.runId }, toolId: ACCOUNT, input: { displayName: "Unattended account" } },
    { emitSurface: async () => assert.fail("an unattended run cannot open a card") });
  assert.equal(result.status, "failed", "the command is refused");
  assert.match(JSON.stringify(result), /signed-in admin chat/, "the refusal names the required session");
});

test("a stored routine marker overrides a stored session mark", () => {
  const contextRef = JSON.stringify({ adminSessionChat: true, routine: { routineId: "nightly" } });
  assert.equal(recordedAdminSessionChat({ contextRef }), false);
});

function anthropicReply(blocks: string, stop: string): string {
  const frame = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  return frame("message_start", { message: { id: "msg", type: "message", role: "assistant", content: [], model: "claude-opus-4-8", stop_reason: null, stop_sequence: null } })
    + blocks + frame("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }) + frame("message_stop", {});
}

function toolUse(toolId: string, input: unknown): string {
  const frame = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, index: 0, ...data })}\n\n`;
  return frame("content_block_start", { content_block: { type: "tool_use", id: "call", name: "execute_delegated_tool", input: {} } })
    + frame("content_block_delta", { delta: { type: "input_json_delta", partial_json: JSON.stringify({ toolId, input }) } })
    + frame("content_block_stop", {});
}

test("a BYOK turn offers access commands to a signed-in operator and refuses an API key", async t => {
  const deps = createRouteDeps();
  const baseUrl = await startTestServer(createApp(deps), t);
  const owner = await signedIn(deps, baseUrl);
  const key = await apiKeyCaller(deps, baseUrl, owner.cookie);
  let request: { toolId: string; input: unknown };
  let calls = 0;
  const provider = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      calls += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(calls % 2 === 1 ? anthropicReply(toolUse(request.toolId, request.input), "tool_use") : anthropicReply("", "end_turn"));
    });
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  t.after(() => new Promise<void>(resolve => { provider.closeAllConnections(); provider.close(() => resolve()); }));
  const providerUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  const turn = async (headers: Record<string, string>, toolId: string, input: unknown) => {
    request = { toolId, input };
    const res = await postJson(`${baseUrl}/api/admin/v1/assistant/byok-turn`, headers, { adminSessionChat: true,
      messages: [{ role: "user", content: "Use your tool." }], byok: { protocol: "anthropic", apiKey: "test-only-key", model: "claude-opus-4-8", baseUrl: providerUrl } });
    assert.equal(res.status, 200, await res.clone().text());
    const result = (await res.text()).split("\n\n").flatMap(raw => {
      const data = raw.split("\n").find(line => line.startsWith("data:"));
      const payload = data ? JSON.parse(data.slice(5)) as { type?: string; isError?: boolean; content?: unknown } : undefined;
      return payload?.type === "tool_result" ? [payload] : [];
    })[0];
    assert.ok(result, "the turn ran the requested tool call");
    return result;
  };
  const listed = await turn(owner.headers, "identity_api_key_list", {});
  assert.equal(listed.isError, false, String(listed.content));
  const accounts = async () => (await deps.principalRepo.list({ workspaceId: deps.workspaceId })).length;
  const before = await accounts();
  for (const [toolId, input] of [["identity_api_key_list", {}], [ACCOUNT, { displayName: "Unapproved account" }]] as const) {
    const refused = await turn(key.headers, toolId, input);
    assert.equal(refused.isError, true, `${toolId} is refused for an API-key caller`);
  }
  assert.equal(await accounts(), before, "no account was created");
});
