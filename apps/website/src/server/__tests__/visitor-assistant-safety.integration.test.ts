/** visitorsafe, 2026-10-10: wire-level access, safe diagnostics and Gemini output budget.
 * No module mocks: real route/provider adapters, in-memory repos, injected operator-log sink.
 */
import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import express from "express";
import { set as setLegacySetting } from "@jini-ai/core/settings";
import { setPublicAssistantSettings, setSiteAssistantCredential, deleteSiteAssistantCredential } from "#src/assistant/index";
import type { SiteAssistantErrorLogEntry } from "#src/assistant/site/public-errors";
import { InMemoryPostRepo } from "#src/features/post/index";
import { buildPostRecord } from "#src/features/post/__tests__/post-record.fixture";
import { createRouteDeps } from "../runtime/composition/app.js";
import { createSiteAssistantModule } from "../runtime/composition/modules/site-assistant.js";
import { parsePublicJsonBody } from "../inbound/shared/json-body-parsers.js";
import { startTestServer } from "./helpers/http-test-server.js";
import { startStubProviderServer, type StubProviderReply } from "./helpers/stub-provider-server.js";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { createToolNameMap } from "@jini-ai/core";
import { publishVisitorPage } from "#src/features/theme/visitor-publication";

const TEST_KEY = "visitorsafe-plain-test-key";

async function boot(
  { t, reply }: { t: TestContext; reply: (count: number, body: Record<string, unknown>) => StubProviderReply },
  _options = {},
) {
  const deps = createRouteDeps();
  await deps.siteTitleReady;
  // Imported/legacy ON state lets tests cover configuration failure without bypassing admin policy.
  await setPublicAssistantSettings({
    settingsRepo: deps.settingsRepo, getEffective: deps.getEffective, set: setLegacySetting,
    clock: deps.clock, ids: deps.idGen, principals: deps.principalRepo,
    authorize: async () => ({ allowed: true, reason: "test" }),
  }, { workspaceId: deps.workspaceId, patch: { publicEnabled: true }, callerPrincipalId: "test-caller" });
  const providerUrl = await startStubProviderServer(t, reply);
  await setSiteAssistantCredential({
    repo: deps.siteAssistantCredentialRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock,
  }, { workspaceId: deps.workspaceId, apiKey: TEST_KEY, model: "private-model", baseUrl: providerUrl });
  const logs: SiteAssistantErrorLogEntry[] = [];
  const app = express();
  app.use(parsePublicJsonBody);
  const routeDeps = { ...deps, siteAssistantErrorLog: (entry: SiteAssistantErrorLogEntry) => logs.push(entry) };
  createSiteAssistantModule({ deps: routeDeps, reporter: createRouteIncidentReporter().reporter }, { env: {} }).registerRoutes?.({ app });
  return { deps: routeDeps, logs, baseUrl: await startTestServer(app, t) };
}

function post({ baseUrl, message = "Hello" }: { baseUrl: string; message?: string }, _options = {}) {
  return fetch(baseUrl + "/api/site-assistant/chat", {
    method: "POST", headers: { "content-type": "application/json", cookie: "tovu-member-session=forged-member" },
    body: JSON.stringify({ message }),
  });
}

function googleReply({ parts }: { parts: unknown[] }, _options = {}): StubProviderReply {
  return { status: 200, body: "data: " + JSON.stringify({
    candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }],
  }) + "\n\n" };
}

test("visitorsafe: Gemini receives a 1024-token budget on the first request and tool continuation", async t => {
  const requests: Record<string, unknown>[] = [];
  const f = await boot({ t, reply: (count, body) => {
    requests.push(body);
    return googleReply({ parts: count === 1
      ? [{ functionCall: { name: "list_categories", args: {}, id: "read-1" } }]
      : [{ text: "Public answer" }] });
  } });
  const response = await post(f);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Public answer/);
  assert.equal(requests.length, 2);
  for (const body of requests) assert.equal((body.generationConfig as { maxOutputTokens?: number })?.maxOutputTokens, 1024);
});

