import { HOST_AGENT_PLUGIN_SCREEN } from "./plugin-host-deps";
import { useWiredAgentPluginDetailsModal } from "@/features/plugins/hooks/use-agent-plugin-details-modal.hooks";
import { useAgentPluginDetailsView } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-details-modal.hooks";
import { useWiredAgentPluginMemory } from "@/features/plugins/hooks/use-agent-plugin-memory.hooks";
import { useAgentPluginSurfaces } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-surfaces.hooks";
import { useAgentPluginUpdate } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-update.hooks";
import { useAdminThemeBoundary } from "@/admin-themes/use-admin-theme.hooks";
import { useAgentPluginTab } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-tab.hooks";
import { useAgentPluginInstall } from "@jini-ai/admin/screens/plugins/hooks/use-agent-plugin-install.hooks";
import { useAgentPluginConfirmation } from "@jini-ai/admin/screens/plugins/AgentPlugins.hooks";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@/__tests__/fetch-query-render";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AgentPlugins } from "@jini-ai/admin/screens/plugins/AgentPlugins";
import { defaultAgentPluginInstallPort } from "../hooks/agent-plugin-install-dependencies.hooks";
import { createFakeAgentPluginInstallPort } from "./agent-plugin-install-port.fixture";
import { createFakeAgentPluginsPort } from "../hooks/agent-plugins-dependencies.hooks";
import { useAgentPlugins } from "../hooks/use-agent-plugins.hooks";
import { type AgentPluginsController } from "@jini-ai/agent-plugins/react/use-agent-plugins.hooks";
import type { AgentPluginListRow } from "@jini-ai/admin/agent-plugins/models";
import { ApiError } from "@/lib/admin-http/request";

const requiredAgentPluginsHooks = {
  useDetails: useWiredAgentPluginDetailsModal,
  useAgentPluginMemoryHook: useWiredAgentPluginMemory,
  useAgentPluginDetailsViewHook: useAgentPluginDetailsView,
  useAgentPluginSurfacesHook: useAgentPluginSurfaces,
  useAgentPluginUpdateHook: useAgentPluginUpdate,
  useAdminThemeBoundaryHook: useAdminThemeBoundary,
  useAgentPluginTabHook: useAgentPluginTab,
  useAgentPluginInstallHook: useAgentPluginInstall,
  useAgentPluginConfirmationHook: useAgentPluginConfirmation,
};

/**
 * @file The Agent Plugins "Add a plugin" tab: one `.zip` chosen or dropped, validated before upload,
 * a first install switched on (a replaced or updated one keeps its setting), refusals in plain words,
 * and "From a URL" shown disabled as Coming soon.
 * Driven through the screen's two DI seams (`useAgentPluginsHook`, `agentPluginInstallPort`).
 */

// A first install is switched on (the server answers with the stored row, `enabled: true`).
const NOTE_TAKER: AgentPluginListRow = {
  pluginId: "note-taker",
  displayName: "Note Taker",
  version: "1.0.0",
  description: null,
  keywords: [],
  enabled: true,
  skills: [],
  mcpServerIds: [],
};

function zip(name = "note-taker.zip", bytes = "PK\u0003\u0004"): File {
  return new File([bytes], name, { type: "application/zip" });
}

function renderAddTab(port = createFakeAgentPluginInstallPort({ row: NOTE_TAKER }), onInstalled = vi.fn()) {
  const controller: AgentPluginsController = {
    publisherNotice: null,
    agentPlugins: [],
    error: null,
    toggleError: null,
    togglingIds: new Set<string>(),
    onToggleEnabled: async () => {},
    onInstalled,
    expandedIds: new Set<string>(),
    onToggleExpanded: () => {},
    inspectedPlugin: null,
    inspectPlugin: () => {},
    closeInspector: () => {},
    t: (key: string) => key,
    locale: "en",
  };
  render(<AgentPlugins {...HOST_AGENT_PLUGIN_SCREEN} hooks={{ ...requiredAgentPluginsHooks, useAgentPluginsHook: () => controller }} agentPluginInstallPort={port} />);
  return { port, onInstalled };
}

async function openAddTab() {
  await userEvent.click(screen.getByRole("button", { name: /^Add a plugin/ }));
}

const installButton = () => screen.getByRole("button", { name: "Install" });

