import assert from "node:assert/strict";
import test from "node:test";

import { ASSISTANT_DISALLOWED_TOOLS, TOOLS_FIRST_RULE, assistantCliPermissions, fullCliEnvLock, isHostedAssistantRuntime, resolveAssistantCliPermissions, resolveAssistantDisallowedTools, resolveAssistantNativeFallbacks, resolveFullCliAccess } from "../assistant-native-fallbacks.js";
import { ASSISTANT_CLI_CAPABILITIES, ASSISTANT_CLI_PERMISSIONS_KEY, ASSISTANT_SUBAGENTS_KEY, ASSISTANT_SUBAGENTS_NAMESPACE, ASSISTANT_SUBAGENTS_WRITE_REASON, CLI_CAPABILITY_KEYS } from "../assistant-subagents-policy.js";
import { evaluateHostSignals, selectCoreHostSignalDeclaration, type HostSignalDeclaration } from "../host-signals.js";

const legacy: HostSignalDeclaration = {
  signals: [
    { env: "FLY_APP_NAME", label: "Fly.io (FLY_APP_NAME)", facts: { nativeToolsRestricted: true, trustProxyHops: 1, hosted: true } },
    { env: "FLY_MACHINE_ID", facts: { nativeToolsRestricted: true } },
    { env: "FLY_ALLOC_ID", facts: { nativeToolsRestricted: true } },
  ],
};
const additional = { env: "EDGE_PROXY", label: "Edge", facts: { trustProxyHops: 2 } } as const;

test("host declarations cannot replace the security fallback with incomplete, altered, or duplicate signals", () => {
  const extended = { signals: [additional, ...legacy.signals] };
  assert.equal(selectCoreHostSignalDeclaration({ declaration: extended }), extended);
  const [app, machine, alloc] = legacy.signals;
  for (const declaration of [undefined, { signals: [app, machine] }, { signals: [...legacy.signals, alloc] },
    { signals: [{ ...app, label: "Different" }, machine, alloc] },
    { signals: [{ ...app, facts: { ...app.facts, trustProxyHops: 2 } }, machine, alloc] },
    { signals: [{ ...machine, facts: { hosted: true, nativeToolsRestricted: true } }, app, alloc] }]) {
    assert.deepEqual(selectCoreHostSignalDeclaration({ declaration }), {
      ...legacy, deploymentAdvice: "Set TOVU_RUNTIME_MODE=production (fly.toml and docker-compose.yml already do).",
    });
  }
});

test("signals retain legacy env truthiness, distinguish restrictions from hosting, and suppress conflicting proxy hops", () => {
  assert.deepEqual(evaluateHostSignals({ env: { FLY_MACHINE_ID: "0", FLY_APP_NAME: "" }, declaration: legacy }),
    { hosted: false, nativeToolsRestricted: true, trustProxyHops: undefined, labels: [] });
  const declaration = { signals: [...legacy.signals, additional], deploymentAdvice: "Check your edge." };
  const app = { hosted: true, nativeToolsRestricted: true, trustProxyHops: 1, labels: ["Fly.io (FLY_APP_NAME)"], deploymentAdvice: "Check your edge." };
  assert.deepEqual(evaluateHostSignals({ env: { FLY_APP_NAME: " " }, declaration }), app);
  assert.deepEqual(evaluateHostSignals({ env: { FLY_APP_NAME: "site", EDGE_PROXY: "enabled" }, declaration }),
    { ...app, trustProxyHops: undefined, labels: ["Fly.io (FLY_APP_NAME)", "Edge"] });
  assert.deepEqual(evaluateHostSignals({ env: {}, declaration: legacy }),
    { hosted: false, nativeToolsRestricted: false, trustProxyHops: undefined, labels: [] });
});

