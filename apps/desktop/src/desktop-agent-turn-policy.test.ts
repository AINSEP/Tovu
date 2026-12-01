import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { getAgentDef } from "@jini-ai/agent-runtime";
import type { TurnPlan } from "@jini-ai/daemon/host";
import { readLoginShellEnvironment } from "@jini-ai/platform/child-environment";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { bindDesktopTurnPolicy, resolveDesktopTurnAccess } from "./desktop-agent-turn-policy.ts";
import { loadAssistantHouseRules } from "../../website/src/platform/assistant-house-rules.ts";

const local = { hosted: false, nativeToolsRestricted: false, labels: [] };

test("desktop general chat caches house rules at boot and includes them once in every runtime's turn", async () => {
  let reads = 0;
  const policy = bindDesktopTurnPolicy({
    hostEnv: {}, resolveSignals: () => local, readFullCliAccess: async () => false,
    readLoginShellEnvironment: async () => assert.fail("disabled"),
  }, { loadHouseRules: () => { reads++; return "Shared house rules"; } });
  for (const agentId of ["claude", "codex", "pi"]) {
    const plan = await policy.plan({ input: { agentId, prompt: "Hello" }, scope: null, signals: local, workDir: "/work" });
    const overlay = plan.runOptions.systemPromptOverlay!;
    assert.ok(overlay.startsWith("Shared house rules\n\n"));
    assert.equal(overlay.split("Shared house rules").length - 1, 1);
  }
  assert.equal(reads, 1);
});

test("a missing house-rules file warns once and desktop general-chat runs still start", async () => {
  const warnings: string[] = [];
  const policy = bindDesktopTurnPolicy({
    hostEnv: {}, resolveSignals: () => local, readFullCliAccess: async () => false,
    readLoginShellEnvironment: async () => assert.fail("disabled"),
  }, { loadHouseRules: () => loadAssistantHouseRules({
    resolveBundledRoot: () => "/missing", readText: () => { throw new Error("ENOENT"); },
    warn: message => warnings.push(message),
  }) });
  for (const agentId of ["claude", "codex"]) {
    const plan = await policy.plan({ input: { agentId, prompt: "Hello" }, scope: null, signals: local, workDir: "/work" });
    assert.match(plan.runOptions.systemPromptOverlay!, /Tovu desktop assistant/);
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /house rules.*continue/i);
});

function readAccess(
  input: Pick<Parameters<typeof resolveDesktopTurnAccess>[0], "addressee" | "hostEnv"> &
    Partial<Pick<Parameters<typeof resolveDesktopTurnAccess>[0], "agentId" | "hostSignals">>,
  readers: Partial<Pick<Parameters<typeof resolveDesktopTurnAccess>[0], "readFullCliAccess" | "readLoginShellEnvironment">> = {},
) {
  return resolveDesktopTurnAccess({ agentId: "codex", hostSignals: local, readLoginShellEnvironment, ...input, ...readers });
}

test("desktop turn access defaults on locally and passes host exclusions to the login reader", async () => {
  const hostEnv = { PATH: "/desktop-only", TOVU_ROOT_KEY: "private" };
  const parityEnv = { PATH: "/operator/bin" };
  let loginReads = 0;
  const access = await readAccess({ addressee: null, hostEnv }, {
    readLoginShellEnvironment: async (required, optional) => {
      loginReads++;
      assert.equal(required.baseEnv, hostEnv);
      assert.deepEqual(required.excludedPrefixes, ["TOVU_", "JINI_"]);
      assert.deepEqual(required.excludedKeys, ["DATABASE_URL"]);
      assert.deepEqual(required.excludedSuffixes, ["_ROOT_KEY"]);
      assert.deepEqual(optional, {});
      return parityEnv;
    },
  });
  assert.deepEqual(access, {
    nativeCapabilities: assistantCliPermissions({ enabled: true }).capabilities,
    nativeToolAccess: true,
    parityEnv,
  });
  assert.equal(access.parityEnv, parityEnv);
  assert.equal(access.nativeCapabilities.userMcp, true, 'personal MCP defaults ON for the local owner (2026-11-10)');
  assert.equal(loginReads, 1);
});

test("desktop turn access re-reads boolean grants with the captured addressee each turn", async () => {
  const addressee = { siteDir: "/sites/active", name: "Active site" };
  let enabled = false;
  let settingReads = 0;
  let loginReads = 0;
  const options = {
    readFullCliAccess: async (required: { addressee: typeof addressee | null }, optional = {}) => {
      settingReads++;
      assert.equal(required.addressee, addressee);
      assert.deepEqual(optional, {});
      return enabled;
    },
    readLoginShellEnvironment: async () => { loginReads++; return { PATH: "/operator/bin" }; },
  };
  for (const grant of [false, true, false]) {
    enabled = grant;
    const access = await readAccess({ addressee, hostEnv: {} }, options);
    assert.deepEqual(access.nativeCapabilities, assistantCliPermissions({ enabled: grant }).capabilities);
    assert.equal(access.nativeToolAccess, grant);
    assert.deepEqual(access.parityEnv, grant ? { PATH: "/operator/bin" } : undefined);
  }
  assert.equal(settingReads, 3);
  assert.equal(loginReads, 1);
});

