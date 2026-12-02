import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createNativeAgentRuntime, AGENT_DEFS, type NativeAgentRuntime } from "@jini-ai/agent-runtime";
import { createRunLifecycle, createInMemoryEventLog, type createAgentExecutor } from "@jini-ai/daemon";
import { createAssistantHost } from "@jini-ai/daemon/host";
import { installOwnedJsonAgent } from "@jini-ai/mcp";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { bindDesktopExecution, bindDesktopShutdown } from "./desktop-agent-runtime.ts";
import { startDesktopChat, type DesktopChatMainOptions } from "./desktop-chat-main.ts";
import { AGENT_INVENTORY_IPC, type ChatIpcMain } from "./workspace-chat-ipc.ts";

function setup(t: TestContext, options: DesktopChatMainOptions & {
  env?: NodeJS.ProcessEnv;
  readFullCliAccess?: NonNullable<Parameters<typeof startDesktopChat>[0]["readFullCliAccess"]>;
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-executor-runtime-"));
  const agentRuntime = createNativeAgentRuntime({ env: options.env ?? {} });
  const host = startDesktopChat({
    agentRuntime, userDataDir: dir, projectsPath: path.join(dir, "projects.json"), ipcMain: { handle() {} },
    allowedSender: () => false,
    beforeAddedRows() {}, revealPath: async () => {}, pickDirectory: async () => null,
    broadcast() {}, readSiteName: () => "Fixture", readFullCliAccess: options.readFullCliAccess ?? (async () => false),
  }, options);
  t.after(async () => {
    try { await (await host).close({}); }
    finally { await agentRuntime.dispose({}); fs.rmSync(dir, { recursive: true, force: true }); }
  });
  return { dir, agentRuntime, host };
}

test("desktop executor receives one bound port over the supplied app runtime and native effects", async (t) => {
  const captured: Parameters<typeof createAgentExecutor>[0][] = [];
  const fixture = setup(t, {
    env: { PATH: "/desktop-only", CODEX_DISABLE_PLUGINS: "1", PI_GRACEFUL_SHUTDOWN_MS: "1234" },
    createHost: required => createAssistantHost(required, {
      makeAgentExecutor: args => {
        captured.push(args);
        return { run: async () => {}, sendUserMessage: async () => "not-running", claimUserMessages: () => [] };
      },
    }),
  });
  await fixture.host;
  assert.equal(captured.length, 1);
  const bound = captured[0]!;
  const runtime = fixture.agentRuntime;
  assert.equal(bound.hostEnv, runtime.hostEnv);
  assert.deepEqual(Object.keys(bound.runtime).sort(), ["commandShell", "fileLock", "processes", "spawn", "writer"]);
  assert.equal(bound.runtime.commandShell.platform, process.platform);
  assert.equal(bound.agentRuntime.defs.get({ id: "codex" })?.id, runtime.getAgentDef({ id: "codex" })?.id);
  assert.deepEqual(bound.agentRuntime.launch.hostEnvNames(),
    [...Object.values(runtime.state.executable.envNames), "VELA_OPENCODE_BIN", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]);
  runtime.state.capabilities.set("codex", { fixtureFlag: true });
  assert.deepEqual(bound.agentRuntime.defs.capabilities({ defId: "codex" }), { fixtureFlag: true });
});

test("desktop chat detection and executor receive the same app runtime across list and rescan", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-owned-runtime-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = createNativeAgentRuntime({ env: {} });
  t.after(() => runtime.dispose({}));
  const launches: string[] = [];
  const probes: string[] = [];
  // The real runtime binds a fresh def per lookup; a stable one makes reference equality prove delegation to `owned`.
  const ownedDefs = new Map<string, ReturnType<typeof runtime.getAgentDef>>();
  const owned: NativeAgentRuntime = {
    ...runtime,
    getAgentDef: ({ id }: Parameters<typeof runtime.getAgentDef>[0]) => {
      if (!ownedDefs.has(id)) ownedDefs.set(id, runtime.getAgentDef({ id }));
      return ownedDefs.get(id)!;
    },
    resolveAgentLaunch: ({ def }: Parameters<typeof runtime.resolveAgentLaunch>[0]) => {
      launches.push(def.id);
      return {
        configuredOverridePath: null, pathResolvedPath: "/fixture/agent", selectedPath: "/fixture/agent",
        launchPath: "/fixture/agent", launchKind: "selected", childPathPrepend: [], diagnostic: null,
      };
    },
    probeAgentModels: async ({ def }: Parameters<typeof runtime.probeAgentModels>[0]) => {
      probes.push(def.id);
      return { models: [{ id: "desktop-model", label: "Desktop model" }], source: "live" };
    },
  };
  const handlers = new Map<string, Parameters<ChatIpcMain["handle"]>[1]>();
  const chat = await startDesktopChat({
    agentRuntime: owned,
    ipcMain: { handle: (channel, listener) => { handlers.set(channel, listener); } },
    allowedSender: () => true,
    userDataDir: dir, beforeAddedRows: () => {}, projectsPath: path.join(dir, "projects.json"),
    revealPath: async () => {}, pickDirectory: async () => null,
    broadcast: () => {}, readSiteName: () => "Fixture site",
  }, {
    createHost: async ({ run }) => {
      assert.equal(run.hostEnv, owned.hostEnv);
      assert.ok(owned.getAgentDef({ id: "codex" }));
      assert.equal(run.agentRuntime.defs.get({ id: "codex" }), owned.getAgentDef({ id: "codex" }));
      return {
        lifecycle: createRunLifecycle({ eventLog: createInMemoryEventLog({}) }),
        daemonUrl: "http://127.0.0.1:4319", scopeOf: () => null,
        toolIds: () => [], startTurn: async () => ({ runId: "fixture-run" }), close: async () => {},
      };
    },
  });
  t.after(() => chat.close({}));
  const event = { sender: { send: () => {}, isDestroyed: () => false }, senderFrame: { parent: null, url: "file:///sites-home.html" } };
  const list = handlers.get(AGENT_INVENTORY_IPC.list)!;
  const rescan = handlers.get(AGENT_INVENTORY_IPC.rescan)!;
  const first = await list(event) as { id: string; available: boolean; models: unknown }[];
  assert.ok(first.length > 0);
  assert.ok(first.every(row => AGENT_DEFS.some(def => def.id === row.id)));
  assert.ok(first.every(row => row.available));
  assert.deepEqual(first[0]!.models, [{ id: "desktop-model", label: "Desktop model" }]);
  assert.deepEqual(launches, first.map(row => row.id));
  assert.deepEqual(probes, launches);
  assert.equal(await list(event), first);
  assert.equal(launches.length, first.length);
  assert.deepEqual(await rescan(event), first);
  assert.equal(launches.length, first.length * 2);
  assert.deepEqual(probes, launches);
});

