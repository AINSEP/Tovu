import { assertRecordedIncidentId, createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";
import { adminSessionPrincipal } from "#src/assistant/admin-session-tools";
import { resolveSiteRoot } from "#src/platform/site-dir/index";
import "#src/platform/site-dir/__tests__/helpers/isolated-catalog-home";
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAutomaticPluginRuns } from "#src/features/agent-plugins/automatic-agent-plugins";
import { resolveAgentPluginLayout } from "#src/features/agent-plugins/layout";
import { installAgentPlugin, recordBundledAgentPluginDigests } from "#src/features/agent-plugins/lifecycle";
import { forceRemove } from "#src/features/agent-plugins/__tests__/fixtures/force-remove";
import { createRouteDeps } from "../../app.js";
import { createAdminCommandSurface, setExecutionCredential, type AdminCommandSurface } from "#src/assistant/index";
import { registerAuthRoutes } from "#src/server/inbound/admin-http/dev-auth";
import { bootAuthenticated } from "#src/server/__tests__/helpers/http-test-server";
import { startStubProviderServer } from "#src/server/__tests__/helpers/stub-provider-server";
import { BYOK_TURN_PATH, createAssistantByokModule } from "../assistant-byok.js";
import { testToolReporter } from "#src/assistant/__tests__/helpers/tool-reporter";
import { assistantVaultRepo } from "#src/assistant/assistant-vault";

/** TW2 L136: old validation order, attachment failures and fail-soft plugin preflight. */
test("BYOK pins history, credential and attachment validation before opening SSE", async t => {
  const deps = createRouteDeps();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps }, { toolSurface: createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { installExtensions: false }) }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const messages = [{ role: "user", content: "Hello" }];
  const byok = { protocol: "anthropic", apiKey: "fixture-key", model: "fixture-model" };
  const cases = [
    { body: {}, error: "'messages' must end with a non-empty user message" },
    { body: { messages: [{ role: "assistant", content: "Hello" }] }, error: "'messages' must end with a non-empty user message" },
    { body: { messages, attachmentIds: false }, error: "No API key is ready for this AI provider. Save a key and choose a model in the AI settings, then send your message again." },
    ...[null, false, Array(11).fill("file"), [""], [7]].map(attachmentIds => ({ body: { messages, byok, attachmentIds }, error: "Invalid message attachments" })),
    { body: { messages, byok, attachmentIds: ["missing.png"] }, error: "Attachment is unavailable. Reattach it before sending." },
  ];
  for (const entry of cases) {
    const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(entry.body) });
    assert.equal(response.status, 400);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/);
    const { error } = await response.json() as { error: { code: string; message: string } };
    assert.equal(error.code, "VALIDATION_ERROR");
    assert.equal(error.message, entry.error);
  }
});

test("BYOK pins absent and empty attachments, malformed plugin picks, and missing pinned plugins without discarding the provider turn", async t => {
  const deps = createRouteDeps();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps }, { toolSurface: createAdminCommandSurface(Object.assign(deps, { reporter: testToolReporter() }), { installExtensions: false }) }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  let calls = 0;
  const providerUrl = await startStubProviderServer(t, () => {
    calls++;
    return { status: 200, body: 'event: message_start\ndata: {"type":"message_start","message":{"id":"reply","role":"assistant","content":[],"model":"fixture","usage":{"input_tokens":1,"output_tokens":0}}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":0}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n' };
  });
  for (const extra of [{}, { attachmentIds: [], pluginRefIds: 7 }, { pluginRefIds: [7, "missing-plugin"], conversationId: "pin-chat", userPrompt: "Hello" }, { conversationId: "fallback-query" }]) {
    const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({
      messages: [{ role: "user", content: "Hello" }], byok: { protocol: "anthropic", apiKey: "fixture-key", model: "fixture", baseUrl: providerUrl }, ...extra,
    }) });
    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /event: end/);
    assert.doesNotMatch(stream, /event: error/);
    assert.equal(stream.includes("Some selected Agent Plugins could not be loaded"), Array.isArray(extra.pluginRefIds));
  }
  assert.equal(calls, 4);
});


