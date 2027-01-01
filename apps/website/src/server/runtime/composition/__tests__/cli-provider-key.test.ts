import "../../../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { ensureSiteKeyForBoot } from "../site-key-write-bindings.js";
import { findSiteKeyDependentData } from "#src/platform/site-dir/site-key-dependent-data";
import { readExecutionCredentialRows } from "#src/assistant/execution-credential-selection";
import { assistantVaultRepo } from "#src/assistant/assistant-vault";
import assert from "node:assert/strict";
import test from "node:test";
import { createContributionRegistry } from "@jini-ai/core";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";
import { toAssistantRegistryDeps } from "#src/assistant/__tests__/fixtures/registry-deps";
import type { DerivedToolContributor, ToolContributor } from "#src/assistant/index";
import { buildAssistantToolRegistrations } from "#src/assistant/tool-registrations";
import { createRouteDeps } from "../app.js";
import { installFirstPartyToolContributors } from "../tool-catalog-manifest.js";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";
import { createAgentExecutor, createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { createAgentRuntimeBindings, createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import type { AgentRuntimePort } from "@jini-ai/daemon/ports/agent-runtime";
import { createDaemonRuntimePorts } from "#src/server/inbound/assistant/daemon-runtime-ports";
import { createSiteCliApprovals } from "#src/server/inbound/assistant/agent-daemon-cli-approvals";
import { captureDaemonRun } from "#src/server/inbound/assistant/__tests__/helpers/daemon-source";
import { closeSiteDirBoot } from "#src/platform/site-dir/boot-site-dir";
import { resolveSiteDatabasePaths } from "#src/platform/site-dir/site-databases";
import { removeFrozenPackageTree } from "#src/features/agent-plugins/lifecycle";
import { currentToolExecToken, ensureToolExecToken, TOOL_EXEC_TOKEN_ENV_VAR } from "#src/assistant/daemon-access";
import { drainBootReadiness } from "#src/server/__tests__/helpers/unrun-site-boot";
import { createAgentDaemonCoreDeps } from "../agent-daemon-core-deps.js";
import { registerAgentDaemonCoreRoutes } from "../modules/agent-daemon-core-rpc.js";
import { bootSiteDir, initSite } from "../site-dir.js";
import { createSiteRouteDeps } from "../deps.js";
import type { SiteStore } from "../open-site-store.js";
import { once } from "node:events";

async function fixture(deps = createRouteDeps(), actor?: string) {
  // Finish all boot-time settings writes first: the in-memory store refuses a second overlapping transaction.
  await Promise.all([deps.identityReady, deps.siteTitleReady, deps.siteConsentReady]);
  const principalId = actor ?? await deps.ownerPrincipalId;
  const contributions = {
    contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: ToolContributor }) => contribution.domain }),
    derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: DerivedToolContributor }) => contribution.domain }),
  };
  installFirstPartyToolContributors({ contributions });
  // One fixed exchange id: the cards are answered one at a time, so it is never open twice.
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => "exchange-1" }, defaultChannel: "mcp-ui" });
  const registrations = buildAssistantToolRegistrations(toAssistantRegistryDeps({ routeDeps: deps }),
    { surfaces: { surfaceExchanges }, options: { contributions } });
  async function call(toolId: string, input: Record<string, unknown>, params?: Record<string, string>) {
    const tool = registrations.find(item => item.descriptor.id === toolId);
    assert.ok(tool, "The requested credential tool should be registered");
    let cards = 0;
    const transcript: unknown[] = [];
    const result = await tool.handler({ executionId: "exec", principal: { id: principalId }, run: { id: "run" },
      signal: new AbortController().signal, input }, { emitSurface: async surface => {
      transcript.push(surface);
      if (cards++ === 0 && params) {
        assert.deepEqual(surfaceExchanges.deliver({ exchangeId: "exchange-1", principalId, params }, { toolId }), { ok: true });
      }
    } });
    if (params) assert.ok(cards > 0, "Credential input should use the existing card");
    else assert.equal(cards, 0);
    if (params?.key) assert.ok(!JSON.stringify([result, transcript]).includes(params.key), "Tool results and transcripts should omit credential values");
    return result;
  }
  const save = (key: string) => call("credential_save", { kind: "cli-provider-key", target: "opencode/openai" }, { key });
  return { save, deps, principalId, call, surfaceExchanges };
}

test("the card seals a personal CLI key independently of API mode and refuses multiline keys", async () => {
  const { deps, principalId, save } = await fixture();
  const key = "made-up-cli-key";
  assert.deepEqual(await save(key), { saved: true, agentId: "opencode", providerId: "openai" });
  const repo = assistantVaultRepo({ repo: deps.adminExecutionCredentialRepo });
  const scope = { workspaceId: deps.workspaceId, principalId, kind: "personal-execution" as const };
  const rows = await repo.list({ ...scope, ownerKey: "tovu" });
  assert.equal(rows[0]?.binding, "cli-provider-key/opencode");
  assert.equal(rows.length, 1);
  assert.ok(rows[0]?.sealed, "The personal vault row should be sealed");
  assert.ok(!JSON.stringify(rows).includes(key), "The stored row should contain no plaintext key");
  assert.deepEqual(await readExecutionCredentialRows({ repo, scope }), []);
  assert.equal(await deps.adminExecutionCredentialRepo.findByWorkspaceAndPrincipal(scope), null);
  assert.deepEqual(await save("invalid\nmade-up-cli-key"), { saved: false, reason: "error", message: "That is not a usable key. Paste it on one line." });
  assert.deepEqual(await repo.list({ ...scope, ownerKey: "tovu" }), rows);
});