test("native CLI grants require an owner, a local runtime and no machine lock", () => {
  for (const env of [{ TOVU_RUNTIME_MODE: "production" }, { TOVU_HOSTED: "1" }, { TOVU_HOSTED: "true" },
    { FLY_ALLOC_ID: "alloc" }, { TOVU_PUBLIC_URL: "https://my-site.tovu.dev:8443/blog" }]) {
    assert.equal(isHostedAssistantRuntime({ env }), true);
    assert.equal(resolveFullCliAccess({ isOwner: true, setting: true, env }), false);
  }
  const local = { TOVU_PUBLIC_URL: "https://tovu.dev.example.test/blog" };
  assert.equal(resolveFullCliAccess({ isOwner: true, env: local }), true);
  assert.equal(resolveFullCliAccess({ isOwner: false, env: local, setting: true }), false);
  assert.equal(resolveFullCliAccess({ isOwner: true, env: local, setting: false }), false);
  assert.equal(resolveFullCliAccess({ isOwner: true, env: local }, {
    hostSignals: { hosted: false, nativeToolsRestricted: true, labels: ["Edge"] },
  }), false);
  for (const [env, key] of [
    [{ TOVU_AGENT_PERMISSION_MODE: "restricted", TOVU_AGENT_FORBID_BASH: "1" }, "TOVU_AGENT_PERMISSION_MODE"],
    [{ TOVU_AGENT_FORBID_BASH: "1", TOVU_AGENT_FULL_CLI_ACCESS: "0" }, "TOVU_AGENT_FORBID_BASH"],
    [{ TOVU_AGENT_FULL_CLI_ACCESS: "0", TOVU_AGENT_NATIVE_FALLBACKS: "false" }, "TOVU_AGENT_FULL_CLI_ACCESS"],
    [{ TOVU_AGENT_NATIVE_FALLBACKS: "false" }, "TOVU_AGENT_NATIVE_FALLBACKS"],
  ] as const) {
    assert.equal(fullCliEnvLock({ env }), key);
    assert.equal(resolveFullCliAccess({ isOwner: true, env }), false, key);
  }
});

test("per-agent capability choices do not leak to other agents or bypass the hosted grant gate", () => {
  const byAgent = { reviewer: { enabled: true, capabilities: { shell: false, web: true } } };
  // A personal MCP value saved before 2026-12-30 reads as off everywhere.
  const defaults = { shell: false, fileWrite: false, userMcp: false, subagents: false, userSettings: false, web: false, workflows: false, loginEnvironment: false };
  const settings = assistantCliPermissions({ enabled: false, capabilities: { userMcp: true }, byAgent });
  assert.deepEqual(settings, { enabled: false, capabilities: defaults, byAgent });
  assert.deepEqual(resolveAssistantCliPermissions({ isOwner: true, env: {}, settings, agentId: "reviewer" }),
    { enabled: true, capabilities: { ...defaults, web: true }, byAgent });
  assert.deepEqual(resolveAssistantCliPermissions({ isOwner: true, env: {}, settings }), settings);
  assert.deepEqual(resolveAssistantCliPermissions({ isOwner: true, env: {}, settings, agentId: "writer" }), settings);
  assert.deepEqual(resolveAssistantCliPermissions({ isOwner: true, env: { TOVU_HOSTED: "1" }, settings, agentId: "reviewer" }),
    { enabled: false, capabilities: defaults });
});

test("a granted projection without per-agent choices adds no byAgent key, only the projected capabilities", () => {
  const defaults = { shell: false, fileWrite: false, userMcp: false, subagents: false, userSettings: false, web: true, workflows: false, loginEnvironment: false };
  const settings = assistantCliPermissions({ enabled: false, capabilities: { web: true } });
  const resolved = resolveAssistantCliPermissions({ isOwner: true, env: {}, settings, agentId: "reviewer" });
  assert.deepEqual(resolved, { enabled: false, capabilities: defaults });
  assert.deepEqual(Object.keys(resolved).sort(), ["capabilities", "enabled"]);
});

test("only an explicit native grant removes tool denies, and protected read paths remain denied", () => {
  const paths = ["Read(//**/.tovu/**)", "Read(~/.tovu/**)", "Read(//**/*-key*.hex)", "Read(//proc/**)"];
  assert.deepEqual(resolveAssistantDisallowedTools({ nativeToolAccess: true }), paths);
  const denied = resolveAssistantDisallowedTools({ agentId: "reviewer", subagentsEnabled: true });
  for (const tool of ["Bash", "Edit", "Agent", "Task", "Workflow", ...paths]) assert.ok(denied.includes(tool), tool);
});

test("the Full CLI settings catalog maps each unique capability to display copy and keeps persisted setting keys", () => {
  const projected = assistantCliPermissions({ enabled: true }).capabilities;
  assert.deepEqual([ASSISTANT_SUBAGENTS_NAMESPACE, ASSISTANT_SUBAGENTS_KEY, ASSISTANT_CLI_PERMISSIONS_KEY],
    ["core.assistant-full-cli", "enabled", "permissions"]);
  // Personal MCP servers stay in the snapshot, always off, because the CLI runtime reads a missing value as on.
  assert.deepEqual(CLI_CAPABILITY_KEYS, ["shell", "fileWrite", "subagents", "userSettings", "web", "workflows", "loginEnvironment", "userMcp"]);
  assert.deepEqual(Object.keys(projected), CLI_CAPABILITY_KEYS);
  assert.equal(projected.userMcp, false);
  for (const { key, label, description } of ASSISTANT_CLI_CAPABILITIES) {
    assert.equal(projected[key], true, key);
    assert.notEqual(label.trim(), "", key);
    assert.notEqual(description.trim(), "", key);
  }
});