test("visitor chat uses the site provider even when the request names a local CLI and asks for personal servers", async t => {
  const requests: Record<string, unknown>[] = [];
  const { baseUrl } = await boot({ t, reply: (_count, body) => {
    requests.push(body);
    return googleReply({ parts: [{ text: "Public answer" }] });
  } });
  const response = await fetch(baseUrl + "/api/site-assistant/chat", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "Hello", agentId: "antigravity", nativeCapabilities: { userMcp: true } }),
  });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Public answer/);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(requests[0]), /antigravity|userMcp/);
});

for (const categoryNames of [[], ["Travel", "News"]]) {
  test(`visitor category lookup uses the real site's taxonomy: ${categoryNames.length} categories`, async t => {
    let continuation: Record<string, unknown> | undefined;
    const f = await boot({ t, reply: (count, body) => {
      if (count > 1) continuation = body;
      return googleReply({ parts: count === 1
        ? [{ functionCall: { name: "list_categories", args: {}, id: "categories" } }]
        : [{ text: "Category answer" }] });
    } });
    const common = { status: "active", updatedAt: "2026-10-22", version: 1 };
    await f.deps.taxonomyRepo.insert({ ...common, id: "topics", name: "Topics", hierarchical: true });
    await f.deps.taxonomyRepo.insert({ ...common, id: "labels", name: "Labels", hierarchical: false });
    for (const name of categoryNames) {
      await f.deps.termRepo.insert({ ...common, id: `category-${name}`, name, taxonomyId: "topics", parentId: null });
    }
    await f.deps.termRepo.insert({ ...common, id: "tag", name: "Tag only", taxonomyId: "labels", parentId: null });
    f.deps.postRepo = new InMemoryPostRepo({}, { initialRows: [
      buildPostRecord({ id: "post", workspaceId: f.deps.workspaceId, slug: "post", status: "published", kind: "post" }),
      buildPostRecord({ id: "page", workspaceId: f.deps.workspaceId, slug: "page", status: "published", kind: "page" }),
    ] });
    const response = await post({ baseUrl: f.baseUrl, message: "What categories does this site have?" });
    assert.equal(response.status, 200);
    await response.text();
    assert.ok(continuation, "the real category handler must send its result to the provider");
    const contents = continuation.contents as { parts: { functionResponse?: { name: string; response: { content: string } } }[] }[];
    const result = contents.flatMap(content => content.parts).find(part => part.functionResponse?.name === "list_categories");
    assert.ok(result?.functionResponse);
    assert.deepEqual(JSON.parse(result.functionResponse.response.content), [...categoryNames].sort());
  });
}

// Jini 0.7.49 reads MAX_TOKENS as the output limit even when thinking used all of it and no text came back;
// the visitor widget shows its "not complete" note for that ending, so it is a named cut-off, not a silent success.
test("visitorsafe: a Google reply cut off at the output limit with no text ends as output_limit, with no second paid request", async t => {
  let calls = 0;
  const f = await boot({ t, reply: () => {
    calls++;
    return { status: 200, body: 'data: {"candidates":[{"finishReason":"MAX_TOKENS"}],"usageMetadata":{"thoughtsTokenCount":1024}}\n\n' };
  } });
  const response = await post(f);
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split("\n\n");
  assert.deepEqual(frames, ['event: end\ndata: {"reason":"output_limit"}']);
  assert.deepEqual(f.logs, []);
  assert.equal(calls, 1, "a cut-off answer never triggers a second paid request");
});

