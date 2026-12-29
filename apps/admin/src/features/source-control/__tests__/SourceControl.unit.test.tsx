import { fireEvent, render, screen, waitFor, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SourceControl } from "../source-control-panel";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import { useSourceControlCredentials } from "@/features/source-control/hooks/source-control-credentials-dependencies.hooks";
import { createFakeSourceControlCredentialsPort } from "../hooks/source-control-credentials-dependencies.hooks";
import type { SourceControlCredentialRowState, SourceControlCredentialsController } from "@jini-ai/devops/source-control/react/hooks/use-source-control-credentials.hooks";
import type { AdminSourceControlCredentialSummary, AdminSourceControlProviderId } from "@jini-ai/admin/source-control/api/source-control-api.types";
import { sourceControlProviders, type SourceControlProviderInfo } from "@jini-ai/devops/source-control/react/rules";
import { FORGE_PROVIDER, GITHUB_PROVIDER } from "./source-control-providers.fixture";

/** Three listed hosts: GitHub, Codeberg (token only), Forge (token plus a required username). */
const PROVIDERS: readonly SourceControlProviderInfo[] = sourceControlProviders({ descriptors: [GITHUB_PROVIDER, { id: "codeberg", label: "Codeberg" }, FORGE_PROVIDER], credentials: [] });

/**
 * @file `SourceControl`, driven through its one `useSourceControlCredentialsHook` DI seam — same
 * fixture-controller convention `StaticSiteTab.unit.test.tsx` established for
 * `usePublishCredentialsHook`. The hook's own load/save mechanics are
 * `use-source-control-credentials.unit.test.tsx`'s job, not this file's — this file only proves the
 * component renders the right markup for each row state, and pins the two defects this page was
 * briefed NOT to inherit from the Static Site tab's own credential rows: a bare, affordance-less
 * collapsed row, and "updated" wording on a saved-credential timestamp.
 *
 * 2026-08-16 density pass: every row is now a `<details>` (not just the connected one), sharing one
 * exclusive `name="source-control-provider"` accordion group — see `ProvidersTab.tsx`'s own header
 * for why. The old "a not-yet-connected row has no <details> at all" assertion is gone because that
 * is no longer true by design, not because it was stale. New coverage below proves the accordion's
 * default-open logic instead. Assertions here lean on the `open` ATTRIBUTE (a real DOM attribute,
 * observable regardless of jsdom's own rendering fidelity) rather than on content visibility where
 * the two diverge, for the same reason the pre-existing connected-row tests already open a row via
 * `user.click` before querying inside it.
 */

const fakeT = (key: string): string => key;

function credentialRowFixture(
  providerId: AdminSourceControlProviderId,
  overrides: Partial<SourceControlCredentialRowState> = {}
): SourceControlCredentialRowState {
  const info = PROVIDERS.find((provider) => provider.id === providerId) ?? sourceControlProviders({ descriptors: [], credentials: [{ providerId }] })[0]!;
  return { providerId, info, saved: undefined, token: "", values: {}, readyToSave: false, saving: false, error: null, ...overrides };
}

function savedCredential(overrides: Partial<AdminSourceControlCredentialSummary> = {}): AdminSourceControlCredentialSummary {
  return {
    id: "cred-1",
    providerId: "github",
    label: "default",
    configured: true,
    isDefault: true,
    createdAt: "2026-08-15T09:30:00.000Z",
    updatedAt: "2026-08-15T09:30:00.000Z",
    ...overrides,
  };
}

type ControllerFixtureOverrides = Partial<Omit<SourceControlCredentialsController, "rows">> & {
  rows?: SourceControlCredentialRowState[];
  rowOverrides?: Partial<Record<AdminSourceControlProviderId, Partial<SourceControlCredentialRowState>>>;
};

