import { settingsRefreshPort } from "@/lib/shell-collaborators";
import { PICKER_REASONING_OPTIONS } from "@jini-ai/agent-runtime/model-selection";
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { act, cleanup, renderHook } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatTransport, RunHandlers, StartRunInput } from "@jini-ai/chat/react";
import type { ExecutionConfig } from "@jini-ai/core/contracts/execution";

import { useTovuAssistantTransport as useAssistantTransport } from "../AssistantDock/hooks/assistant-transport.binding";
import { EXECUTION_CONFIG_MAX_AGE_MS } from "@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config-ledger.hooks";
import { useExecutionConfig } from "../AssistantDock/hooks/execution-config.hooks";
import { useLocalCliSelection } from "../AssistantDock/hooks/local-cli-selection.hooks";
import type { ExecutionWrite } from "@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config.hooks";
import { DEFAULT_EXECUTION_CONFIG } from "../../lib/execution-settings";
import { EXECUTION_NAMESPACE } from "@jini-ai/admin/shell/lib/execution-settings-ledger";
import { publishSettingsRefresh, resetSettingsRefreshBus } from "@jini-ai/admin/shell/lib/settings-refresh-bus";
import { SAVE_DEBOUNCE_MS, useSettingsSlice } from "@jini-ai/ui/panel-kit";
import { writeAgentsSnapshot } from "../../lib/shell-collaborators";

