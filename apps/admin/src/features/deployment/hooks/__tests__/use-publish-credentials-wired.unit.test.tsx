import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";

/**
 * @file Coverage for `STATIC_SITE_TAB_PROPS.hooks.usePublishCredentialsHook` — the retained host
 * entry point that binds the real port and resolved locale. Kept separate from
 * `use-publish-credentials.unit.test.ts`
 * (which drives `usePublishCredentials` entirely through an injected fake port) because this one
 * test needs a module-level `vi.mock` of the security API and `@/hooks/use-admin-locale.hooks`, which
 * would otherwise apply (harmlessly, but needlessly) to every test in that much larger file.
 */

const { listPublishCredentials } = vi.hoisted(() => ({ listPublishCredentials: vi.fn() }));

vi.mock("@/features/security/security-host-ports", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/security/security-host-ports")>();
  return { ...actual, securityApi: { ...actual.securityApi, listPublishCredentials } };
});

vi.mock("@/hooks/use-admin-locale.hooks", () => ({ useAdminLocale: () => "en" }));

const { STATIC_SITE_TAB_PROPS } = await import("../../StaticSiteTab");

function wrapper({ children }: { children: React.ReactNode }, _optional = {}) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}

describe("STATIC_SITE_TAB_PROPS.hooks.usePublishCredentialsHook", () => {
  it("binds the real port and locale, loading rows through it", async () => {
    listPublishCredentials.mockResolvedValue({ credentials: [], executionMode: "self-hosted-cli" });
    const targets = [
      { id: "host-a", label: "Host A", configFields: [], credential: { tokenField: "token", fields: [{ name: "token", label: "Token", required: true, secret: true as const }] } },
      { id: "host-b", label: "Host B", configFields: [] },
    ];
    const { result } = renderHook(() => STATIC_SITE_TAB_PROPS.hooks.usePublishCredentialsHook({ targets }), { wrapper });

    await waitFor(() => expect(result.current.rows).not.toBeUndefined());
    expect(listPublishCredentials).toHaveBeenCalledWith();
    expect(result.current.rows?.map((row) => row.providerId)).toEqual(["host-a"]); // host-b takes no saved credential
    expect(result.current.t("Copy")).toBe("Copy"); // fakeT-equivalent identity for an untranslated key in "en"
  });
});