test("desktop turn access preserves granular overrides without reading a disabled login environment", async () => {
  const settings = assistantCliPermissions({ enabled: false, capabilities: { shell: true } });
  const access = await readAccess({ addressee: null, hostEnv: {} }, {
    readFullCliAccess: async ({ addressee }) => {
      assert.equal(addressee, null);
      return settings;
    },
    readLoginShellEnvironment: async () => assert.fail("disabled login environment must not be read"),
  });
  assert.deepEqual(access, { nativeCapabilities: settings.capabilities, nativeToolAccess: true, parityEnv: undefined });
});

test("desktop turn access derives the native grant from capabilities rather than the master default", async () => {
  const settings = assistantCliPermissions({ enabled: false });
  settings.enabled = true;
  const access = await readAccess({ addressee: null, hostEnv: {} }, {
    readFullCliAccess: async () => settings,
    readLoginShellEnvironment: async () => assert.fail("all capabilities are disabled"),
  });
  assert.deepEqual(access, { nativeCapabilities: settings.capabilities, nativeToolAccess: false, parityEnv: undefined });
});

test("desktop turn access skips settings and login reads when the host denies full CLI access", async () => {
  const denied = {
    nativeCapabilities: assistantCliPermissions({ enabled: false }).capabilities,
    nativeToolAccess: false,
    parityEnv: undefined,
  };
  for (const hostEnv of [{ TOVU_HOSTED: "1" }, { TOVU_AGENT_FULL_CLI_ACCESS: "0" }]) {
    assert.deepEqual(await readAccess({ addressee: null, hostEnv }, {
      readFullCliAccess: async () => assert.fail("host lock must skip settings"),
      readLoginShellEnvironment: async () => assert.fail("host lock must skip login environment"),
    }), denied);
  }
  assert.deepEqual(await readAccess({ addressee: null, hostEnv: { TOVU_HOSTED: "1" } }), denied);
});

test("a desktop turn uses declared host facts while a packaged local runtime keeps CLI access", async () => {
  const hostEnv = { NODE_ENV: "production", ELECTRON_RUN_AS_NODE: "1", TOVU_DESKTOP_OWNER_PID: "42" };
  const denied = await readAccess({ addressee: null, hostEnv,
    hostSignals: { hosted: false, nativeToolsRestricted: true, labels: [] },
  }, {
    readFullCliAccess: async () => assert.fail("a declared restriction must precede settings"),
    readLoginShellEnvironment: async () => assert.fail("a declared restriction must precede login reads"),
  });
  assert.equal(denied.nativeToolAccess, false);
  const local = await readAccess({ addressee: null, hostEnv,
    hostSignals: { hosted: false, nativeToolsRestricted: false, labels: [] },
  }, { readLoginShellEnvironment: async () => ({ PATH: "/local/bin" }) });
  assert.equal(local.nativeToolAccess, true);
});

test("desktop turn access propagates a settings read failure without reading the login environment", async () => {
  const failure = new Error("settings unavailable");
  await assert.rejects(readAccess({ addressee: null, hostEnv: {} }, {
    readFullCliAccess: async () => { throw failure; },
    readLoginShellEnvironment: async () => assert.fail("settings failure must stop access resolution"),
  }), error => error === failure);
});

test("desktop turn access propagates a login environment read failure", async () => {
  const failure = new Error("login environment unavailable");
  await assert.rejects(readAccess({ addressee: null, hostEnv: {} }, {
    readFullCliAccess: async () => true,
    readLoginShellEnvironment: async () => { throw failure; },
  }), error => error === failure);
});

test("the same owner settings project per-provider connector consent and login env", async () => {
  const settings = assistantCliPermissions({ enabled: true, byAgent: {
    codex: { capabilities: { userMcp: false, loginEnvironment: false } },
    antigravity: { capabilities: { userMcp: true, loginEnvironment: true } },
  } });
  let reads = 0;
  const options = {
    readFullCliAccess: async () => settings,
    readLoginShellEnvironment: async () => { reads++; return { PATH: "/operator/bin" }; },
  };
  for (const [agentId, allowed] of [["codex", false], ["antigravity", true]] as const) {
    const required = { agentId, addressee: null, hostEnv: {} };
    const access = await readAccess(required, options);
    assert.equal(access.nativeCapabilities.userMcp, allowed);
    assert.equal(access.nativeCapabilities.loginEnvironment, allowed);
    assert.deepEqual(access.parityEnv, allowed ? { PATH: "/operator/bin" } : undefined);
  }
  assert.equal(reads, 1);
});

