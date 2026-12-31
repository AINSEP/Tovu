import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatTransport, RunHandlers } from "@jini-ai/chat/react";
import { publishAssistantDockState, resetAssistantDockBus } from "@jini-ai/admin/shell/lib/assistant-dock-bus";
import { DEFAULT_EXECUTION_CONFIG } from "@/lib/execution-settings";
import { useTovuAssistantTransport, useTovuLocalCliDaemonPrewarm } from "../hooks/assistant-transport.binding";
import { adminFailureChannel } from "@/lib/admin-failure-channel";
import { authenticatedAdminRequest } from "@/lib/admin-http/request";
import { setAdminDraftIdentity } from "@jini-ai/admin/shell/lib/admin-draft-identity";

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


it.each(["before", "after"])("shows a failed start once when the passive read arrives %s activation", async order => {
  const errorId = "ERR-0000-0000-0000-0000";
  const message = "The assistant keeps stopping while it starts.";
  const action = "Copy the error ID and report the problem.";
  const body = { error: message, action, code: "AGENT_DAEMON_KNOWN_FAILED", errorId,
    details: { failure: { errorId, message, action, step: "Start the assistant", cause: "The error ID identifies the server report." } } };
  vi.stubGlobal("fetch", async () => Response.json(body, { status: 503 }));
  adminFailureChannel.reset();
  setAdminDraftIdentity({ id: "owner" });
  const poll = () => expect(authenticatedAdminRequest({ path: "", method: "GET" }, { basePath: "/api/agents" })).rejects.toThrow();
  try {
    if (order === "before") await poll();
    const executionConfigRef = { current: { ...DEFAULT_EXECUTION_CONFIG, mode: "local-cli" as const } };
    const agentBridge = { bindToken: () => undefined, rebind: vi.fn() } as unknown as NonNullable<Parameters<typeof useTovuAssistantTransport>[0]["agentBridge"]>;
    const { result } = renderHook(() => ({
      notice: useTovuLocalCliDaemonPrewarm({ mode: "local-cli", configLoaded: true }),
      transport: useTovuAssistantTransport({ executionConfigRef, agentBridge }),
    }));
    await act(async () => publishAssistantDockState({ open: true }));
    if (order === "after") await poll();
    const sentence = "The assistant keeps stopping during startup, so report this problem to support.";
    expect(result.current.notice).toBe(sentence);
    expect(adminFailureChannel.getSnapshot()).toBeNull();
    await act(async () => {
      await expect(result.current.transport.startRun({ history: [], agentId: "host-agent", signal: new AbortController().signal },
        { onEvent: vi.fn(), onDone: vi.fn(), onError: vi.fn() })).rejects.toMatchObject({ message: sentence });
    });
    expect(result.current.notice).toBeNull();
    await poll();
    expect(adminFailureChannel.getSnapshot()).toBeNull();
    await act(async () => publishAssistantDockState({ open: false }));
    await poll();
    expect(adminFailureChannel.getSnapshot()?.message).toBe(message);
  } finally {
    adminFailureChannel.reset();
    setAdminDraftIdentity({ id: null });
  }
});