describe("AgentPlugins — Add a plugin", () => {
  it("the working Add a plugin tab is untagged and opens", async () => {
    renderAddTab();
    const tab = screen.getByRole("button", { name: /^Add a plugin/ });
    expect(within(tab).queryByText("Soon")).not.toBeInTheDocument();
    expect(tab).not.toBeDisabled();
    await userEvent.click(tab);
    expect(tab).toHaveClass("active");
    expect(screen.getByText("Drop a .zip here")).toBeInTheDocument();
  });

  it("offers a .zip upload with Install off until a file is chosen, and a disabled Coming soon URL option", async () => {
    renderAddTab();
    await openAddTab();

    expect(screen.getByText("Drop a .zip here")).toBeInTheDocument();
    expect(installButton()).toBeDisabled();
    expect(screen.getByText("Coming soon")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Plugin URL" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add from URL" })).toBeDisabled();
  });

  it("installs a chosen .zip with its SHA-256, adds the row, and says it is switched on", async () => {
    const { port, onInstalled } = renderAddTab();
    await openAddTab();

    await userEvent.upload(screen.getByLabelText("Upload a .zip"), zip());
    expect(screen.getByText("note-taker.zip")).toBeInTheDocument();
    await userEvent.click(installButton());

    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith(NOTE_TAKER));
    expect(port.uploads).toEqual([{ name: "note-taker.zip", sha256: "sha-of-note-taker.zip" }]);
    expect(screen.getByRole("status")).toHaveTextContent("Note Taker is installed and switched on.");
    expect(installButton()).toBeDisabled();
  });

  it("tells the owner where to turn on a replaced plugin that was left switched off", async () => {
    renderAddTab(createFakeAgentPluginInstallPort({ row: { ...NOTE_TAKER, enabled: false } }));
    await openAddTab();

    await userEvent.upload(screen.getByLabelText("Upload a .zip"), zip());
    await userEvent.click(installButton());

    expect(await screen.findByRole("status")).toHaveTextContent("Note Taker is installed and switched off. Turn it on in Installed.");
  });

  it("accepts one dropped .zip and refuses a drop of several files", async () => {
    renderAddTab();
    await openAddTab();
    const zone = screen.getByText("Drop a .zip here").closest(".jini-install-tab-dropzone")!;

    fireEvent.drop(zone, { dataTransfer: { files: [zip("a.zip"), zip("b.zip")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose one .zip file.");

    fireEvent.drop(zone, { dataTransfer: { files: [zip("dropped.zip")] } });
    expect(screen.getByText("dropped.zip")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(installButton()).toBeEnabled();
  });

  it("requires explicit Replace for an upgrade and clears it for the next archive", async () => {
    const { port } = renderAddTab();
    const upload = vi.spyOn(port, "installZip");
    await openAddTab();
    const replace = screen.getByRole("checkbox", { name: "Replace existing version" });
    expect(replace).not.toBeChecked();
    expect(screen.getByText("Replaces the installed version with a newer one. Older versions are refused.")).toBeInTheDocument();
    await userEvent.upload(screen.getByLabelText("Upload a .zip"), zip("upgrade.zip"));
    await userEvent.click(replace);
    await userEvent.click(installButton());
    await screen.findByRole("status");
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ replace: true }));
    expect(replace).not.toBeChecked();

    await userEvent.upload(screen.getByLabelText("Upload a .zip"), zip("another.zip"));
    await userEvent.click(installButton());
    await screen.findByRole("status");
    expect(upload).toHaveBeenLastCalledWith(expect.objectContaining({ replace: false }));
  });

  it("choosing a different archive revokes the previous Replace choice", async () => {
    renderAddTab();
    await openAddTab();
    await userEvent.upload(screen.getByLabelText("Upload a .zip"), zip("upgrade.zip"));
    const replace = screen.getByRole("checkbox", { name: "Replace existing version" });
    await userEvent.click(replace);
    await userEvent.upload(screen.getByLabelText("Upload a .zip"), zip("different.zip"));
    expect(replace).not.toBeChecked();
  });

  it("refuses a non-.zip or empty file before uploading anything", async () => {
    const { port } = renderAddTab();
    await openAddTab();
    const input = screen.getByLabelText("Upload a .zip");

    fireEvent.change(input, { target: { files: [new File(["x"], "plugin.json")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose one .zip file.");
    fireEvent.change(input, { target: { files: [new File([], "empty.zip")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("This file is not a readable .zip.");
    expect(installButton()).toBeDisabled();
    expect(port.uploads).toEqual([]);
  });

  it("shows a server refusal in plain words and keeps the file for another try", async () => {
    const port = createFakeAgentPluginInstallPort({ row: NOTE_TAKER }, { failWith: new ApiError({ message: "taken", status: 409 }, { code: "AGENT_PLUGIN_PLUGIN_ID_TAKEN" }) });
    const { onInstalled } = renderAddTab(port);
    await openAddTab();

    await userEvent.upload(screen.getByLabelText("Upload a .zip"), zip());
    await userEvent.click(installButton());

    expect(await screen.findByRole("alert")).toHaveTextContent("This plugin ID is already installed. Choose Replace existing version to upgrade it.");
    expect(onInstalled).not.toHaveBeenCalled();
    expect(installButton()).toBeEnabled();
  });

  it("Choose a folder zips the picked folder and installs it as <folder>.zip", async () => {
    const { port, onInstalled } = renderAddTab();
    await openAddTab();
    const manifest = new File(["{}"], "plugin.json");
    Object.defineProperty(manifest, "webkitRelativePath", { value: "note-taker/plugin.json" });

    fireEvent.change(screen.getByLabelText("Choose a plugin folder"), { target: { files: [manifest] } });
    expect(await screen.findByText("note-taker.zip")).toBeInTheDocument();
    await userEvent.click(installButton());

    await waitFor(() => expect(onInstalled).toHaveBeenCalledWith(NOTE_TAKER));
    expect(port.uploads).toEqual([{ name: "note-taker.zip", sha256: "sha-of-note-taker.zip" }]);
  });

  it("refuses an empty picked folder before uploading anything", async () => {
    const { port } = renderAddTab();
    await openAddTab();

    fireEvent.change(screen.getByLabelText("Choose a plugin folder"), { target: { files: [] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("That folder is empty.");
    expect(installButton()).toBeDisabled();
    expect(port.uploads).toEqual([]);
  });

  it("says so when the same package was already installed", async () => {
    renderAddTab(createFakeAgentPluginInstallPort({ row: NOTE_TAKER }, { alreadyInstalled: true }));
    await openAddTab();

    await userEvent.upload(screen.getByLabelText("Upload a .zip"), zip());
    await userEvent.click(installButton());

    expect(await screen.findByRole("status")).toHaveTextContent("Note Taker is already installed.");
  });
});

describe("useAgentPlugins — onInstalled", () => {
  it("adds a new row, and replaces one with the same id instead of duplicating it", async () => {
    const existing: AgentPluginListRow = { ...NOTE_TAKER, pluginId: "deploy", displayName: "Deploy" };
    const { result } = renderHook(() =>
      useAgentPlugins({ port: createFakeAgentPluginsPort({ agentPlugins: [existing] }), locale: "en", t: (key) => key }),
    );
    await waitFor(() => expect(result.current.agentPlugins).toHaveLength(1));

    act(() => result.current.onInstalled(NOTE_TAKER));
    act(() => result.current.onInstalled({ ...NOTE_TAKER, version: "1.0.1" }));

    // `waitFor`: since c348ee3ba the row lands through the TanStack cache, whose observers are
    // notified on a zero-delay timer, so the re-render follows the synchronous `act`.
    await waitFor(() => expect(result.current.agentPlugins?.map((plugin) => [plugin.pluginId, plugin.version])).toEqual([
      ["deploy", "1.0.0"],
      ["note-taker", "1.0.1"],
    ]));
  });
});

describe("Agent Plugin replacement transport", () => {
  it.each([false, true])("sends explicit replace=%s with the archive digest", async (replace) => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ agentPlugin: NOTE_TAKER, alreadyInstalled: false }), { status: 201, headers: { "content-type": "application/json" } }));
    try {
      const file = zip();
      await defaultAgentPluginInstallPort.installZip({ file, sha256: "a".repeat(64), replace });
      const [url, options] = fetch.mock.calls[0]!;
      const query = new URL(String(url), "http://localhost").searchParams;
      expect(query.get("replace")).toBe(String(replace));
      expect(query.get("expectedSha256")).toBe("a".repeat(64));
      expect(options?.body).toBeInstanceOf(Blob);
      expect(new Headers(options?.headers).get("content-type")).toBe("application/zip");
    } finally { fetch.mockRestore(); }
  });
});


it("tags every Agent Plugins add-tab control, including the disabled URL option", async () => {
  renderAddTab();
  await openAddTab();
  expect(screen.getByText("Drop a .zip here").closest(".jini-install-tab-dropzone")).toHaveAttribute("data-agent-element", "agent-plugin-add-dropzone");
  for (const [name, handle] of [["Choose a file", "agent-plugin-add-choose"], ["Choose a folder", "agent-plugin-add-choose-folder"], ["Install", "agent-plugin-add-install"], ["Add from URL", "agent-plugin-add-from-url"]]) {
    expect(screen.getByRole("button", { name })).toHaveAttribute("data-agent-element", handle);
  }
  expect(screen.getByLabelText("Upload a .zip")).toHaveAttribute("data-agent-element", "agent-plugin-add-file-input");
  expect(screen.getByLabelText("Choose a plugin folder")).toHaveAttribute("data-agent-element", "agent-plugin-add-folder-input");
  expect(screen.getByRole("checkbox", { name: "Replace existing version" })).toHaveAttribute("data-agent-element", "agent-plugin-add-replace");
  expect(screen.getByRole("textbox", { name: "Plugin URL" })).toHaveAttribute("data-agent-element", "agent-plugin-add-url");
  expect(screen.getByRole("button", { name: "Add from URL" })).toBeDisabled();
});
