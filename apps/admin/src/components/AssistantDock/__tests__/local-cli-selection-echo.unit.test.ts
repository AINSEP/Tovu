import { describe, expect, it } from "vitest";
import { isSelectionNormalizationEcho } from "@jini-ai/admin/shell/components/AssistantDock/local-cli-selection-echo";
import { PICKER_REASONING_OPTIONS } from "@jini-ai/agent-runtime/model-selection";
import { resolveChatPaneSelection } from "@jini-ai/chat/react";

// Parity cases: the helper over the chat library's REAL resolver, as ChatPane runs it. The
// resolver-independent rule (including "no inventory, no echo") is pinned beside the helper in
// Jini (`@jini-ai/admin` shell/components/AssistantDock/__tests__/local-cli-selection-echo.unit.test.ts).
// ChatPane normalizes to concrete model IDs; aliases and the retired Gemini CLI are excluded.
const agents = [
  { id: "claude", name: "Claude Code", models: [{ id: "claude-sonnet-4-5", label: "Sonnet" }, { id: "claude-opus-4-5", label: "Opus" }] },
  { id: "qoder", name: "Qoder", models: [{ id: "claude-sonnet-4-5", label: "Sonnet" }] },
  { id: "aider", name: "Aider", available: false },
];

describe("isSelectionNormalizationEcho", () => {
  it("is true for ChatPane's default-model fill-in of a model-less selection", () => {
    expect(isSelectionNormalizationEcho({ current: { agentId: "claude" }, incoming: { agentId: "claude", model: "claude-sonnet-4-5" }, agents, resolveChatPaneSelection })).toBe(true);
  });

  it("is true for the fallback from an unavailable agent", () => {
    expect(isSelectionNormalizationEcho({ current: { agentId: "aider" }, incoming: { agentId: "claude", model: "claude-sonnet-4-5" }, agents, resolveChatPaneSelection })).toBe(true);
  });

  it("is false for a different model than the resolved one", () => {
    expect(isSelectionNormalizationEcho({ current: { agentId: "claude" }, incoming: { agentId: "claude", model: "claude-opus-4-5" }, agents, resolveChatPaneSelection })).toBe(false);
  });

  it("is false for another available agent with the same default model", () => {
    expect(isSelectionNormalizationEcho({ current: { agentId: "claude" }, incoming: { agentId: "qoder", model: "claude-sonnet-4-5" }, agents, resolveChatPaneSelection })).toBe(false);
  });

  it("is false for a reasoning pick with the same agent and model", () => {
    const reasoningAgents = [{ id: "codex", name: "Codex", models: [{ id: "gpt-5.5", label: "GPT-5.5" }],
      reasoningOptions: [{ id: "medium", label: "Medium" }, { id: "high", label: "High" }] }];
    expect(isSelectionNormalizationEcho({
      current: { agentId: "codex", model: "gpt-5.5", reasoning: "medium" },
      incoming: { agentId: "codex", model: "gpt-5.5", reasoning: "high" }, agents: reasoningAgents, resolveChatPaneSelection,
    })).toBe(false);
  });

  it.each(["opus", "claude-opus-4-5"])("distinguishes effort normalization from a reset to Medium for cached %s", model => {
    const reasoningAgents = [{ id: "claude", name: "Claude Code", models: [{ id: model, label: "Opus" }],
      defaultReasoning: "medium", reasoningOptions: PICKER_REASONING_OPTIONS }];
    expect(isSelectionNormalizationEcho({
      current: { agentId: "claude", model },
      incoming: { agentId: "claude", model, reasoning: "medium" }, agents: reasoningAgents, resolveChatPaneSelection,
    })).toBe(true);
    expect(isSelectionNormalizationEcho({
      current: { agentId: "claude", model, reasoning: "default" },
      incoming: { agentId: "claude", model, reasoning: "medium" }, agents: reasoningAgents, resolveChatPaneSelection,
    })).toBe(true);
    // An explicit reset from High must still be saved, including with a cached legacy alias.
    expect(isSelectionNormalizationEcho({
      current: { agentId: "claude", model, reasoning: "high" },
      incoming: { agentId: "claude", model, reasoning: "medium" }, agents: reasoningAgents, resolveChatPaneSelection,
    })).toBe(false);
  });
});
