import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";

import { createAgentExecutor, createInMemoryEventLog, createRunLifecycle } from "@jini-ai/daemon";
import { createAgentRuntimeBindings, createNativeAgentRuntime } from "@jini-ai/agent-runtime";
import type { AgentRuntimePort } from "@jini-ai/daemon/ports/agent-runtime";
import { createSpawnPort } from "@jini-ai/node-adapters/process";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSurfaceExchangeStore, SURFACE_EXCHANGE_ID_PARAM } from "@jini-ai/daemon/surface-exchanges";
import { createRandomUuidGenerator, createSystemClock } from "@jini-ai/platform/system";

import { InMemorySettingsRepo } from "@jini-ai/core/settings";
import { failRunBeforeStart } from "@jini-ai/daemon/session-coordination";
import { resolveMcpJsonInjection, SITE_MCP_SERVER_NAME } from "#src/assistant/mcp-injection";
import { assistantCliPermissions, resolveAssistantDisallowedTools } from "@tovu/contracts/assistant-native-fallbacks";
import { readAssistantRunToolPolicy, resolveRunPermissions, runFilesystemAccess } from "../assistant-run-tool-policy.js";
import { createDaemonRuntimePorts } from "../daemon-runtime-ports.js";
import { createSiteCliApprovals } from "../agent-daemon-cli-approvals.js";
import { launchAgentRun } from "../agent-daemon-run-launch.js";
import { resolveAssistantRunSettings } from "../assistant-system-overlay.js";
import { catalog as siteGuideCatalog } from "#src/server/runtime/composition/site-guide-tools";

/**
 * @file The site chat's approval cards for a CLI run with full access: the executor starts the run
 * because the ports exist, a native delete waits for the run owner's click, and every other ending
 * (cancel, abort, no principal) refuses.
 */

const PRINCIPAL = "owner";
const PROPOSAL = { mode: "targets" as const, targets: [{ kind: "file" as const, requestedPath: "pages/old.html",
  realPath: "/site/pages/old.html", exists: true, source: { kind: "native" as const, tool: "Bash" } }] };

