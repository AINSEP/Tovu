import { useFetchQuery, useFetchMutation, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useContentRefreshSubscription } from "@jini-ai/admin/shell/hooks/use-content-refresh-subscription.hooks";
import { describeApiError } from "@/lib/admin-http/request";
import { tIntegrations } from "@/lib/i18n-common";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { publishContentRefresh, resetContentRefreshBus } from "@jini-ai/admin/shell/lib/content-refresh-bus";
import { useIntegrations } from "@jini-ai/integrations/react/webhooks/hooks/use-integrations.hooks";
import { createFakeIntegrationsPort } from "../hooks/integrations-dependencies.hooks";
import { WEBHOOKS_RESOURCE } from "@jini-ai/integrations/react/webhooks/rules";
import type { AdminWebhookSubscriptionResponse } from "@jini-ai/core/contracts/site/cms-integrations";

/**
 * @file `useIntegrations` — the Integrations LIST screen's load/create/pause/delete state.
 * `Integrations.unit.test.tsx` already exercises the full UI flow through a stubbed `fetch`; this
 * file is the hook's own injected-port coverage — see `integrations-port.hooks.ts` for why the
 * injection exists.
 *
 * `t`/`locale` (2026-08-11, standing i18n rule — see `use-integrations.hooks.ts`'s own file
 * header): every `useIntegrations({ port, t, locale })` call below passes `fakeT`/`fakeLocale`, matching
 * `wired-hooks-convention.md`'s own `t: (k) => k` example — except the dedicated "injected t/locale
 * are genuinely returned" group, which uses distinctive fakes to prove the values are not built
 * internally.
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
const fakeLocale = "en";

function subscriptionFixture(overrides: Partial<AdminWebhookSubscriptionResponse> = {}): AdminWebhookSubscriptionResponse {
  return {
    id: "sub1",
    label: "My webhook",
    targetUrl: "https://example.com/hooks",
    topics: ["post.published"],
    status: "active",
    secretVersion: 1,
    previousSecretVersion: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    disabledAt: null,
    lastDelivery: null,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the integrations fake preserves subscription state", () => {
  it("resumes a paused subscription without changing another subscription", async () => {
    const first = subscriptionFixture();
    const paused = subscriptionFixture({ id: "sub2", status: "paused" });
    const port = createFakeIntegrationsPort({ subscriptions: [first, paused] });
    expect(await port.pauseIntegrationSubscription({ id: "sub2", paused: false })).toEqual({ subscription: { ...paused, status: "active" } });
    expect(await port.listIntegrationSubscriptions()).toEqual({ subscriptions: [first, { ...paused, status: "active" }] });
    expect(paused.status).toBe("paused");
  });

  it("rejects pausing an unknown subscription without changing the store", async () => {
    const seed = subscriptionFixture();
    const port = createFakeIntegrationsPort({ subscriptions: [seed] });
    await expect(port.pauseIntegrationSubscription({ id: "missing", paused: true })).rejects.toThrow("fake integrations port: unknown subscription missing");
    expect(await port.listIntegrationSubscriptions()).toEqual({ subscriptions: [seed] });
  });

  it("rejects deleting an unknown subscription without removing an existing one", async () => {
    const seed = subscriptionFixture();
    const port = createFakeIntegrationsPort({ subscriptions: [seed] });
    await expect(port.deleteIntegrationSubscription({ id: "missing" })).rejects.toThrow("fake integrations port: unknown subscription missing");
    expect(await port.listIntegrationSubscriptions()).toEqual({ subscriptions: [seed] });
  });
});

describe("useIntegrations — injected port", () => {
  it("resumes a paused subscription through the port and refreshes its status", async () => {
    const paused = subscriptionFixture({ status: "paused" });
    const port = createFakeIntegrationsPort({ subscriptions: [paused] });
    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).toEqual([paused]));

    await act(async () => result.current.onTogglePause(paused));

    await waitFor(() => expect(result.current.subscriptions).toEqual([{ ...paused, status: "active" }]));
    expect(port.subscriptions).toEqual([{ ...paused, status: "active" }]);
  });

  it("leaves the list intact when delete has no pending confirmation", async () => {
    const subscription = subscriptionFixture();
    const port = createFakeIntegrationsPort({ subscriptions: [subscription] });
    const deleteSubscription = vi.spyOn(port, "deleteIntegrationSubscription");
    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).toEqual([subscription]));

    await act(async () => result.current.onDelete());

    expect(deleteSubscription).not.toHaveBeenCalled();
    expect(port.subscriptions).toEqual([subscription]);
    expect(result.current.pendingDelete).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("keeps a failed create draft in the form rather than reporting a page-level error", async () => {
    const port = {
      ...createFakeIntegrationsPort(),
      createIntegrationSubscription: async () => { throw new Error("creation denied"); },
    };
    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).toEqual([]));
    act(() => {
      result.current.setFormOpen(true);
      result.current.setLabel("Draft hook");
      result.current.setTargetUrl("https://example.com/draft");
      result.current.setTopics("post.published");
    });

    await act(async () => result.current.onCreate({ preventDefault: () => {} } as React.FormEvent));

    await waitFor(() => expect(result.current.formError).toBe("failed to create subscription"));
    expect(result.current.formOpen).toBe(true);
    expect(result.current.label).toBe("Draft hook");
    expect(result.current.targetUrl).toBe("https://example.com/draft");
    expect(result.current.topics).toBe("post.published");
    expect(result.current.error).toBeNull();
    expect(result.current.saving).toBe(false);
  });

  it("loads subscriptions on mount from the fake port's seed, with no fetch involved", async () => {
    const networkMock = vi.fn();
    vi.stubGlobal("fetch", networkMock);
    const port = createFakeIntegrationsPort({ subscriptions: [subscriptionFixture()] });

    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });

    await waitFor(() => expect(result.current.subscriptions).not.toBeNull());
    expect(result.current.subscriptions).toEqual([subscriptionFixture()]);
    expect(result.current.error).toBeNull();
    // Proves the injection actually took, not just that the hook happened to resolve something —
    // a hook that still reached `api` internally would have hit this stub.
    expect(networkMock).not.toHaveBeenCalled();
  });

  it("onCreate adds through the port and reloads the list", async () => {
    const networkMock = vi.fn();
    vi.stubGlobal("fetch", networkMock);
    const port = createFakeIntegrationsPort();
    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).toEqual([]));

    act(() => {
      result.current.setLabel("New hook");
      result.current.setTargetUrl("https://example.com/new");
      result.current.setTopics("post.published, post.deleted");
    });
    await act(async () => {
      await result.current.onCreate({ preventDefault: () => {} } as unknown as React.FormEvent);
    });

    // `createMutation` invalidates `KEYS.list` rather than setting `subscriptions` directly from
    // its own response (2026-08-12, `@jini-ai/ui/fetch-query` migration) — the invalidated query's
    // background refetch is not guaranteed to have landed the instant `onCreate` resolves (`
    // invalidateQueries` is deliberately not awaited, `@jini-ai/ui/fetch-query`'s own comment), so
    // `waitFor` instead of a bare synchronous read.
    await waitFor(() => expect(result.current.subscriptions).toHaveLength(1));
    expect(result.current.subscriptions?.[0]?.label).toBe("New hook");
    expect(result.current.subscriptions?.[0]?.topics).toEqual(["post.published", "post.deleted"]);
    expect(result.current.formOpen).toBe(false);
    expect(networkMock).not.toHaveBeenCalled();
  });

  it("onTogglePause flips status through the port", async () => {
    const port = createFakeIntegrationsPort({ subscriptions: [subscriptionFixture({ status: "active" })] });
    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).toHaveLength(1));

    await act(async () => {
      await result.current.onTogglePause(subscriptionFixture({ status: "active" }));
    });

    // See `onCreate`'s own comment above — the invalidated `KEYS.list` refetch, not a direct
    // response assignment, is what updates `subscriptions` here.
    await waitFor(() => expect(result.current.subscriptions?.[0]?.status).toBe("paused"));
  });

  it("onDelete removes the pending subscription through the port", async () => {
    const port = createFakeIntegrationsPort({ subscriptions: [subscriptionFixture()] });
    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).toHaveLength(1));

    act(() => result.current.setPendingDelete(subscriptionFixture()));
    await act(async () => {
      await result.current.onDelete();
    });

    // See `onCreate`'s own comment above — the invalidated `KEYS.list` refetch, not a direct
    // response assignment, is what updates `subscriptions` here.
    await waitFor(() => expect(result.current.subscriptions).toEqual([]));
    expect(result.current.pendingDelete).toBeNull();
  });
});

describe("useIntegrations — injected t/locale are genuinely returned, not built internally", () => {
  /**
   * Standing i18n rule (2026-08-11, `Integrations.tsx` no longer imports `useAdminLocale` itself):
   * `t`/`locale` must come from the hook's required arguments, not something this hook
   * quietly rebuilds internally. Distinctive fakes (not the identity `fakeT`/`"en"` every other
   * test in this file uses) prove the returned values are literally the ones passed in — an
   * identity `t` or the same `fakeLocale` value would pass this same assertion even if the hook
   * silently ignored its arguments. Mirrors `use-post-editor.hooks.unit.test.tsx`'s identical
   * negative-verification group.
   */
  it("result.current.t/locale are exactly the injected values, not hook-internal ones", async () => {
    const port = createFakeIntegrationsPort({ subscriptions: [subscriptionFixture()] });
    const distinctiveT = ({ key }: { key: string }): string => `TRANSLATED[${key}]`;

    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: distinctiveT, locale: "fr" }), { wrapper });

    await waitFor(() => expect(result.current.subscriptions).toHaveLength(1));
    expect(result.current.t({ key: "Integrations" })).toBe("TRANSLATED[Integrations]");
    expect(result.current.t).toBe(distinctiveT);
    expect(result.current.locale).toBe("fr");
  });
});