test("CLI save, list and removal all require the personal assistant permission", async () => {
  const { save, call } = await fixture(createRouteDeps(), "unprivileged");
  const denied = /not authorized for 'admin\.assistant\.use'/;
  await assert.rejects(save("fake-key"), denied);
  await assert.rejects(call("assistant_get_key_status", { agentId: "opencode" }), denied);
  await assert.rejects(call("assistant_clear_execution_credential", { agentId: "opencode", providerId: "openai" }), denied);
});

test("only the matching CLI and principal receive the current key on launch", async () => {
  const { deps, principalId, save } = await fixture();
  const { cliCredentialEnv } = await import("#src/assistant/cli-provider-keys");
  const env = (agentId: string, owner = principalId) => cliCredentialEnv(deps, { agentId, principalId: owner });
  assert.deepEqual(await env("opencode"), {});
  await save("first-fake-key");
  assert.deepEqual(await env("opencode"), { OPENAI_API_KEY: "first-fake-key" });
  assert.deepEqual(await env("opencode-acp"), {});
  assert.deepEqual(await env("codex"), {});
  assert.deepEqual(await env("opencode", "someone-else"), {});
  await save("replacement-fake-key");
  assert.deepEqual(await env("opencode"), { OPENAI_API_KEY: "replacement-fake-key" });
});

test("key status lists CLI providers without opening a secret and removal requires the existing delete card", async () => {
  const { save, call } = await fixture();
  const agentId = "opencode";
  const status = async () => {
    const result = await call("assistant_get_key_status", { agentId, query: "openai" });
    assert.ok(!JSON.stringify(result).includes("fake-personal-key"), "Key status should contain no credential values");
    return (result as { providers: { providerId: string; saved: boolean }[] }).providers.find(p => p.providerId === "openai")?.saved;
  };
  assert.equal(await status(), false);
  await save("fake-personal-key");
  assert.equal(await status(), true);
  const clear = (decision: string) => call("assistant_clear_execution_credential", { agentId, providerId: "openai" }, { decision });
  await clear("cancel");
  assert.equal(await status(), true);
  assert.deepEqual(await clear("confirm"), { saved: false });
  assert.equal(await status(), false);
});


async function startSite(dir: string) {
  await ensureSiteKeyForBoot({ siteDir: dir, findSiteKeyDependentData });
  const boot = await bootSiteDir({ dir });
  let composed: SiteStore | undefined;
  const deps = await createSiteRouteDeps({}, { dbPath: resolveSiteDatabasePaths({ dir }).contentDbPath, overrides: {
    db: boot.db, store: boot.store, workspaceId: boot.workspaceId, onStoreOpened: ({ store }) => { composed = store; },
    uploadsDir: join(dir, "uploads"), themesDir: join(dir, "themes"),
    siteBinding: { dir, name: "CLI fixture", dirOverridden: true, switcherCompatible: false },
  } });
  await drainBootReadiness(deps);
  const token = ensureToolExecToken({}, {});
  const app = express();
  registerAgentDaemonCoreRoutes({ router: app, deps, env: { get [TOOL_EXEC_TOKEN_ENV_VAR]() { return currentToolExecToken(); } } });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object", "The local provider should have a listening address");
  const core = await createAgentDaemonCoreDeps({ env: { TOVU_SITE_LISTENER_ORIGIN: `http://127.0.0.1:${address.port}` }, token });
  return { ...await fixture(deps), core, dir, close: async () => {
    await core.close();
    server.close();
    await once(server, "close");
    await closeSiteDirBoot(boot, { composed });
  } };
}

type RunningSite = Awaited<ReturnType<typeof startSite>>;