// `null` for no principal: an `undefined` would take the default and name the owner.
async function harness({ principalId = PRINCIPAL as string | null } = {}) {
  const store = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(),
    idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const eventLog = createInMemoryEventLog({});
  const real = createRunLifecycle({ eventLog });
  const notice: string[] = [];
  const cardEmitted = Promise.withResolvers<void>();
  const lifecycle = { ...real,
    emit: async (args: Parameters<typeof real.emit>[0]) => {
      const event = await real.emit(args);
      if (args.input.event === "agent" && args.input.data.type === "mcp-ui") cardEmitted.resolve();
      return event;
    },
    suspendSlowRunNotice: ({ runId }: { runId: string }) => { notice.push(`suspend:${runId}`); },
    resumeSlowRunNotice: ({ runId }: { runId: string }) => { notice.push(`resume:${runId}`); },
  };
  const { run } = await real.start({ contextRef: "approvals" });
  const ports = createSiteCliApprovals({ surfaceExchanges: store, lifecycle, randomUUID: () => "tool-use-1",
    principalOfRun: ({ runId }) => (runId === run.id && principalId ? { id: principalId } : undefined) });
  async function transcript() {
    const replay = await eventLog.replay({ runId: run.id, afterCursor: null });
    assert.equal(replay.kind, "ok");
    return replay.entries;
  }
  async function agentData() {
    return (await transcript()).filter((entry) => entry.event === "agent")
      .map((entry) => entry.data as Record<string, unknown>);
  }
  const ask = (controller = new AbortController()) => ports.nativeDeleteApproval!.requestApproval(PROPOSAL,
    { turnId: run.id, signal: controller.signal, workspaceRoot: "/site" });
  async function card() {
    await cardEmitted.promise;
    const surface = (await agentData()).find((data) => data.type === "mcp-ui") as unknown as
      { toolUseId: string; resource: { resource: { text?: string } } } | undefined;
    assert.ok(surface, "the emitted card must be in the transcript");
    const html = surface.resource.resource.text ?? "";
    const exchangeId = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`))?.[1];
    assert.ok(exchangeId, "the card must carry its exchange id");
    return { exchangeId, html, toolUseId: surface.toolUseId };
  }
  const click = async (decision: "confirm" | "cancel") => store.deliver(
    { exchangeId: (await card()).exchangeId, params: { decision }, principalId: PRINCIPAL }, { toolId: "native__delete" });
  return { ports, run, store, notice, agentData, ask, card, click, lifecycle, transcript };
}

test("a native delete shows a card naming the file, and Confirm approves it", async () => {
  const h = await harness();
  const pending = h.ask();
  const card = await h.card();
  assert.ok(card.html.includes("/site/pages/old.html"), "the card names what will be deleted");
  assert.deepEqual(h.notice, [`suspend:${h.run.id}`], "the slow-run notice waits while the card does");
  await h.click("confirm");
  assert.deepEqual(await pending, { approved: true });
  assert.deepEqual(h.notice, [`suspend:${h.run.id}`, `resume:${h.run.id}`]);
  const rows = await h.agentData();
  assert.deepEqual(rows.map((row) => row.type), ["tool_use", "mcp-ui", "tool_result"]);
  assert.equal(rows[0]!.id, "tool-use-1");
  assert.equal(card.toolUseId, "tool-use-1");
  assert.equal(rows[2]!.toolUseId, "tool-use-1");
});

test("Cancel on the card refuses the delete", async () => {
  const h = await harness();
  const pending = h.ask();
  await h.click("cancel");
  assert.equal((await pending).approved, false);
});

test("a turn that ends while the card waits refuses the delete and closes the card", async () => {
  const h = await harness();
  const controller = new AbortController();
  const pending = h.ask(controller);
  await h.card();
  controller.abort();
  assert.equal((await pending).approved, false);
  assert.equal(h.store.size(), 0);
  assert.deepEqual(h.notice, [`suspend:${h.run.id}`, `resume:${h.run.id}`]);
});

test("a run with no known principal is refused without a card", async () => {
  const h = await harness({ principalId: null });
  await assert.rejects(h.ask(), /no signed-in person/);
  assert.equal(h.store.size(), 0);
  assert.deepEqual(await h.agentData(), []);
});

/** Claude's wire peer replays the owner message, requests a delete through the installed hook,
 * and ends the turn once the hook answers. It never executes the proposed command. */
function fakeClaudeChild() {
  const child = Object.assign(new EventEmitter(), { pid: undefined, killed: false, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
  const say = (frame: unknown) => { child.stdout.write(`${JSON.stringify(frame)}\n`); };
  let ownerHook: string | undefined;
  let deleteAnswer: unknown;
  createInterface({ input: child.stdin }).on("line", (line) => {
    const frame = JSON.parse(line) as {
      type: string; request_id?: string;
      request?: { subtype: string; hooks?: { PreToolUse?: { hookCallbackIds: string[] }[] } };
      response?: { request_id: string; response: unknown };
    };
    if (frame.type === "control_request") {
      if (frame.request?.subtype === "initialize") ownerHook = frame.request.hooks?.PreToolUse?.[0]?.hookCallbackIds[0];
      say({ type: "control_response", response: { subtype: "success", request_id: frame.request_id, response: {} } });
    } else if (frame.type === "user") {
      say({ ...frame, isReplay: true });
      say({ type: "control_request", request_id: "fixture-delete", request: {
        subtype: "hook_callback", callback_id: ownerHook, tool_use_id: "fixture-delete",
        input: { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm package.json" },
          tool_use_id: "fixture-delete", cwd: process.cwd() },
      } });
    } else if (frame.response?.request_id === "fixture-delete") {
      deleteAnswer = frame.response.response;
      say({ type: "result", subtype: "success", is_error: false, result: "done", session_id: "fixture-session" });
    }
  });
  return { child, get deleteAnswer() { return deleteAnswer; } };
}

/** The scripted CLIs stand in for installed binaries and do no live model discovery. */
function cliFixtureRuntime() {
  const real = createAgentRuntimeBindings({ runtime: createNativeAgentRuntime({ env: {} }) }) satisfies AgentRuntimePort;
  const launchPath = process.execPath;
  const agentRuntime: AgentRuntimePort = { ...real,
    defs: { ...real.defs, ensureCapabilities: async () => {}, capabilities: () => undefined },
    // The wire peer stands in for a supported Claude binary; keep the real filesystem staging.
    filesystem: { ...real.filesystem, localFullSupport: async () => "protected" },
    launch: { ...real.launch, applyEnv: ({ env }) => env,
      resolve: (() => ({ selectedPath: launchPath, pathResolvedPath: launchPath, configuredOverridePath: null, launchPath, launchKind: "selected", childPathPrepend: [], diagnostic: null })) as unknown as AgentRuntimePort["launch"]["resolve"] },
    models: { ...real.models, resolveForLaunch: (async () => ({ model: "fixture-model", catalog: { models: [{ id: "fixture-model", label: "fixture-model", identityKind: "concrete" }], source: "rpc", freshness: "fresh", fetchedAt: "2026-10-06T00:00:00.000Z", expiresAt: "2026-10-06T00:15:00.000Z", coverage: "observed", launchFingerprint: "fixture", diagnostics: [], defaultSelectionId: "fixture-model" }, resolution: { status: "resolved", id: "fixture-model", source: "rpc", resolvedAt: "2026-10-06T00:00:00.000Z", launchFingerprint: "fixture" } })) as unknown as AgentRuntimePort["models"]["resolveForLaunch"] },
  };
  return { real, agentRuntime };
}

/** Launch through the real executor with the local owner's site launch grant. */
function launchOwnerRun({ h, withApprovals }: { h: Awaited<ReturnType<typeof harness>>; withApprovals: boolean }) {
  const { lifecycle, run } = h;
  const { real, agentRuntime } = cliFixtureRuntime();
  const wire = fakeClaudeChild();
  let spawns = 0;
  const spawn = (() => {
    spawns += 1; queueMicrotask(() => wire.child.emit("spawn")); return wire.child as unknown as ChildProcess;
  }) as unknown as Parameters<typeof createSpawnPort>[0]["spawn"];
  const runtime = { ...createDaemonRuntimePorts({ hostEnv: {} }), spawn: createSpawnPort({ spawn }) };
  const executor = createAgentExecutor({ lifecycle, hostEnv: {}, runtime, agentRuntime }, withApprovals ? h.ports : {});
  const def = real.defs.get({ id: "claude" });
  assert.ok(def);
  const effective = resolveRunPermissions({ isOwner: true, env: {}, settings: assistantCliPermissions({ enabled: true }),
    agentId: def.id, def });
  const filesystemAccess = runFilesystemAccess({ snapshot: { isOwner: true, lock: undefined, effective, def } });
  const failure = executor.run({ runId: run.id, agentId: "claude", prompt: "tidy up", cwd: process.cwd() },
    { cliParity: true, nativeToolAccess: true, nativeCapabilities: effective.capabilities,
      permissionMode: "bypass", filesystemRoot: process.cwd(), filesystemAccess })
    .then(() => null, (error: unknown) => error as Error);
  return { wire, get spawns() { return spawns; }, failure, capabilities: effective.capabilities };
}

test("a Full CLI run that can delete refuses to start without approval ports", async (t) => {
  const bare = launchOwnerRun({ h: await harness(), withApprovals: false });
  t.after(() => { bare.wire.child.emit("close", 0, null); });
  assert.match(String((await bare.failure)?.message), /DELETE_APPROVAL_UNAVAILABLE/, "the check this guards is in force");
  assert.equal(bare.spawns, 0);
});

test("the default owner run starts and waits for a delete card with personal MCP off", { timeout: 10_000 }, async (t) => {
  const h = await harness();
  const started = launchOwnerRun({ h, withApprovals: true });
  t.after(() => { started.wire.child.emit("close", 0, null); });
  assert.equal(started.capabilities.userMcp, false);
  assert.equal(await started.failure, null);
  const card = await h.card();
  assert.equal(started.spawns, 1);
  assert.ok(card.html.includes("package.json"));
  assert.equal(started.wire.deleteAnswer, undefined, "the CLI must wait for the owner");
  await h.click("confirm");
  await h.lifecycle.waitForTerminal({ runId: h.run.id });
  assert.deepEqual(started.wire.deleteAnswer, {});
});

type SiteLaunch = Parameters<typeof launchAgentRun>[0];
type OpenCodeScenario = "reply" | "delete" | "missing-hook";
const openCodeFixture = fileURLToPath(new URL("./fixtures/scripted-opencode.ts", import.meta.url));

/** Stand in for the daemon's catalog route while the real run-owned MCP bridge serves the CLI. */
async function openCodeSiteBridge(t: TestContext) {
  const id = "site_guide";
  const definition = siteGuideCatalog.get(id);
  assert.ok(definition);
  const descriptor = { id, description: definition.description, inputSchema: definition.inputSchema, readOnly: true };
  const credential = "fixture-run-credential";
  const server = createServer((request, response) => {
    if (request.url === "/api/tools/site_guide" && request.headers.authorization === `Bearer ${credential}`) {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(descriptor));
    } else {
      response.writeHead(404).end();
    }
  }).listen(0, "127.0.0.1");
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const injection = resolveMcpJsonInjection({ daemonUrl: `http://127.0.0.1:${port}`, mintRunCredential: () => credential });
  return { descriptor, injection: { ...injection, startupToolIds: () => [id], httpPolicy: "required" as const } };
}

async function launchOpenCode(t: TestContext, scenario: OpenCodeScenario) {
  const h = await harness();
  const cwd = await mkdtemp(join(tmpdir(), "tovu-opencode-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const target = join(cwd, "obsolete.html");
  await writeFile(target, "fixture file");
  const env = { HOME: cwd, XDG_CONFIG_HOME: cwd, XDG_DATA_HOME: cwd, XDG_STATE_HOME: cwd, XDG_CACHE_HOME: cwd };
  const { agentRuntime } = cliFixtureRuntime();
  const runtime = createDaemonRuntimePorts({ hostEnv: env });
  const spawnScript: Parameters<typeof createSpawnPort>[0]["spawn"] = (command, args, options) =>
    spawn(command, [openCodeFixture, scenario, target, ...args], options);
  const { injection, descriptor } = await openCodeSiteBridge(t);
  const executor = createAgentExecutor({
    lifecycle: h.lifecycle, hostEnv: env, runtime: { ...runtime, spawn: createSpawnPort({ spawn: spawnScript }) }, agentRuntime,
  }, {
    liveChats: { allow: true, mailbox: false }, mcpJsonInjection: injection,
    mcpServerName: SITE_MCP_SERVER_NAME, ...h.ports,
  });
  t.after(() => executor.closeLiveChats?.({ shutdown: true }));
  const launch = {
    env, run: h.run, runLifecycle: h.lifecycle, principal: { id: PRINCIPAL },
    conversationId: "owner-chat", durableMessageId: "owner-message",
    sessionBinding: { agentId: "opencode", sessionFields: {} },
    attachmentRunFields: {}, pluginIds: [], pluginRefIds: [], pluginAbort: new AbortController(),
    runState: { agentId: "opencode", prompt: "Check the site", attemptedResumeSessionId: null, startupStage: "" },
    state: { revokedToolRuns: new Set(), noToolsNotices: new Set(), toolAccessRuns: new Map(), chatSettingsByRunId: new Map() },
    routeDeps: {
      ownerPrincipalId: Promise.resolve(PRINCIPAL), settingsRepo: new InMemorySettingsRepo(),
      getEffective: async () => null, settingsUiTabsReady: Promise.resolve(), siteTitleReady: Promise.resolve(),
      workspaceId: "site", siteBinding: { name: "Test site", dir: cwd },
    },
    siteTools: { withRun: ({ fn }: { fn: () => unknown }) => fn() },
    visibleRegistry: { list: () => [descriptor] },
    agentExecutor: {
      run: (required, options) => {
        assert.deepEqual(options?.liveChat, { workspaceId: "site", principalId: PRINCIPAL, chatId: "owner-chat", label: "Test site", alwaysOn: true });
        assert.equal(options?.cliParity, true);
        assert.equal(options?.nativeCapabilities?.shell, true);
        assert.equal(options?.nativeCapabilities?.fileWrite, true);
        assert.equal(options?.approvals, undefined);
        return executor.run(required, options);
      },
    } satisfies SiteLaunch["agentExecutor"],
    assistantCliCapabilitiesContext: new AsyncLocalStorage(),
    assistantNativeToolsContext: new AsyncLocalStorage(),
    assistantRuntimeGuidanceContext: new AsyncLocalStorage(),
    // Signed in already, so the launch never asks the site for a saved provider key.
    assistantInventory: { listAssistantAgents: async () => [{ id: "opencode", authStatus: "ok" }] },
    getAgentDef: agentRuntime.defs.get, resolveAgentLaunch: agentRuntime.launch.resolve,
    readAssistantRunToolPolicy, failRunBeforeStart, resolveAssistantRunSettings, resolveAssistantDisallowedTools,
    resolvePermissionMode: () => "bypass", isDisposed: () => false, getCustomFsRoot: () => undefined,
    probeAssistantChrome: async () => false, readLoginShellEnvironment: async () => env,
    createToolGapCollector: () => ({ observe() {} }), existsSync: () => false, platform: process.platform, console,
  };
  // Only the ports read by launchAgentRun are needed; request preparation happened before this seam.
  await launchAgentRun(launch as unknown as SiteLaunch);
  async function diagnostics() {
    const rows = (await h.transcript()).filter(row => row.event === "error" || row.event === "stderr");
    return JSON.stringify(rows.map(row => row.data));
  }
  return { ...h, target, diagnostics, terminal: h.lifecycle.waitForTerminal({ runId: h.run.id }, { signal: t.signal }) };
}

test("the owner's OpenCode turn starts and finishes with Full CLI access, site MCP and both approval ports", { timeout: 35_000 }, async t => {
  const h = await launchOpenCode(t, "reply");
  assert.equal((await h.terminal).state, "succeeded", await h.diagnostics());
  assert.ok((await h.agentData()).some(row => row.type === "text_delta" && row.delta === "OpenCode replied"));
  assert.equal((await h.transcript()).some(row => row.event === "error"), false);
});

for (const decision of ["confirm", "cancel"] as const) {
  test(`OpenCode leaves a native delete waiting for the owner and honors ${decision}`, { timeout: 35_000 }, async t => {
    const h = await launchOpenCode(t, "delete");
    const card = await Promise.race([h.card(), h.terminal.then(async run => {
      throw new Error(`Run ended before its delete card (${run.state}): ${await h.diagnostics()}`);
    })]);
    assert.match(card.html, /obsolete\.html/);
    assert.equal(await readFile(h.target, "utf8"), "fixture file");
    await h.click(decision);
    assert.equal((await h.terminal).state, "succeeded", await h.diagnostics());
    if (decision === "confirm") {
      await assert.rejects(readFile(h.target), { code: "ENOENT" });
    } else {
      assert.equal(await readFile(h.target, "utf8"), "fixture file");
      assert.ok((await h.agentData()).some(row => row.type === "text_delta" && row.delta === "Delete refused"));
    }
  });
}

test("OpenCode fails clearly and deletes nothing if the native delete hook does not load", { timeout: 35_000 }, async t => {
  const h = await launchOpenCode(t, "missing-hook");
  assert.equal((await h.terminal).state, "failed");
  assert.equal(await readFile(h.target, "utf8"), "fixture file");
  assert.ok((await h.transcript()).some(row => row.event === "error" &&
    /could not load its native delete approval hook/i.test(String((row.data as { message?: string }).message))), await h.diagnostics());
});