test("permission snapshots default every owner capability from the master, keep personal MCP servers off, and remain independent across calls", () => {
  const disabled = {
    enabled: false,
    capabilities: { shell: false, fileWrite: false, userMcp: false, subagents: false, userSettings: false, web: false, workflows: false, loginEnvironment: false },
  };
  assert.deepEqual(assistantCliPermissions({ enabled: false }), disabled);
  const first = assistantCliPermissions({ enabled: true });
  first.capabilities.shell = false;
  first.capabilities.userMcp = false;
  const next = assistantCliPermissions({ enabled: true });
  assert.deepEqual(next, {
    enabled: true,
    capabilities: { shell: true, fileWrite: true, userMcp: false, subagents: true, userSettings: true, web: true, workflows: true, loginEnvironment: true },
  });
  assert.deepEqual(assistantCliPermissions({ enabled: false }), disabled);
});

test("explicit capability choices override the master without modifying the supplied choices", () => {
  const capabilities = Object.freeze({ shell: false, userMcp: false, web: true });
  const required = Object.freeze({ enabled: true, capabilities });
  assert.deepEqual(assistantCliPermissions(required), {
    enabled: true,
    capabilities: { shell: false, fileWrite: true, userMcp: false, subagents: true, userSettings: true, web: true, workflows: true, loginEnvironment: true },
  });
  assert.deepEqual(capabilities, { shell: false, userMcp: false, web: true });
});

test("each explicit machine lock independently denies a local owner grant", () => {
  const locks = [
    ["TOVU_AGENT_PERMISSION_MODE", "restricted"],
    ["TOVU_AGENT_FORBID_BASH", "1"],
    ["TOVU_AGENT_FULL_CLI_ACCESS", "0"],
    ["TOVU_AGENT_FULL_CLI_ACCESS", "false"],
    ["TOVU_AGENT_NATIVE_FALLBACKS", "0"],
    ["TOVU_AGENT_NATIVE_FALLBACKS", "false"],
  ] as const;
  assert.equal(fullCliEnvLock({ env: {} }), undefined);
  assert.equal(resolveFullCliAccess({ isOwner: true, setting: true, env: {} }), true);
  for (const [key, value] of locks) {
    const env = { [key]: value };
    assert.equal(fullCliEnvLock({ env }), key, `${key}=${value}`);
    assert.equal(resolveFullCliAccess({ isOwner: true, setting: true, env }), false, `${key}=${value}`);
  }
  const env = { TOVU_AGENT_FULL_CLI_ACCESS: "true", TOVU_AGENT_NATIVE_FALLBACKS: "1" };
  assert.equal(fullCliEnvLock({ env }), undefined);
  assert.equal(resolveFullCliAccess({ isOwner: true, setting: true, env }), true);
});

test("the legacy native-fallback alias preserves owner, setting, machine and injected host gates", () => {
  assert.equal(resolveAssistantNativeFallbacks, resolveFullCliAccess);
  assert.equal(resolveAssistantNativeFallbacks({ isOwner: true, env: {} }), true);
  assert.equal(resolveAssistantNativeFallbacks({ isOwner: false, setting: true, env: {} }), false);
  assert.equal(resolveAssistantNativeFallbacks({ isOwner: true, setting: false, env: {} }), false);
  assert.equal(resolveAssistantNativeFallbacks({ isOwner: true, env: { TOVU_AGENT_NATIVE_FALLBACKS: "0" } }), false);
  assert.equal(resolveAssistantNativeFallbacks({ isOwner: true, env: { TOVU_HOSTED: "1" } }), false);
  assert.equal(resolveAssistantNativeFallbacks({ isOwner: true, env: {} }, {
    hostSignals: { hosted: false, nativeToolsRestricted: true, labels: ["Restricted host"] },
  }), false);
});

test("hosted public URL matching respects scheme, host boundaries, case and optional ports", () => {
  const cases = [
    ["http://tovu.dev", true],
    ["https://tovu.dev/", true],
    ["HTTPS://SITE.TOVU.DEV:443/blog", true],
    ["https://tovu.dev.example.test/", false],
    ["https://nottovu.dev/", false],
    ["https://example.test/tovu.dev/", false],
    ["prefixhttps://tovu.dev/", false],
    ["ftp://tovu.dev/", false],
    ["", false],
  ] as const;
  for (const [url, expected] of cases) {
    const env = { TOVU_PUBLIC_URL: url };
    assert.equal(isHostedAssistantRuntime({ env }), expected, url);
    assert.equal(resolveFullCliAccess({ isOwner: true, env }), !expected, url);
  }
  assert.equal(isHostedAssistantRuntime({ env: {} }), false);
});

