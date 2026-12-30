import { act, render, screen, waitFor } from "@/__tests__/render-with-jini-kits";
import { buildAdminCapabilityExecutors } from "@/lib/admin-capability-executors";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createDomPageDriver } from "@jini-ai/agentic/dom";
import { FetchQueryProvider } from "@/__tests__/fetch-query-provider.test-helper";
import type { AdminSitesSnapshot } from "@jini-ai/core/contracts/site/admin-sites";
import { CreateSiteOnboarding } from "../CreateSiteOnboarding";
import { AllSitesTab } from "../sites-list-tabs";
import { staticListPrefs } from "./site-list-prefs.fixture";
import { createFakeSitesPort } from "../hooks/sites-dependencies.hooks";
import { useSites } from "../hooks/use-sites.hooks";
import type { SitesPort } from "@jini-ai/admin/screens/sites/sites-port.hooks";

const DEFAULT_LOGIN = "Admin login: admin / the default password — change it later under Users";
const CUSTOM_LOGIN = "Admin login: admin / the one you set — change it later under Users";
const snapshot: AdminSitesSnapshot = {
  switchingEnabled: true, sites: [], persistedSiteName: null,
  currentSite: { dir: "/repo/sites/live", name: "live", dirOverridden: false, listed: true },
};

function Harness({ port }: { port: SitesPort }) {
  const controller = useSites(port, (key) => key);
  return <>
    <CreateSiteOnboarding controller={controller} onCancel={() => {}} />
    <AllSitesTab sites={[]} snapshot={snapshot} switchingEnabled activatingName={null}
      createdName={controller.createdName} createdAdminLogin={controller.createdAdminLogin}
      onActivate={() => {}} listPrefs={staticListPrefs()} t={(key) => key} />
  </>;
}

function setup(listing: AdminSitesSnapshot = snapshot) {
  const requests: Parameters<SitesPort["createSite"]>[0][] = [];
  const port = createFakeSitesPort({ snapshot: listing }, { createSite: async (input) => {
    requests.push(input);
    return { site: { name: input.name, dir: `/repo/sites/${input.name}`, siteId: "fake-site-id" } };
  } });
  render(<FetchQueryProvider><Harness port={port} /></FetchQueryProvider>);
  return { requests, user: userEvent.setup() };
}