test("Antigravity installs its static Electron connector before dispatch and refuses a per-provider denial", async (t) => {
  const installed: Parameters<typeof installOwnedJsonAgent>[0][] = [];
  const dispatched: string[] = [];
  let allowAntigravity = false;
  const fixture = setup(t, {
    env: { USERPROFILE: "/fixture-profile" },
    mcpServeScript: "/app/bridge.js",
    readFullCliAccess: async () => assistantCliPermissions({ enabled: true, capabilities: { loginEnvironment: false },
      byAgent: { antigravity: { capabilities: { userMcp: allowAntigravity } } },
    }),
    installConnector: async input => {
      installed.push(input);
      if (!input.allowed) throw new Error("Personal MCP access has not been approved.");
    },
    createHost: required => createAssistantHost(required, {
      makeAgentExecutor: ({ lifecycle }) => ({
        run: async ({ agentId, runId }) => {
          if (agentId === "antigravity") assert.equal(installed.at(-1)?.allowed, true);
          dispatched.push(agentId);
          await lifecycle.finish({ runId, status: "succeeded", code: 0, signal: null, resumable: false });
        },
        sendUserMessage: async () => "not-running",
        claimUserMessages: () => [],
      }),
    }),
  });
  const host = await fixture.host;
  const codex = await host.startTurn({ prompt: "hi", agentId: "codex" });
  await host.lifecycle.waitForTerminal(codex);
  assert.equal(installed.length, 0, "argv-injected providers do not need personal registry setup");
  await assert.rejects(host.startTurn({ prompt: "hi", agentId: "antigravity" }), /not been approved/);
  assert.deepEqual(dispatched, ["codex"]);
  allowAntigravity = true;
  const allowed = await host.startTurn({ prompt: "hi", agentId: "antigravity" });
  await host.lifecycle.waitForTerminal(allowed);
  assert.deepEqual(dispatched, ["codex", "antigravity"]);
  assert.deepEqual(installed.map(input => input.allowed), [false, true]);
  assert.deepEqual(installed[1]?.ctx, { home: "/fixture-profile", platform: process.platform, serverName: "jini" });
  assert.deepEqual(installed[1]?.spec, { command: process.execPath, args: ["/app/bridge.js"], env: { ELECTRON_RUN_AS_NODE: "1" } });
  assert.doesNotMatch(JSON.stringify(installed), /JINI_DAEMON_TOKEN|JINI_RUN_ID|JINI_DAEMON_URL/);
});

