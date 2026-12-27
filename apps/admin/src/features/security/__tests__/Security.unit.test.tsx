import { render, screen, within, fireEvent, waitFor } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Security } from "../Security";
import { ownerMfaPort, ownerPasskeySettingsPort, ownerRecoveryPort } from "../../../lib/owner-clients";
import { tSecurity } from "../../../lib/i18n-common";
import { SITE_KEY_MANAGE_PERMISSION } from "../rules";
import type { AccessTokensController } from "@jini-ai/admin/security/host/hooks/use-access-tokens.hooks";
import type { SecurityPermissionsController } from "@jini-ai/admin/security/host/hooks/use-security-permissions.hooks";
import type { SiteKeyController } from "@jini-ai/integrations/react/site-key/hooks/use-site-key.hooks";

/**
 * @file `Security` — the page shell around `AccessTokensTab`/`SiteKeyTab` (`resolveActiveTabId`,
 * the page header, and the `TabBar`). Mirrors `SourceControl.unit.test.tsx`'s page-shell block;
 * `AccessTokensTab`'s own body is `AccessTokensTab.unit.test.tsx`'s job, not this file's, so its
 * fixture only needs to satisfy `useAccessTokensHook`'s type — its own `useOtherCredentialsHook`
 * default (real `useWiredOtherCredentials`, unmocked `lib/api`) degrades harmlessly the same way
 * `use-admin-execution-credential`'s own doc describes: a failed fetch in a test environment
 * settles to an empty/unset state rather than throwing. `useSiteKeyHook` is given an explicit
 * fixture instead of relying on that same degrade-harmlessly behavior — `SiteKeyTab`'s own body
 * is covered by `SiteKeyTab.unit.test.tsx`, so this file passes an explicit fixture rather than
 * depending on that suite's real `lib/api` degrade behavior.
 *
 * `useSecurityPermissionsHook` is ALWAYS supplied explicitly below (never left at its real
 * `useWiredSecurityPermissions` default) — the whole point of these tests is the site key tab's
 * permission gate (2026-09-10), so each test states which principal it is exercising rather than
 * relying on however an unmocked `/auth/me` happens to degrade in jsdom.
 */

function makeAccessTokens(overrides: Partial<AccessTokensController> = {}): AccessTokensController {
  return {
    groups: [],
    loadError: null,
    query: "",
    setQuery: () => {},
    category: "all",
    setCategory: () => {},
    totalCount: 0,
    matchCount: 0,
    worksForOptions: [],
    setExistingField: () => {},
    replaceToken: async () => {},
    removeToken: async () => {},
    makeDefault: async () => {},
    openAddForm: () => {},
    closeAddForm: () => {},
    setAddField: () => {},
    createToken: async () => {},
    customAddForm: { name: "", category: "general", baseUrl: "", additionalHosts: "", token: "", username: "", worksFor: [], saving: false, error: null },
    setCustomAddField: () => {},
    resetCustomAddForm: () => {},
    createCustomCredential: async () => false,
    customKeyBusy: {},
    setCustomKeyUse: async () => {},
    t: (key: string) => key,
    ...overrides,
  };
}

function makeSiteKey(overrides: Partial<SiteKeyController> = {}): SiteKeyController {
  return {
    status: undefined,
    loadError: null,
    revealing: false,
    revealError: null,
    revealedHex: null,
    reveal: async () => {},
    hideRevealed: () => {},
    generating: false,
    generateError: null,
    generate: async () => {},
    refresh: async () => {},
    t: (key: string) => key,
    ...overrides,
  };
}

function makePermissions(canManageSiteKey: boolean): SecurityPermissionsController {
  return { canManageSiteKey };
}

function renderPage(options: { tabId?: string | null; canManageSiteKey: boolean }) {
  return render(
    <Security
      tabId={options.tabId}
      useAccessTokensHook={() => makeAccessTokens()}
      useSiteKeyHook={() => makeSiteKey()}
      useSecurityPermissionsHook={() => makePermissions(options.canManageSiteKey)}
    />
  );
}

afterEach(() => {
  // `navigate()` drives real `history.pushState` — same cleanup convention
  // `SourceControl.unit.test.tsx`'s cross-link block uses, so one test's click never leaks into the next.
  window.history.replaceState(null, "", "/");
});

