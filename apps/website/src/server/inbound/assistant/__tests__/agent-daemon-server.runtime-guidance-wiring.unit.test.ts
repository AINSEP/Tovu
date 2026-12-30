import { buildAssistantFilesystemNotices } from "../assistant-filesystem-notices.js";
import { tmpdir } from "node:os";
import { assistantCliPermissions } from "@tovu/contracts/assistant-native-fallbacks";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import test from "node:test";

import { buildAssistantSubagentsOverlay, buildBaseSystemOverlay } from "../assistant-system-overlay.js";
import { CLAUDE_IN_CHROME_ALLOWED_TOOLS, CLAUDE_IN_CHROME_GUIDANCE, SHORT_REPLY_GUIDANCE, DETAILED_REPLY_GUIDANCE, buildAssistantRuntimeGuidance, type AssistantRuntimeGuidanceInput } from "../assistant-runtime-guidance.js";
import { createScopeBridge, createScopePromptAugmenter } from "../agent-daemon-scope-runtime.js";
import { createToolRegistry } from "@jini-ai/core";
import { agentCapabilities, getAgentDef, MULTIPLE_AGENTS_GUIDANCE } from "@jini-ai/agent-runtime";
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
    getAgentDef: ({ id }) => getAgentDef({ id }), bashProhibitionEnabled: false, assistantRuntimeGuidanceContext, assistantNativeToolsContext,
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

test('an unknown agent retains the site protocol without advertising an unavailable message relay', () => {
  const augmenter = createScopePromptAugmenter({
    getAgentDef: () => null, bashProhibitionEnabled: false,
    assistantRuntimeGuidanceContext: new AsyncLocalStorage<AssistantRuntimeGuidanceInput>(),
    assistantNativeToolsContext: new AsyncLocalStorage<boolean>(),
    assistantCliCapabilitiesContext: new AsyncLocalStorage<ReturnType<typeof assistantCliPermissions>['capabilities']>(),
    customInstructionsCache: { readOverlay: () => 'Use the project glossary.' },
  });
  const overlay = augmenter.systemOverlay?.({ agentId: 'removed-agent', turnIndex: 0 });
  assert.equal(typeof overlay, 'string');
  assert.match(overlay!, /You are answering a live administrator's request through Tovu's own admin chat assistant/);
  assert.equal(overlay!.includes('When `check_messages` is available'), false);
  assert.equal(overlay!.endsWith('\n\nUse the project glossary.'), true);
});

test("bridge startup gives admitted theme files priority without adding unadmitted tool definitions", () => {
  const registry = createToolRegistry({});
  const visibleRegistry = createToolRegistry({});
  const tool = (id: string) => ({ descriptor: { id, readOnly: true }, handler: async () => ({}), policy: { authorize: () => "allow" as const } });
  registry.register(tool("theme_write_file"));
  for (const id of ["other_tool", "theme_read_file", "second_tool", "theme_list_files"]) visibleRegistry.register(tool(id));
  const bridge = createScopeBridge({ daemonUrl: "http://127.0.0.1:4319", env: {}, registry, visibleRegistry, frontendControl: { toolRegistrations: [], advertisesTool: () => false }, mintRunCredential: () => "fixture" });
  assert.deepEqual(bridge.startupToolIds({ runId: "run-7" }), ["theme_list_files", "theme_read_file", "other_tool", "second_tool"]);
  assert.deepEqual(bridge.diagnosticToolIds(), ["theme_write_file"]);
});

async function launchOverlay({ enabled, agentId, preferSubagents, useClaudeInChrome = false, replyLength = "normal", owner = "daemon-test-principal", chromeProbed = true, readPlaybook }: { enabled: boolean; agentId: string; preferSubagents: unknown; useClaudeInChrome?: boolean; replyLength?: unknown; owner?: string; chromeProbed?: boolean; readPlaybook?: () => Promise<string> }) {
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
  const launched = await captureDaemonRun({ prompt: "Port this theme" }, {
    request: { agentId },
    observeLaunch: async () => {
      await Promise.resolve();
      overlay = augmenter.systemOverlay({ agentId, turnIndex: 0 });
    },
    bindings: {
      routeDeps: {
        ownerPrincipalId: Promise.resolve(owner), siteBinding: { dir: tmpdir() }, workspaceId: "ws",
        toolAttemptAuditSink: { append: async () => {} }, settingsRepo: {}, siteTitleReady: Promise.resolve(), ...(readPlaybook ? { readPlaybook } : {}),
        getEffective: async ({ deps: _deps, ...input }: { deps: unknown; key: string }) => { reads.push(input); return { value: stored[input.key], sourceLayer: "user", defVersion: 1 }; },
      },
      assistantRuntimeGuidanceContext, assistantCliCapabilitiesContext, probeAssistantChrome: async () => chromeProbed,
      readAssistantCliPermissions: async () => assistantCliPermissions({ enabled }),
    },
    lifecycle: { waitForTerminal: () => new Promise(() => {}), stream: async () => ({ kind: "ok" }) },
  });
  assert.equal(launched.agentId, agentId);
  return { overlay, reads, launched };
}