// Use the real executor and OS spawn. Only the executable, its arguments and offline model selection are fixtures.
async function recordEnvironment(site: RunningSite, launch: Awaited<ReturnType<typeof captureDaemonRun>>) {
  const { runId, agentId, prompt, cwd, ...options } = launch;
  const file = join(site.dir, runId + ".json");
  const script = join(site.dir, runId + ".cjs");
  await writeFile(script, `
    process.stdin.resume();
    require("node:fs").writeFileSync(process.argv[2], JSON.stringify(process.env), {mode: 0o600});
    if (process.env.OPENAI_API_KEY === "offline-fake-key-rejected") {
      console.error("Invalid API key. Replace the saved key.");
      process.exitCode = 1;
    }
  `);
  const eventLog = createInMemoryEventLog({});
  const lifecycle = createRunLifecycle({ eventLog });
  await lifecycle.start({ contextRef: "offline fixture" }, { runId, agentId });
  const real = createAgentRuntimeBindings({ runtime: createNativeAgentRuntime({ env: {} }) });
  const launchPath = process.execPath;
  const agentRuntime: AgentRuntimePort = { ...real,
    defs: { ...real.defs, get: () => ({ id: agentId, name: "Offline CLI", mcpIsolation: "no-client", bin: launchPath, versionArgs: [], fallbackModels: [],
      buildArgs: () => [script, file], streamFormat: "plain", promptViaStdin: true }) },
    launch: { ...real.launch, resolve: () => ({ selectedPath: launchPath, pathResolvedPath: launchPath,
      configuredOverridePath: null, launchPath, launchKind: "selected", childPathPrepend: [], diagnostic: null }) },
    models: { ...real.models, resolveForLaunch: async () => ({
      model: "offline", catalog: { models: [], source: "rpc", freshness: "fresh", fetchedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60000).toISOString(), coverage: "observed", launchFingerprint: "fixture", diagnostics: [] },
      resolution: { status: "resolved", id: "offline", source: "rpc", resolvedAt: new Date().toISOString(), launchFingerprint: "fixture" },
    }) },
  };
  const approvals = createSiteCliApprovals({ lifecycle, surfaceExchanges: site.surfaceExchanges, randomUUID, principalOfRun: () => ({ id: site.principalId }) });
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime: createDaemonRuntimePorts({ hostEnv: {} }), agentRuntime }, approvals);
  await executor.run({ runId, agentId, prompt, cwd }, options);
  const terminal = await lifecycle.waitForTerminal({ runId });
  const events = await eventLog.replay({ runId, afterCursor: null });
  const env = JSON.parse(await readFile(file, "utf8")) as Record<string, string>;
  const transcript = JSON.stringify([events, terminal]);
  assert.ok(!transcript.includes("offline-fake-key"), "Provider failures should omit credential values");
  if (env.OPENAI_API_KEY === "offline-fake-key-rejected") {
    assert.equal(terminal.state, "failed");
    assert.match(transcript, /Invalid API key/);
  }
  return env;
}

async function fakeRun(site: RunningSite, agentId: string, authStatus = "unknown") {
  const { deps, principalId, core } = site;
  const { workspaceId } = deps;
  const runId = randomUUID();
  const conversationId = randomUUID();
  const messageId = randomUUID();
  const context = { principalId, conversationId, prompt: "Offline fixture", assistantMessageId: messageId };
  const request = { agentId, contextRef: JSON.stringify(context) };
  await deps.chatHistory({ kind: "user", workspaceId, userId: principalId }).create({ id: conversationId });
  const store = deps.chatRunLedger.durable;
  assert.ok(store, "The launch should have a durable store");
  await store.accept({ conversationId, messageId, runId, workspaceId, principalId, now: Date.now(), request }, {});
  if (agentId === "codex") assert.deepEqual(await core.readCliKeys({ runId, agentId: "opencode" }), {});
  const launch = await captureDaemonRun(context, { request, runId, bindings: { routeDeps: core, DEFAULT_AGENT_ID: "codex",
    assistantInventory: { listAssistantAgents: async () => [{ id: agentId, available: true, authStatus }] } } });
  assert.equal(launch.agentId, agentId);
  const env = await recordEnvironment(site, launch);
  const record = await store.find({ runId }, {});
  assert.ok(record, "The launch record should exist");
  assert.ok(!JSON.stringify([record, launch.prompt]).includes("offline-fake-key"), "The prompt and launch record should omit credential values");
  return env;
}

test("a card survives a site restart and only the selected unsigned CLI child sees its key", { timeout: 45000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "cli-card-"));
  t.after(() => removeFrozenPackageTree({ root }));
  const dir = join(root, "site");
  await initSite({ dir, name: "CLI fixture", storage: { kind: "sqlite" } });
  const first = await startSite(dir);
  try {
    assert.deepEqual(await first.save("offline-fake-key"), { saved: true, agentId: "opencode", providerId: "openai" });
  } finally { await first.close(); }
  const restarted = await startSite(dir);
  try {
    assert.equal((await fakeRun(restarted, "opencode")).OPENAI_API_KEY, "offline-fake-key");
    assert.equal((await fakeRun(restarted, "codex")).OPENAI_API_KEY, undefined);
    assert.equal((await fakeRun(restarted, "opencode", "ok")).OPENAI_API_KEY, undefined);
    assert.deepEqual(await restarted.save("offline-fake-key-rejected"), { saved: true, agentId: "opencode", providerId: "openai" });
    assert.equal((await fakeRun(restarted, "opencode")).OPENAI_API_KEY, "offline-fake-key-rejected");
    const target = { agentId: "opencode", providerId: "openai" };
    assert.deepEqual(await restarted.call("assistant_clear_execution_credential", target, { decision: "confirm" }), { saved: false });
    assert.equal((await fakeRun(restarted, "opencode")).OPENAI_API_KEY, undefined);
  } finally { await restarted.close(); }
});