function turnDirectories({ t }: { t: TestContext }, _optional = {}) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "desktop-turn-policy-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const siteDir = path.join(root, "alpha"), workDir = path.join(root, "work");
  for (const dir of [siteDir, workDir]) mkdirSync(dir);
  return { siteDir, workDir };
}

function assertTurnPlan({ turn, grant, userMcp, siteDir, workDir }: {
  turn: TurnPlan; grant: boolean; userMcp: boolean | undefined; siteDir: string; workDir: string;
}, _optional = {}): void {
  const opts = turn.runOptions;
  // owner decision 2026-11-30: Bash remains subject to K3/K4 on desktop too.
  assert.equal(opts.filesystemRoot, turn.cwd);
  assert.equal(turn.cwd, grant ? siteDir : workDir);
  assert.equal(turn.auditLocation, siteDir);
  assert.match(turn.prompt, /^\[Desktop context\] On screen: the website "Alpha"/);
  assert.match(opts.systemPromptOverlay!, grant ? /Use Tovu tools first/ : /Native shell\/file tools.*unavailable/);
  assert.equal(opts.permissionMode, "bypass");
  assert.equal(opts.cliParity, grant);
  assert.equal(opts.nativeToolAccess, grant);

  assert.equal(turn.allowPersonalMcpSetup, userMcp ?? grant);
  const args = getAgentDef({ id: "claude" })!.buildArgs({ prompt: "", imagePaths: [] }, {
    options: { ...opts, cwd: turn.cwd }, runtimeContext: { mcpJsonPath: "/staged/desktop-mcp.json" },
  });
  assert.equal(args.includes("--strict-mcp-config"), !(userMcp ?? grant));
  assert.equal(args[args.indexOf("--mcp-config") + 1], "/staged/desktop-mcp.json");
  assert.deepEqual(opts.env, grant ? { PATH: "/operator/bin" } : undefined);
  for (const tool of ["Bash", "Edit", "Write", "Task", "Workflow"]) assert.equal(opts.disallowedTools?.includes(tool), !grant);
}

test("a turn snapshots the tracked site and projects fresh owner grants into Claude arguments and the overlay", async t => {
  const { siteDir, workDir } = turnDirectories({ t });
  let settings = assistantCliPermissions({ enabled: false });
  let loginReads = 0;
  const policy = bindDesktopTurnPolicy({
    hostEnv: {},
    resolveSignals: () => local,
    readFullCliAccess: async () => settings,
    readLoginShellEnvironment: async () => { loginReads++; return { PATH: "/operator/bin" }; },
  });
  const scope = { siteDir, name: "Alpha" };
  const snapshot = policy.snapshotScope({ scope });
  scope.name = "Beta";
  const input = { prompt: "Use Task", agentId: "claude" };
  const signals = await policy.readSignals({ agentId: input.agentId, scope: snapshot });
  for (const [grant, userMcp] of [[false, undefined], [true, undefined], [true, false], [true, true], [false, undefined]] as const) {
    settings = assistantCliPermissions({ enabled: grant, ...(userMcp === undefined ? {} : { capabilities: { userMcp } }) });
    const turn = await policy.plan({ input, scope: snapshot, signals, workDir });
    assert.deepEqual(turn.runOptions.nativeCapabilities, settings.capabilities);
    assertTurnPlan({ turn, grant, userMcp, siteDir, workDir });
  }
  assert.equal(loginReads, 3);
});

test("hosted policy stays restricted and the no-site prompt only advertises desktop tools", async () => {
  const policy = bindDesktopTurnPolicy({
    hostEnv: { TOVU_HOSTED: "1" },
    resolveSignals: () => local,
    readFullCliAccess: async () => assert.fail("host lock must skip settings"),
    readLoginShellEnvironment: async () => assert.fail("host lock must skip login environment"),
  });
  const input = { agentId: "codex", prompt: "hi" };
  const plan = await policy.plan({ input, scope: null, signals: local, workDir: "/work" });
  assert.equal(plan.cwd, "/work");
  assert.equal(plan.auditLocation, "desktop");
  assert.match(plan.prompt, /No website is on screen\. Only desktop\.\* tools apply this turn\.\n\nhi$/);
  assert.equal(plan.allowPersonalMcpSetup, false);
  assert.equal(plan.runOptions.permissionMode, "restricted");
  assert.equal(plan.runOptions.nativeToolAccess, false);
});

test("the platform login reader returns a filtered login environment for a local grant", async () => {
  const access = await readAccess({
    addressee: null,
    hostEnv: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: os.homedir(), SHELL: "/bin/sh" },
  }, { readFullCliAccess: async () => true });
  assert.equal(access.nativeToolAccess, true);
  assert.ok(access.parityEnv && Object.keys(access.parityEnv).every(key => !key.startsWith("TOVU_") && !key.startsWith("JINI_")));
});
