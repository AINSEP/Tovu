import { act, render, renderHook, screen, waitFor } from "@/__tests__/render-with-jini-kits";
import { describe, expect, it, vi } from "vitest";
import type { AdminSitesSnapshot } from "@jini-ai/core/contracts/site/admin-sites";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { CreateSiteOnboarding, type CreateSiteOnboardingProps } from "../CreateSiteOnboarding";
import { createFakeSitesPort } from "../hooks/sites-dependencies.hooks";
import { useSites } from "../hooks/use-sites.hooks";

/** The shipping SQLite form keeps optional credentials absent and a labelled database fieldset. */
const fakeT = (key: string): string => key;
function wrapper({ children }: { children: React.ReactNode }) {
  return <FetchQueryProvider>{children}</FetchQueryProvider>;
}
const snapshot: AdminSitesSnapshot = {
  switchingEnabled: true, sites: [],
  currentSite: { dir: "/repo/sites/alpha", name: "alpha", dirOverridden: false, listed: true },
  persistedSiteName: null,
};

function renderOnboarding() {
  const controller: CreateSiteOnboardingProps["controller"] = {
    createName: "",
    adminPassword: "",
    setAdminPassword: vi.fn(),
    shownStarterPassword: null,
    setCreateName: vi.fn(),
    createNameError: null,
    createSite: vi.fn(),
    creating: false,
    switchingEnabled: true,
    t: fakeT,
  };
  return render(<CreateSiteOnboarding controller={controller} onCancel={vi.fn()} />);
}

describe("SQLite site creation", () => {
  it("creates with only the name when no password is entered", async () => {
    const createSite = vi.fn().mockResolvedValue({ site: { name: "gamma", dir: "/repo/sites/gamma", siteId: "id-1" }, agentPluginTokens: { status: "none", pluginIds: [] } });
    const port = createFakeSitesPort({ snapshot: snapshot }, { createSite });
    const { result } = renderHook(() => useSites(port, fakeT), { wrapper });
    await waitFor(() => expect(result.current.snapshot).toBeDefined());

    act(() => result.current.setCreateName("gamma"));
    await act(async () => result.current.createSite());

    await waitFor(() => expect(result.current.createdName).toBe("gamma"));
    expect(createSite).toHaveBeenCalledWith({ name: "gamma" });
    expect(Object.keys(createSite.mock.calls[0][0] as object)).toEqual(["name"]);
  });

  it("keeps unsupported vendor fields absent and the database fieldset labelled", () => {
    renderOnboarding();
    expect(screen.queryByRole("heading", { name: "Connect services" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Connect services" })).toBeNull();
    expect(screen.queryByPlaceholderText("Paste an access token")).toBeNull();
    expect(screen.queryByLabelText("Provider name")).toBeNull();
    expect(screen.queryByLabelText("Connection string or API endpoint")).toBeNull();
    const group = screen.getByRole("group", { name: "Database" });
    expect(group.tagName).toBe("FIELDSET");
    expect(group.querySelector("legend")?.textContent).toBe("Database");
  });

});
