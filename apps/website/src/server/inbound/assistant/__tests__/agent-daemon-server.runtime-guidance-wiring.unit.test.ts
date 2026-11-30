import { buildAssistantFilesystemNotices } from "../assistant-filesystem-notices.js";
import { tmpdir } from "node:os";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";

import { buildAssistantSubagentsOverlay, buildBaseSystemOverlay } from "../assistant-system-overlay.js";
import { CLAUDE_IN_CHROME_ALLOWED_TOOLS, CLAUDE_IN_CHROME_GUIDANCE, PREFER_SUBAGENTS_GUIDANCE, SHORT_REPLY_GUIDANCE, DETAILED_REPLY_GUIDANCE, buildAssistantRuntimeGuidance, type AssistantRuntimeGuidanceInput } from "../assistant-runtime-guidance.js";
import { createScopeBridge, createScopePromptAugmenter, createScopeRuntime } from "../agent-daemon-scope-runtime.js";
import { createToolRegistry } from "@jini-ai/core";
import { agentCapabilities, getAgentDef } from "@jini-ai/agent-runtime";
import type { AgentExecutorRunInput } from "@jini-ai/daemon";
import { statementsFor, captureDaemonRun, daemonInitializer, evaluateDaemonExpression } from "./helpers/daemon-source.js";

/**
 * @file Wiring proof for the per-person runtime preferences: evaluates the daemon's real
 * `onStarted` and `assistantPromptAugmenter` source (see `helpers/daemon-source.ts` for why the
 * entry script is read rather than imported) and checks that the fresh `core.interface` read at
 * launch reaches the synchronous system overlay of that same run, and only that run.
 */

type Overlay = { systemOverlay(input: { agentId: string; turnIndex: number }): string };

test("custom instructions append to the scope's live runtime guidance and clearing them restores the base overlay", () => {
  const assistantRuntimeGuidanceContext = new AsyncLocalStorage<AssistantRuntimeGuidanceInput>();
  const assistantNativeToolsContext = new AsyncLocalStorage<boolean>();
  const assistantCliCapabilitiesContext = new AsyncLocalStorage<ReturnType<typeof assistantCliPermissions>["capabilities"]>();
  let custom: string | null = null;
  const augmenter = createScopePromptAugmenter({
    getAgentDef, bashProhibitionEnabled: false, assistantRuntimeGuidanceContext, assistantNativeToolsContext,
    assistantCliCapabilitiesContext, customInstructionsCache: { readOverlay: () => custom },
  });
  const input = { agentId: "codex", turnIndex: 0 };
  const base = augmenter.systemOverlay?.(input) ?? "";
  assert.match(base, /When `check_messages` is available/);
  assert.doesNotMatch(base, /Lead with the result in 1–3 lines/);
  custom = "Always use the site style guide.";
  const overlay = assistantRuntimeGuidanceContext.run({ preferSubagents: false, claudeInChrome: false, replyLength: "short" },
    () => augmenter.systemOverlay?.(input) ?? "");
  assert.match(overlay, /When `check_messages` is available/);
  assert.match(overlay, /Lead with the result in 1–3 lines/);
  assert.ok(overlay.endsWith("\n\nAlways use the site style guide."));
  custom = null;
  assert.equal(augmenter.systemOverlay?.(input), base);
});

test("bridge startup gives admitted theme files priority without adding unadmitted tool definitions", () => {
  const registry = createToolRegistry({});
  const visibleRegistry = createToolRegistry({});
  const tool = (id: string) => ({ descriptor: { id, readOnly: true }, handler: async () => ({}), policy: { authorize: () => "allow" as const } });
  registry.register(tool("theme_write_file"));
  for (const id of ["other_tool", "theme_read_file", "second_tool", "theme_list_files"]) visibleRegistry.register(tool(id));
  const bridge = createScopeBridge({ daemonUrl: "http://127.0.0.1:4319", env: {}, registry, visibleRegistry, mintRunCredential: () => "fixture" });
  assert.deepEqual(bridge.startupToolIds({ runId: "run-7" }), ["theme_list_files", "theme_read_file", "other_tool", "second_tool"]);
  assert.deepEqual(bridge.diagnosticToolIds(), ["theme_write_file"]);
});