describe("new-site admin credentials", () => {
  it("chat prepares the private first-owner form without creating a site", async () => {
    const { requests, user } = setup();
    const execute = buildAdminCapabilityExecutors({ contentEl: null })["admin."];
    if (!execute) throw new Error("Admin chat tools are unavailable");
    const capability = "admin.prepare_site_owner_setup";
    const name = screen.getByLabelText("Folder name");
    await waitFor(() => expect(name).toBeEnabled());
    await expect(execute(capability, { name: "new-studio", adminPassword: null })).rejects.toThrow(/adminPassword/);
    await expect(execute(capability, { name: "Bad Name" })).rejects.toThrow(/lowercase/);
    await act(async () => {
      await expect(execute(capability, { name: "new-studio" })).resolves.toEqual({ status: "input-required", name: "new-studio" });
    });
    expect(name).toHaveValue("new-studio");
    const privateInput = screen.getByLabelText("Set a different admin password");
    expect(privateInput).toHaveValue("");
    expect(privateInput).toHaveAttribute("type", "password");
    expect(requests).toEqual([]);

    await user.clear(name);
    await user.type(name, "operator-draft");
    await expect(execute(capability, { name: "other-site" })).rejects.toThrow(/already.*draft/i);
    expect(name).toHaveValue("operator-draft");
    expect(requests).toEqual([]);
  });

  it("keeps the seeded password private, sends no default password, and retains the created-site guidance", async () => {
    const { requests, user } = setup();
    await waitFor(() => expect(screen.getByLabelText("Folder name")).toBeEnabled());
    expect(document.body.textContent).not.toContain("tovu-dev");
    expect(document.body.textContent).not.toContain("Sign in as admin with password");
    expect(screen.getByRole("button", { name: "About the default admin login" })).toBeVisible();
    const password = screen.getByLabelText("Set a different admin password");
    expect(password).toHaveValue("");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "new-password");
    expect(password).toHaveAttribute("minlength", "1");
    expect(password).toHaveAttribute("maxlength", "512");
    expect(password).not.toBeRequired();
    await user.type(screen.getByLabelText("Folder name"), "new-site");
    await user.click(screen.getByRole("button", { name: "Create site" }));
    await waitFor(() => expect(requests).toEqual([{ name: "new-site" }]));
    expect(Object.keys(requests[0]!)).toEqual(["name"]);
    await waitFor(() => expect(screen.getByText(DEFAULT_LOGIN)).toBeVisible());
    const notice = screen.getByText("new-site").closest("p")!;
    expect(notice.textContent).toContain(DEFAULT_LOGIN);
    expect(document.body.textContent).not.toContain("tovu-dev");
  });

  it("shows the server's starter password while the field is blank, and names it after a create", async () => {
    const starter = "starter-fixture-pw";
    const { requests, user } = setup({ ...snapshot, starterAdminPassword: starter });
    await waitFor(() => expect(screen.getByText(starter)).toBeVisible());
    const driver = createDomPageDriver({ root: document.body, pages: {} });
    expect(JSON.stringify(await driver.findElements({}))).not.toContain(starter);
    expect(await driver.findElements({}, { query: starter })).toEqual([]);
    expect(JSON.stringify(await driver.describeState?.({ handle: "sites-create-form" }))).not.toContain(starter);
    const hint = screen.getByText(starter).closest("p")!;
    expect(hint.textContent).toContain("Starter login: admin / starter-fixture-pw.");
    expect(hint.textContent).toContain("Change it under Users before you deploy.");
    const password = screen.getByLabelText("Set a different admin password");
    expect(password).not.toBeRequired();
    await user.type(password, "x");
    expect(screen.queryByText(starter)).toBeNull();
    await user.clear(password);
    await user.type(screen.getByLabelText("Folder name"), "starter-site");
    await user.click(screen.getByRole("button", { name: "Create site" }));
    await waitFor(() => expect(requests).toEqual([{ name: "starter-site" }]));
    await waitFor(() => expect(screen.getByText("Admin login: admin / starter-fixture-pw — change it under Users before you deploy")).toBeVisible());
    expect(JSON.stringify(await driver.findElements({}))).not.toContain(starter);
    expect(JSON.stringify(await driver.describeState?.({ handle: "sites-created-notice" }))).not.toContain(starter);
  });

  it("reveals and masks the optional password, preserves it exactly, and confirms it without echoing it", async () => {
    const { requests, user } = setup();
    await waitFor(() => expect(screen.getByLabelText("Folder name")).toBeEnabled());
    const password = screen.getByLabelText("Set a different admin password");
    const custom = " chosen 🔑 ";
    await user.type(screen.getByLabelText("Folder name"), "custom-site");
    await user.type(password, custom);
    await user.click(screen.getByRole("button", { name: "Show Set a different admin password" }));
    expect(password).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide Set a different admin password" }));
    expect(password).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Create site" }));
    await waitFor(() => expect(requests).toEqual([{ name: "custom-site", adminPassword: custom }]));
    await waitFor(() => expect(screen.getByText(CUSTOM_LOGIN)).toBeVisible());
    expect(screen.getByText("custom-site").closest("p")!.textContent).not.toContain(custom);
    expect(password).toHaveValue("");
    expect(password).toHaveAttribute("type", "password");
    await user.type(password, "a"); // Current policy accepts a single character.
    expect(screen.queryByText(CUSTOM_LOGIN)).toBeNull();
  });

  it("shows the default-login note as a tooltip when the info icon is hovered or focused", async () => {
    const { user } = setup();
    await waitFor(() => expect(screen.getByLabelText("Folder name")).toBeEnabled());
    const icon = screen.getByRole("button", { name: "About the default admin login" });
    const bubble = () => document.querySelector(".jini-ui-info-tip-bubble");
    const note = "This is a starter password for this site only.";
    expect(bubble()).toBeNull();
    await user.hover(icon);
    expect(bubble()?.textContent).toContain(note);
    await user.unhover(icon);
    expect(bubble()).toBeNull();
    act(() => icon.focus());
    expect(bubble()?.textContent).toContain(note);
    act(() => icon.blur());
    expect(bubble()).toBeNull();
  });
});