// The error frame is the visitor turn's only terminal: the `end` Jini sends after an error is not written.
test("visitorsafe: an empty Google response is a correlated provider error as the one terminal, not a silent success", async t => {
  let calls = 0;
  const f = await boot({ t, reply: () => {
    calls++;
    return { status: 200, body: 'data: {"candidates":[{"finishReason":"SAFETY"}]}\n\n' };
  } });
  const response = await post(f);
  assert.equal(response.status, 200);
  const frames = (await response.text()).trim().split("\n\n");
  assert.equal(frames.length, 1, "the error is the only terminal frame; no end frame follows it");
  assert.ok(frames[0]!.startsWith("event: error\n"));
  const error = JSON.parse(frames[0]!.slice("event: error\ndata: ".length));
  assert.equal(error.code, "provider_error");
  assert.equal(error.message, `The assistant couldn't answer right now. Please try again. (error ${error.errorId})`);
  assert.deepEqual(f.logs, [{ errorId: error.errorId, code: "provider_error",
    diagnostic: "Google returned no text or tool calls (SAFETY)" }]);
  assert.equal(calls, 1, "an empty answer never triggers a second paid request");
});

test("visitorsafe: provider errors carry only safe text, stable code and an id matching the redacted operator log", async t => {
  const f = await boot({ t, reply: () => ({
    status: 429,
    body: JSON.stringify({ error: { message: "Gemini private-model project-secret quota exhausted; echoed " + TEST_KEY } }),
  }) });
  const response = await post(f);
  assert.equal(response.status, 200);
  const wire = await response.text();
  assert.doesNotMatch(wire, /Gemini|private-model|project-secret|quota|visitorsafe-plain-test-key/);
  const frame = wire.split("\n\n").find(frame => frame.startsWith("event: error\n"));
  assert.ok(frame, wire);
  const payload = JSON.parse(frame.slice(frame.indexOf("data: ") + 6)) as { message: string; code: string; errorId: string };
  assert.equal(payload.code, "provider_error");
  assert.ok(payload.errorId);
  assert.ok(payload.message.includes(payload.errorId));
  const log = f.logs.find(entry => entry.errorId === payload.errorId);
  assert.ok(log);
  assert.match(log.diagnostic, /Gemini private-model project-secret quota exhausted/);
  assert.doesNotMatch(log.diagnostic, /visitorsafe-plain-test-key/);
});

test("visitorsafe: preflight errors preserve 413/429 friendly text, codes, retry headers and lookup ids", async t => {
  let providerCalls = 0;
  const f = await boot({ t, reply: () => { providerCalls++; return googleReply({ parts: [{ text: "unused" }] }); } });
  const tooLong = await post({ ...f, message: "x".repeat(2001) });
  assert.equal(tooLong.status, 413);
  const { error: lengthError } = await tooLong.json();
  assert.equal(lengthError.code, "TOO_LARGE");
  assert.match(lengthError.message, /message is too long/);
  assert.ok(f.logs.some(entry => entry.errorId === lengthError.details.errorId));
  // A failing configuration still spends only the existing IP request slot, never provider tokens.
  await deleteSiteAssistantCredential({ deps: { repo: f.deps.siteAssistantCredentialRepo, clock: f.deps.clock }, workspaceId: f.deps.workspaceId });
  for (let i = 0; i < 10; i++) {
    const unavailable = await post(f);
    assert.equal(unavailable.status, 503);
    const { error: body } = await unavailable.json();
    assert.match(body.message, /^The assistant couldn't answer right now/);
    assert.ok(f.logs.some(entry => entry.errorId === body.details.errorId));
    assert.doesNotMatch(body.message, /provider|model|key|environment/i);
  }
  const limited = await post(f);
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get("retry-after"));
  const { error: rateError } = await limited.json();
  assert.equal(rateError.code, "RATE_LIMIT_EXCEEDED");
  assert.match(rateError.message, /wait before trying again/);
  assert.ok(f.logs.some(entry => entry.errorId === rateError.details.errorId));
  assert.equal(providerCalls, 0);
});