test("bridge publication reads the live visible catalog on each launch and mints for the requested run", () => {
  const registry = createToolRegistry({});
  const visibleRegistry = createToolRegistry({});
  const minted: string[] = [];
  const bridge = createScopeBridge({ daemonUrl: "http://127.0.0.1:4319/s/site-a", env: {}, registry, visibleRegistry,
    mintRunCredential: runId => { minted.push(runId); return `private-${runId}`; } });
  assert.deepEqual(bridge.startupToolIds({ runId: "first" }), []);
  for (const id of ["ordinary", "theme_write_file", "theme_edit_file", "theme_read_file", "theme_list_files"]) {
    visibleRegistry.register({ descriptor: { id, readOnly: true }, handler: async () => ({}), policy: { authorize: () => "allow" } });
  }
  registry.register({ descriptor: { id: "local_only", readOnly: true }, handler: async () => ({}), policy: { authorize: () => "allow" } });
  assert.deepEqual(bridge.startupToolIds({ runId: "second" }), ["theme_list_files", "theme_read_file", "theme_edit_file", "theme_write_file", "ordinary"]);
  assert.deepEqual(bridge.diagnosticToolIds(), ["local_only"]);
  assert.equal(bridge.toolApprovalOwner, "host");
  assert.equal(bridge.daemonUrl, "http://127.0.0.1:4319/s/site-a");
  if (typeof bridge.credential !== "function") assert.fail("the bridge requires a per-run credential factory");
  assert.equal(bridge.credential({ runId: "first" }), "private-first");
  assert.equal(bridge.credential({ runId: "second" }), "private-second");
  assert.deepEqual(minted, ["first", "second"]);
});

test("the prompt augmenter preserves user bytes and unknown agents receive no message-relay promise", async () => {
  const lookups: { id: string }[] = [];
  const augmenter = createScopePromptAugmenter({
    getAgentDef: input => { lookups.push(input); return null; }, bashProhibitionEnabled: false,
    assistantRuntimeGuidanceContext: new AsyncLocalStorage<AssistantRuntimeGuidanceInput>(),
    assistantNativeToolsContext: new AsyncLocalStorage<boolean>(),
    assistantCliCapabilitiesContext: new AsyncLocalStorage<ReturnType<typeof assistantCliPermissions>["capabilities"]>(),
    customInstructionsCache: { readOverlay: () => null },
  });
  assert.deepEqual(augmenter.contextKinds(), []);
  const prompt = "  Keep résumé bytes\n\nUSER_REQUEST  ";
  assert.equal(await augmenter.augmentUserRequest({ basePrompt: prompt, selection: { items: [] }, agentId: "unknown", hasPriorAssistantTurn: true }), prompt);
  const overlay = augmenter.systemOverlay?.({ agentId: "unknown", turnIndex: 3 });
  assert.equal(typeof overlay, "string");
  assert.match(overlay ?? "", /Native agents\/subagents\/Task are unavailable for this chat\./);
  assert.match(overlay ?? "", /Bash is unavailable because it is disabled for this assistant\./);
  assert.doesNotMatch(overlay ?? "", /When `check_messages` is available/);
  assert.deepEqual(lookups, [{ id: "unknown" }]);
});

