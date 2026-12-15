import { useFetchQuery } from "@jini-ai/ui/fetch-query";
import { describeApiError } from "@/lib/admin-http/request";
import { IntegrationDeliveries } from "../integration-deliveries-panel";
import { render, screen, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { useIntegrationDeliveries } from "@jini-ai/integrations/react/webhooks/hooks/use-integration-deliveries.hooks";
import { createFakeIntegrationDeliveriesPort } from "../hooks/integration-deliveries-dependencies.hooks";
import type { AdminWebhookDeliveryResponse } from "@jini-ai/core/contracts/site/cms-integrations";

/**
 * @file `useIntegrationDeliveries` — the delivery-log screen's load effect.
 * `IntegrationDeliveries.unit.test.tsx` already exercises the full UI flow via the component-level
 * DI prop; this file is the hook's own injected-port coverage — see `integration-deliveries-
 * port.hooks.ts` for why the injection exists.
 *
 * `t` (2026-08-11, standing i18n rule — see `use-integration-deliveries.hooks.ts`'s own file
 * header): every `useIntegrationDeliveries({ subscriptionId, port, t })` call below passes `fakeT`, the identity
 * function, matching `wired-hooks-convention.md`'s own `t: (k) => k` example — except the dedicated
 * "injected t is genuinely returned" group, which uses a distinctive fake.
 *
 * `fetch-query` migration (2026-08-12): every `renderHook` now needs `wrapper: FetchQueryProvider`
 * — see `Jini redirects/react/__tests__/use-redirects.hooks.unit.test.tsx`'s identical wrapper for the pilot
 * precedent.
 */

function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

/** Identity translator for tests that don't care about `t`'s own behavior — see this file's header. */
const fakeT = ({ key }: { key: string }): string => key;

function deliveryFixture(overrides: Partial<AdminWebhookDeliveryResponse> = {}): AdminWebhookDeliveryResponse {
  return {
    id: "del1",
    subscriptionId: "sub1",
    eventId: "evt1",
    topic: "post.published",
    status: "delivered",
    attempts: 1,
    nextAttemptAt: "2026-08-01T00:00:00.000Z",
    lastResponseStatus: 200,
    lastError: null,
    signedWithVersion: 1,
    createdAt: "2026-08-01T00:00:00.000Z",
    deliveredAt: "2026-08-01T00:00:01.000Z",
    deadAt: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useIntegrationDeliveries — injected port", () => {
  it("loads the fake port's seeded deliveries for the given subscription, with no fetch involved", async () => {
    const networkMock = vi.fn();
    vi.stubGlobal("fetch", networkMock);
    const port = createFakeIntegrationDeliveriesPort({ deliveries: [deliveryFixture()] });

    const { result } = renderHook(() => useIntegrationDeliveries({ queryHooks: { useFetchQuery }, describeApiError, subscriptionId: "sub1", port: port, t: fakeT }), { wrapper });

    await waitFor(() => expect(result.current.deliveries).not.toBeNull());
    expect(result.current.deliveries).toEqual([deliveryFixture()]);
    expect(result.current.error).toBeNull();
    expect(networkMock).not.toHaveBeenCalled();
  });

  it("surfaces a rejected port call's message on the error channel", async () => {
    const port = createFakeIntegrationDeliveriesPort();
    port.listIntegrationDeliveries = () => Promise.reject(new Error("deliveries table locked"));

    const { result } = renderHook(() => useIntegrationDeliveries({ queryHooks: { useFetchQuery }, describeApiError, subscriptionId: "sub1", port: port, t: fakeT }), { wrapper });

    await waitFor(() => expect(result.current.error).toBe("failed to load deliveries"));
    expect(result.current.deliveries).toBeNull();
  });

  it("re-fetches when subscriptionId changes", async () => {
    const deliveries = [
      deliveryFixture({ id: "del-for-sub1" }),
      deliveryFixture({ id: "del-for-sub2", subscriptionId: "sub2" }),
    ];
    const port = createFakeIntegrationDeliveriesPort();
    const listSpy = vi.fn(async ({ subscriptionId }: { subscriptionId: string }) => ({
      deliveries: deliveries.filter((delivery) => delivery.subscriptionId === subscriptionId),
    }));
    port.listIntegrationDeliveries = listSpy;
    const { result, rerender } = renderHook(({ subscriptionId }) => useIntegrationDeliveries({ queryHooks: { useFetchQuery }, describeApiError, subscriptionId: subscriptionId, port: port, t: fakeT }), {
      initialProps: { subscriptionId: "sub1" },
      wrapper,
    });
    await waitFor(() => expect(result.current.deliveries).toEqual([deliveries[0]]));
    expect(listSpy).toHaveBeenCalledExactlyOnceWith({ subscriptionId: "sub1" });

    rerender({ subscriptionId: "sub2" });

    await waitFor(() => expect(result.current.deliveries).toEqual([deliveries[1]]));
    expect(listSpy.mock.calls).toEqual([[{ subscriptionId: "sub1" }], [{ subscriptionId: "sub2" }]]);
  });
});

describe("useIntegrationDeliveries — injected t is genuinely returned, not built internally", () => {
  /**
   * Standing i18n rule (2026-08-11, `IntegrationDeliveries.tsx` no longer imports `useAdminLocale`/
   * `integrations-i18n` itself): `t` must come from the hook's required arguments, not something
   * this hook quietly rebuilds internally. A DISTINCTIVE fake (not the identity `fakeT` every other
   * test in this file uses) proves the returned `t` is literally the same function reference passed
   * in. Mirrors `use-post-editor.hooks.unit.test.tsx`'s identical negative-verification group.
   */
  it("result.current.t is exactly the injected function, not a hook-internal one", async () => {
    const port = createFakeIntegrationDeliveriesPort({ deliveries: [deliveryFixture()] });
    const distinctiveT = ({ key }: { key: string }): string => `TRANSLATED[${key}]`;

    const { result } = renderHook(() => useIntegrationDeliveries({ queryHooks: { useFetchQuery }, describeApiError, subscriptionId: "sub1", port: port, t: distinctiveT }), { wrapper });

    await waitFor(() => expect(result.current.deliveries).not.toBeNull());
    expect(result.current.t({ key: "Delivery log" })).toBe("TRANSLATED[Delivery log]");
    expect(result.current.t).toBe(distinctiveT);
  });
});

describe("wired delivery mount", () => {
  it("requests and displays B after switching from A under the real cache provider", async () => {
    const LIST_URL = "/api/admin/v1/workspaces/workspace-local/integrations/subscriptions";
    const subscriptionFixture = {
      label: "Webhook",
      targetUrl: "https://example.com/hooks",
      topics: ["post.published"],
      secretVersion: 1,
      previousSecretVersion: null,
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
      disabledAt: null,
      lastDelivery: null,
    };
    const request = vi.fn(async (url: string) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
      if (String(url) === LIST_URL) {
        return json({
          subscriptions: [
            { ...subscriptionFixture, id: "sub1", version: 1, status: "active" },
            { ...subscriptionFixture, id: "sub2", version: 2, status: "paused" },
          ],
        });
      }
      const deliveries = String(url).includes("/subscriptions/sub1/deliveries")
        ? [deliveryFixture({ lastError: "delivery for A" })]
        : [deliveryFixture({ id: "del2", subscriptionId: "sub2", lastError: "delivery for B" })];
      return json({ deliveries });
    });
    vi.stubGlobal("fetch", (url: string) => String(url).includes("/settings/effective")
      ? Promise.resolve(new Response(JSON.stringify({ data: [] }), { headers: { "content-type": "application/json" } }))
      : request(url));
    const view = render(<IntegrationDeliveries subscriptionId="sub1" />, { wrapper });
    expect(await screen.findByText("delivery for A")).toBeInTheDocument();

    view.rerender(<IntegrationDeliveries subscriptionId="sub2" />);

    expect(await screen.findByText("delivery for B")).toBeInTheDocument();
    expect(screen.queryByText("delivery for A")).not.toBeInTheDocument();

    const requestedUrls = request.mock.calls.map(([url]) => String(url));
    expect(requestedUrls.filter((url) => url.includes("/deliveries"))).toEqual([
      "/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/sub1/deliveries",
      "/api/admin/v1/workspaces/workspace-local/integrations/subscriptions/sub2/deliveries",
    ]);
    expect(requestedUrls.filter((url) => url === LIST_URL)).toEqual([LIST_URL]);
    expect(requestedUrls).toHaveLength(3);
  });
});