describe("useIntegrations — content refresh bus", () => {
  afterEach(() => resetContentRefreshBus());

  it("re-reads the list when a content refresh fires, so an assistant-created webhook subscription appears without a reload", async () => {
    const port = createFakeIntegrationsPort({ subscriptions: [subscriptionFixture()] });
    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).toHaveLength(1));

    // The assistant's `webhooks_create_subscription` call landing server-side — the screen has no
    // other way to know it happened.
    port.subscriptions.push(subscriptionFixture({ id: "sub2", label: "Agent-made" }));
    expect(result.current.subscriptions).toHaveLength(1);

    act(() => publishContentRefresh());

    await waitFor(() => expect(result.current.subscriptions).toHaveLength(2));
  });

  it("refreshes on a notification that names webhooks, and ignores one that names only other resources", async () => {
    const port = createFakeIntegrationsPort({ subscriptions: [subscriptionFixture()] });
    const { result } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).toHaveLength(1));

    port.subscriptions.push(subscriptionFixture({ id: "sub2", label: "Agent-made" }));

    act(() => publishContentRefresh({ resources: ["taxonomy"] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.subscriptions).toHaveLength(1);

    act(() => publishContentRefresh({ resources: [WEBHOOKS_RESOURCE] }));
    await waitFor(() => expect(result.current.subscriptions).toHaveLength(2));
  });

  it("stops re-reading once unmounted", async () => {
    const port = createFakeIntegrationsPort({ subscriptions: [subscriptionFixture()] });
    const listSpy = vi.spyOn(port, "listIntegrationSubscriptions");
    const { result, unmount } = renderHook(() => useIntegrations({ queryHooks: { useFetchQuery, useFetchMutation, useInvalidate }, useContentRefreshSubscriptionHook: useContentRefreshSubscription, describeApiError, translate: tIntegrations, port: port, t: fakeT, locale: fakeLocale }), { wrapper });
    await waitFor(() => expect(result.current.subscriptions).toHaveLength(1));

    const callsWhileMounted = listSpy.mock.calls.length;
    unmount();
    act(() => publishContentRefresh());
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(listSpy).toHaveBeenCalledTimes(callsWhileMounted);
  });
});