test("owner and machine gates discard persisted per-agent opt-ins before capability projection", () => {
  const settings = assistantCliPermissions({ enabled: true, byAgent: { reviewer: { enabled: true, capabilities: { shell: true } } } });
  const cases = [
    { isOwner: false, env: {} },
    { isOwner: true, env: { TOVU_AGENT_PERMISSION_MODE: "restricted" } },
    { isOwner: true, env: { TOVU_AGENT_FORBID_BASH: "1" } },
    { isOwner: true, env: { TOVU_AGENT_FULL_CLI_ACCESS: "false" } },
  ];
  for (const required of cases) {
    assert.deepEqual(resolveAssistantCliPermissions({ ...required, settings, agentId: "reviewer" }), {
      enabled: false,
      capabilities: { shell: false, fileWrite: false, userMcp: false, subagents: false, userSettings: false, web: false, workflows: false, loginEnvironment: false },
    });
  }
  assert.deepEqual(resolveAssistantCliPermissions({ isOwner: true, env: {}, settings, agentId: "reviewer" }), settings);
});

test("locked native tool policy denies every mutating and workflow tool regardless of legacy grants", () => {
  const denied = [
    "Bash", "Edit", "Write", "MultiEdit", "NotebookEdit", "BashOutput", "KillShell", "Task", "Agent",
    "CronCreate", "CronDelete", "CronList", "EnterWorktree", "ExitWorktree", "RemoteTrigger", "Workflow",
    "Read(//**/.tovu/**)", "Read(~/.tovu/**)", "Read(//**/*-key*.hex)", "Read(//proc/**)",
  ];
  assert.deepEqual(ASSISTANT_DISALLOWED_TOOLS, denied);
  assert.deepEqual(resolveAssistantDisallowedTools({}), denied);
  assert.deepEqual(resolveAssistantDisallowedTools({ nativeToolAccess: false, agentId: "reviewer", subagentsEnabled: true }), denied);
  assert.deepEqual(resolveAssistantDisallowedTools({ nativeToolAccess: true, agentId: "reviewer", subagentsEnabled: false }), [
    "Read(//**/.tovu/**)", "Read(~/.tovu/**)", "Read(//**/*-key*.hex)", "Read(//proc/**)",
  ]);
});

test("tools-first prompt requires discovery, auditable fallback queries and stopping after a permission refusal", () => {
  assert.match(TOOLS_FIRST_RULE, /Before any shell command or direct file read\/edit\/write of site files \(themes, content, config\), call search_tools describing the job; if no candidate fits, retry with different phrasing or a higher limit\./);
  assert.match(TOOLS_FIRST_RULE, /Only if those searches find no suitable Tovu tool may you use native fallbacks\./);
  assert.match(TOOLS_FIRST_RULE, /Include the queries you searched in <what you needed>\./);
  assert.match(TOOLS_FIRST_RULE, /After ONE "Operation not permitted" or permission refusal, do not retry the same kind of command, even with another shell, flags or path spelling\./);
  assert.match(TOOLS_FIRST_RULE, /Switch to the mapped tool; otherwise stop and tell the owner in one line:/);
  assert.match(TOOLS_FIRST_RULE, /page HTML\/localhost routes → fetch_published_page \(site path, never curl\)/);
  assert.match(TOOLS_FIRST_RULE, /literal paths inside granted roots, no paths computed at run time, no CLI spill-file reads\./);
  assert.match(TOOLS_FIRST_RULE, /Applies to every agent CLI\.$/);
});

test("Full CLI capability descriptions preserve what each owner-controlled setting grants and its limits", () => {
  assert.deepEqual(ASSISTANT_CLI_CAPABILITIES, [
    { key: "shell", label: "Bash/shell", description: "Run terminal commands such as git, npm or scripts." },
    { key: "fileWrite", label: "File edit/write", description: "Create and edit files with the CLI's file tools." },
    { key: "subagents", label: "Subagents/Task", description: "Hand parts of a task to other agents." },
    { key: "userSettings", label: "Your skills and settings", description: "Load your own CLI skills, settings, hooks and plugins." },
    { key: "web", label: "Web fetch/search", description: "Use the CLI's web fetch and web search." },
    { key: "workflows", label: "Workflows", description: "Use scheduled tasks, worktrees and remote workflows." },
    { key: "loginEnvironment", label: "Your shell environment", description: "Start runs with your login shell's PATH and environment." },
  ]);
});

test("Full CLI write refusal directs the owner to Admin AI Assistant settings", () => {
  assert.equal(ASSISTANT_SUBAGENTS_WRITE_REASON,
    "Only the owner can change Full CLI access through Admin AI Assistant settings.");
});
