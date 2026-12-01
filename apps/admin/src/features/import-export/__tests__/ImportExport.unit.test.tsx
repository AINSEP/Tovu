import { act, fireEvent, render, renderHook, screen, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportExport } from "../ImportExport";
import { IMPORT_EXPORT_DICT, t } from "@jini-ai/admin/screens/import-export/import-export-i18n";
import { createFakeGitBackupPort } from "@jini-ai/admin/screens/import-export/hooks/git-backup-port.hooks";
import { useGitBackup } from "@jini-ai/admin/screens/import-export/hooks/use-git-backup.hooks";
import { GIT_BACKUP_HOST } from "../hooks/git-backup-dependencies.hooks";
import { useWiredSitesSectionAvailable } from "../hooks/import-export-dependencies.hooks";
import { publishContentRefresh } from "@jini-ai/admin/shell/lib/content-refresh-bus";
import { SITES_RESOURCE } from "@/features/sites/rules";

/** The Git backup card on a fake port with no connection, so no test here reaches the network. */
const useFakeGitBackup = ({ t: translate }: { t: (key: string) => string }) => useGitBackup({ port: createFakeGitBackupPort(), t: translate, host: GIT_BACKUP_HOST });
const identity = () => (key: string) => key;

/** Export and Import read their lists over `fetch`; answer every read with empty lists. */
beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => Response.json({ shares: [], imports: [] }))));
afterEach(() => vi.unstubAllGlobals());

function renderPanel({ tabId }: { tabId: string | null | undefined }, { sitesAvailable = false }: { sitesAvailable?: boolean } = {}) {
  return render(
    <ImportExport tabId={tabId} useGitBackup={useFakeGitBackup} useTransferTranslate={identity} useSitesAvailable={() => sitesAvailable} />,
  );
}