describe("Security — page shell", () => {
  it("keeps the recovery status visible through the page translator", () => {
    renderPage({ canManageSiteKey: false });
    expect(screen.getByText("Loading owner recovery…")).toBeInTheDocument();
  });

  it("renders a page header (Operations kicker, Secrets title)", () => {
    renderPage({ canManageSiteKey: false });
    expect(screen.getByText("Operations")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Secrets" })).toBeInTheDocument();
  });

  it("renders the AccessTokensTab body underneath, not just the tab bar", () => {
    renderPage({ canManageSiteKey: false });
    // `Security` supplies the real `useOtherCredentialsHook` here (unmocked lib/api, degrades to an
    // empty/loading state in a test environment) — this only proves `Security` mounts
    // `AccessTokensTab` at all, which `AccessTokensTab.unit.test.tsx` covers in full.
    expect(screen.getByText("Loading access tokens…")).toBeInTheDocument();
  });

  it("handleTabChange navigates to the clicked tab's own URL, replacing history", async () => {
    const user = userEvent.setup();
    renderPage({ canManageSiteKey: true });
    const historyLength = window.history.length;
    await user.click(screen.getByRole("tab", { name: /Access Tokens/ }));
    expect(window.history.length).toBe(historyLength);
    expect(window.location.pathname).toBe("/admin/access-tokens");
    expect(window.location.search).toBe("?tab=access-tokens");
  });

  describe("Site key tab — gated on admin.security.site-key.manage (2026-09-10)", () => {
    it("C3: publishes the site-key handle and navigates to the site-key tab URL", async () => {
      const user = userEvent.setup();
      renderPage({ tabId: "access-tokens", canManageSiteKey: true });
      const tab = screen.getByRole("tab", { name: /Site key/ });
      expect(tab).toHaveAttribute("data-agent-element", "security-tab-site-key");
      await user.click(tab);
      expect(window.location.pathname).toBe("/admin/access-tokens");
      expect(window.location.search).toBe("?tab=site-key");
    });

    it("C3: a retired bookmark falls back to Access Tokens even for a site-key manager", () => {
      const retiredTabId = ["site", "token"].join("-");
      const { container } = renderPage({ tabId: retiredTabId, canManageSiteKey: true });
      expect(screen.getByRole("tab", { name: /Access Tokens/ })).toHaveAttribute("aria-selected", "true");
      expect(container.querySelector('[data-agent-element="security-site-key"]')).not.toBeInTheDocument();
    });

    it("shows the Site key tab and its panel for a principal WITH the permission", () => {
      const { container } = renderPage({ tabId: "site-key", canManageSiteKey: true });
      const tablist = screen.getByRole("tablist");
      expect(within(tablist).getAllByRole("tab")).toHaveLength(2);
      const tab = within(tablist).getByRole("tab", { name: /Site key/ });
      expect(tab).toHaveAttribute("aria-selected", "true");
      const panel = container.querySelector<HTMLElement>('[data-agent-element="security-site-key"]')!;
      expect(panel).toBeInTheDocument();
      expect(within(panel).getByText("Loading…")).toBeInTheDocument();
    });

    it("publishes the localized site-key tab label without the hidden Generate action", () => {
      renderPage({ tabId: "site-key", canManageSiteKey: true });
      expect(screen.getByRole("tab", { name: /Site key/ })).toHaveAttribute(
        "data-agent-label",
        "Switch to the site key tab"
      );
    });

    it("hides the Site key tab entirely for a principal WITHOUT the permission", () => {
      const { container } = renderPage({ canManageSiteKey: false });
      // Jini 0.7.48 draws no tab bar when Access Tokens is the only panel; the panel still shows.
      expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
      expect(container.querySelector('[data-agent-element="security-access-tokens"]')).toBeInTheDocument();
    });

    it("resolves a direct ?tab=site-key link to Access Tokens for a principal WITHOUT the permission, rendering neither the tab nor its panel", () => {
      const { container } = renderPage({ tabId: "site-key", canManageSiteKey: false });
      expect(container.querySelector('[data-agent-element="security-access-tokens"]')).toBeInTheDocument();
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
      // `SiteKeyTab.tsx`'s own root `<div>` carries `data-agent-element="security-site-key"`
      // (`agentHandle` — a plain data attribute, NOT a real ARIA role/label). Its absence proves the
      // panel itself never mounted, not just that its tab button is hidden.
      expect(container.querySelector('[data-agent-element="security-site-key"]')).not.toBeInTheDocument();
      expect(screen.queryByRole("tab", { name: "Site key" })).not.toBeInTheDocument();
    });

    it("still resolves an absent or unrecognized ?tab= value to Access Tokens regardless of permission", () => {
      renderPage({ tabId: "not-a-real-tab", canManageSiteKey: true });
      expect(screen.getByRole("tab", { name: /Access Tokens/ })).toHaveAttribute("aria-selected", "true");
    });
  });
});

describe("Security — default permissions wiring", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the viewer's permissions from /auth/me and offers the Site key tab to a site-key manager", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(String(url));
      return Response.json({ user: { id: "admin" }, effectivePermissions: [SITE_KEY_MANAGE_PERMISSION] });
    });
    render(<Security tabId="site-key" useAccessTokensHook={() => makeAccessTokens()} useSiteKeyHook={() => makeSiteKey()} />);
    expect(await screen.findByRole("tab", { name: /Site key/ })).toHaveAttribute("aria-selected", "true");
    expect(urls).toContain("/api/admin/v1/auth/me");
  });
});