test("the real installer writes the static bridge under HOME, without a run secret", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-agent-home-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { host } = setup(t, {
    env: { HOME: home, USERPROFILE: "/ignored" }, mcpServeScript: "/app/bridge.js",
    readFullCliAccess: async () => assistantCliPermissions({ enabled: true, capabilities: { loginEnvironment: false } }),
    createHost: async required => {
      await required.mcp.prepare({ agentId: "antigravity", allowed: true });
      return createAssistantHost(required);
    },
  });
  await host;
  const configs = fs.readdirSync(home, { recursive: true }).map(rel => path.join(home, String(rel)))
    .filter(file => fs.statSync(file).isFile()).map(file => fs.readFileSync(file, "utf8"))
    .filter(text => text.includes("/app/bridge.js"));
  assert.equal(configs.length, 1);
  assert.match(configs[0]!, /"jini"/);
  assert.doesNotMatch(configs[0]!, /JINI_DAEMON_TOKEN|JINI_RUN_ID|JINI_DAEMON_URL/);
});

test("connector preparation uses the injected home directory when HOME and USERPROFILE are absent", async (t) => {
  const agentRuntime = createNativeAgentRuntime({ env: {} });
  t.after(() => agentRuntime.dispose({}));
  const installed: Parameters<typeof installOwnedJsonAgent>[0][] = [];
  let homeReads = 0;
  const bound = bindDesktopExecution({
    agentRuntime, workDir: "/fixture/work", ensureDirectory: async () => {},
    execPath: "/fixture/Electron", platform: "darwin",
    homeDirectory: () => { homeReads++; return "/fixture/os-home"; },
    installConnector: async input => { installed.push(input); },
    resolveMcpEntry: () => assert.fail("an explicit serve script must bypass entry resolution"),
  }, { mcpServeScript: "/app/bridge.js" });
  assert.equal(homeReads, 0);

  await bound.mcp.prepare({ agentId: "antigravity", allowed: true });

  assert.equal(homeReads, 1);
  assert.deepEqual(installed, [{
    agentId: "antigravity", allowed: true,
    files: { fileLock: bound.run.runtime.fileLock, writer: bound.run.runtime.writer },
    spec: { command: "/fixture/Electron", args: ["/app/bridge.js"], env: { ELECTRON_RUN_AS_NODE: "1" } },
    ctx: { home: "/fixture/os-home", platform: "darwin", serverName: "jini" },
  }]);
});

test("shutdown deadline aborts its signal at exactly five seconds", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shutdown = bindDesktopShutdown({ setTimer: setTimeout, clearTimer: clearTimeout });
  const deadline = shutdown.deadline({});
  t.after(() => deadline.dispose({}));

  assert.equal(deadline.signal.aborted, false);
  t.mock.timers.tick(4_999);
  assert.equal(deadline.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(deadline.signal.aborted, true);
});

test("disposing one shutdown deadline cancels only its timer without aborting its signal", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shutdown = bindDesktopShutdown({ setTimer: setTimeout, clearTimer: clearTimeout });
  const disposed = shutdown.deadline({});
  const active = shutdown.deadline({});
  t.after(() => { disposed.dispose({}); active.dispose({}); });
  t.mock.timers.tick(2_000);

  disposed.dispose({});

  assert.equal(disposed.signal.aborted, false);
  assert.equal(active.signal.aborted, false);
  t.mock.timers.tick(3_000);
  assert.equal(disposed.signal.aborted, false);
  assert.equal(active.signal.aborted, true);
  t.mock.timers.tick(5_000);
  assert.equal(disposed.signal.aborted, false);
});
