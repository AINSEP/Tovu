import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { listProcessSnapshots } from "@jini-ai/platform/process";
import { collectProcessTreePids } from "@jini-ai/core/contracts/runtime/process";
import { decodeSseStream } from "@jini-ai/core/primitives";
import { SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { MCP_UI_TOOL_CALLS_PATH } from "#src/assistant/index";
import { BYOK_HARNESS_KEY, EXECUTION_NAMESPACE, LOCAL_BYOK_HARNESS } from "#src/contracts/headless/index";
import { createApp, createRouteDeps } from "#src/server/runtime/composition/app";
import { BYOK_TURN_PATH } from "#src/server/runtime/composition/modules/assistant-byok";
import { onTeardown } from "#src/__tests__/fixtures/teardown";
import { bootAuthenticated, loginAsBarePrincipal } from "./helpers/http-test-server.js";
import { createComposedIncidentReporter } from "./helpers/route-incident-reporter.js";
import { bootSite, expectJson, send } from "./helpers/unrun-site-boot.js";
import { startStubProviderServer, type StubProviderReply } from "./helpers/stub-provider-server.js";

const MODEL = "local-test-model";
const SYSTEM_MARKER = "You are the Tovu admin assistant";
const HISTORY = [{ role: "user", content: "Earlier question" }, { role: "assistant", content: "Earlier answer" }];
const TOOL = "tovu_execute_delegated_tool";

function chatFrames(delta: object, finish: "stop" | "tool_calls"): StubProviderReply {
  const frame = (delta: object, finish_reason: string | null) => ({ id: "fixture", object: "chat.completion.chunk", created: 1, model: MODEL,
    choices: [{ index: 0, delta, finish_reason }],
  });
  const frames = [frame({ role: "assistant", ...delta }, null), frame({}, finish)];
  return { status: 200, body: frames.map(value => `data: ${JSON.stringify(value)}\n\n`).join("") + "data: [DONE]\n\n" };
}

function modelText(content: string) { return chatFrames({ content }, "stop"); }

function modelTool(name: string, input: object) {
  return chatFrames({ tool_calls: [{ index: 0, id: "fixture-tool-call", type: "function", function: { name, arguments: JSON.stringify(input) } }] }, "tool_calls");
}

function requestMessages(body: Record<string, unknown>): Array<{ role: string; content: unknown }> {
  return Array.isArray(body.messages) ? body.messages : [];
}

function hasSystemPrompt(body: Record<string, unknown>) {
  return requestMessages(body).some(message => message.role === "system" && JSON.stringify(message.content).includes(SYSTEM_MARKER));
}

async function site({ t, providerUrl, key, chooseHarness = true }: { t: TestContext; providerUrl: string; key: string; chooseHarness?: boolean }) {
  const deps = createRouteDeps();
  const incidents = createComposedIncidentReporter({ clock: deps.clock });
  const { baseUrl, cookie } = await bootAuthenticated(createApp(deps, { errorReporter: incidents.reporter }), t);
  const headers = { cookie, "content-type": "application/json" };
  const settingsUrl = `${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/settings`;
  const read = async (reader = headers) => (await (await fetch(`${settingsUrl}/effective?namespace=${EXECUTION_NAMESPACE}`, { headers: reader })).json()).data as Array<{ key: string; value: unknown; unavailableReason?: string }>;
  assert.equal((await read()).find(row => row.key === BYOK_HARNESS_KEY)?.value, "builtin", "the ledger defaults to the built-in execution engine");
  for (const [key, valueJson] of Object.entries({ ...(chooseHarness ? { [BYOK_HARNESS_KEY]: LOCAL_BYOK_HARNESS } : {}),
    "byok.protocol": "openai", "byok.providerId": "openai", "byok.baseUrl": `${providerUrl}/v1`, "byok.model": MODEL,
  })) {
    const response = await fetch(`${settingsUrl}/value`, { method: "PUT", headers, body: JSON.stringify({ namespace: EXECUTION_NAMESPACE, key, scope: key === BYOK_HARNESS_KEY ? "user" : "workspace", valueJson }) });
    assert.equal(response.status, 200, `save the ${key} setting`);
  }
  const stored = await fetch(`${baseUrl}/api/admin/v1/workspaces/${deps.workspaceId}/assistant/execution-credential`, { method: "PUT", headers,
    body: JSON.stringify({ protocol: "openai", providerId: "openai", baseUrl: `${providerUrl}/v1`, model: "previous-model", apiKey: key }),
  });
  assert.equal(stored.status, 200, "save the personal credential through the existing route");
  await stored.body?.cancel();
  const turn = (options: { signal?: AbortSignal; byok?: object } = {}) => fetch(`${baseUrl}${BYOK_TURN_PATH}`, { method: "POST", headers,
    body: JSON.stringify({ messages: [...HISTORY, { role: "user", content: "Complete the test task." }], byok: options.byok }),
    signal: options.signal ?? AbortSignal.timeout(45_000),
  });
  return { turn, read, baseUrl, headers, incidents, deps, settingsUrl };
}

async function* turnEvents(response: Response) {
  assert.equal(response.status, 200, "the real BYOK route opens the response stream");
  assert.ok(response.body, "the real BYOK route has a stream body");
  for await (const { data } of decodeSseStream({ source: response.body })) yield JSON.parse(data) as Record<string, unknown>;
}

async function collect<T>(source: AsyncIterable<T>) {
  const values: T[] = [];
  for await (const value of source) values.push(value);
  return values;
}

async function output(response: Response) {
  const events = await collect(turnEvents(response));
  return { events, text: events.filter(event => event.type === "text_delta").map(event => event.delta).join("") };
}

test("real OpenCode answers a Use API turn with the saved model, Tovu system prompt and chat history", async t => {
  const key = randomUUID();
  let answering = false;
  const providerUrl = await startStubProviderServer(t, (_count, body, request) => {
    assert.equal(request.url, "/v1/chat/completions", "the configured OpenAI-compatible path is used");
    assert.equal(request.headers.authorization === `Bearer ${key}`, true, "only the local model gets the credential");
    if (!hasSystemPrompt(body)) return modelText("Fixture title");
    answering = true;
    assert.equal(body.model, MODEL, "the currently selected model wins over the credential's older model");
    assert.equal(requestMessages(body).some(message => JSON.stringify(message.content).includes("Earlier answer")), true, "the model sees earlier chat history");
    return modelText("Answer from the local model");
  });
  const host = await site({ t, providerUrl, key });
  const result = await output(await host.turn());
  assert.equal(answering, true, "the host prompt arrived in a system message");
  assert.equal(result.text, "Answer from the local model");
  assert.equal(result.events.at(-1)?.reason, "stop");
  assert.equal(JSON.stringify(result.events).includes(key), false, "the stream contains no credential");
});

test("real OpenCode calls the site's MCP tools with the signed-in owner's permissions", async t => {
  const key = randomUUID();
  let sawToolResult = false;
  const providerUrl = await startStubProviderServer(t, (_count, body) => {
    if (!hasSystemPrompt(body)) return modelText("Fixture title");
    const toolResult = requestMessages(body).find(message => message.role === "tool");
    if (!toolResult) return modelTool(TOOL, { toolId: "content_read.workspace", input: {} });
    sawToolResult = true;
    assert.match(JSON.stringify(toolResult.content), /workspace-local/u, "the real workspace tool returned the served workspace");
    return modelText("I read the workspace");
  });
  const result = await output(await (await site({ t, providerUrl, key })).turn());
  assert.equal(sawToolResult, true, "the MCP result was delivered to the model");
  assert.equal(result.text, "I read the workspace");
});

function renderedCard(card: object): string {
  return JSON.stringify(card).replaceAll('\\"', '"');
}

async function* deleteCardTurn({ host, decision, path }: { host: Awaited<ReturnType<typeof site>>; decision: "confirm" | "cancel"; path: string }) {
  for await (const frame of turnEvents(await host.turn())) {
    if (frame.type === "mcp-ui") {
      const rendered = renderedCard(frame);
      assert.match(rendered, /Delete from this computer\?/u, "the normal native-delete card is shown");
      assert.equal(await readFile(path, "utf8"), "fixture", "the shell waits before deleting the file");
      const exchange = /"__exchangeId":"([^"]+)"/u.exec(rendered)?.[1];
      assert.ok(exchange, "the real card contains a redeemable exchange");
      const response = await fetch(`${host.baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, { method: "POST", headers: host.headers,
        body: JSON.stringify({ toolName: "native__delete", params: { [SURFACE_EXCHANGE_ID_PARAM]: exchange, decision } }),
      });
      assert.equal(response.status, 202, "the existing card-answer route accepted the owner's answer");
      await response.body?.cancel();
    }
    yield frame;
  }
}

for (const decision of ["confirm", "cancel"] as const) {
  const title = decision === "confirm" ? "real OpenCode deletes a file only after the existing delete card is approved"
    : "real OpenCode leaves the file intact when the existing delete card is refused";
  test(title, async t => {
    const dir = await mkdtemp(join(tmpdir(), "tovu-delete-check-"));
    onTeardown({ t, step: () => rm(dir, { recursive: true, force: true }) });
    const path = join(dir, "file.txt");
    await writeFile(path, "fixture");
    const key = randomUUID();
    const providerUrl = await startStubProviderServer(t, (_count, body) => {
      if (!hasSystemPrompt(body)) return modelText("Fixture title");
      if (requestMessages(body).some(message => message.role === "tool")) return modelText("Delete reviewed");
      return modelTool("bash", { command: `rm -- ${JSON.stringify(path)}`, description: "Delete the test file" });
    });
    const host = await site({ t, providerUrl, key });
    const events = await collect(deleteCardTurn({ host, decision, path }));
    assert.equal(events.filter(frame => frame.type === "mcp-ui").length, 1, "the delete uses one confirmation card");
    if (decision === "confirm") await assert.rejects(readFile(path), { code: "ENOENT" });
    else assert.equal(await readFile(path, "utf8"), "fixture");
  });
}

test("real OpenCode rejects a wrong key without exposing it in the reply or incident", async t => {
  const wrongKey = randomUUID();
  let rejected = false;
  const providerUrl = await startStubProviderServer(t, (_count, _body, request) => {
    rejected ||= request.headers.authorization === `Bearer ${wrongKey}`;
    return { status: 401, body: JSON.stringify({ error: { message: `Invalid key ${wrongKey}` } }) };
  });
  const host = await site({ t, providerUrl, key: wrongKey });
  const result = await output(await host.turn());
  assert.equal(rejected, true, "the stub refused the wrong credential");
  assert.equal(result.events.at(-1)?.reason, "error");
  assert.equal(result.events.some(event => event.type === "error"), true, "the turn reports a readable failure");
  assert.equal(JSON.stringify(result.events).includes(wrongKey), false, "the echoed credential is absent from the stream");
  assert.equal(host.incidents.entries.length, 1, "the error is recorded once");
  assert.equal(JSON.stringify(host.incidents.entries).includes(wrongKey), false, "the echoed credential is absent from the incident log");
});

async function assistantProfiles() {
  return (await readdir(tmpdir())).filter(name => name.startsWith("tovu-assistant-"));
}

async function findRunningTurn({ signal }: { signal: AbortSignal }) {
  for (;;) {
    const processes = await listProcessSnapshots();
    const helper = processes.find(item => item.ppid === process.pid && item.command.includes("assistant-opencode-worker"));
    const family = collectProcessTreePids({ processes, rootPids: [helper?.pid] });
    const children = processes.filter(item => family.includes(item.pid));
    const native = children.find(item => /opencode(?:\.exe)?(?:"|')? serve/u.test(item.command));
    const shellChild = children.find(item => item.command.includes("sleep 300") || item.command.includes("Start-Sleep -Seconds 300"));
    if (helper && native && shellChild) return [helper.pid, native.pid, shellChild.pid];
    await pause(40, undefined, { signal });
  }
}

async function assertPrivateLaunch({ pids, profile, key, sentinel }: { pids: number[]; profile: string; key: string; sentinel: string }) {
  const args = (await listProcessSnapshots()).filter(item => pids.includes(item.pid)).map(item => item.command).join("\n");
  assert.equal(args.includes(key) || args.includes(sentinel), false, "process arguments contain neither credential nor site environment values");
  if (process.platform === "linux") {
    for (const pid of pids) {
      const env = await readFile(`/proc/${pid}/environ`);
      assert.equal(env.includes(key) || env.includes(sentinel), false, "the processes do not inherit provider keys or Tovu secrets");
    }
  }
  const files = await readdir(join(tmpdir(), profile), { recursive: true, withFileTypes: true });
  for (const entry of files.filter(item => item.isFile())) {
    const bytes = await readFile(join(entry.parentPath, entry.name));
    assert.equal(bytes.includes(key) || bytes.includes(sentinel), false, "the running profile contains no credentials");
  }
}

test("stopping Use API ends real OpenCode and its running shell child", async t => {
  const providerUrl = await startStubProviderServer(t, (_count, body) => hasSystemPrompt(body)
    ? modelTool("bash", { command: process.platform === "win32" ? "Start-Sleep -Seconds 300" : "sleep 300", description: "Hold a test child open" })
    : modelText("Fixture title"));
  const key = randomUUID();
  const sentinel = randomUUID();
  const previous = process.env.TOVU_HARNESS_TEST_VALUE;
  process.env.TOVU_HARNESS_TEST_VALUE = sentinel;
  onTeardown({ t, step: () => {
    if (previous === undefined) delete process.env.TOVU_HARNESS_TEST_VALUE;
    else process.env.TOVU_HARNESS_TEST_VALUE = previous;
  } });
  const host = await site({ t, providerUrl, key });
  const baseline = new Set(await assistantProfiles());
  const stop = new AbortController();
  const deadline = AbortSignal.timeout(45_000);
  onTeardown({ t, step: () => stop.abort() });
  const response = await host.turn({ signal: AbortSignal.any([stop.signal, deadline]) });
  const stream = turnEvents(response);
  let activeBash = false;
  for (;;) {
    const next = await stream.next();
    if (next.done) break;
    if (next.value.type === "tool_use" && next.value.name === "bash") { activeBash = true; break; }
  }
  assert.equal(activeBash, true, "the real native shell tool starts before Stop");
  const pids = await findRunningTurn({ signal: deadline });
  const profile = (await assistantProfiles()).find(name => !baseline.has(name));
  assert.ok(profile, "the running turn has a private profile");
  await assertPrivateLaunch({ pids, profile, key, sentinel });
  stop.abort();
  await assert.rejects(collect(stream), { name: "AbortError" });
  while ((await assistantProfiles()).includes(profile)) await pause(25, undefined, { signal: deadline });
  const stillRunning = (await listProcessSnapshots()).filter(item => pids.includes(item.pid) && !item.command.includes("<defunct>"));
  assert.equal(stillRunning.length, 0, "the helper, native process and shell child have stopped");
});

test("a hosted settings read explains local availability and a hosted turn uses the built-in executor", async t => {
  const env = process.env.TOVU_HOSTED;
  process.env.TOVU_HOSTED = "1";
  onTeardown({ t, step: () => { if (env === undefined) delete process.env.TOVU_HOSTED; else process.env.TOVU_HOSTED = env; } });
  const key = randomUUID();
  const providerUrl = await startStubProviderServer(t, (_count, body) => {
    assert.equal(requestMessages(body).some(message => message.role === "assistant" && message.content === "Earlier answer"), true, "the built-in adapter sends role-separated history");
    return modelText("Hosted built-in answer");
  });
  const host = await site({ t, providerUrl, key });
  const selection = (await host.read()).find(row => row.key === BYOK_HARNESS_KEY);
  assert.equal(selection?.value, LOCAL_BYOK_HARNESS);
  assert.match(selection?.unavailableReason ?? "", /desktop app or a local Tovu installation/u);
  const result = await output(await host.turn());
  assert.equal(result.text, "Hosted built-in answer");
});

async function loginAsSettingsAdmin({ deps, baseUrl }: Pick<Awaited<ReturnType<typeof site>>, "deps" | "baseUrl">) {
  const username = "settings-review-admin";
  const cookie = await loginAsBarePrincipal(deps, baseUrl, { username, password: randomUUID() });
  const policyId = randomUUID();
  const workspaceId = deps.workspaceId;
  await deps.policyRepo.save({ version: 1, id: policyId, workspaceId, name: "Execution settings review", isBuiltin: false, isFrozen: false });
  for (const permission of ["settings.read", "settings.workspace.write", "settings.user.self.write", "settings.user.write"]) {
    await deps.policyPermissionRepo.save({ id: randomUUID(), workspaceId, policyId, permission, resourceType: null, constraintJson: null });
  }
  await deps.principalPolicyRepo.save({ id: randomUUID(), workspaceId, policyId, principalId: `bare-${username}` });
  return { cookie, "content-type": "application/json" };
}

test("an admin's personal harness choice cannot change the owner's API turn", async t => {
  const providerUrl = await startStubProviderServer(t, (_count, body) => {
    if (!hasSystemPrompt(body)) return modelText("Fixture title");
    assert.ok(requestMessages(body).some(message => message.role === "assistant" && message.content === "Earlier answer"),
      "the owner's role-based history reaches the built-in adapter");
    return modelText("Direct provider answer");
  });
  const host = await site({ t, providerUrl, key: randomUUID(), chooseHarness: false });
  const headers = await loginAsSettingsAdmin(host);
  const write = (scope: "user" | "workspace", principalId?: string) => fetch(`${host.settingsUrl}/value`, {
    method: "PUT", headers, body: JSON.stringify({ namespace: EXECUTION_NAMESPACE, key: BYOK_HARNESS_KEY, scope, principalId, valueJson: LOCAL_BYOK_HARNESS }),
  });
  const personal = await write("user");
  assert.equal(personal.status, 200, "the admin can select their own engine through the settings API");
  await personal.body?.cancel();
  const shared = await write("workspace");
  assert.equal(shared.status, 400, "ordinary workspace settings access cannot select a shared engine");
  await shared.body?.cancel();
  const ownerId = await host.deps.ownerPrincipalId;
  const targeted = await write("user", ownerId);
  assert.equal(targeted.status, 403, "a grant to manage other settings cannot select the owner's engine");
  await targeted.body?.cancel();
  const addressed = { namespace: EXECUTION_NAMESPACE, key: BYOK_HARNESS_KEY, scope: "user", principalId: ownerId };
  const clear = await fetch(`${host.settingsUrl}/value`, { method: "DELETE", headers, body: JSON.stringify(addressed) });
  assert.equal(clear.status, 403, "the same grant cannot clear the owner's selection");
  await clear.body?.cancel();

  assert.equal((await host.read(headers)).find(row => row.key === BYOK_HARNESS_KEY)?.value, LOCAL_BYOK_HARNESS);
  assert.equal((await host.read()).find(row => row.key === BYOK_HARNESS_KEY)?.value, "builtin");
  assert.equal((await output(await host.turn())).text, "Direct provider answer");
});

test("saving and resetting mail settings refreshes the cached status returned by the admin routes", async t => {
  const host = await bootSite(t, "sqlite");
  const readStatus = async () => {
    const report = await expectJson<{ lanes: Array<{ lane: string; providerId: string | null }> }>(
      await send(host, "GET", `${host.ws}/system/mail-status`), 200,
    );
    return report.lanes.find(lane => lane.lane === "transactional")?.providerId;
  };
  assert.equal(await readStatus(), null, "warm the mail status cache before choosing a provider");

  const selection = { transactional: "smtp", bulk: null };
  await expectJson(await send(host, "PUT", `${host.ws}/settings/value`, {
    namespace: "core.mail", key: "provider", scope: "workspace", valueJson: selection,
  }), 200);
  assert.equal(await readStatus(), selection.transactional, "a standard status read immediately shows the saved provider");

  const reset = await expectJson<{ clearedCount: number }>(
    await send(host, "POST", `${host.ws}/settings/reset`, { namespace: "core.mail", scope: "workspace" }), 200,
  );
  assert.equal(reset.clearedCount, 1, "the reset clears the saved workspace provider");
  assert.equal(await readStatus(), null, "a standard status read immediately shows the provider was cleared");
});