// Extends the dock hook contracts using IO fakes and the real settings bus; no module mocks.
function savedAgent(agentId: string, model?: string): ExecutionConfig {
  return {
    ...DEFAULT_EXECUTION_CONFIG,
    localCli: {
      ...DEFAULT_EXECUTION_CONFIG.localCli,
      agentId,
      modelByAgentId: model ? { [agentId]: model } : {},
      reasoningByAgentId: agentId === "codex" ? { codex: "high" } : {},
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness() {
  let saved = savedAgent("aider", "aider-model");
  let now = 0;
  const loadConfig = vi.fn(async () => saved);
  const port = { loadConfig, loadCredential: async () => ({ isSet: false }), now: () => now };
  const persistWrite = vi.fn(async ({ write }: { write: ExecutionWrite; failureLog: string }) => {
    saved = write.next;
    publishSettingsRefresh([EXECUTION_NAMESPACE]);
    return true;
  });
  const startRun = vi.fn<ChatTransport["startRun"]>().mockResolvedValue({ runId: "run-codex" });
  const createTransport = vi.fn((): ChatTransport => ({
    startRun,
    reattachRun: async () => {},
    fetchRunStatus: async () => null,
    stopRun: async () => {},
  }));
  function useDock() {
    const execution = useExecutionConfig({}, { port });
    const selection = useLocalCliSelection(execution, { persistWrite });
    const transport = useAssistantTransport({ ...execution, ...selection }, { createTransport, prepareBinding: async () => undefined });
    return { ...execution, ...selection, transport };
  }
  return {
    useDock, port, loadConfig, persistWrite, startRun,
    saveExternally(config: ExecutionConfig) { saved = config; },
    advanceClock(ms: number) { now += ms; },
    loadSaved: async () => saved,
    saveSettings: vi.fn(async ({ next }: { next: ExecutionConfig; previous: ExecutionConfig }, _optional = {}) => {
      saved = next;
      return ["localCli.agentId"];
    }),
  };
}

async function flush() {
  await act(async () => { for (let i = 0; i < 25; i++) await Promise.resolve(); });
}

const handlers: RunHandlers = { onEvent: () => {}, onDone: () => {}, onError: () => {} };
const runInput: StartRunInput = {
  agentId: "aider",
  history: [{ id: "user-1", role: "user", content: "hello" }],
  signal: new AbortController().signal,
  context: { model: "aider-model", reasoning: "old-effort", conversationId: "conversation-1" },
};

afterEach(() => {
  cleanup();
  resetSettingsRefreshBus();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("dock execution config freshness", () => {
  it("keeps Claude effort across rerender, reopen, reload and the actual next send", async () => {
    const fake = harness();
    fake.saveExternally(savedAgent("claude", "opus"));
    writeAgentsSnapshot({ agents: [{ id: "claude", name: "Claude Code", models: [{ id: "opus", label: "Opus" }],
      defaultReasoning: "medium", reasoningOptions: PICKER_REASONING_OPTIONS }] });
    const dock = renderHook(fake.useDock);
    await flush();
    act(() => dock.result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "opus", reasoning: "high" }));
    await flush();
    dock.rerender();
    act(() => window.dispatchEvent(new Event("focus")));
    await flush();
    expect(dock.result.current.localCliSelection).toEqual({ agentId: "claude", model: "opus", reasoning: "high" });
    expect(fake.persistWrite).toHaveBeenCalledTimes(1);
    expect(fake.persistWrite.mock.calls[0]![0].write.next.localCli.reasoningByAgentId).toEqual({ claude: "high" });

    dock.unmount();
    const reopened = renderHook(fake.useDock);
    await flush();
    expect(reopened.result.current.localCliSelection).toEqual({ agentId: "claude", model: "opus", reasoning: "high" });
    await act(async () => { await reopened.result.current.transport.startRun(runInput, handlers); });
    expect(fake.startRun.mock.calls[0]![0]).toEqual({
      ...runInput, agentId: "claude", context: { model: "opus", reasoning: "high", conversationId: "conversation-1" },
    });

    reopened.unmount();
    const reloaded = renderHook(fake.useDock);
    await flush();
    expect(reloaded.result.current.localCliSelection.reasoning).toBe("high");
  });

  it("sends the pending effort even when a focus refresh reads an older saved effort", async () => {
    const fake = harness();
    const pending = deferred<boolean>();
    fake.saveExternally(savedAgent("claude", "opus"));
    fake.persistWrite.mockImplementation(() => pending.promise);
    const { result } = renderHook(fake.useDock);
    await flush();
    act(() => result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "opus", reasoning: "max" }));
    act(() => window.dispatchEvent(new Event("focus")));
    await flush();
    expect(result.current.localCliSelection.reasoning).toBe("max");
    await act(async () => { await result.current.transport.startRun(runInput, handlers); });
    expect(fake.startRun.mock.calls[0]![0].context?.reasoning).toBe("max");
    await act(async () => pending.resolve(false));
  });

  it("includes reasoning in the saved axes so a same-model external effort change replaces normalization", async () => {
    const fake = harness();
    fake.saveExternally(savedAgent("claude", "opus"));
    writeAgentsSnapshot({ agents: [{ id: "claude", name: "Claude Code", models: [{ id: "opus", label: "Opus" }],
      defaultReasoning: "medium", reasoningOptions: PICKER_REASONING_OPTIONS }] });
    const { result } = renderHook(fake.useDock);
    await flush();
    act(() => result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "opus", reasoning: "medium" }));
    expect(fake.persistWrite).not.toHaveBeenCalled();
    fake.saveExternally({ ...savedAgent("claude", "opus"), localCli: {
      agentId: "claude", modelByAgentId: { claude: "opus" }, reasoningByAgentId: { claude: "high" },
    } });
    act(() => publishSettingsRefresh([EXECUTION_NAMESPACE]));
    await flush();
    expect(result.current.localCliSelection).toEqual({ agentId: "claude", model: "opus", reasoning: "high" });
    expect(fake.persistWrite).not.toHaveBeenCalled();
    await act(async () => { await result.current.transport.startRun(runInput, handlers); });
    expect(fake.startRun.mock.calls[0]![0].context?.reasoning).toBe("high");
    expect(fake.persistWrite).not.toHaveBeenCalled();
  });

  it("persists Default after a high-effort pick so reload and send cannot restore the old effort", async () => {
    const fake = harness();
    fake.saveExternally({ ...savedAgent("claude", "opus"), localCli: {
      agentId: "claude", modelByAgentId: { claude: "opus" }, reasoningByAgentId: { claude: "high" },
    } });
    const dock = renderHook(fake.useDock);
    await flush();
    act(() => dock.result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "opus", reasoning: "default" }));
    await flush();
    dock.unmount();
    const reloaded = renderHook(fake.useDock);
    await flush();
    expect(reloaded.result.current.localCliSelection.reasoning).toBe("default");
    await act(async () => { await reloaded.result.current.transport.startRun(runInput, handlers); });
    expect(fake.startRun.mock.calls[0]![0].context?.reasoning).toBe("default");
  });

  it("focus re-reads the saved agent/model and updates the controlled picker", async () => {
    const fake = harness();
    const { result } = renderHook(fake.useDock);
    await flush();
    expect(result.current.localCliSelection).toEqual({ agentId: "aider", model: "aider-model" });

    fake.saveExternally(savedAgent("codex", "gpt-5"));
    act(() => window.dispatchEvent(new Event("focus")));
    await flush();

    expect(fake.loadConfig).toHaveBeenCalledTimes(2);
    expect(result.current.localCliSelection).toEqual({ agentId: "codex", model: "gpt-5", reasoning: "high" });
    expect(fake.persistWrite).not.toHaveBeenCalled();
  });

  it("becoming visible re-reads, while becoming hidden does not", async () => {
    const fake = harness();
    const visibility = vi.spyOn(document, "visibilityState", "get");
    const { result } = renderHook(fake.useDock);
    await flush();
    fake.saveExternally(savedAgent("codex"));
    visibility.mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await flush();
    expect(fake.loadConfig).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue("visible");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await flush();
    expect(fake.loadConfig).toHaveBeenCalledTimes(2);
    expect(result.current.localCliSelection).toEqual({ agentId: "codex", reasoning: "high" });
  });

  it("a successful same-tab Settings execution slice save updates the dock", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fake = harness();
    const { result } = renderHook(() => ({
      dock: fake.useDock(),
      // Exactly the execution slice wiring used by useSettingsUi, with fake ledger IO.
      settings: useSettingsSlice({
        refreshPort: settingsRefreshPort,
        load: fake.loadSaved, save: fake.saveSettings,
        defaultValue: DEFAULT_EXECUTION_CONFIG, namespaces: [EXECUTION_NAMESPACE],
      }),
    }));
    await flush();
    expect(result.current.dock.localCliSelection).toEqual({ agentId: "aider", model: "aider-model" });
    const next = savedAgent("codex", "gpt-5");
    act(() => result.current.settings.onChange(next));
    expect(result.current.dock.localCliSelection.agentId).toBe("aider");

    await act(async () => { await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS); });
    await flush();
    expect(fake.saveSettings).toHaveBeenCalledExactlyOnceWith({ next, previous: savedAgent("aider", "aider-model") }, {});
    expect(result.current.dock.localCliSelection).toEqual({ agentId: "codex", model: "gpt-5", reasoning: "high" });
    expect(result.current.settings.saveState).toEqual({ status: "saved" });
  });

  it("a refetch cannot overwrite an unsaved local dock pick", async () => {
    const fake = harness();
    const pending = deferred<boolean>();
    fake.persistWrite.mockImplementation(() => pending.promise);
    const { result } = renderHook(fake.useDock);
    await flush();
    act(() => result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "sonnet" }));
    fake.saveExternally(savedAgent("codex", "gpt-5"));
    act(() => window.dispatchEvent(new Event("focus")));
    await flush();
    expect(result.current.executionConfig.localCli.agentId).toBe("codex");
    expect(result.current.localCliSelection).toEqual({ agentId: "claude", model: "sonnet" });

    await act(async () => { await result.current.transport.startRun(runInput, handlers); });
    expect(fake.startRun.mock.calls[0]![0].agentId).toBe("claude");
    expect(fake.startRun.mock.calls[0]![0].context).toEqual({ model: "sonnet", conversationId: "conversation-1" });
  });

  it("a failed local save restores the saved pick and continues to accept external changes", async () => {
    const fake = harness();
    fake.persistWrite.mockResolvedValueOnce(false);
    const { result } = renderHook(fake.useDock);
    await flush();
    act(() => result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "sonnet" }));
    await flush();
    expect(result.current.localCliSelection).toEqual({ agentId: "aider", model: "aider-model" });
    fake.saveExternally(savedAgent("codex", "gpt-5"));
    act(() => window.dispatchEvent(new Event("focus")));
    await flush();
    expect(result.current.localCliSelection).toEqual({ agentId: "codex", model: "gpt-5", reasoning: "high" });

    act(() => result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "opus" }));
    await flush();
    fake.saveExternally(savedAgent("aider", "new-model"));
    act(() => window.dispatchEvent(new Event("focus")));
    await flush();
    expect(result.current.localCliSelection).toEqual({ agentId: "aider", model: "new-model" });
  });

  it("an older successful save cannot unlock a newer unsaved dock pick", async () => {
    const fake = harness();
    const older = deferred<boolean>();
    const newer = deferred<boolean>();
    fake.persistWrite.mockImplementationOnce(() => older.promise).mockImplementationOnce(() => newer.promise);
    const { result } = renderHook(fake.useDock);
    await flush();
    act(() => {
      result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "sonnet" });
      result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "opus" });
    });
    await act(async () => { older.resolve(true); });
    fake.saveExternally(savedAgent("codex", "gpt-5"));
    act(() => window.dispatchEvent(new Event("focus")));
    await flush();
    expect(result.current.localCliSelection).toEqual({ agentId: "claude", model: "opus" });
    expect(fake.persistWrite).toHaveBeenCalledTimes(2);
    await act(async () => { newer.resolve(false); });
  });

  it("saved aider → external codex → immediate send awaits the focus refresh and dispatches codex", async () => {
    const fake = harness();
    const pending = deferred<ExecutionConfig>();
    const { result } = renderHook(fake.useDock);
    await flush();
    fake.loadConfig.mockImplementationOnce(() => pending.promise);
    act(() => window.dispatchEvent(new Event("focus")));
    let send!: Promise<{ runId: string }>;
    act(() => { send = result.current.transport.startRun(runInput, handlers); });
    expect(fake.startRun).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve(savedAgent("codex", "gpt-5"));
      await send;
    });
    expect(fake.startRun).toHaveBeenCalledExactlyOnceWith({
      ...runInput, agentId: "codex",
      context: { model: "gpt-5", reasoning: "high", conversationId: "conversation-1" },
    }, handlers);
    expect(fake.loadConfig).toHaveBeenCalledTimes(2);
    expect(result.current.localCliSelection).toEqual({ agentId: "codex", model: "gpt-5", reasoning: "high" });
  });

  it("fresh sends reuse the cached read; a five-second-old read reloads before dispatch", async () => {
    const fake = harness();
    const { result } = renderHook(fake.useDock);
    await flush();
    await act(async () => { await result.current.transport.startRun(runInput, handlers); });
    expect(fake.loadConfig).toHaveBeenCalledTimes(1);
    expect(fake.startRun.mock.calls[0]![0].agentId).toBe("aider");

    fake.advanceClock(EXECUTION_CONFIG_MAX_AGE_MS);
    fake.saveExternally(savedAgent("codex"));
    await act(async () => { await result.current.transport.startRun(runInput, handlers); });
    expect(fake.loadConfig).toHaveBeenCalledTimes(2);
    expect(fake.startRun.mock.calls[1]![0]).toEqual({
      ...runInput, agentId: "codex", context: { reasoning: "high", conversationId: "conversation-1" },
    });
  });

  it("a failed stale pre-send read rejects and dispatches no run", async () => {
    const fake = harness();
    const { result } = renderHook(fake.useDock);
    await flush();
    fake.advanceClock(EXECUTION_CONFIG_MAX_AGE_MS);
    const failure = new Error("cannot read saved execution config");
    fake.loadConfig.mockRejectedValueOnce(failure);
    await act(async () => {
      await expect(result.current.transport.startRun(runInput, handlers)).rejects.toBe(failure);
    });
    expect(fake.startRun).not.toHaveBeenCalled();
  });

  it("a failed notification refresh invalidates even a recent cached read before send", async () => {
    const fake = harness();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(fake.useDock);
    await flush();
    fake.saveExternally(savedAgent("codex", "gpt-5"));
    const failure = new Error("refresh failed: config-refresh-detail password=REFRESH_SECRET tovu_ak_0123456789ab.ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    fake.loadConfig.mockRejectedValueOnce(failure);
    act(() => publishSettingsRefresh([EXECUTION_NAMESPACE]));
    await flush();
    expect(log).toHaveBeenCalledExactlyOnceWith("[AssistantDock] failed to load execution config", formatErrorForLog({ error: failure }, TOVU_ERROR_REDACTION_OPTIONS));
    expect(log.mock.calls[0][1]).toContain("config-refresh-detail");
    expect(log.mock.calls[0][1]).not.toMatch(/REFRESH_SECRET|ABCDEFGHIJKLMNOPQRSTUVWXYZ/);

    await act(async () => { await result.current.transport.startRun(runInput, handlers); });
    expect(fake.loadConfig).toHaveBeenCalledTimes(3);
    expect(fake.startRun.mock.calls[0]![0]).toEqual({
      ...runInput, agentId: "codex",
      context: { model: "gpt-5", reasoning: "high", conversationId: "conversation-1" },
    });
  });

  it("an older focus read resolving last cannot overwrite the newer saved selection", async () => {
    const fake = harness();
    const old = deferred<ExecutionConfig>();
    const { result } = renderHook(fake.useDock);
    await flush();
    fake.loadConfig.mockImplementationOnce(() => old.promise);
    act(() => window.dispatchEvent(new Event("focus")));
    fake.saveExternally(savedAgent("codex", "gpt-5"));
    act(() => publishSettingsRefresh([EXECUTION_NAMESPACE]));
    await flush();
    expect(result.current.localCliSelection).toEqual({ agentId: "codex", model: "gpt-5", reasoning: "high" });
    await act(async () => { old.resolve(savedAgent("aider", "stale-model")); });
    expect(result.current.localCliSelection).toEqual({ agentId: "codex", model: "gpt-5", reasoning: "high" });
    expect(result.current.executionConfigRef.current.localCli.agentId).toBe("codex");
  });

  it("a local write rejects an older read without blocking a subsequent external change", async () => {
    const fake = harness();
    const old = deferred<ExecutionConfig>();
    const { result } = renderHook(fake.useDock);
    await flush();
    fake.loadConfig.mockImplementationOnce(() => old.promise);
    act(() => window.dispatchEvent(new Event("focus")));
    act(() => result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "sonnet" }));
    await flush();
    await act(async () => { old.resolve(savedAgent("aider", "stale-model")); });
    expect(result.current.localCliSelection).toEqual({ agentId: "claude", model: "sonnet" });

    fake.saveExternally(savedAgent("codex", "gpt-5"));
    act(() => window.dispatchEvent(new Event("focus")));
    await flush();
    expect(result.current.localCliSelection).toEqual({ agentId: "codex", model: "gpt-5", reasoning: "high" });
  });

  it("an unrelated execution refresh preserves the picker's normalized default model", async () => {
    const fake = harness();
    fake.saveExternally(savedAgent("claude"));
    writeAgentsSnapshot({ agents: [{ id: "claude", name: "Claude", models: [{ id: "claude-sonnet-5", label: "Sonnet 5" }] }] });
    const { result } = renderHook(fake.useDock);
    await flush();
    act(() => result.current.handleLocalCliSelectionChange({ agentId: "claude", model: "claude-sonnet-5" }));
    act(() => publishSettingsRefresh([EXECUTION_NAMESPACE]));
    await flush();
    expect(result.current.localCliSelection).toEqual({ agentId: "claude", model: "claude-sonnet-5" });
    expect(fake.persistWrite).not.toHaveBeenCalled();
  });

  it("unrelated namespaces and events after unmount trigger no config read", async () => {
    const fake = harness();
    const { unmount } = renderHook(fake.useDock);
    await flush();
    act(() => publishSettingsRefresh(["core.language"]));
    await flush();
    expect(fake.loadConfig).toHaveBeenCalledTimes(1);
    unmount();
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    publishSettingsRefresh([EXECUTION_NAMESPACE]);
    await flush();
    expect(fake.loadConfig).toHaveBeenCalledTimes(1);
  });
});
