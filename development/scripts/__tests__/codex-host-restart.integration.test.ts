import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import type { RunProtocolEvent } from "@jini-ai/protocol";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import { createToolRegistry } from "@jini-ai/core";
import { createAgentExecutor, createDelegatedResultCorrelation, createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { createNodeCredentialCrypto } from "@jini-ai/daemon/run-credentials";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";
import { bindDesktopExecution } from "../../../apps/desktop/src/desktop-agent-runtime.ts";
import { createChatRunLedger, createChatStoreFactory } from "../../../apps/website/src/assistant/index.ts";
import { chatKernel } from "../../../apps/website/src/platform/db/chat-kernel.ts";
import { openChatDb } from "../../../apps/website/src/platform/db/sqlite/chat-db.ts";
import { createAssistantRunFinalizer } from "../../../apps/website/src/server/runtime/composition/modules/run-finalizer/entry.ts";
import { codexSessionStoreDirectory, createScopeAgentExecutor, createScopeBridge } from "../../../apps/website/src/server/inbound/assistant/agent-daemon-scope-runtime.ts";

function makeHost({ kind, root, env }: { kind: "web" | "desktop"; root: string; env: NodeJS.ProcessEnv }) {
  const nativeRuntime = createNativeAgentRuntime({ env }, kind === "desktop" ? { appDataDir: path.join(root, "profile") } : {});
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  if (kind === "desktop") {
    const { run } = bindDesktopExecution({
      agentRuntime: nativeRuntime, workDir: root, ensureDirectory: async () => {},
      execPath: process.execPath, platform: process.platform, homeDirectory: () => root,
      installConnector: async () => assert.fail("the stand-in has no installed MCP server"),
      resolveMcpEntry: () => import.meta.resolve("@jini-ai/mcp"),
    });
    const agentExecutor = createAgentExecutor({ lifecycle, agentRuntime: run.agentRuntime, hostEnv: run.hostEnv, runtime: run.runtime }, run.executorOptions);
    return { lifecycle, agentExecutor, nativeRuntime };
  }
  const registry = createToolRegistry({});
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { agentExecutor } = createScopeAgentExecutor({
    lifecycle, assistantRuntime: nativeRuntime,
    codexSessionStoreDir: codexSessionStoreDirectory({ contentDbPath: path.join(root, "private", "content.db") }),
    liveChats: { allow: false, mailbox: false }, cleanupFailures: new Set(),
    bridgeInjection: createScopeBridge({ daemonUrl: "http://127.0.0.1:1", env, registry, visibleRegistry: registry,
      frontendControl: { toolRegistrations: [], advertisesTool: () => false }, mintRunCredential: () => "fixture-run" }),
    assistantPromptAugmenter: { contextKinds: () => [], augmentUserRequest: ({ basePrompt }) => basePrompt },
    delegatedResultCorrelation: createDelegatedResultCorrelation({ crypto: createNodeCredentialCrypto({}) }),
    surfaceExchanges, principalOfRun: () => undefined,
  });
  return { lifecycle, agentExecutor, nativeRuntime };
}
interface TurnOptions {
  kind: "web" | "desktop";
  root: string;
  env: NodeJS.ProcessEnv;
  resumeSessionId?: string;
  onStarted?: (runId: string) => Promise<void>;
}

async function executeTurn({ kind, root, env, resumeSessionId, onStarted }: TurnOptions) {
  const { lifecycle, agentExecutor, nativeRuntime } = makeHost({ kind, root, env });
  const { run } = await lifecycle.start({ contextRef: "fixture" });
  const events: RunProtocolEvent[] = [];
  const subscription = await lifecycle.stream({ runId: run.id, onEvent: event => {
    events.push(event);
  } });
  try {
    await onStarted?.(run.id);
    await agentExecutor.run({ runId: run.id, agentId: "codex", prompt: "A local test", cwd: root },
      { model: "gpt-5.4", systemPromptOverlay: "", cliParity: false, permissionMode: "restricted", liveChat: false, resumeSessionId });
    const done = await lifecycle.waitForTerminal({ runId: run.id }, { signal: AbortSignal.timeout(10000) }).catch(error => { throw new Error(JSON.stringify(events), { cause: error }); });
    const running = (await lifecycle.list({})).filter(run => run.state === "running" || run.state === "starting");
    assert.deepEqual(running, [], "the executor does not leave a live run behind");
    return { done, events };
  } finally {
    if (subscription.kind === "ok") subscription.unsubscribe();
    await agentExecutor.closeLiveChats?.({ shutdown: true });
    await nativeRuntime.dispose({});
  }
}

async function turn(options: TurnOptions) {
  const { done, events } = await executeTurn(options);
  assert.equal(done.state, "succeeded", JSON.stringify(events));
  assert.match(JSON.stringify(events), options.resumeSessionId ? /Resumed answer/ : /First answer/);
  const status = events.find(event => event.kind === "agent" && event.payload.type === "status" && event.payload.sessionId);
  const session = status?.kind === "agent" && status.payload.type === "status" ? status.payload.sessionId : undefined;
  assert.ok(session, "the native stream provides the next turn’s session identifier");
  return session;
}

async function installFixture({ root }: { root: string }): Promise<NodeJS.ProcessEnv> {
  const binDir = path.join(root, "bin");
  const nativeHome = path.join(root, "codex-native");
  await Promise.all([mkdir(binDir), mkdir(nativeHome)]);
  const source = await readFile(new URL("../../test-support/codex-restart-fixture.cjs", import.meta.url), "utf8");
  if (process.platform === "win32") {
    const script = path.join(binDir, "codex.cjs");
    await writeFile(script, source);
    await writeFile(path.join(binDir, "codex.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    await writeFile(path.join(binDir, "codex"), `#!${process.execPath}\n${source}`, { mode: 0o700 });
  }
  return {
    PATH: binDir + path.delimiter + (process.env.PATH ?? ""),
    SystemRoot: process.env.SystemRoot,
    HOME: root, CODEX_HOME: nativeHome,
  };
}

for (const kind of ["web", "desktop"] as const) {
  test(`the ${kind} host resumes a staged Codex turn after restarting its runtime`, { timeout: 30_000 }, async t => {
    const root = await mkdtemp(path.join(tmpdir(), `tovu-${kind}-restart-`));
    t.after(() => rm(root, { recursive: true, force: true }));
    const env = await installFixture({ root });
    const original = await turn({ kind, root, env });
    const resumed = await turn({ kind, root, env, resumeSessionId: original });
    assert.equal(resumed, original, "the second launch must continue the first thread");
  });
}

const chatPrincipal = { kind: "user" as const, workspaceId: "fixture", userId: "operator" };
const conversationId = "fixture-chat";

async function recordTurn({ store, root, env, messageId }: {
  store: ReturnType<typeof chatKernel>; root: string; env: NodeJS.ProcessEnv; messageId: string;
}) {
  const ledger = createChatRunLedger({ store });
  const durable = ledger.durable;
  assert.ok(durable, "the real chat store exposes the durable run ledger");
  const { done, events } = await executeTurn({
    kind: "desktop", root, env,
    onStarted: async (runId) => {
      await durable.accept({ conversationId, messageId, runId, principalId: chatPrincipal.userId,
        workspaceId: chatPrincipal.workspaceId, now: Date.now(), request: { agentId: "codex", contextRef: JSON.stringify({
          userMessage: { id: "question", role: "user", content: "A local test", createdAt: Date.now() },
        }) } }, {});
    },
  });
  const accepted = await durable.load({ messageId }, {});
  assert.ok(accepted, "the reply was accepted in the durable chat ledger");
  const replay = events.map(event => `event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  let clock = Date.now();
  const finalizer = createAssistantRunFinalizer({
    ledger, reconnectDelayMs: 1, checkpointIntervalMs: 0, now: () => clock,
    daemon: {
      openEvents: async ({ runId }) => runId === accepted.runId ? new Response(replay) : new Response(null, { status: 404 }),
      runStatus: async () => {
        // Advance through each failed launch’s grace period without sleeping in the test.
        clock += 60_000;
        return 404;
      },
      launch: async () => { throw new Error("The fixture engine is offline until the host restarts."); },
    },
  });
  finalizer.watch({ principalId: chatPrincipal.userId, conversationId, message: accepted.message });
  await finalizer.idle();
  assert.equal(finalizer.activeCount(), 0, "the failed or completed attempt releases its observer");
  return { done, events };
}

test("a process exit during a tool is saved for chat Retry after the host and store reopen", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "tovu-tool-interruption-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = await installFixture({ root });
  await writeFile(path.join(root, "stop-during-tool"), "");
  const filePath = path.join(root, "chat.db");
  const firstStore = chatKernel({ store: openChatDb({ filePath }) });
  try {
    await createChatStoreFactory({ store: firstStore })(chatPrincipal).create({ id: conversationId });
    const first = await recordTurn({ store: firstStore, root, env, messageId: "failed-reply" });
    assert.equal(first.done.state, "failed", "the native process exited before its tool finished");
    assert.ok(first.events.some(event => event.kind === "agent" && event.payload.type === "tool_use" && event.payload.id === "lookup"),
      "the tool started before the process exited");
  } finally { await firstStore.close(); }

  const restartedStore = chatKernel({ store: openChatDb({ filePath }) });
  try {
    const history = createChatStoreFactory({ store: restartedStore })(chatPrincipal);
    const first = (await history.messages({ conversationId })).find(message => message.id === "failed-reply");
    assert.equal(first?.runStatus, "failed", "a reopened transcript shows the prior attempt as failed");
    assert.match(JSON.stringify(first?.events), /The engine stopped during its lookup tool/, "the chat history retains the specific failure reason");
    // Retry keeps the original user message and starts a new assistant message, as the chat pane does.
    const retry = await recordTurn({ store: restartedStore, root, env, messageId: "retried-reply" });
    assert.equal(retry.done.state, "succeeded", "the human retry launches a succeeding native turn after restart");
    const messages = await history.messages({ conversationId });
    assert.equal(messages.find(message => message.id === "retried-reply")?.content, "First answer");
    assert.equal(messages.filter(message => message.id === "question").length, 1, "Retry does not duplicate the original user message");
    assert.ok(messages.every(message => message.runStatus !== "running"), "no chat messages are left running");
  } finally { await restartedStore.close(); }
});
