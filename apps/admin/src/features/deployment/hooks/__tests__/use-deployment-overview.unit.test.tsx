import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { ApiError } from "@/lib/admin-http/request";
import { useDeploymentOverview } from "../use-deployment-overview.hooks";
import { createFakeDeploymentOverviewPort } from "../deployment-overview-dependencies.hooks";
import type { AdminDeploymentOverview } from "@jini-ai/admin/deployment/api/deployment-api.types";

/**
 * @file `useDeploymentOverview` — the Overview tab's single read. Injected-port coverage, same
 * shape `use-integrations.unit.test.tsx` establishes: drives the pure hook against
 * `createFakeDeploymentOverviewPort` with real `fetch` stubbed to prove no network call happens.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

const fakeT = (key: string): string => key;
const fakeLocale = "en";

function snapshotFixture(overrides: Partial<AdminDeploymentOverview> = {}): AdminDeploymentOverview {
  return {
    mode: "local",
    productionReadinessGate: { applicable: false, passed: false },
    defaultOwnerPasswordUnsafe: true,
    daemonKnownFailed: false,
    dbPath: "infra/content.db",
    uploadsDir: "infra/uploads",
    envVars: [
      { name: "TOVU_ADMIN_PASSWORD", set: false },
      { name: "TOVU_ADMIN_USER", set: false },
      { name: "TOVU_SITE_KEY", set: false },
      { name: "JINI_AGENT_DAEMON_PORT", set: false },
    ],
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useDeploymentOverview — injected port", () => {
  it("loads the snapshot from the fake port's seed, with no fetch involved", async () => {
    const networkMock = vi.fn();
    vi.stubGlobal("fetch", networkMock);
    const port = createFakeDeploymentOverviewPort({ snapshot: snapshotFixture({ mode: "production" }) });

    const { result } = renderHook(() => useDeploymentOverview({ port, t: fakeT, locale: fakeLocale }), { wrapper });

    await waitFor(() => expect(result.current.snapshot).not.toBeUndefined());
    expect(result.current.snapshot?.mode).toBe("production");
    expect(result.current.error).toBeNull();
    // Proves the injection actually took, not just that the hook happened to resolve something.
    expect(networkMock).not.toHaveBeenCalled();
  });

  it("surfaces a rejected port as a translated, formatted error message rather than throwing", async () => {
    // Only typed API refusals carry public server copy; ordinary errors use the safe fallback.
    const port = createFakeDeploymentOverviewPort({ snapshot: () => Promise.reject(new ApiError({ message: "boom", status: 503 })) });

    const { result } = renderHook(() => useDeploymentOverview({ port, t: fakeT, locale: fakeLocale }), { wrapper });

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.snapshot).toBeUndefined();
    expect(result.current.error).toContain("Could not load deployment status");
    expect(result.current.error).toContain("boom");
    expect(result.current.error).toBe("Could not load deployment status (boom).");
  });

  it.each([
    { kind: "ordinary Error", error: new Error("password=DEPLOYMENT_STATUS_CANARY") },
    { kind: "non-Error rejection", error: "password=DEPLOYMENT_STATUS_CANARY" },
    { kind: "empty API refusal", error: new ApiError({ message: "", status: 503 }) },
  ])("redacts a $kind to the load fallback without inventing a snapshot", async ({ error }) => {
    const port = createFakeDeploymentOverviewPort({ snapshot: () => Promise.reject(error) });
    const { result } = renderHook(() => useDeploymentOverview({ port, t: fakeT, locale: fakeLocale }), { wrapper });

    await waitFor(() => expect(result.current.error).toBe("Could not load deployment status (unknown error)."));
    expect(result.current.snapshot).toBeUndefined();
    expect(result.current.error).not.toContain("DEPLOYMENT_STATUS_CANARY");
  });

  it("formats an API refusal using the injected locale", async () => {
    const port = createFakeDeploymentOverviewPort({
      snapshot: () => Promise.reject(new ApiError({ message: "Status read refused", status: 403 })),
    });
    const { result } = renderHook(() => useDeploymentOverview({ port, t: fakeT, locale: "es" }), { wrapper });

    await waitFor(() => expect(result.current.error).toBe("No se pudo cargar el estado del despliegue (Status read refused)."));
    expect(result.current.snapshot).toBeUndefined();
  });

  it("returns the injected t unchanged, proving the value isn't built internally", () => {
    const distinctT = (key: string): string => `xx-${key}`;
    const port = createFakeDeploymentOverviewPort({ snapshot: snapshotFixture() });
    const { result } = renderHook(() => useDeploymentOverview({ port, t: distinctT, locale: fakeLocale }), { wrapper });
    expect(result.current.t("Overview")).toBe("xx-Overview");
  });
});
