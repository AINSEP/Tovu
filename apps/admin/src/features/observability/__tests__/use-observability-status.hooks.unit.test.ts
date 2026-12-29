import { act, renderHook, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, describe, expect, it, vi } from "vitest";

import { observabilityApi } from "@/features/observability/api/observability-api";
import { ApiError, describeApiError } from "@/lib/admin-http/request";
import { createFakeObservabilityStatusPort } from "@jini-ai/admin/screens/observability/hooks/observability-status-dependencies.hooks";
import { useObservabilityStatus } from "@jini-ai/admin/screens/observability/hooks/use-observability-status.hooks";
import { useWiredObservabilityStatus } from "../hooks/observability-wiring.hooks";
import { t as translateObservability } from "@jini-ai/admin/screens/observability/observability-i18n";

/**
 * @file `useObservabilityStatus` driven against the injected `ObservabilityStatusPort`, no `fetch`
 * stub and no `vi.spyOn(api, ...)` for the load path — mirrors `use-agent-plugins.hooks.unit.test.ts`'s
 * identical "injected port" proof for its sibling screen. This is the boundary the dispatch asked
 * to mock: the admin API read, not the whole component.
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("the injected self-test exposes progress, its read-back report, failure and refreshed status", async () => {
  const accepted = { errorId: "ERR-1111-2222-3333-4444", saved: "pass", readBack: "pass", secretMasked: "pass", emailMasked: "pass" } as const;
  const calls: string[] = [];
  let finish!: (result: typeof accepted) => void;
  const port = {
    getObservabilityStatus: async () => { calls.push("status"); return { enabled: true, serviceName: "tovu", canRunSelfTest: true }; },
    runSelfTest: () => { calls.push("send"); return new Promise<typeof accepted>(resolve => { finish = resolve; }); },
  };
  const { result } = renderHook(() => useObservabilityStatus({ describeError: describeApiError, port, locale: "en", t: key => key }));
  await waitFor(() => expect(result.current.status?.enabled).toBe(true));
  let sending!: Promise<void>;
  act(() => { sending = result.current.runSelfTest!(); });
  expect(result.current.runningSelfTest).toBe(true);
  await act(async () => { finish(accepted); await sending; });
  expect(result.current.selfTestResult).toEqual(accepted);
  expect(result.current.runningSelfTest).toBe(false);
  await waitFor(() => expect(calls).toEqual(["status", "send", "status"]));
  port.runSelfTest = () => Promise.reject(new Error("Telemetry diagnostic unavailable"));
  await act(async () => { await result.current.runSelfTest!(); });
  expect(result.current.selfTestResult).toBeNull();
  expect(result.current.selfTestError).toBe("Failed to run the self-test");
});

describe("useObservabilityStatus — injected port (no fetch stub, no api spy)", () => {
  it("reports disabled with no service name when the fake has no seeded status", async () => {
    const port = createFakeObservabilityStatusPort();
    const { result } = renderHook(() => useObservabilityStatus({ describeError: describeApiError, port, locale: "en", t: (key: string) => key }));

    await waitFor(() => expect(result.current.status).toEqual({ enabled: false, serviceName: null }));
    expect(result.current.error).toBeNull();
  });

  it("reports OFF/noop when the injected status says disabled — the OTEL_EXPORTER_OTLP_ENDPOINT-unset case", async () => {
    const getSpy = vi.spyOn(observabilityApi, "getObservabilityStatus");
    const port = createFakeObservabilityStatusPort({ status: { enabled: false, serviceName: null } });
    const { result } = renderHook(() => useObservabilityStatus({ describeError: describeApiError, port, locale: "en", t: (key: string) => key }));

    await waitFor(() => expect(result.current.status).not.toBeNull());
    expect(result.current.status).toEqual({ enabled: false, serviceName: null });
    expect(result.current.error).toBeNull();
    expect(getSpy).not.toHaveBeenCalled();
  });

  it("reports ON with the service name when the injected status says enabled — the OTEL_EXPORTER_OTLP_ENDPOINT-set case", async () => {
    const port = createFakeObservabilityStatusPort({ status: { enabled: true, serviceName: "tovu" } });
    const { result } = renderHook(() => useObservabilityStatus({ describeError: describeApiError, port, locale: "en", t: (key: string) => key }));

    await waitFor(() => expect(result.current.status).not.toBeNull());
    expect(result.current.status).toEqual({ enabled: true, serviceName: "tovu" });
    expect(result.current.error).toBeNull();
  });

  it("does not resolve `status` while the injected port's read is still pending", () => {
    const port = createFakeObservabilityStatusPort();
    port.getObservabilityStatus = () => new Promise(() => {});
    const { result } = renderHook(() => useObservabilityStatus({ describeError: describeApiError, port, locale: "en", t: (key: string) => key }));

    expect(result.current.status).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("surfaces a rejected load as `error`, leaving `status` null", async () => {
    const port = createFakeObservabilityStatusPort({ failWith: new Error("boom") });
    const { result } = renderHook(() => useObservabilityStatus({ describeError: describeApiError, port, locale: "en", t: (key: string) => key }));

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.status).toBeNull();
    expect(result.current.error).toBe("failed to load observability status");
  });
});


describe("observability default binding and error copy", () => {
  it("loads the wired status through the real GET endpoint", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/admin/v1/workspaces/workspace-local/system/observability-status" && (init?.method ?? "GET") === "GET") {
        return Response.json({ enabled: true, serviceName: "test-service" });
      }
      if (url === "/api/admin/v1/workspaces/workspace-local/settings/effective?namespace=core.language") {
        return Response.json({ data: [] });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useWiredObservabilityStatus());
    await waitFor(() => expect(result.current.status).toEqual({ enabled: true, serviceName: "test-service" }));
    expect(result.current.error).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/system/observability-status"))).toHaveLength(1);
    // The wired translator reads the Observability dictionary for the admin's loaded locale.
    expect(result.current.locale).toBe("en");
    expect(result.current.t("Observability Providers")).toBe(translateObservability({ locale: "en", key: "Observability Providers" }));
    expect(result.current.t("not a dictionary key")).toBe("not a dictionary key");
  });

  it.each([
    ["non-Error rejection", "offline", "no se pudo cargar el estado de observabilidad"],
    ["empty ApiError", new ApiError({ message: "", status: 503 }), "no se pudo cargar el estado de observabilidad"],
    ["ApiError message", new ApiError({ message: "permission denied", status: 403 }), "permission denied"],
  ])("maps %s to operator copy", async (_name, failure, expected) => {
    const port = createFakeObservabilityStatusPort({ failWith: failure });
    const { result } = renderHook(() => useObservabilityStatus({ describeError: describeApiError, port, locale: "es", t: (key) => key }));
    await waitFor(() => expect(result.current.error).toBe(expected));
    expect(result.current.status).toBeNull();
  });
});