describe("Import & Export tabs (owner, 2026-10-25, option A)", () => {
  it("mounts Git backup on Other without reading Sites", async () => {
    const useSitesAvailable = vi.fn(() => true);
    render(<ImportExport tabId="other" useTranslate={identity} useGitBackup={useFakeGitBackup} useTransferTranslate={identity} useSitesAvailable={useSitesAvailable} />);
    expect(await screen.findByRole("heading", { name: "Git backup" })).toBeTruthy();
    expect(useSitesAvailable).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("opens Export by default, with Export Tovu site and no Publish button beside it", async () => {
    renderPanel({ tabId: null });
    expect(screen.getByRole("heading", { level: 1, name: "Import & Export" })).toBeTruthy();
    // No "Operations" kicker above the title (owner, 2026-10-25).
    expect(screen.queryByText("Operations")).toBeNull();
    expect(screen.getByRole("tab", { name: /Export/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Export Tovu site" })).toBeTruthy();
    // Removed from this page (owner, 2026-10-25): it republished the whole site, not the zip.
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    await waitFor(() => expect(screen.queryByText("Loading exports…")).toBeNull());
  });

  it("opens Import from ?tab=import, without Publish", async () => {
    renderPanel({ tabId: "import" });
    expect(screen.getByRole("tab", { name: /Import/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Import as a new site" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    await waitFor(() => expect(screen.queryByText("Loading imports…")).toBeNull());
  });

  it("offers a live website (which makes a new site) only where the Sites section can make one", () => {
    const view = renderPanel({ tabId: "import" });
    expect(screen.queryByLabelText("Website address")).toBeNull();
    expect(screen.getByText("This host can't make new sites, so it can't import a live website here.")).toBeTruthy();
    view.unmount();
    renderPanel({ tabId: "import" }, { sitesAvailable: true });
    expect(screen.getByLabelText("Website address")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "New site" })).toBeNull();
  });

  it("keeps the Static Site card and Git backup on Other", async () => {
    renderPanel({ tabId: "other" });
    expect(screen.getByRole("tab", { name: /Other/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("link", { name: "Open Static Site" }).getAttribute("href")).toBe("/admin/deployment?tab=static-site");
    expect(screen.queryByRole("link", { name: /Open (Export|Import) Site/ })).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Git backup" })).toBeTruthy();
    expect((await screen.findByRole("link", { name: "Open Source Control" })).getAttribute("href")).toBe("/admin/source-control");
  });

  it.each([
    ["export", "Export"],
    ["other", "Other"],
    ["import", "Import"],
    ["Import", "Export"],
    ["static", "Export"],
    ["nope", "Export"],
    [null, "Export"],
    [undefined, "Export"],
  ] as const)("opens %s as the %s tab through the shared screen", async (tabId, expected) => {
    renderPanel({ tabId });
    expect(screen.getByRole("tab", { name: expected })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.queryByText(/Loading (exports|imports)…/)).toBeNull());
  });

  it("shows Export and Import without a Soon tag (both work), and every tab navigates", () => {
    renderPanel({ tabId: "other" });
    expect(document.querySelector(".jini-page.jini-import-export-page")).toBeTruthy();
    for (const [name, search] of [[/Export/, "?tab=export"], [/Import/, "?tab=import"], [/Other/, "?tab=other"]] as const) {
      const tab = screen.getByRole("tab", { name: name });
      expect(tab.hasAttribute("disabled")).toBe(false);
      fireEvent.click(tab);
      expect(window.location.pathname.endsWith("/import-export")).toBe(true);
      expect(window.location.search).toBe(search);
    }
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute("data-agent-element"), tab.getAttribute("data-agent-label")])).toEqual([
      ["Export", "import-export-tab-export", "Switch to the Export tab — make a .tovu.zip of this site and manage its share links"],
      ["Import", "import-export-tab-import", "Switch to the Import tab — import a share link, a .tovu.zip or a live website"],
      ["Other", "import-export-tab-other", "Switch to the Other tab — static site export and Git backup"],
    ]);
    expect(tabs.every((tab) => !tab.getAttribute("data-agent-label")?.includes("coming soon"))).toBe(true);
    expect(tabs.every((tab) => tab.querySelector(".jini-tab-bar-tag") === null)).toBe(true);
    expect(screen.queryByText("Soon")).toBeNull();
  });
});

describe("useWiredSitesSectionAvailable", () => {
  it("is false in the desktop shell without reading the sites list", () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const { result } = renderHook(() => useWiredSitesSectionAvailable({}, { desktop: true }));
    expect(result.current).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("follows the server's switchingEnabled in a browser", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ sites: [], switchingEnabled: true, currentSite: null, persistedSiteName: null })));
    const { result } = renderHook(() => useWiredSitesSectionAvailable({}, { desktop: false }));
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("turns off making sites when a refresh fails, as the router drops the Sites route", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ sites: [], switchingEnabled: true, currentSite: null, persistedSiteName: null }))
        .mockResolvedValue(Response.json({ error: "boom" }, { status: 500 })),
    );
    const { result } = renderHook(() => useWiredSitesSectionAvailable({}, { desktop: false }));
    await waitFor(() => expect(result.current).toBe(true));
    act(() => publishContentRefresh({ resources: [SITES_RESOURCE] }));
    await waitFor(() => expect(result.current).toBe(false));
  });
});

it("renders through the translator it is given", () => {
  render(<ImportExport tabId="other" useTranslate={() => (key) => `[${key}]`} useGitBackup={useFakeGitBackup} />);
  expect(screen.getByRole("heading", { level: 1, name: "[Import & Export]" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: /\[Other\]/ })).toBeTruthy();
  expect(screen.getByText("[Read-only HTML of the published pages, for any static host.]")).toBeTruthy();
});

it("carries every key in every locale", () => {
  const keys = Object.keys(IMPORT_EXPORT_DICT.es);
  for (const [locale, entries] of Object.entries(IMPORT_EXPORT_DICT)) expect(Object.keys(entries), locale).toEqual(keys);
  expect(keys).toEqual(expect.arrayContaining(["Export", "Import", "Other"]));
  expect(keys).not.toContain("Soon");
  expect(t({ locale: "fr", key: "Open" })).toBe("Ouvrir");
  expect(t({ locale: "fr", key: "Other" })).toBe("Autres");
});

it("opens Export when the host is mounted without any tab prop", async () => {
  render(<ImportExport useTranslate={identity} useGitBackup={useFakeGitBackup} useTransferTranslate={identity} />);
  expect(screen.getByRole("tab", { name: "Export" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("button", { name: "Export Tovu site" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText("Loading exports…")).toBeNull());
});