test("the launch reads preferSubagents fresh for the launching person", async () => {
  const { reads } = await launchOverlay({ enabled: true, agentId: "claude", preferSubagents: true });
  const scopeContext = { workspaceId: "ws", principalId: "daemon-test-principal" };
  assert.deepEqual(reads, [
    { namespace: "core.assistant-live-chats", key: "always_on", scopeContext: { workspaceId: "ws" } },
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
  assert.ok(overlay.includes(MULTIPLE_AGENTS_GUIDANCE));
});

test("OFF, a denied Task/Agent, or a runtime without native subagents: no delegation guidance", async () => {
  for (const input of [
    { enabled: true, agentId: "claude", preferSubagents: false },
    { enabled: false, agentId: "claude", preferSubagents: true },
    { enabled: true, agentId: "codex", preferSubagents: true },
  ]) {
    const { overlay } = await launchOverlay(input);
    assert.ok(overlay.length > 0, JSON.stringify(input));
    assert.equal(overlay.includes(MULTIPLE_AGENTS_GUIDANCE), false, JSON.stringify(input));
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
    const normal = (await launchOverlay({ ...input, replyLength: "normal" })).overlay;
    // Reply guidance precedes the new run-facts block; filesystem notices still come last.
    const notices = buildAssistantFilesystemNotices({ agentId, capabilities: assistantCliPermissions({ enabled: false }).capabilities }, {});
    assert.ok(normal.endsWith(notices));
    const factsIndex = normal.lastIndexOf("Tools provided here — this run's settings: ");
    assert.ok(factsIndex > 0, "the launch includes its run-bound facts before filesystem notices");
    const beforeFacts = normal.slice(0, factsIndex);
    const factsAndNotices = normal.slice(factsIndex);
    const short = `${beforeFacts}${SHORT_REPLY_GUIDANCE} ${factsAndNotices}`;
    assert.equal((await launchOverlay({ ...input, replyLength: "short" })).overlay, short);
    assert.equal((await launchOverlay({ ...input, replyLength: "detailed" })).overlay, `${beforeFacts}${DETAILED_REPLY_GUIDANCE} ${factsAndNotices}`);
    // Short is the default: an unset or unknown stored value launches exactly like it.
    assert.equal((await launchOverlay({ ...input, replyLength: null })).overlay, short);
    assert.equal((await launchOverlay({ ...input, replyLength: "invalid" })).overlay, short);
  }
});

test("the site's playbook reaches each runtime's real system overlay exactly once and stays within the argv budget", async () => {
  // About the size of the real how-tovu-works body (≈6 KB).
  const body = "PLAYBOOK_BEGIN\n" + "Use Tovu tools first. ".repeat(270) + "\nPLAYBOOK_END";
  let reads = 0;
  // Antigravity cannot launch in this fixture (its tool access needs an owner consent card), and its
  // overlay is built by the same augmenter; the 30,000-byte argv check below is its Windows budget.
  for (const agentId of ["claude", "codex"]) {
    const { overlay, launched } = await launchOverlay({ enabled: false, agentId, preferSubagents: false, readPlaybook: async () => { reads += 1; return body; } });
    assert.equal(overlay.split(body).length - 1, 1, agentId);
    assert.equal(launched.prompt.includes(body), false, agentId);
    // Argv-bound runtimes carry the overlay in the prompt argument; Windows allows 30,000 bytes.
    assert.ok(Buffer.byteLength(overlay + launched.prompt) <= 30_000, `${agentId}: ${Buffer.byteLength(overlay + launched.prompt)} bytes`);
  }
  assert.equal(reads, 2);
});