test("visitorsafe: real route tools never give a provider gated titles, body text or navigation targets", async t => {
  let continuation: Record<string, unknown> | undefined;
  const f = await boot({ t, reply: (count, body) => {
    if (count > 1) continuation = body;
    return googleReply({ parts: count === 1 ? [
      { functionCall: { name: "search_published_entries", args: {}, id: "search" } },
      { functionCall: { name: "get_published_entry", args: { slug: "secret" }, id: "get" } },
      { functionCall: { name: "navigate_to_entry", args: { slug: "secret" }, id: "navigate" } },
      { functionCall: { name: "scroll_to_entry", args: { slug: "secret" }, id: "scroll" } },
      { functionCall: { name: "highlight_entry", args: { slug: "secret" }, id: "highlight" } },
      { functionCall: { name: "list_categories", args: {}, id: "categories" } },
    ] : [{ text: "Public content only" }] });
  } });
  f.deps.postRepo = new InMemoryPostRepo({}, { initialRows: [
    buildPostRecord({ id: "secret-id", workspaceId: f.deps.workspaceId, slug: "secret", title: "Members Private Title",
      status: "published", kind: "page", memberAccessJson: '{"visibility":"members"}', bodyJson: { text: "Members Private Body" } }),
    buildPostRecord({ id: "public-id", workspaceId: f.deps.workspaceId, slug: "open", title: "Public Control",
      status: "published", kind: "post" }),
  ] });
  const response = await post({ baseUrl: f.baseUrl, message: "take me to secret" });
  const wire = await response.text();
  assert.equal(response.status, 200);
  assert.doesNotMatch(wire, /client_directive|Members Private Title|Members Private Body/);
  assert.ok(continuation, "provider continuation must receive the tool results");
  const body = JSON.stringify(continuation);
  assert.match(body, /Public Control/);
  assert.doesNotMatch(body, /Members Private Title|Members Private Body|secret-id/);
});

test("visitorsafe: JSON parser errors use the same safe error contract before provider execution", async t => {
  let calls = 0;
  const f = await boot({ t, reply: () => { calls++; return googleReply({ parts: [{ text: "unused" }] }); } });
  for (const [body, status, code] of [
    ["{malformed", 400, "VALIDATION"],
    [JSON.stringify({ message: "hello", history: "x".repeat(140_000) }), 413, "PAYLOAD_TOO_LARGE"],
  ] as const) {
    const response = await fetch(f.baseUrl + "/api/site-assistant/chat", {
      method: "POST", headers: { "content-type": "application/json" }, body,
    });
    assert.equal(response.status, status);
    const { error } = await response.json();
    assert.equal(error.code, code);
    assert.ok(error.details.errorId);
    assert.ok(error.message.includes(error.details.errorId));
    assert.ok(f.logs.some(entry => entry.errorId === error.details.errorId));
    assert.doesNotMatch(error.message, /malformed|SyntaxError|stack/);
  }
  assert.equal(calls, 0);
});

test("visitorsafe: an unexpected preflight exception is redacted in logs and safe in JSON", async t => {
  const f = await boot({ t, reply: () => googleReply({ parts: [{ text: "unused" }] }) });
  f.deps.siteAssistantRateLimiter = { check: async () => { throw new Error("Gemini internal-model diagnostic"); } } as typeof f.deps.siteAssistantRateLimiter;
  const response = await post(f);
  assert.equal(response.status, 500);
  const { error } = await response.json();
  assert.equal(error.code, "unavailable");
  assert.ok(error.details.errorId);
  assert.doesNotMatch(error.message, /Gemini|internal-model|diagnostic/);
  const log = f.logs.find(entry => entry.errorId === error.details.errorId);
  assert.ok(log);
  assert.match(log.diagnostic, /Gemini internal-model diagnostic/);
});

