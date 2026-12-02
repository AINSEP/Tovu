import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatTransport, RunHandlers } from "@jini-ai/chat/react";
import { publishAssistantDockState, resetAssistantDockBus } from "@jini-ai/admin/shell/lib/assistant-dock-bus";
import { DEFAULT_EXECUTION_CONFIG } from "@/lib/execution-settings";
import { useTovuAssistantTransport, useTovuLocalCliDaemonPrewarm } from "../hooks/assistant-transport.binding";

afterEach(() => { cleanup(); resetAssistantDockBus(); vi.unstubAllGlobals(); });

it("binds Tovu's authenticated activation endpoint for both dock prewarm and first send", async () => {
  const request = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", request);
  const startRun = vi.fn<ChatTransport["startRun"]>(async () => ({ runId: "host-run" }));
  const transport: ChatTransport = { startRun, reattachRun: async () => {}, stopRun: async () => {}, fetchRunStatus: async () => null };
  const executionConfigRef = { current: { ...DEFAULT_EXECUTION_CONFIG, mode: "local-cli" as const } };
  const { result } = renderHook(() => {
    useTovuLocalCliDaemonPrewarm({ mode: "local-cli", configLoaded: true });
    return useTovuAssistantTransport({ executionConfigRef }, { createTransport: () => transport });
  });
  await act(async () => publishAssistantDockState({ open: true }));
  expect(request).toHaveBeenCalledTimes(1);
  const handlers: RunHandlers = { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() };
  await act(async () => { await result.current.startRun({ history: [], agentId: "host-agent", signal: new AbortController().signal }, handlers); });
  expect(request).toHaveBeenCalledTimes(2);
  for (const [url, init] of request.mock.calls) {
    expect(url).toBe("/api/frontend-sessions/activate");
    expect(init).toEqual(expect.objectContaining({ method: "POST", credentials: "same-origin", signal: expect.any(AbortSignal) }));
  }
  expect(startRun).toHaveBeenCalledOnce();
});