test("BYOK loads the replacement for a retired pick once and does not offer it again", async t => {
  const { send, prompts } = await bootPinTurn(t, { name: "fly" });
  const cases = [
    { extra: { pluginRefIds: ["deploy"], conversationId: "retired-pin", userPrompt: "Design holography" }, loads: 1 },
    { extra: { pluginRefIds: ["deploy", "fly"] }, loads: 1 },
    { extra: { pluginRefIds: ["deploy", "deploy"] }, loads: 2 },
  ];
  for (const [turn, { extra, loads }] of cases.entries()) {
    const stream = await (await send(extra)).text();
    assert.doesNotMatch(stream, /could not be loaded|event: error/);
    assert.equal(prompts[turn]!.split("Preserve the unique pin guidance.").length - 1, loads, extra.pluginRefIds.join());
  }
});

/** Boots the BYOK route over one installed, consented guidance plugin, with a stub provider that keeps every prompt. */
async function bootPinTurn(t: import("node:test").TestContext, { name = "pin-guidance" } = {}) {
  const cwd = await mkdtemp(path.join(tmpdir(), "byok-pin-"));
  t.after(() => forceRemove(cwd));
  const layout = resolveAgentPluginLayout({ siteDir: resolveSiteRoot({ env: {}, cwd: cwd }) }, { env: {} });
  const deps = createRouteDeps();
  deps.agentPluginLayout = layout;
  const archive = new TextEncoder().encode("pin-plugin-fixture");
  const installed = await installAgentPlugin({ archive, expectedSha256: createHash("sha256").update(archive).digest("hex"), layout, workspaceId: deps.workspaceId,
    archiveReader: { async *entries() {
      for (const [entryPath, content] of [
        ["plugin.json", JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, version: "1.0.0", keywords: ["holography"], extensions: { tovu: { id: `test/${name}`, displayName: "Pin Holography", provides: ["theme-authoring"] } } })],
        [`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Holography guidance\n---\nPreserve the unique pin guidance.`],
      ] as const) {
        const bytes = new TextEncoder().encode(content);
        yield { entryPath, kind: "file" as const, declaredSize: bytes.length, async *openReadStream() { yield bytes; } };
      }
    } },
  });
  await recordBundledAgentPluginDigests({ workspaceRoot: layout.forWorkspace({ workspaceId: deps.workspaceId }).root, seeded: [{ pluginId: installed.pluginId, archiveDigest: installed.archiveDigest }] });
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  const { reporter, reports } = createRouteIncidentReporter();
  let rejectAutomatic = false;
  createAssistantByokModule({ reporter, routeDeps: deps }, {
    toolSurface: createAdminCommandSurface(Object.assign(deps, { reporter }), { installExtensions: false }),
    createAutomaticRuns: (required, optional) => {
      const runs = createAutomaticPluginRuns(required, optional);
      return { ...runs, start: async (input, options) => {
        if (rejectAutomatic) throw new Error("fixture automatic preflight unavailable");
        return runs.start(input, options);
      } };
    },
  }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const prompts: string[] = [];
  const providerUrl = await startStubProviderServer(t, (_count, body) => {
    prompts.push(String(body.system));
    return { status: 200, body: 'event: message_start\ndata: {"type":"message_start","message":{"id":"reply","role":"assistant","content":[],"model":"fixture","usage":{"input_tokens":1,"output_tokens":0}}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":0}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n' };
  });
  const send = (extra: Record<string, unknown>) => fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({
    messages: [{ role: "user", content: "Design holography" }], byok: { protocol: "anthropic", apiKey: "fixture-key", model: "fixture", baseUrl: providerUrl }, ...extra,
  }) });
  return { deps, layout, installed, send, prompts, reports, rejectAutomaticRuns: () => { rejectAutomatic = true; } };
}

