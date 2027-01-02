import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { getAgentDef } from "@jini-ai/agent-runtime";
import { readLoginShellEnvironment } from "@jini-ai/platform/child-environment";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import { bindDesktopTurnPolicy, resolveDesktopTurnAccess } from "./desktop-agent-turn-policy.ts";
import { desktopLoginShellOptions } from "../../website/src/server/inbound/assistant/desktop-login-shell.ts";

const local = { hosted: false, nativeToolsRestricted: false, labels: [] };

test("Windows Desktop imports PowerShell Utility inside the filtered Jini registry probe", async () => {
  const options = desktopLoginShellOptions({ platform: "win32", desktop: true }, { createPorts: () => ({
    platform: "win32", userShell: () => null,
    async runCommand({ file, args, env, cwd }) {
      assert.equal(file, "powershell.exe");
      assert.deepEqual(args.slice(0, 3), ["-NoLogo", "-NonInteractive", "-Command"]);
      assert.equal(args.length, 4);
      const script = args[3]!;
      const importUtility = 'Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1" -ErrorAction Stop; ';
      assert.match(script, /GetEnvironmentVariables.*ConvertTo-Json -Compress$/);
      const importAt = script.indexOf(importUtility);
      assert.ok(importAt >= 0 && importAt < script.indexOf('ConvertTo-Json'));
      assert.equal(script.lastIndexOf(importUtility), importAt, 'the Utility module is imported once');
      assert.deepEqual(env, { USERPROFILE: "profile" });
      assert.equal(cwd, "profile");
      return { stdout: JSON.stringify({ SAFE: "yes", tovu_hidden: "x", JINI_TEST: "x", DATABASE_URL: "x", SITE_ROOT_KEY: "x" }) };
    },
  }) });
  const result = await readLoginShellEnvironment({
    baseEnv: { USERPROFILE: "profile", NOT_BOOTSTRAP: "x" },
    excludedPrefixes: ["TOVU_", "JINI_"], excludedKeys: ["DATABASE_URL"], excludedSuffixes: ["_ROOT_KEY"],
  }, options);
  assert.deepEqual(result, { USERPROFILE: "profile", SAFE: "yes" });
});

test("the temporary module import is confined to the Windows desktop registry command", async () => {
  assert.deepEqual(desktopLoginShellOptions({ platform: "linux", desktop: true }), {});
  assert.deepEqual(desktopLoginShellOptions({ platform: "win32", desktop: false }), {});
  const request = { file: "powershell.exe", args: ["-NoLogo", "-NonInteractive", "-Command", "Get-Date"], env: {}, cwd: undefined };
  const options = desktopLoginShellOptions({ platform: "win32", desktop: true }, { createPorts: () => ({
    platform: "win32", userShell: () => null,
    async runCommand(input) { assert.equal(input, request); return { stdout: "unchanged" }; },
  }) });
  assert.deepEqual(await options.ports!.runCommand(request), { stdout: "unchanged" });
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
      if (process.platform === "win32") assert.equal(optional?.ports?.platform, "win32");
      else assert.deepEqual(optional, {});
      return parityEnv;
    },
  });
  assert.deepEqual(access, {
    nativeCapabilities: assistantCliPermissions({ enabled: true }).capabilities,
    nativeToolAccess: true,
    parityEnv,
  });
  assert.equal(access.parityEnv, parityEnv);
  assert.equal(access.nativeCapabilities.userMcp, false, 'personal MCP servers stay off for the local owner too (2026-12-30)');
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