test("scope runtime adopts its site credential before snapshotting the CLI environment and warns once for stale selections", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const env: NodeJS.ProcessEnv = { PATH: "", TOVU_TOOL_EXEC_TOKEN: "site-only-secret" };
  const holder: NodeJS.ProcessEnv = {};
  const scope = createScopeRuntime({ env, toolExecTokenHolder: holder });
  try {
    assert.equal(scope.siteToolToken, "site-only-secret");
    assert.equal(holder.TOVU_TOOL_EXEC_TOKEN, "site-only-secret");
    assert.equal(env.TOVU_TOOL_EXEC_TOKEN, undefined);
    assert.equal(scope.assistantRuntime.hostEnv.TOVU_TOOL_EXEC_TOKEN, undefined);
    assert.equal(scope.resolveAssistantAgentId({}), "claude");
    assert.equal(scope.resolveAssistantAgentId({ agentId: "codex" }), "codex");
    assert.equal(scope.resolveAssistantAgentId({ agentId: "retired-test-cli" }), "claude");
    assert.equal(scope.resolveAssistantAgentId({ agentId: "another-retired-cli" }), "claude");
    assert.deepEqual(warnings.mock.calls.map(call => call.arguments),
      [['[agent-daemon] unknown agent "retired-test-cli"; using default "claude"']]);
  } finally { await scope.assistantInventory.dispose({}); }
});

for (const [label, env, expected] of [
  ["local development", {}, "bypass"],
  ["local production", { TOVU_RUNTIME_MODE: "production" }, "restricted"],
  ["an explicit local restriction", { TOVU_AGENT_PERMISSION_MODE: "restricted" }, "restricted"],
  ["a hosted bypass request", { TOVU_HOSTED: "1", TOVU_AGENT_PERMISSION_MODE: "bypass" }, "restricted"],
] as const) {
  test(`scope permission mode follows its injected environment for ${label}`, async () => {
    const scope = createScopeRuntime({ env: { ...env, PATH: "", TOVU_TOOL_EXEC_TOKEN: "site-only-secret" }, toolExecTokenHolder: {} });
    try { assert.equal(scope.resolvePermissionMode(), expected); }
    finally { await scope.assistantInventory.dispose({}); }
  });
}

async function launchOverlay({ enabled, agentId, preferSubagents, useClaudeInChrome = false, replyLength = "normal", owner = "daemon-test-principal", chromeProbed = true }: { enabled: boolean; agentId: string; preferSubagents: unknown; useClaudeInChrome?: boolean; replyLength?: unknown; owner?: string; chromeProbed?: boolean }) {
  const stored: Record<string, unknown> = { preferSubagents, useClaudeInChrome, replyLength };
  const assistantRuntimeGuidanceContext = new AsyncLocalStorage();
  const assistantCliCapabilitiesContext = new AsyncLocalStorage<ReturnType<typeof assistantCliPermissions>["capabilities"]>();
  const augmenter = evaluateDaemonExpression<Overlay>(daemonInitializer("assistantPromptAugmenter", statementsFor("agent-daemon-scope-runtime.ts", "createScopePromptAugmenter")), {
    getAgentDef, buildAssistantFilesystemNotices, buildBaseSystemOverlay, buildAssistantSubagentsOverlay, assistantCliPermissions, buildAssistantRuntimeGuidance, assistantRuntimeGuidanceContext,
    assistantCliCapabilitiesContext, assistantNativeToolsContext: new AsyncLocalStorage<boolean>(),
    bashProhibitionEnabled: false, customInstructionsCache: { readOverlay: () => null },
  });
  const reads: unknown[] = [];
  let overlay = "";
  let launched: AgentExecutorRunInput | undefined;
  let launchedAgentId = "";
  await captureDaemonRun({ prompt: "Port this theme" }, { request: { agentId }, bindings: {
    routeDeps: {
      ownerPrincipalId: Promise.resolve(owner), siteBinding: { dir: tmpdir() }, workspaceId: "ws",
      toolAttemptAuditSink: { append: async () => {} }, settingsRepo: {}, siteTitleReady: Promise.resolve(),
      getEffective: async ({ deps: _deps, ...input }: { deps: unknown; key: string }) => { reads.push(input); return { value: stored[input.key], sourceLayer: "user", defVersion: 1 }; },
    },
    assistantRuntimeGuidanceContext, assistantCliCapabilitiesContext, probeAssistantChrome: async () => chromeProbed,
    readAssistantCliPermissions: async () => assistantCliPermissions({ enabled }),
    agentExecutor: { run: async (required: AgentExecutorRunInput, optional: Partial<AgentExecutorRunInput> = {}) => {
      launchedAgentId = required.agentId;
      launched = { ...required, ...optional };
      await Promise.resolve();
      overlay = augmenter.systemOverlay({ agentId, turnIndex: 0 });
      throw new Error("captured launch without starting a process");
    } },
  }, lifecycle: { waitForTerminal: () => new Promise(() => {}), stream: async () => ({ kind: "ok" }) } })
    .catch(error => assert.match(error.message, /captured launch/));
  assert.equal(launchedAgentId, agentId);
  return { overlay, reads, launched: launched! };
}