test("BYOK repeats pinned guidance while retaining good picks around failures (reported, not fixed)", async t => {
  const { deps, layout, installed, send, prompts, reports, rejectAutomaticRuns } = await bootPinTurn(t);
  const response = await send({ pluginRefIds: [installed.pluginId, "missing-plugin", installed.pluginId] });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Some selected Agent Plugins could not be loaded and were skipped[.] Agent Plugin 'missing-plugin' is not installed/);
  assert.equal(prompts[0]?.split("Preserve the unique pin guidance.").length, 3);

  const automatic = await send({ conversationId: "automatic-pin", userPrompt: "Design holography" });
  assert.equal(automatic.status, 200);
  assert.doesNotMatch(await automatic.text(), /event: error/);
  // Why: Jini delivers a fresh query's single top match in full (3665df68, owner decision 2026-10-18), so the automatic turn carries the guidance itself, not a metadata note.
  assert.match(prompts[1]!, /<<AGENT_PLUGIN pluginId="pin-guidance">>/);
  assert.match(prompts[1]!, /Preserve the unique pin guidance\./);

  rejectAutomaticRuns();
  const pinnedFallback = await send({ conversationId: "failed-auto", pluginRefIds: [installed.pluginId] });
  assert.equal(pinnedFallback.status, 200);
  const fallbackWire = await pinnedFallback.text();
  assert.match(prompts[2]!, /Preserve the unique pin guidance/);
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.context.operation, "assistant.plugin-preflight");
  const degradationId = assertRecordedIncidentId({ report: reports[0] });
  assert.match(fallbackWire, new RegExp(`"type":"status","label":"Automatic plugin guidance was skipped[.] Reference ${degradationId}[.]","errorId":"${degradationId}"`));
  assert.doesNotMatch(fallbackWire, /fixture automatic preflight unavailable/);

  deps.agentPluginLayout = { ...layout, forWorkspace: () => { throw new Error("fixture plugin storage unavailable"); } };
  const failed = await send({ conversationId: "failed-pin", pluginRefIds: [installed.pluginId] });
  assert.equal(failed.status, 200);
  const stream = await failed.text();
  assert.match(stream, /Some selected Agent Plugins could not be loaded/);
  assert.doesNotMatch(stream, /event: error/);
  assert.doesNotMatch(prompts[3]!, /Preserve the unique pin guidance/);

  const appKey = `tovu_ak_0123456789ab.${'S'.repeat(32)}`;
  deps.agentPluginLayout = { ...layout, forWorkspace: () => { throw new Error(`no storage for ${appKey} at /Users/someone/site`); } };
  const masked = await (await send({ pluginRefIds: [installed.pluginId, "missing-plugin"] })).text();
  for (const pluginId of [installed.pluginId, "missing-plugin"]) assert.ok(masked.includes(`${pluginId}: no storage for `), pluginId);
  for (const secret of ['S'.repeat(32), '/Users/someone']) assert.equal(masked.includes(secret), false, secret);
});

/** A promise the test settles by hand: every race below is ordered by these, never by a timer. */
function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}

const FIXTURE_REPLY = 'event: message_start\ndata: {"type":"message_start","message":{"id":"reply","role":"assistant","content":[],"model":"fixture","usage":{"input_tokens":1,"output_tokens":0}}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":0}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';

/** Boots the BYOK route behind a probe that sees the server-side close, counts stream starts and
 *  hands back each turn's own settlement, so a test can wait for the turn instead of a clock. */
async function bootClosableTurn(deps: ReturnType<typeof createRouteDeps>, toolSurface: AdminCommandSurface, t: import("node:test").TestContext, { holdUntilClosed = false } = {}) {
  const routeErrors = createRouteIncidentReporter().errors;
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ errors: routeErrors, app, deps });
  const serverClosed = deferred();
  const requestReached = deferred();
  const turnStarted = deferred<{ turn: unknown }>();
  let streamStarts = 0;
  app.use(BYOK_TURN_PATH, (_req, res, next) => {
    res.once("close", () => serverClosed.resolve());
    requestReached.resolve();
    const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => typeof res;
    res.writeHead = ((...args: unknown[]) => { streamStarts++; return writeHead(...args); }) as typeof res.writeHead;
    if (holdUntilClosed) void serverClosed.promise.then(() => next());
    else next();
  });
  const recordingApp = {
    use: app.use.bind(app),
    post: (route: string, handler: (req: express.Request, res: express.Response, next: express.NextFunction) => unknown) =>
      app.post(route, (req, res, next) => { turnStarted.resolve({ turn: handler(req, res, next) }); }),
  } as unknown as express.Express;
  createAssistantByokModule({ routeDeps: deps, reporter: routeErrors.reporter }, { toolSurface }).registerRoutes?.({ app: recordingApp });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  let providerCalls = 0;
  const providerUrl = await startStubProviderServer(t, () => { providerCalls++; return { status: 200, body: FIXTURE_REPLY }; });
  return { baseUrl, cookie, providerUrl, serverClosed: serverClosed.promise, requestReached: requestReached.promise, turnStarted: turnStarted.promise, streamStarts: () => streamStarts, providerCalls: () => providerCalls };
}