function controllerFixture(overrides: ControllerFixtureOverrides = {}): SourceControlCredentialsController {
  // `"rows" in overrides` rather than `rows ?? <default>` — a caller explicitly passing
  // `rows: undefined` (to simulate the loading state) must NOT fall through to the default array,
  // which is exactly what `??` would do since it can't tell "not passed" apart from "passed as
  // undefined". Destructuring first, THEN checking presence on the original object, keeps both
  // cases distinguishable.
  const hasExplicitRows = "rows" in overrides;
  const { rows, rowOverrides, ...rest } = overrides;
  return {
    rows: hasExplicitRows ? rows : PROVIDERS.map((provider) => credentialRowFixture(provider.id, rowOverrides?.[provider.id])),
    loadError: null,
    setToken: vi.fn(),
    setField: vi.fn(),
    save: vi.fn().mockResolvedValue(undefined),
    t: fakeT,
    providersNotice: null,
    ...rest,
  };
}

function renderPage(overrides: ControllerFixtureOverrides = {}, props: { tabId?: string | null } = {}) {
  return render(<SourceControl tabId={props.tabId} useSourceControlCredentialsHook={() => controllerFixture(overrides)} />);
}

describe("SourceControl — page shell: tabbed like Deployment, not a bare settings-style card", () => {
  it("subscribes both the shell and Providers tab to the injected locale", () => {
    const useAdminLocaleHook = vi.fn(() => "es");
    render(<SourceControl useAdminLocaleHook={useAdminLocaleHook} useSourceControlCredentialsHook={() => controllerFixture()} />);
    expect(screen.getByRole("heading", { name: "Control de código fuente" })).toBeInTheDocument();
    expect(useAdminLocaleHook).toHaveBeenCalledTimes(2);
  });

  it("uses the injected locale for the live credentials controller's copy", async () => {
    vi.stubGlobal("fetch", async (url: RequestInfo | URL) => {
      if (String(url).endsWith("/system/source-control/providers")) return Response.json({ providers: [GITHUB_PROVIDER], switchedOff: [], refusals: [] });
      if (String(url).endsWith("/system/source-control/credentials")) return Response.json({ credentials: [] });
      throw new Error(`Unexpected request: ${url}`);
    });
    try {
      render(<SourceControl useAdminLocaleHook={() => "es"} />);
      expect(screen.getByText("Cargando conexiones…")).toBeInTheDocument();
      expect(await screen.findByRole("heading", { name: "Conectar GitHub" })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders a page header (Operations kicker, Source Control title) above a TabBar", () => {
    renderPage();
    expect(screen.getByText("Operations")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Source Control" })).toBeInTheDocument();
  });

  it("shows exactly one active Providers tab in the TabBar", () => {
    renderPage();
    const tablist = screen.getByRole("tablist");
    const providersTab = within(tablist).getByRole("tab", { name: /Providers/ });
    expect(providersTab).toHaveAttribute("aria-selected", "true");
    expect(within(tablist).getAllByRole("tab")).toHaveLength(1);
  });

  it("clicking the Providers tab replaces the URL with its own ?tab= link", () => {
    window.history.replaceState(null, "", "/source-control?tab=typo");
    const replaceState = vi.spyOn(window.history, "replaceState");
    const lengthBefore = window.history.length;
    renderPage({}, { tabId: "typo" });
    fireEvent.click(within(screen.getByRole("tablist")).getByRole("tab", { name: /Providers/ }));
    expect(window.location.pathname + window.location.search).toMatch(/\/source-control\?tab=providers$/);
    expect(window.history.length).toBe(lengthBefore);
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState.mock.calls[0]?.[2]).toMatch(/\/source-control\?tab=providers$/);
    replaceState.mockRestore();
    window.history.replaceState(null, "", "/");
  });

  it("falls back to the Providers tab for an absent or unrecognized ?tab= value", () => {
    renderPage({}, { tabId: "not-a-real-tab" });
    expect(screen.getByRole("tab", { name: /Providers/ })).toHaveAttribute("aria-selected", "true");
  });
});

describe("SourceControl — loading and error states", () => {
  it("shows a loading line before rows resolve", () => {
    renderPage({ rows: undefined });
    expect(screen.getByText("Loading connections…")).toBeInTheDocument();
  });

  it("shows the load error instead of any rows when the initial load failed", () => {
    renderPage({ rows: undefined, loadError: "Could not load source control connections (network down)." });
    expect(screen.getByRole("status")).toHaveTextContent("Could not load source control connections (network down).");
    expect(screen.queryByText("Loading connections…")).not.toBeInTheDocument();
  });
});

describe("SourceControl — Providers tab: three flat provider rows, not sub-tabs", () => {
  it("renders one row per provider, GitHub first", () => {
    renderPage();
    expect(screen.getByRole("heading", { name: /Connect GitHub/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Connect Codeberg/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Connect Forge/ })).toBeInTheDocument();
  });

  it("shows a host's declared extra field (Forge's Username) but not on hosts that declare none, once each row is open", async () => {
    const user = userEvent.setup();
    renderPage();
    const headings = screen.getAllByRole("heading", { level: 3 });
    const forgeHeading = headings.find((h) => h.textContent?.includes("Forge"))!;
    const forgeRow = forgeHeading.closest<HTMLElement>(".source-control-row")!;
    // Forge is not the first unconnected provider (GitHub is), so it starts collapsed — open it
    // by clicking its own summary before looking for its fields, same dance the connected-row tests
    // below already use for a collapsed row.
    await user.click(forgeHeading);
    expect(within(forgeRow).getByLabelText("Username")).toBeInTheDocument();

    // GitHub is the first unconnected provider, so it is open by default — no click needed.
    const githubRow = headings.find((h) => h.textContent?.includes("GitHub"))!.closest<HTMLElement>(".source-control-row")!;
    expect(within(githubRow).queryByLabelText("Username")).not.toBeInTheDocument();
  });

  it("Save stays disabled until the row's required fields are filled in, then calls save(providerId)", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    const setToken = vi.fn();
    renderPage({ save, setToken, rowOverrides: { github: { token: "ghp_abc", readyToSave: true } } });

    const githubHeading = screen.getByRole("heading", { name: /Connect GitHub/ });
    const githubRow = githubHeading.closest<HTMLElement>(".source-control-row")!;
    const saveButton = within(githubRow).getByRole("button", { name: "Save" });
    expect(saveButton).toBeEnabled();

    await user.click(saveButton);
    expect(save).toHaveBeenCalledWith("github");
  });

  it("typing updates each provider's own token and declared fields before saving", async () => {
    const user = userEvent.setup();
    const createCredential = vi.fn(async ({ connection }: { connection: { providerId: AdminSourceControlProviderId } }) => savedCredential({ providerId: connection.providerId }));
    const port = createFakeSourceControlCredentialsPort({
      listProviders: async () => ({ providers: [GITHUB_PROVIDER, { id: "codeberg", label: "Codeberg" }, FORGE_PROVIDER], switchedOff: [], refusals: [] }),
      listCredentials: async () => ({ credentials: [] }),
      createCredential,
    });
    render(
      <FetchQueryProvider>
        <SourceControl useSourceControlCredentialsHook={() => useSourceControlCredentials({ port: port, t: fakeT, locale: "en" })} />
      </FetchQueryProvider>,
    );
    const codebergHeading = await screen.findByRole("heading", { name: /Connect Codeberg/ });
    await user.click(codebergHeading);
    const codeberg = within(codebergHeading.closest<HTMLElement>(".source-control-row")!);
    expect(codeberg.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(codeberg.getByLabelText("Access token"), "cb-token");
    expect(codeberg.getByRole("button", { name: "Save" })).toBeEnabled();
    await user.click(codeberg.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(createCredential).toHaveBeenCalledWith({
      label: "default", connection: { providerId: "codeberg", token: "cb-token" },
    }));

    const forgeHeading = screen.getByRole("heading", { name: /Connect Forge/ });
    await user.click(forgeHeading);
    const forge = within(forgeHeading.closest<HTMLElement>(".source-control-row")!);
    expect(forge.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(forge.getByLabelText("API token"), "forge-token");
    expect(forge.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(forge.getByLabelText("Username"), "alice");
    expect(forge.getByRole("button", { name: "Save" })).toBeEnabled();
    await user.click(forge.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(createCredential).toHaveBeenCalledWith({
      label: "default", connection: { providerId: "forge", token: "forge-token", username: "alice" },
    }));
    expect(createCredential).toHaveBeenCalledTimes(2);
  });

  it("disables a saving row and shows a failed row's alert", async () => {
    const user = userEvent.setup();
    const save = vi.fn();
    renderPage({ save, rowOverrides: {
      github: { readyToSave: true, saving: true },
      codeberg: { error: "Could not save Codeberg token." },
    } });
    const github = within(screen.getByRole("heading", { name: /Connect GitHub/ }).closest<HTMLElement>(".source-control-row")!);
    const saving = github.getByRole("button", { name: "Saving…" });
    expect(saving).toBeDisabled();
    await user.click(saving);
    expect(save).not.toHaveBeenCalled();
    const codebergHeading = screen.getByRole("heading", { name: /Connect Codeberg/ });
    await user.click(codebergHeading);
    const codeberg = within(codebergHeading.closest<HTMLElement>(".source-control-row")!);
    expect(codeberg.getByRole("alert")).toHaveTextContent("Could not save Codeberg token.");
    expect(github.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("disables Save for a not-ready row (blank token)", () => {
    renderPage();
    const githubHeading = screen.getByRole("heading", { name: /Connect GitHub/ });
    const githubRow = githubHeading.closest<HTMLElement>(".source-control-row")!;
    expect(within(githubRow).getByRole("button", { name: "Save" })).toBeDisabled();
  });
});

describe("SourceControl — a saved connection whose host is not listed (IRON RULE)", () => {
  it("still shows the row, says its plugin is off or missing, and renders no token form", async () => {
    const user = userEvent.setup();
    const unlisted = credentialRowFixture("gitlab", { saved: savedCredential({ providerId: "gitlab" }) });
    renderPage({ rows: [unlisted] });
    const summary = screen.getByText(/token stored, encrypted/).closest("summary")!;
    expect(summary).toHaveTextContent("gitlab");
    await user.click(summary);
    const details = summary.closest("details")!;
    expect(within(details).getByText("Its plugin is off or missing. Remove this token on the Access tokens page.")).toBeInTheDocument();
    expect(within(details).queryByLabelText("Access token")).not.toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("shows a host's declared token label and the field's person-facing help", async () => {
    const user = userEvent.setup();
    renderPage();
    const forgeHeading = screen.getByRole("heading", { name: /Connect Forge/ });
    await user.click(forgeHeading);
    const forgeRow = forgeHeading.closest<HTMLElement>(".source-control-row")!;
    expect(within(forgeRow).getByLabelText("API token")).toBeInTheDocument();
    expect(within(forgeRow).getByText("The Forge username this token belongs to.")).toBeInTheDocument();
  });
});

describe("SourceControl — connected row: the two defects this page must NOT inherit", () => {
  it('says "saved", never "updated", next to a connected credential\'s timestamp', () => {
    renderPage({ rowOverrides: { github: { saved: savedCredential() } } });
    const summary = screen.getByText(/token stored, encrypted/).closest("summary")!;
    expect(summary).toHaveTextContent("saved 2026-08-15 09:30");
    expect(summary.textContent).not.toMatch(/\bupdated\b/i);
  });

  it("gives a connected row a VISIBLE expand affordance — a text label, not just a bare clickable row", () => {
    renderPage({ rowOverrides: { github: { saved: savedCredential() } } });
    const summary = screen.getByText(/token stored, encrypted/).closest("summary")!;
    // "Replace token" must be visible TEXT inside the summary, not merely implied by the row being
    // clickable — this is the exact fix for the owner-reported defect (a stripped native disclosure
    // triangle with nothing put in its place, so a settled row read as inert).
    expect(within(summary).getByText("Replace token")).toBeInTheDocument();
  });

  it("collapses a connected row behind <details>, closed by default (no `open` attribute)", () => {
    // A native `<details>`'s closed-state content stays in the DOM tree (the browser hides it via
    // layout, not by removing the nodes), so the meaningful assertion here is the `open` attribute
    // itself — the follow-on test below proves the fields are reachable once a user actually
    // expands it.
    renderPage({ rowOverrides: { github: { saved: savedCredential() } } });
    const details = screen.getByText(/token stored, encrypted/).closest("details")!;
    expect(details).not.toHaveAttribute("open");
  });

  it("reveals the replace-token fields once the connected row is expanded by the user", async () => {
    const user = userEvent.setup();
    renderPage({ rowOverrides: { github: { saved: savedCredential() } } });
    const summary = screen.getByText(/token stored, encrypted/).closest("summary")!;
    await user.click(summary);
    const details = summary.closest("details")!;
    expect(details).toHaveAttribute("open");
    expect(within(details).getByLabelText("Access token")).toBeInTheDocument();
    expect(within(details).getByText("Leave blank to keep the current token.")).toBeInTheDocument();
  });

  it("shows no token-liveness or verification indicator anywhere on a connected row", async () => {
    const user = userEvent.setup();
    renderPage({ rowOverrides: { github: { saved: savedCredential() } } });
    const summary = screen.getByText(/token stored, encrypted/).closest("summary")!;
    expect(summary.textContent).not.toMatch(/valid|verified|expired|live/i);
    await user.click(summary);
    const row = summary.closest("details")!;
    expect(row).toHaveAttribute("open");
    expect(row.textContent).not.toMatch(/valid|verified|expired|live/i);
    for (const element of row.querySelectorAll("[aria-label], [title], img")) {
      expect([element.getAttribute("aria-label"), element.getAttribute("title"), element.getAttribute("alt")].join(" ")).not.toMatch(/valid|verified|expired|live/i);
    }
  });

  it("a not-yet-connected row IS a <details>, open by default when it is the first unconnected provider", () => {
    renderPage();
    const githubHeading = screen.getByRole("heading", { name: /Connect GitHub/ });
    const details = githubHeading.closest("details")!;
    expect(details).not.toBeNull();
    expect(details).toHaveAttribute("open");
    const githubRow = githubHeading.closest<HTMLElement>(".source-control-row")!;
    expect(within(githubRow).getByLabelText("Access token")).toBeInTheDocument();
  });
});

describe("SourceControl — accordion: one exclusive group, not three open forms at once", () => {
  it("opens only the first not-yet-connected provider (GitHub) by default, collapsing Codeberg and Forge", () => {
    renderPage();
    expect(screen.getByRole("heading", { name: /Connect GitHub/ }).closest("details")).toHaveAttribute("open");
    expect(screen.getByRole("heading", { name: /Connect Codeberg/ }).closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("heading", { name: /Connect Forge/ }).closest("details")).not.toHaveAttribute("open");
  });

  it("shares one exclusive-accordion group name across all three rows, connected or not", () => {
    renderPage({ rowOverrides: { github: { saved: savedCredential() } } });
    const githubDetails = screen.getByText(/token stored, encrypted/).closest("details")!;
    const codebergDetails = screen.getByRole("heading", { name: /Connect Codeberg/ }).closest("details")!;
    const forgeDetails = screen.getByRole("heading", { name: /Connect Forge/ }).closest("details")!;
    for (const details of [githubDetails, codebergDetails, forgeDetails]) {
      expect(details).toHaveAttribute("name", "source-control-provider");
    }
  });

  it("reveals a collapsed not-yet-connected row's fields once the reader opens it", async () => {
    const user = userEvent.setup();
    renderPage();
    const codebergHeading = screen.getByRole("heading", { name: /Connect Codeberg/ });
    const details = codebergHeading.closest("details")!;
    expect(details).not.toHaveAttribute("open");
    await user.click(codebergHeading);
    expect(details).toHaveAttribute("open");
    expect(within(details).getByLabelText("Access token")).toBeInTheDocument();
  });

  it("defaults open to the next unconnected provider once the first one is connected", () => {
    renderPage({ rowOverrides: { github: { saved: savedCredential() } } });
    const githubDetails = screen.getByText(/token stored, encrypted/).closest("details")!;
    expect(githubDetails).not.toHaveAttribute("open");
    expect(screen.getByRole("heading", { name: /Connect Codeberg/ }).closest("details")).toHaveAttribute("open");
  });

  it("opens no row by default once every provider is already connected", () => {
    renderPage({
      rowOverrides: {
        github: { saved: savedCredential({ providerId: "github" }) },
        codeberg: { saved: savedCredential({ providerId: "codeberg" }) },
        forge: { saved: savedCredential({ providerId: "forge" }) },
      },
    });
    for (const row of document.querySelectorAll(".source-control-row")) {
      expect(row).not.toHaveAttribute("open");
    }
  });
});

describe("SourceControl — scope guidance: reachable behind its own disclosure, not shown by default", () => {
  it("hides the scope-guidance sentence and its Create-a-token link until the reader opens the disclosure", async () => {
    const user = userEvent.setup();
    renderPage();
    // GitHub is open by default (first unconnected provider), so its own nested scope-guidance
    // <details> is reachable but starts collapsed — asserted on the `open` attribute itself (a real
    // DOM attribute) rather than on query visibility, since jsdom does not apply the native
    // closed-<details>-hides-its-content rendering behavior the way a real browser does; the
    // pre-existing connected-row tests above make the identical choice for the outer accordion.
    // Scoped to GitHub's own row — jsdom does not hide the other two (closed) rows' identical
    // "Which token do I need?" summaries from a plain `getByText`, so an unscoped query here would
    // ambiguously match all three.
    const githubDetails = screen.getByRole("heading", { name: /Connect GitHub/ }).closest("details")!;
    const guidanceSummary = within(githubDetails).getByText("Which token do I need?");
    const guidanceDetails = guidanceSummary.closest("details")!;
    expect(guidanceDetails).not.toHaveAttribute("open");
    await user.click(guidanceSummary);
    expect(guidanceDetails).toHaveAttribute("open");
    expect(within(guidanceDetails).getByText(/fine-grained personal access token/)).toBeInTheDocument();
    const tokenLink = within(guidanceDetails).getByRole("link", { name: "Create a token" });
    expect(tokenLink).toBeInTheDocument();
    expect(tokenLink).toHaveAttribute("href", GITHUB_PROVIDER.credential!.tokenPageUrl);
    expect(tokenLink).toHaveAttribute("target", "_blank");
    expect(tokenLink).toHaveAttribute("rel", "noreferrer");
  });

  it("no longer renders the old per-row subtitle repeated identically on all three rows", () => {
    renderPage();
    expect(screen.queryByText("Save a personal access token so Tovu can use this account.")).not.toBeInTheDocument();
  });
});

describe("SourceControl — scope boundary copy", () => {
  it("states this is a connection page, not git integration, in the page header", () => {
    renderPage();
    expect(
      screen.getByText(/doesn't turn your content into git-versioned files\./)
    ).toBeInTheDocument();
    expect(screen.queryByText(/not built yet/)).not.toBeInTheDocument();
  });
});

// 2026-08-17 owner ruling (`ADS-memory/reports/2026-08-17-source-control-ui.md`): "Security → Access
// Tokens is the ONE credential home. Source Control keeps only real source hosts." Same cross-link
// `deployment/StaticSiteTab.unit.test.tsx` already proves for the Static Site tab — one real
// `navigate()` call, not a mock (jsdom supports `history.pushState` for real; asserting the resulting
// URL is a stronger proof than asserting a spy was called).
describe("SourceControl — 'Create access token' cross-link to the Security page (owner ruling)", () => {
  afterEach(() => {
    // Same convention `Deployment.unit.test.tsx`/`StaticSiteTab.unit.test.tsx` document: `navigate()`
    // drives real `history.pushState`, so one test's click could otherwise leak into the next.
    window.history.replaceState(null, "", "/");
  });

  it("renders once, below the three provider rows", () => {
    renderPage();
    const buttons = screen.getAllByRole("button", { name: "Create access token" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toBeInTheDocument();
    const rows = document.querySelectorAll(".source-control-row");
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.compareDocumentPosition(buttons[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("navigates to the Access Tokens tab on the Security page when clicked", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("button", { name: "Create access token" }));
    expect(window.location.pathname).toBe("/admin/access-tokens");
    expect(window.location.search).toBe("?tab=access-tokens");
  });
});

// open-bugs pending bug 1 / combine-23 new bug 6: the Providers tab was empty with no reason while
// the bundled GitHub plugin showed Enabled — the route dropped the plugin load refusals and the hook
// swallowed a failed providers load, so nothing on the page said why or what to do.
describe("SourceControl — Providers tab says why no host is listed", () => {
  function renderWithPort(listProviders: () => Promise<{ providers: never[]; switchedOff: { id: string; pluginId: string }[]; refusals: string[] }>) {
    const port = createFakeSourceControlCredentialsPort({ listProviders, listCredentials: async () => ({ credentials: [] }) });
    render(
      <FetchQueryProvider>
        <SourceControl useSourceControlCredentialsHook={() => useSourceControlCredentials({ port, t: fakeT, locale: "en" })} />
      </FetchQueryProvider>,
    );
  }

  it("names each refused plugin and the next step instead of an empty list", async () => {
    renderWithPort(async () => ({ providers: [], switchedOff: [], refusals: ["source-control providers from 'tovu/github' were not loaded: reinstall the plugin from Agent Plugins"] }));
    const notice = await screen.findByRole("status", { name: /why no source-control host is listed/i });
    expect(notice.textContent).toContain("source-control providers from 'tovu/github' were not loaded");
    expect(notice.textContent).toContain("Reinstall or turn on the plugin in Agent Plugins.");
  });

  it("names a switched-off plugin's host", async () => {
    renderWithPort(async () => ({ providers: [], switchedOff: [{ id: "github", pluginId: "jini/github" }], refusals: [] }));
    const notice = await screen.findByRole("status", { name: /why no source-control host is listed/i });
    expect(notice.textContent).toContain("github: jini/github is turned off");
  });

  it("says the hosts could not be loaded when the providers request fails", async () => {
    renderWithPort(async () => { throw new Error("500 boom"); });
    const notice = await screen.findByRole("status", { name: /why no source-control host is listed/i });
    expect(notice.textContent).toContain("The source-control hosts could not be loaded");
  });
});


it("the real panel keeps an unlisted saved provider connected with its hint and no form", async () => {
  const saved = savedCredential({ providerId: "retired-forge", tokenHint: { length: 24, last4: "sAv4" } });
  vi.stubGlobal("fetch", async (url: RequestInfo | URL) => {
    const path = String(url);
    if (path.includes("/settings/effective")) return Response.json({ data: [] });
    if (path.endsWith("/system/source-control/providers")) return Response.json({ providers: [GITHUB_PROVIDER], switchedOff: [], refusals: [] });
    if (path.endsWith("/system/source-control/credentials")) return Response.json({ credentials: [saved] });
    throw new Error(`Unexpected request: ${path}`);
  });
  render(<SourceControl />);
  const row = await waitFor(() => {
    const element = document.querySelector<HTMLElement>('[data-agent-element="source-control-credentials-row-retired-forge"]');
    expect(element).not.toBeNull();
    return element;
  });
  expect(row).toHaveClass("source-control-row-done");
  expect(row?.textContent).toContain("connected");
  expect(row?.querySelector(".credential-token-hint")?.textContent).toBe("…sAv4, 24 chars");
  expect(row?.querySelector("input")).toBeNull();
  expect(row?.querySelector(".field-hint")?.textContent).toBe("Its plugin is off or missing. Remove this token on the Access tokens page.");
});
