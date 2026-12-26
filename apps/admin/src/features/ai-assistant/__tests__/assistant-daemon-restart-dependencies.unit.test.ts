import { ApiError } from "@/lib/admin-http/request";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { aiAssistantApi } from "@/features/ai-assistant/api/ai-assistant-api";
import { assistantDaemonProcessRestartPort, useWiredAssistantDaemonRestart } from "../hooks/assistant-daemon-restart-dependencies.hooks";

afterEach(() => vi.restoreAllMocks());

it("retains malformed readiness cause behind safe HTTP wording", async () => {
  const cause = new SyntaxError("password=READY_CANARY");
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 503, headers: { "content-type": "application/json" } }));
  vi.spyOn(Response.prototype, "json").mockRejectedValue(cause);
  await expect(aiAssistantApi.getAssistantDaemonReadyz()).rejects.toMatchObject({
    message: "Could not check the assistant's status (malformed response, HTTP 503). Reload this page; if it keeps happening, restart the site.", cause,
  });
});

it.each([200, 503])("preserves meaningful readiness JSON at HTTP %s", async status => {
  const body = { ready: status === 200, assistantDaemonKnownFailed: true };
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  await expect(aiAssistantApi.getAssistantDaemonReadyz()).resolves.toEqual(body);
});

describe("assistantDaemonProcessRestartPort (the engine restart hook's readiness adapter)", () => {
  it("reports failed only while the server latches a known daemon failure", async () => {
    const getReadyz = vi.spyOn(aiAssistantApi, "getAssistantDaemonReadyz").mockResolvedValue({ ready: false, assistantDaemonKnownFailed: true });
    await expect(assistantDaemonProcessRestartPort.getStatus()).resolves.toEqual({ failed: true });
    getReadyz.mockResolvedValue({ ready: true });
    await expect(assistantDaemonProcessRestartPort.getStatus()).resolves.toEqual({ failed: false });
    // `ready: false` alone is not a latched daemon failure — only the explicit flag is.
    getReadyz.mockResolvedValue({ ready: false });
    await expect(assistantDaemonProcessRestartPort.getStatus()).resolves.toEqual({ failed: false });
  });

  it("restart passes the server's own answer through unchanged", async () => {
    const result = { ok: false, reason: "shutting down" };
    vi.spyOn(aiAssistantApi, "restartAssistantDaemon").mockResolvedValue(result);
    await expect(assistantDaemonProcessRestartPort.restart()).resolves.toEqual(result);
  });
});

it("keeps the readiness failure's diagnostic and clears it after a successful manual check", async () => {
  const getReadyz = vi.spyOn(aiAssistantApi, "getAssistantDaemonReadyz")
    .mockRejectedValueOnce(new ApiError({ message: "Readiness response malformed", status: 503 }))
    .mockResolvedValue({ ready: false, assistantDaemonKnownFailed: true });
  const { result } = renderHook(() => useWiredAssistantDaemonRestart());
  await waitFor(() => expect(result.current.statusError).toBe("Readiness response malformed"));
  expect(result.current.knownFailed).toBeNull();

  await act(async () => result.current.checkStatus());

  expect(result.current).toMatchObject({ knownFailed: true, statusError: null });
  expect(getReadyz.mock.calls).toEqual([[], []]);
});

it("shows what was wrong with the readiness answer and what to do", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("The server", { status: 404, headers: { "content-type": "text/plain" } }));
  const { result } = renderHook(() => useWiredAssistantDaemonRestart());
  await waitFor(() => expect(result.current.statusError).toBe(
    "Could not check the assistant's status (unexpected response, HTTP 404). Reload this page; if it keeps happening, restart the site.",
  ));
});