test("the launch reads preferSubagents fresh for the launching person", async () => {
  const { reads } = await launchOverlay({ enabled: true, agentId: "claude", preferSubagents: true });
  const scopeContext = { workspaceId: "ws", principalId: "daemon-test-principal" };
  assert.deepEqual(reads, [
    { namespace: "core.interface", key: "preferSubagents", scopeContext },
    { namespace: "core.interface", key: "useClaudeInChrome", scopeContext },
    { namespace: "core.interface", key: "replyLength", scopeContext },
  ]);
});

test("the real overlay enables message relay guidance for Codex and excludes native Claude input", async () => {
  for (const agentId of ["codex", "claude"]) {
    const { overlay } = await launchOverlay({ enabled: true, agentId, preferSubagents: false });
    assert.equal(overlay.includes("When `check_messages` is available"), agentId === "codex");
  }
});

test("the real overlay excludes engines without an injected MCP bridge", () => {
  const augmenter = evaluateDaemonExpression<Overlay>(daemonInitializer("assistantPromptAugmenter", statementsFor("agent-daemon-scope-runtime.ts", "createScopePromptAugmenter")), {
    getAgentDef: () => ({ ...getAgentDef({ id: "codex" }), externalMcpInjection: undefined }),
    buildAssistantFilesystemNotices, buildBaseSystemOverlay, buildAssistantSubagentsOverlay, assistantCliPermissions, buildAssistantRuntimeGuidance,
    assistantRuntimeGuidanceContext: new AsyncLocalStorage(), assistantCliCapabilitiesContext: new AsyncLocalStorage(),
    assistantNativeToolsContext: new AsyncLocalStorage(), bashProhibitionEnabled: false, customInstructionsCache: { readOverlay: () => null },
  });
  assert.equal(augmenter.systemOverlay({ agentId: "codex", turnIndex: 0 }).includes("When `check_messages` is available"), false);
});

test("ON + Claude Code + Task/Agent allowed: the run's overlay carries the delegation guidance", async () => {
  const { overlay } = await launchOverlay({ enabled: true, agentId: "claude", preferSubagents: true });
  assert.ok(overlay.includes(PREFER_SUBAGENTS_GUIDANCE));
});

test("OFF, a denied Task/Agent, or a runtime without native subagents: no delegation guidance", async () => {
  for (const input of [
    { enabled: true, agentId: "claude", preferSubagents: false },
    { enabled: false, agentId: "claude", preferSubagents: true },
    { enabled: true, agentId: "codex", preferSubagents: true },
  ]) {
    const { overlay } = await launchOverlay(input);
    assert.ok(overlay.length > 0, JSON.stringify(input));
    assert.equal(overlay.includes(PREFER_SUBAGENTS_GUIDANCE), false, JSON.stringify(input));
  }
});

test("Chrome OFF (default) on Claude Code: explicit --no-chrome, no Chrome tools allowed, no Chrome guidance", async () => {
  const { overlay, launched } = await launchOverlay({ enabled: true, agentId: "claude", preferSubagents: true });
  assert.equal(launched.chromeIntegration, false);
  assert.equal(launched.allowedTools, undefined);
  assert.equal(overlay.includes(CLAUDE_IN_CHROME_GUIDANCE), false);
});