test("closing during federation startup never starts a paid BYOK call", async t => {
  const deps = createRouteDeps();
  const surface = createAdminCommandSurface({ ...deps, reporter: testToolReporter() }, { installExtensions: false });
  const federationEntered = deferred();
  const federationGate = deferred();
  let federationCalls = 0;
  const toolSurface: AdminCommandSurface = { ...surface, awaitFederation: async (required, optional) => {
    federationCalls++;
    federationEntered.resolve();
    await federationGate.promise;
    return surface.awaitFederation(required, optional);
  } };
  const probe = await bootClosableTurn(deps, toolSurface, t);
  const client = new AbortController();
  const response = fetch(`${probe.baseUrl}${BYOK_TURN_PATH}`, { method: "POST", signal: client.signal, headers: { cookie: probe.cookie, "content-type": "application/json" }, body: JSON.stringify({
    messages: [{ role: "user", content: "Hello" }], byok: { protocol: "anthropic", apiKey: "fixture-key", model: "fixture", baseUrl: probe.providerUrl },
  }) });
  await federationEntered.promise;
  client.abort();
  await assert.rejects(response, { name: "AbortError" });
  await probe.serverClosed;
  federationGate.resolve();
  const { turn } = await probe.turnStarted;
  assert.ok(turn instanceof Promise, "the route hands back the turn it started");
  await turn;
  assert.equal(federationCalls, 1, "the shared federation wait still ran for this turn");
  assert.equal(probe.providerCalls(), 0, "a disconnected user must not leave paid work running");
  assert.equal(probe.streamStarts(), 0);
});

test("closing during credential resolution never starts a BYOK stream", async t => {
  const deps = createRouteDeps();
  const storedRepo = deps.adminExecutionCredentialRepo;
  const lookupEntered = deferred<{ workspaceId: string; principalId: string }>();
  const lookupGate = deferred();
  // Hold the vault read so the client disconnects during provider credential selection.
  const storedVault = assistantVaultRepo({ repo: storedRepo });
  const heldVault = Object.create(storedVault, { list: { value: async (...args: Parameters<typeof storedVault.list>) => {
    const [{ workspaceId, principalId }] = args;
    assert.ok(principalId, "the credential lookup must be scoped to the signed-in principal");
    lookupEntered.resolve({ workspaceId, principalId });
    await lookupGate.promise;
    return storedVault.list(...args);
  } } });
  deps.adminExecutionCredentialRepo = Object.create(storedRepo, { vault: { value: heldVault } });
  const probe = await bootClosableTurn(deps, createAdminCommandSurface({ ...deps, reporter: testToolReporter() }, { installExtensions: false }), t);
  const client = new AbortController();
  const response = fetch(`${probe.baseUrl}${BYOK_TURN_PATH}`, { method: "POST", signal: client.signal, headers: { cookie: probe.cookie, "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }) });
  const scope = await Promise.race([
    lookupEntered.promise,
    response.then(({ status }) => assert.fail(`the route returned HTTP ${status} before entering credential lookup`)),
  ]);
  // The saved key becomes usable only now, so the turn would have a provider to call once released.
  await setExecutionCredential({ repo: storedRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock },
    { workspaceId: scope.workspaceId, principalId: scope.principalId, apiKey: "fixture-key", protocol: "anthropic", model: "fixture", baseUrl: probe.providerUrl });
  client.abort();
  await assert.rejects(response, { name: "AbortError" });
  await probe.serverClosed;
  lookupGate.resolve();
  const { turn } = await probe.turnStarted;
  assert.ok(turn instanceof Promise, "the route hands back the turn it started");
  await turn;
  assert.equal(probe.providerCalls(), 0, "a disconnected user must not leave paid work running");
  assert.equal(probe.streamStarts(), 0);
});

test("a response closed before the turn begins never starts a paid BYOK call", async t => {
  const deps = createRouteDeps();
  const probe = await bootClosableTurn(deps, createAdminCommandSurface({ ...deps, reporter: testToolReporter() }, { installExtensions: false }), t, { holdUntilClosed: true });
  const client = new AbortController();
  const response = fetch(`${probe.baseUrl}${BYOK_TURN_PATH}`, { method: "POST", signal: client.signal, headers: { cookie: probe.cookie, "content-type": "application/json" }, body: JSON.stringify({
    messages: [{ role: "user", content: "Hello" }], byok: { protocol: "anthropic", apiKey: "fixture-key", model: "fixture", baseUrl: probe.providerUrl },
  }) });
  await probe.requestReached;
  client.abort();
  await assert.rejects(response, { name: "AbortError" });
  // The probe releases the request to the route only after the close, which emits no second `close`.
  const { turn } = await probe.turnStarted;
  assert.ok(turn instanceof Promise, "the route hands back the turn it started");
  await turn;
  assert.equal(probe.providerCalls(), 0, "a disconnected user must not leave paid work running");
  assert.equal(probe.streamStarts(), 0);
});

test("BYOK rejects malformed picked folders before any provider request or SSE response", async (t) => {
  const deps = createRouteDeps();
  const reporter = testToolReporter();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  const toolSurface = createAdminCommandSurface({ ...deps, reporter }, { installExtensions: false });
  createAssistantByokModule({ reporter, routeDeps: deps }, { toolSurface }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  let providerCalls = 0;
  const providerUrl = await startStubProviderServer(t, () => {
    providerCalls += 1;
    return { status: 500, body: "Provider should not be called" };
  });
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Summarize today's work" }],
      byok: { protocol: "anthropic", apiKey: "fixture-key", model: "fixture-model", baseUrl: providerUrl },
      folders: "not-an-array",
    }),
  });
  assert.equal(response.status, 400);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/);
  assert.deepEqual(await response.json(), { error: { code: "VALIDATION_ERROR", message: "Invalid picked folders" } });
  assert.equal(providerCalls, 0);
});