// The retired module host used to own these assertions; exercise the route that users open.
describe("Security — live owner controls", () => {
  afterEach(() => vi.restoreAllMocks());

  function prepareOwner(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
    const codes = Array.from({ length: 10 }, (_, index) => `fixture-code-${index + 1}`);
    vi.spyOn(ownerMfaPort, "status").mockResolvedValue({ isOwner: true, available: true, enrolled: false });
    vi.spyOn(ownerPasskeySettingsPort, "status").mockResolvedValue({ isOwner: true, credentials: [] });
    vi.spyOn(ownerRecoveryPort, "status").mockResolvedValue({ isOwner: true, available: true, desktopOwnerReset: true });
    const issue = vi.spyOn(ownerRecoveryPort, "issue").mockResolvedValue({ codes });
    const reset = vi.spyOn(ownerRecoveryPort, "reset").mockResolvedValue(undefined);
    return { codes, issue, reset };
  }

  it("renders TOTP, recovery codes and passkeys in order, and issues all ten codes", async () => {
    const { codes, issue } = prepareOwner();
    renderPage({ canManageSiteKey: false });
    await screen.findByRole("heading", { name: "Passkeys" });
    await screen.findByRole("heading", { name: "Recovery codes" });
    await screen.findByRole("heading", { name: "Authenticator app" });
    const headings = screen.getAllByRole("heading", { level: 3 }).map(heading => heading.textContent);
    expect(headings.slice(0, 3)).toEqual(["Authenticator app", "Recovery codes", "Passkeys"]);
    const recovery = screen.getByRole("heading", { name: "Recovery codes" }).closest("section")!;
    fireEvent.change(within(recovery).getAllByLabelText("Current owner password")[0]!, { target: { value: "fixture-password" } });
    fireEvent.click(within(recovery).getByRole("button", { name: "Generate recovery codes" }));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
    for (const code of codes) expect(await within(recovery).findByText(code, { exact: false })).toBeInTheDocument();
  });

  it("resets the owner password only after matching confirmation", async () => {
    const { reset } = prepareOwner();
    const user = userEvent.setup();
    renderPage({ canManageSiteKey: false });
    await user.click(await screen.findByText("Reset owner password", { selector: "summary" }));
    await user.type(screen.getByLabelText("New owner password", { selector: "input" }), "fixture-new-password");
    const confirmation = screen.getByLabelText("Confirm new owner password", { selector: "input" });
    const submit = screen.getByRole("button", { name: "Reset password and sign out sessions" });
    await user.type(confirmation, "wrong-confirmation");
    await user.click(submit);
    expect(screen.getByText(/The passwords do not match/)).toBeInTheDocument();
    expect(reset).not.toHaveBeenCalled();
    await user.clear(confirmation);
    await user.type(confirmation, "fixture-new-password");
    await user.click(submit);
    expect(reset).toHaveBeenCalledExactlyOnceWith({ password: "fixture-new-password" });
    expect(await screen.findByText("Owner password reset. All sessions and recovery codes were invalidated. Reopen the site or sign in with your new password.")).toBeInTheDocument();
  });

  it("keeps pending owner copy localized through the live screen's injected locale hook", () => {
    vi.spyOn(ownerRecoveryPort, "status").mockReturnValue(new Promise(() => {}));
    const useLocale = vi.fn(() => "es");
    render(<Security useAdminLocaleHook={useLocale} useSecurityPermissionsHook={() => makePermissions(false)}
      useAccessTokensHook={() => makeAccessTokens()} useSiteKeyHook={() => makeSiteKey()} />);
    expect(screen.getByText(tSecurity({ locale: "es", key: "Loading owner recovery…" }))).toBeInTheDocument();
    expect(useLocale).toHaveBeenCalled();
  });
});
