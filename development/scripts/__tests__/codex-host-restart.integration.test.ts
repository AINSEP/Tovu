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
    bridgeInjection: createScopeBridge({ daemonUrl: "http://127.0.0.1:1", env, registry, visibleRegistry: registry, mintRunCredential: () => "fixture-run" }),
    assistantPromptAugmenter: { contextKinds: () => [], augmentUserRequest: ({ basePrompt }) => basePrompt },
    delegatedResultCorrelation: createDelegatedResultCorrelation({ crypto: createNodeCredentialCrypto({}) }),
    surfaceExchanges, principalOfRun: () => undefined,
  });
  return { lifecycle, agentExecutor, nativeRuntime };
}
async function turn({ kind, root, env, resumeSessionId }: { kind: "web" | "desktop"; root: string; env: NodeJS.ProcessEnv; resumeSessionId?: string }) {
  const { lifecycle, agentExecutor, nativeRuntime } = makeHost({ kind, root, env });
  const { run } = await lifecycle.start({ contextRef: "fixture" });
  const events: RunProtocolEvent[] = [];
  const subscription = await lifecycle.stream({ runId: run.id, onEvent: event => {
    events.push(event);
  } });
  try {
    await agentExecutor.run({ runId: run.id, agentId: "codex", prompt: "A local test", cwd: root },
      { model: "gpt-5.4", systemPromptOverlay: "", cliParity: false, permissionMode: "restricted", liveChat: false, resumeSessionId });
    const done = await lifecycle.waitForTerminal({ runId: run.id }, { signal: AbortSignal.timeout(10000) }).catch(error => { throw new Error(JSON.stringify(events), { cause: error }); });
    assert.equal(done.state, "succeeded", JSON.stringify(events));
    assert.match(JSON.stringify(events), resumeSessionId ? /Resumed answer/ : /First answer/);
    const status = events.find(event => event.kind === "agent" && event.payload.type === "status" && event.payload.sessionId);
    const session = status?.kind === "agent" && status.payload.type === "status" ? status.payload.sessionId : undefined;
    assert.ok(session, "the native stream provides the next turn’s session identifier");
    return session;
  } finally {
    if (subscription.kind === "ok") subscription.unsubscribe();
    await agentExecutor.closeLiveChats?.({ shutdown: true });
    await nativeRuntime.dispose({});
  }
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