test("a throwing BYOK provider tool list ends the open stream with one referenced failure", async t => {
  const consoleErrors = t.mock.method(console, "error", () => {});
  const deps = createRouteDeps();
  const { reporter, reports } = createRouteIncidentReporter();
  const app = express();
  app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  const surface = createAdminCommandSurface({ ...deps, reporter }, { installExtensions: false });
  const failure = new Error("private tool registry failure");
  const toolSurface: AdminCommandSurface = { ...surface, get providerTools(): AdminCommandSurface["providerTools"] { throw failure; } };
  createAssistantByokModule({ reporter, routeDeps: deps }, { toolSurface }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  let calls = 0;
  const providerUrl = await startStubProviderServer(t, () => {
    calls += 1;
    return { status: 500, body: "Provider should not be called" };
  });

  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      messages: [{ role: "user", content: "Write a draft" }],
      byok: { protocol: "anthropic", apiKey: "fixture-key", model: "fixture-model", baseUrl: providerUrl },
    }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream\b/);
  const wire = await response.text();
  assert.equal(reports.length, 1);
  const errorId = assertRecordedIncidentId({ report: reports[0] });
  assert.match(wire, new RegExp(`event: error\ndata: .*"errorId":"${errorId}"`));
  assert.equal(wire.match(/^event: error$/gm)?.length, 1);
  assert.equal(wire.match(/^event: end$/gm)?.length, 1);
  assert.doesNotMatch(wire, /private tool registry failure/);
  assert.equal(consoleErrors.mock.calls.length, 0);
  assert.equal(calls, 0);
});

test("a saved credential's maxTokens reaches the provider request", async t => {
  const reply = 'event: message_start\ndata: {"type":"message_start","message":{"id":"reply","role":"assistant","content":[],"model":"fixture","usage":{"input_tokens":1,"output_tokens":0}}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":0}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n';
  const sent: Array<Record<string, unknown>> = [];
  const providerUrl = await startStubProviderServer(t, (_count, body) => { sent.push(body); return { status: 200, body: reply }; });
  const deps = createRouteDeps();
  await deps.identityReady;
  const app = express(); app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ reporter: testToolReporter(), routeDeps: deps }, { toolSurface: createAdminCommandSurface({ ...deps, reporter: testToolReporter() }, { installExtensions: false }) }).registerRoutes?.({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const me = await (await fetch(`${baseUrl}/api/admin/v1/auth/me`, { headers: { cookie } })).json() as { user: { id: string } };
  const ports = { repo: deps.adminExecutionCredentialRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock };
  const turn = async () => {
    const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "Hello" }] }) });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /event: end\ndata: \{"reason":"stop"\}/);
  };
  await setExecutionCredential(ports, { workspaceId: deps.workspaceId, principalId: me.user.id, apiKey: "fake-one", protocol: "anthropic", model: "fixture", baseUrl: providerUrl, maxTokens: 777 });
  await turn();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.max_tokens, 777);
});