test("Chrome ON for the owner: --chrome, the whole server allowed, guidance present, every deny kept", async () => {
  for (const enabled of [true, false]) {
    const { overlay, launched } = await launchOverlay({ enabled, agentId: "claude", preferSubagents: true, useClaudeInChrome: true });
    assert.equal(launched.chromeIntegration, true);
    assert.deepEqual(launched.allowedTools, CLAUDE_IN_CHROME_ALLOWED_TOOLS);
    assert.ok(overlay.includes(CLAUDE_IN_CHROME_GUIDANCE));
    // Locked runs keep Bash and the rest disabled; no deny names the Chrome server.
    assert.equal(launched.disallowedTools?.includes("Bash"), !enabled);
    assert.equal(launched.disallowedTools?.some(tool => tool.startsWith("mcp__")), false);
    agentCapabilities.set("claude", { chrome: true });
    try {
      const args = getAgentDef({ id: "claude" })!.buildArgs({ prompt: launched.prompt, imagePaths: [] }, { extraAllowedDirs: [], options: launched });
      assert.equal(args.at(-1), "--chrome");
      const allowed = args.indexOf("--allowedTools");
      assert.deepEqual(args.slice(allowed + 1, allowed + 3), ["mcp__claude-in-chrome", "mcp__claude-in-chrome__*"]);
    } finally { agentCapabilities.delete("claude"); }
  }
});

test("Chrome ON stays off for a non-owner, and is omitted for a runtime without Chrome support", async () => {
  const nonOwner = await launchOverlay({ enabled: false, agentId: "claude", preferSubagents: true, useClaudeInChrome: true, owner: "someone-else" });
  assert.equal(nonOwner.launched.chromeIntegration, false);
  assert.equal(nonOwner.overlay.includes(CLAUDE_IN_CHROME_GUIDANCE), false);
  const codex = await launchOverlay({ enabled: true, agentId: "codex", preferSubagents: true, useClaudeInChrome: true });
  assert.equal("chromeIntegration" in codex.launched, false);
  assert.equal(codex.launched.allowedTools, undefined);
});

test("Chrome ON for the owner on a CLI whose --help lacks --chrome: no flag, no Chrome tools, no Chrome guidance", async () => {
  const { overlay, launched } = await launchOverlay({ enabled: true, agentId: "claude", preferSubagents: true, useClaudeInChrome: true, chromeProbed: false });
  assert.equal("chromeIntegration" in launched, false);
  assert.equal(launched.allowedTools, undefined);
  assert.equal(overlay.includes(CLAUDE_IN_CHROME_GUIDANCE), false);
  const args = getAgentDef({ id: "claude" })!.buildArgs({ prompt: launched.prompt, imagePaths: [] }, { extraAllowedDirs: [], options: launched });
  assert.equal(args.some(arg => arg === "--chrome" || arg === "--no-chrome" || arg.startsWith("mcp__claude-in-chrome")), false);
});

test("reply length reaches each run's actual overlay without leaking into the next run", async () => {
  for (const agentId of ["claude", "codex"]) {
    const input = { enabled: false, agentId, preferSubagents: false };
    const normal = (await launchOverlay(input)).overlay;
    // Reply guidance precedes the new run-facts block; filesystem notices still come last.
    const notices = buildAssistantFilesystemNotices({ agentId, capabilities: assistantCliPermissions({ enabled: false }).capabilities }, {});
    assert.ok(normal.endsWith(notices));
    const factsIndex = normal.lastIndexOf("Tools provided here — this run's settings: ");
    assert.ok(factsIndex > 0, "the launch includes its run-bound facts before filesystem notices");
    const beforeFacts = normal.slice(0, factsIndex);
    const factsAndNotices = normal.slice(factsIndex);
    assert.equal((await launchOverlay({ ...input, replyLength: "short" })).overlay, `${beforeFacts}${SHORT_REPLY_GUIDANCE} ${factsAndNotices}`);
    assert.equal((await launchOverlay({ ...input, replyLength: "detailed" })).overlay, `${beforeFacts}${DETAILED_REPLY_GUIDANCE} ${factsAndNotices}`);
    assert.equal((await launchOverlay({ ...input, replyLength: "normal" })).overlay, normal);
    assert.equal((await launchOverlay({ ...input, replyLength: "invalid" })).overlay, normal);
  }
});