test("visitorsafe: credential decryption failures retain the real operator reason under the public error id", async t => {
  let calls = 0;
  const f = await boot({ t, reply: () => { calls++; return googleReply({ parts: [{ text: "unused" }] }); } });
  const originalSealer = f.deps.siteAssistantSecretSealer;
  f.deps.siteAssistantSecretSealer = {
    seal: originalSealer.seal.bind(originalSealer),
    open: async () => { throw new Error("credential authentication-tag failure with server-key context"); },
  };
  const response = await post(f);
  assert.equal(response.status, 503);
  const { error } = await response.json();
  assert.equal(error.code, "NOT_CONFIGURED");
  assert.ok(error.details.errorId);
  assert.doesNotMatch(error.message, /authentication|server-key|credential/);
  const log = f.logs.find(entry => entry.errorId === error.details.errorId);
  assert.ok(log);
  assert.match(log.diagnostic, /authentication-tag failure with server-key context/);
  assert.equal(calls, 0);
});

test('visitor provider policy is structurally locked even with owner Full CLI access and both env switches ON', async t => {
  const saved = { full: process.env.TOVU_AGENT_FULL_CLI_ACCESS, alias: process.env.TOVU_AGENT_NATIVE_FALLBACKS };
  process.env.TOVU_AGENT_FULL_CLI_ACCESS = '1'; process.env.TOVU_AGENT_NATIVE_FALLBACKS = '1';
  t.after(() => {
    for (const [key, value] of [['TOVU_AGENT_FULL_CLI_ACCESS', saved.full], ['TOVU_AGENT_NATIVE_FALLBACKS', saved.alias]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const requests: Record<string, unknown>[] = [];
  const forbidden = ['Bash', 'Edit', 'Write', 'Task', 'Agent', 'execute_delegated_tool', 'mcp__claude-in-chrome__read_page'];
  const f = await boot({ t, reply: (count, body) => {
    requests.push(body);
    return googleReply({ parts: count === 1 ? forbidden.map((name, index) => ({ functionCall: { name, args: {}, id: `native-${index}` } })) : [{ text: 'Public answer' }] });
  } });
  await f.deps.settingsUiTabsReady;
  await setLegacySetting({ deps: { repo: f.deps.settingsRepo, clock: f.deps.clock, ids: f.deps.idGen,
    principals: f.deps.principalRepo, authorize: async () => ({ allowed: true, reason: 'fixture' }) },
    input: { namespace: 'core.assistant-full-cli', key: 'enabled', scope: 'workspace',
      workspaceId: f.deps.workspaceId, value: true, callerPrincipalId: await f.deps.ownerPrincipalId } });
  const read = f.deps.getEffective;
  f.deps.getEffective = ((input, optional) => {
    assert.notEqual(input.namespace, 'core.assistant-full-cli', 'visitor must never read owner Full CLI access');
    return read(input, optional);
  }) as typeof read;
  const response = await post(f);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Public answer/);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    const groups = request.tools as Array<{ functionDeclarations: Array<{ name: string }> }>;
    assert.deepEqual(groups.flatMap(group => group.functionDeclarations.map(tool => tool.name)).sort(), [
      'get_published_entry', 'list_categories', 'search_published_entries', 'site_guide',
    ], 'only the reviewed visitor capabilities may reach the provider');
    const tools = JSON.stringify(request.tools);
    for (const name of forbidden) assert.equal(tools.includes(`"${name}"`), false, name);
    assert.equal(tools.includes('mcp__'), false);
    assert.equal(request.cliParity, undefined);
    assert.equal(request.nativeToolAccess, undefined);
  }
  const continuation = JSON.stringify(requests[1]);
  // Each attempted native call must get a refusal, rather than silently invoking a native transport.
  for (const name of forbidden) assert.ok(continuation.includes(name), name);
  // why: Jini 9ab5ab46's per-request snapshot originally said "Tool is not exposed in this turn."
  // Tovu 385995271 made refusals visitor-safe; b289dfe51 wired that wording into unpublished-call
  // refusals too. Pin each call's error and exact safe text without disclosing internal tools.
  const responses = ((requests[1] as { contents: Array<{ parts: Array<{ functionResponse?: { name: string; response: { content: string; isError: boolean } } }> }> }).contents)
    .flatMap((entry) => entry.parts).flatMap((part) => (part.functionResponse ? [part.functionResponse] : []));
  assert.deepEqual(responses.map((response) => response.name), forbidden);
  for (const response of responses) {
    assert.equal(response.response.isError, true, response.name);
    assert.equal(response.response.content, "I can't help with that request here.", response.name);
  }
});

/** P6-T3.T: a real visitor tab (credentials + session stream) whose run-specific actions should arrive on `/chat`, not here. */
async function boundVisitorTab({ baseUrl, workspaceId, signal }: { baseUrl: string; workspaceId: string; signal: AbortSignal }, _options = {}) {
  const html = publishVisitorPage({ workspaceId, html: '<html><body><div id="tovu-site-assistant-root"></div></body></html>' });
  const revision = JSON.parse(html.match(/id="tovu-visitor-publication">(.*?)<\/script>/s)![1]!).revision as string;
  const origin = { origin: baseUrl, "sec-fetch-site": "same-origin" };
  const issued = await fetch(`${baseUrl}/api/site-assistant/frontend-sessions/credentials`, { method: "POST", headers: origin });
  assert.equal(issued.status, 200);
  const { tabCredential } = await issued.json() as { tabCredential: string };
  const tab = { ...origin, cookie: issued.headers.get("set-cookie")!.split(";")[0]!, "x-frontend-tab": tabCredential, "x-visitor-publication": revision };
  const stream = await fetch(`${baseUrl}/api/site-assistant/frontend-sessions/stream?capability=page.find_elements&capability=page.navigate`, { headers: tab, signal });
  const reader = stream.body!.getReader();
  const attached = JSON.parse(new TextDecoder().decode((await reader.read()).value).match(/data: (.+)/)![1]!) as { sessionId: string; bindToken: string };
  const sessionFrames: string[] = [];
  void (async () => { for (;;) { const next = await reader.read().catch(() => ({ done: true as const, value: undefined })); if (next.done) return; sessionFrames.push(new TextDecoder().decode(next.value)); } })();
  const headers = { ...tab, "x-frontend-bind-token": attached.bindToken };
  const post = async (path: "begin" | "responses", body: Record<string, unknown>) => (await fetch(`${baseUrl}/api/site-assistant/frontend-sessions/${attached.sessionId}/${path}`,
    { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) })).text();
  return { headers, sessionFrames, post, sessionId: attached.sessionId };
}

/** Reads the AG-UI `/chat` stream as a browser would, acting as the page on each delivered tool call. */
async function readAgUiTurn({ response, onToolCall }: { response: Response; onToolCall: (call: { toolCallId: string; toolCallName: string; args: string }) => Promise<void> }, _options = {}) {
  const events: Array<Record<string, unknown>> = [];
  const reader = response.body!.getReader();
  let buffered = "";
  const args = new Map<string, string>();
  for (;;) {
    const next = await reader.read();
    if (next.done) return events;
    buffered += new TextDecoder().decode(next.value);
    const frames = buffered.split("\n\n"); buffered = frames.pop()!;
    for (const frame of frames) {
      const data = frame.match(/^data: (.+)$/m)?.[1];
      if (!data) continue;
      const event = JSON.parse(data) as Record<string, unknown>;
      events.push(event);
      if (event.type === "TOOL_CALL_ARGS") args.set(String(event.toolCallId), String(event.delta));
      if (event.type === "TOOL_CALL_END") {
        const start = events.find(e => e.type === "TOOL_CALL_START" && e.toolCallId === event.toolCallId)!;
        await onToolCall({ toolCallId: String(event.toolCallId), toolCallName: String(start.toolCallName), args: args.get(String(event.toolCallId)) ?? "" });
      }
    }
  }
}

test("a refused model call never becomes a browser tool call", { timeout: 20_000 }, async t => {
  const navigate = createToolNameMap({ toolIds: ["page.navigate"] }).wireNameFor({ toolId: "page.navigate" })!;
  let continuation: Record<string, unknown> | undefined;
  const f = await boot({ t, reply: (count, body) => {
    if (count > 1) { continuation = body; return googleReply({ parts: [{ text: "That page is not available." }] }); }
    // Rejected navigation target: refused by the reviewed page policy, so the registry never mints an invocation.
    return googleReply({ parts: [{ functionCall: { name: navigate, args: { page: "nonexistent-id" }, id: "call_model_nav" } }] });
  } });
  const tabAbort = new AbortController(); t.after(() => tabAbort.abort());
  const tab = await boundVisitorTab({ baseUrl: f.baseUrl, workspaceId: f.deps.workspaceId, signal: tabAbort.signal });
  const delivered: unknown[] = [];
  const response = await fetch(f.baseUrl + "/api/site-assistant/chat", { method: "POST",
    headers: { ...tab.headers, "content-type": "application/json", accept: "text/event-stream; agui=1" },
    body: JSON.stringify({ threadId: "thread-t3", runId: "run-t3", state: null, tools: [], context: [],
      messages: [{ id: "m1", role: "user", content: "Open the missing page" }], forwardedProps: { turnId: "turn-t3-000001" } }) });
  assert.equal(response.status, 200);
  const events = await readAgUiTurn({ response, onToolCall: async call => { delivered.push(call); } });
  const wire = JSON.stringify(events);
  assert.deepEqual(delivered, [], `no browser tool call for a refused model call, got ${wire}`);
  assert.equal(events.filter(e => String(e.type).startsWith("TOOL_CALL")).length, 0);
  assert.doesNotMatch(wire, /call_model_|nonexistent-id|functionCall|tool_use/, "no model tool id, refused target or provider call on the wire");
  assert.deepEqual(tab.sessionFrames.filter(frame => frame.includes('"invocation"')), [], "nothing reaches the tab's session stream either");
  assert.ok(continuation, "the provider continues after the refusal");
  assert.equal(events.at(-1)!.type, "RUN_FINISHED");
});

/** P6-T3.T: a /chat turn whose provider asks to open the seeded published post (`welcome`), which the reviewed navigation policy accepts. */
async function navigationTurn({ t, threadId }: { t: TestContext; threadId: string }, _options = {}) {
  const navigate = createToolNameMap({ toolIds: ["page.navigate"] }).wireNameFor({ toolId: "page.navigate" })!;
  const requests: Record<string, unknown>[] = [];
  const f = await boot({ t, reply: (count, body) => {
    requests.push(body);
    return count === 1 ? googleReply({ parts: [{ functionCall: { name: navigate, args: { slug: "welcome" }, id: "call_model_nav" } }] })
      : googleReply({ parts: [{ text: "This continuation must never be asked for." }] });
  } });
  const tabAbort = new AbortController(); t.after(() => tabAbort.abort());
  const tab = await boundVisitorTab({ baseUrl: f.baseUrl, workspaceId: f.deps.workspaceId, signal: tabAbort.signal });
  const chatAbort = new AbortController(); t.after(() => chatAbort.abort());
  const response = await fetch(f.baseUrl + "/api/site-assistant/chat", { method: "POST", signal: chatAbort.signal,
    headers: { ...tab.headers, "content-type": "application/json", accept: "text/event-stream; agui=1" },
    body: JSON.stringify({ threadId, runId: `${threadId}-run`, state: null, tools: [], context: [],
      messages: [{ id: "m1", role: "user", content: "Open the opening hours page" }], forwardedProps: { turnId: `${threadId}-000001` } }) });
  assert.equal(response.status, 200);
  return { f, tab, response, requests, chatAbort };
}

type DeliveredPageAction = { runId: string; invocationId: string; capabilityId: string; input: Record<string, unknown> };

test("a visitor page action begins and settles once through the AG-UI chat", { timeout: 20_000 }, async t => {
  const { tab, response, requests } = await navigationTurn({ t, threadId: "thread-t3-settle" });
  const delivered: Array<{ toolCallId: string; toolCallName: string; action: DeliveredPageAction }> = [];
  const answers: Record<string, string> = {};
  const settle = () => tab.post("responses", { invocationId: delivered[0]!.action.invocationId, ok: true, output: { navigated: true } });
  const events = await readAgUiTurn({ response, onToolCall: async call => {
    const action = JSON.parse(call.args) as DeliveredPageAction;
    delivered.push({ toolCallId: call.toolCallId, toolCallName: call.toolCallName, action });
    if (delivered.length > 1) return;
    const claim = { sessionId: tab.sessionId, runId: action.runId, invocationId: action.invocationId };
    // Delivery alone is not permission: a result for an invocation nobody began must not settle it.
    answers.early = await settle();
    answers.begin = await tab.post("begin", claim);
    answers.beginAgain = await tab.post("begin", claim);
    answers.settle = await settle();
    answers.settleAgain = await settle();
  } });
  const wire = JSON.stringify(events);
  assert.equal(delivered.length, 1, `exactly one browser tool call, got ${wire}`);
  const [call] = delivered;
  assert.equal(call!.toolCallName, "tovu.page_action");
  assert.equal(call!.toolCallId, call!.action.invocationId, "the AG-UI tool call id is the registry invocation id");
  assert.notEqual(call!.toolCallId, "call_model_nav", "the model's tool call id is never a browser capability");
  assert.equal(call!.action.capabilityId, "page.navigate");
  assert.deepEqual(answers, { early: '{"settled":false}', begin: '{"begun":true}', beginAgain: '{"begun":false}',
    settle: '{"settled":true}', settleAgain: '{"settled":false}' });
  assert.equal(events.filter(e => e.type === "TOOL_CALL_START").length, 1);
  assert.doesNotMatch(wire, /call_model_nav|functionCall|tool_use/, "no provider call id or provider call on the wire");
  assert.deepEqual(tab.sessionFrames.filter(frame => frame.includes('"invocation"')), [], "the run's action reaches only its own /chat segment");
  // The settled navigation is what completes the turn: it ends here, and the model is not asked again.
  assert.match(wire, /Opening the page\./);
  assert.equal(requests.length, 1, "a navigation ends the turn: the model is not called again");
  assert.equal(events.at(-1)!.type, "RUN_FINISHED");
});

test("a disconnected page cannot begin or settle its old invocation", { timeout: 20_000 }, async t => {
  const { tab, response, requests, chatAbort } = await navigationTurn({ t, threadId: "thread-t3-gone" });
  let action: DeliveredPageAction | undefined;
  await readAgUiTurn({ response, onToolCall: async call => {
    action = JSON.parse(call.args) as DeliveredPageAction;
    // The page leaves (reload, closed tab, dropped connection) before it claims what it was handed.
    chatAbort.abort();
  } }).catch(() => undefined);
  assert.ok(action, "the page action was delivered before the page left");
  // Bounded wait for the server to see the close: the registry then tells the tab its action was withdrawn.
  // The wait does not gate the refusals below, so a server that neither withdraws nor releases fails on them.
  const withdrawn = () => tab.sessionFrames.some(frame => frame.includes('"cancelled"') && frame.includes(action!.invocationId));
  for (let tries = 0; !withdrawn() && tries < 50; tries += 1) await new Promise(resolve => setTimeout(resolve, 20));
  const claim = { sessionId: tab.sessionId, runId: action!.runId, invocationId: action!.invocationId };
  assert.equal(await tab.post("begin", claim), '{"begun":false}', "the released binding cannot claim the old invocation");
  assert.equal(await tab.post("responses", { invocationId: action!.invocationId, ok: true, output: { navigated: true } }), '{"settled":false}');
  assert.ok(withdrawn(), "the tab is told its undelivered action was withdrawn");
  assert.equal(requests.length, 1, "nothing about the withdrawn action reaches the model as a success");
  assert.doesNotMatch(JSON.stringify(requests), /navigated/);
});