for (const failure of [new Error("tool catalog unavailable"), "tool catalog unavailable"]) {
  test(`a provider tool list failure ends the turn with a reference and no provider call (${typeof failure})`, async t => {
    const deps = createRouteDeps();
    const surface = createAdminCommandSurface({ ...deps, reporter: testToolReporter() }, { installExtensions: false });
    const legacy = { ...surface };
    const app = express();
    app.use(express.json());
    registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
    createAssistantByokModule({ routeDeps: deps, reporter: testToolReporter() }, { toolSurface: legacy }).registerRoutes!({ app });
    Object.defineProperty(legacy, "providerTools", { get: () => { throw failure; } });
    const { baseUrl, cookie } = await bootAuthenticated(app, t);
    let providerCalls = 0;
    const providerUrl = await startStubProviderServer(t, () => { providerCalls++; return { status: 200, body: FIXTURE_REPLY }; });
    const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "Draft the note" }],
        byok: { protocol: "anthropic", apiKey: "fixture-key", model: "fixture", baseUrl: providerUrl } }) });
    assert.equal(response.status, 200);
    const wire = await response.text();
    assert.match(wire, /event: error\ndata: .*Reference ERR-/);
    assert.match(wire, /event: end\ndata: {"reason":"error"}/);
    assert.doesNotMatch(wire, /tool catalog unavailable/);
    assert.equal(providerCalls, 0);
  });
}

test("the route dispatches the provider's exact command call with the turn's surface emitter", async t => {
  const deps = createRouteDeps();
  const surface = createAdminCommandSurface({ ...deps, reporter: testToolReporter() }, { installExtensions: false });
  const calls: unknown[] = [];
  const signals: AbortSignal[] = [];
  const legacy: AdminCommandSurface = { ...surface, executeTool: async (required, optional) => {
    calls.push(required);
    signals.push(optional!.signal!);
    await optional!.emitSurface!({ channel: "user_message", payload: { text: "Inspecting the note" } });
    return { content: "legacy-result" };
  } };
  const app = express(); app.use(express.json());
  registerAuthRoutes({ app, deps, errors: createRouteIncidentReporter().errors });
  createAssistantByokModule({ routeDeps: deps, reporter: testToolReporter() }, { toolSurface: legacy }).registerRoutes!({ app });
  const { baseUrl, cookie } = await bootAuthenticated(app, t);
  const requests: Record<string, unknown>[] = [];
  const providerUrl = await startStubProviderServer(t, (count, body) => {
    requests.push(body);
    if (count !== 1) return { status: 200, body: FIXTURE_REPLY };
    const frames = [
      ["message_start", { type: "message_start", message: { id: "tool-reply", type: "message", role: "assistant", content: [], model: "fixture", usage: { input_tokens: 1, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "legacy-call", name: "search_tools", input: {} } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"notes"}' } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } }],
      ["message_stop", { type: "message_stop" }],
    ];
    return { status: 200, body: frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("") };
  });
  const response = await fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Find notes" }], byok: { protocol: "anthropic", apiKey: "fixture-key", model: "fixture", baseUrl: providerUrl } }) });
  assert.equal(response.status, 200);
  const wire = await response.text();
  assert.match(wire, /event: agent\ndata: \{"text":"Inspecting the note","type":"user_message"\}/);
  assert.match(wire, /event: end\ndata: \{"reason":"stop"\}/);
  assert.equal(calls.length, 1);
  assert.deepEqual((calls[0] as { call: unknown }).call, { id: "legacy-call", name: "search_tools", input: { query: "notes" } });
  // A browser session's turn carries the server's session mark, which the access commands require.
  assert.deepEqual((calls[0] as { principal: unknown }).principal,
    adminSessionPrincipal({ principal: { id: await deps.ownerPrincipalId }, authenticated: true }));
  assert.match((calls[0] as { run: { id: string } }).run.id, /^[0-9a-f-]{36}$/);
  assert.equal(signals[0]?.aborted, false);
  assert.equal(requests.length, 2);
  const messages = requests[1]!.messages as Array<{ role: string; content: unknown }>;
  assert.deepEqual(messages.at(-1), { role: "user", content: [{ type: "tool_result", tool_use_id: "legacy-call", content: "legacy-result" }] });
});