test("the same owner settings project per-provider login env and derive personal MCP from isolation", async () => {
  const settings = assistantCliPermissions({ enabled: true, byAgent: {
    codex: { capabilities: { userMcp: false, loginEnvironment: false } },
    // A per-agent personal MCP grant saved before 2026-12-30 is ignored.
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
    assert.equal(access.nativeCapabilities.userMcp, agentId === "antigravity");
    assert.equal(access.nativeCapabilities.loginEnvironment, allowed);
    assert.deepEqual(access.parityEnv, allowed ? { PATH: "/operator/bin" } : undefined);
  }
  assert.equal(reads, 1);
});

test("a turn snapshots the tracked site and projects fresh owner grants into Claude arguments and the overlay", async () => {
  let settings = assistantCliPermissions({ enabled: false });
  let loginReads = 0;
  const policy = bindDesktopTurnPolicy({
    hostEnv: {},
    resolveSignals: () => local,
    readFullCliAccess: async () => settings,
    readLoginShellEnvironment: async () => { loginReads++; return { PATH: "/operator/bin" }; },
  });
  const scope = { siteDir: "/sites/alpha", name: "Alpha" };
  const snapshot = policy.snapshotScope({ scope: { addressee: scope } });
  scope.name = "Beta";
  const input = { prompt: "Use Task", agentId: "claude" };
  const signals = await policy.readSignals({ agentId: input.agentId, scope: snapshot });
  for (const [grant, userMcp] of [[false, undefined], [true, undefined], [true, false], [true, true], [false, undefined]] as const) {
    settings = assistantCliPermissions({ enabled: grant, ...(userMcp === undefined ? {} : { capabilities: { userMcp } }) });
    const turn = await policy.plan({ runId: "r", input, scope: snapshot, signals, workDir: "/work" });
    const opts = turn.runOptions;
    assert.equal(turn.cwd, grant ? "/sites/alpha" : "/work");
    assert.equal(turn.auditLocation, "/sites/alpha");
    assert.match(turn.prompt, /^\[Desktop context\] On screen: the website "Alpha"/);
    assert.match(opts.systemPromptOverlay!, /Cards are for spending money, posting outside this site, sending, and deleting\. Publishing here needs no card\./);
    assert.match(opts.systemPromptOverlay!, grant ? /Use Tovu tools first/ : /Native shell\/file tools.*unavailable/);
    assert.equal(opts.permissionMode, "bypass");
    assert.equal(opts.cliParity, grant);
    assert.equal(opts.nativeToolAccess, grant);
    assert.deepEqual(opts.nativeCapabilities, settings.capabilities);
    assert.equal(turn.allowPersonalMcpSetup, false, `saved ${String(userMcp)}`);
    const args = getAgentDef({ id: "claude" })!.buildArgs({ prompt: "", imagePaths: [] }, {
      options: opts, runtimeContext: { mcpJsonPath: "/staged/desktop-mcp.json" },
    });
    assert.equal(args.includes("--strict-mcp-config"), true, "desktop Claude launches exclude their own MCP servers");
    assert.equal(args[args.indexOf("--mcp-config") + 1], "/staged/desktop-mcp.json");
    assert.deepEqual(opts.env, grant ? { PATH: "/operator/bin" } : undefined);
    for (const tool of ["Bash", "Edit", "Write", "Task", "Workflow"]) assert.equal(opts.disallowedTools?.includes(tool), !grant);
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
  const plan = await policy.plan({ runId: "r", input, scope: null, signals: local, workDir: "/work" });
  assert.equal(plan.cwd, "/work");
  assert.equal(plan.auditLocation, "desktop");
  assert.match(plan.prompt, /No website is on screen\. Only desktop\.\* tools apply this turn\.\n\nhi$/);
  assert.equal(plan.allowPersonalMcpSetup, false);
  assert.equal(plan.runOptions.permissionMode, "restricted");
  assert.equal(plan.runOptions.nativeToolAccess, false);
});

test("desktop tool instructions work with either MCP connector name", async () => {
  const policy = bindDesktopTurnPolicy({ hostEnv: {}, resolveSignals: () => local, readLoginShellEnvironment: async () => ({}) });
  for (const agentId of ["antigravity", "codex"]) {
    const input = { agentId, prompt: "Show the available tools" };
    const turn = await policy.plan({ runId: "r", input, scope: null, signals: local, workDir: "/work" });
    const instructions = turn.runOptions.systemPromptOverlay ?? "";
    assert.match(instructions, /through MCP:.*search_tools.*describe_tool.*execute_delegated_tool/);
    assert.doesNotMatch(instructions, /`(?:jini|tovu-desktop)` MCP server/);
  }
});

test("the platform login reader returns a filtered login environment for a local grant", async () => {
  const access = await readAccess({
    addressee: null,
    hostEnv: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: os.homedir(), SHELL: "/bin/sh" },
  }, { readFullCliAccess: async () => true });
  assert.equal(access.nativeToolAccess, true);
  assert.ok(access.parityEnv && Object.keys(access.parityEnv).every(key => !key.startsWith("TOVU_") && !key.startsWith("JINI_")));
});

test("passes native session refs for Codex and Claude without replaying history", async () => {
  const policy = bindDesktopTurnPolicy({ hostEnv: {}, resolveSignals: () => local, readLoginShellEnvironment: async () => ({}) });
  for (const agentId of ["codex", "claude"]) {
    const scope = policy.snapshotScope({ scope: { addressee: null, resumeSessionId: "native-thread" } });
    const input = { agentId, prompt: "Newest question only" };
    const turn = await policy.plan({ runId: "r", input, scope, signals: local, workDir: "/work" });
    assert.equal(turn.runOptions.resumeSessionId, "native-thread");
    assert.equal(turn.prompt, input.prompt);
  }
});

test("the session lookup keys the same resolved cwd the host will actually launch in", async () => {
  let enabled = true;
  const policy = bindDesktopTurnPolicy({
    hostEnv: {}, resolveSignals: () => local, readFullCliAccess: async () => enabled,
    readLoginShellEnvironment: async () => ({}),
  });
  const bound = await policy.prepareScope({ scope: { addressee: { siteDir: "/site", name: "Site" } }, agentId: "codex", workDir: "/work" });
  assert.equal(bound.cwd, "/site");
  enabled = false;
  const scope = policy.snapshotScope({ scope: bound.scope });
  const plan = await policy.plan({ runId: "r", input: { agentId: "codex", prompt: "Hi" }, scope, workDir: "/work", signals: local });
  assert.equal(plan.cwd, bound.cwd);
  assert.equal(plan.runOptions.nativeToolAccess, true);
});

test("the saved switches shape the run's settings fields the way a site chat run's do", async () => {
  const addressee = { siteDir: "/site", name: "Site" };
  let saved = assistantCliPermissions({ enabled: true, capabilities: { userSettings: false, shell: false } });
  const policy = bindDesktopTurnPolicy({
    hostEnv: { HOME: "/home/op" }, resolveSignals: () => local, readFullCliAccess: async () => saved,
    readLoginShellEnvironment: async () => ({}), fileExists: () => false,
  });
  const plan = () => policy.plan({ runId: "r", input: { agentId: "claude", prompt: "Hi" }, scope: { addressee }, workDir: "/work", signals: local });
  const off = (await plan()).runOptions;
  assert.deepEqual(off.settingSources, []);
  assert.equal(off.settings, '{"autoMemoryEnabled":false}');
  assert.equal(off.nativeCapabilities?.shell, false);
  saved = assistantCliPermissions({ enabled: true });
  const on = (await plan()).runOptions;
  assert.equal("settingSources" in on, false);
  assert.equal(on.settings, '{"autoMemoryEnabled":false}');
  assert.equal(on.nativeCapabilities?.shell, true);
});
