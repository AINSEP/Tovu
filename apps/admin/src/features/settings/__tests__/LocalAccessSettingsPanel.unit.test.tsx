import { DEFAULT_PRIVACY } from "@jini-ai/admin/core/settings-tabs";
import { act, fireEvent, render, screen, waitFor } from "@/__tests__/fetch-query-render";
import { afterEach, expect, it, vi } from "vitest";
import { kit } from "../SettingsUi";
import { LocalAccessSettingsPanel } from "../LocalAccessSettingsPanel";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const workspacePath = "/api/admin/v1/workspaces/workspace-local";
const languagePath = `${workspacePath}/settings/effective?namespace=core.language`;
const assistantPath = `${workspacePath}/settings/effective?namespace=site.assistant`;
const settingsPaths = [languagePath, assistantPath];
const toolPath = `${workspacePath}/tools/call`;

function renderPrivacy() {
  return render(<kit.PrivacyTab state={DEFAULT_PRIVACY} onChange={vi.fn()} agentHandle="settings-privacy"
    labels={{ metricsLabel: "Product analytics", metricsHint: "Usage", consentFooter: "Privacy" }} />);
}

it("hides local access for an attached shell without ownership proof", async () => {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (settingsPaths.includes(url)) return Response.json({ data: [] });
    expect(url).toBe(toolPath);
    expect(JSON.parse(String(init.body))).toEqual({ toolId: "settings.local_access.get", input: {} });
    return Response.json({ code: "FORBIDDEN" }, { status: 403 });
  });
  vi.stubGlobal("fetch", fetch);
  await act(async () => { renderPrivacy(); });
  expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([...settingsPaths, toolPath].sort());
  expect(screen.queryByText("Local access")).toBeNull();
  expect(screen.getByText("Product analytics")).toBeInTheDocument();
});

it("shows the effective mode and copies current MCP details only on demand", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const endpoint = { url: "http://127.0.0.1:3210/mcp", token: ["demo", "credential"].join("-") };
  const calls: unknown[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (settingsPaths.includes(url)) return Response.json({ data: [] });
    if (String(url).endsWith("/local-access/mcp-connection")) {
      expect(init.cache).toBe("no-store");
      return Response.json(endpoint, { headers: { "Cache-Control": "no-store" } });
    }
    expect(String(url)).toBe(toolPath);
    const body = JSON.parse(String(init.body));
    calls.push(body);
    return Response.json({ data: { localAccess: body.input.localAccess ?? "open" } });
  });
  vi.stubGlobal("fetch", fetch);
  const { container } = renderPrivacy();
  expect(await screen.findByRole("button", { name: "Open" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("button", { name: "Copy MCP connection" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Locked" }));
  const copy = await screen.findByRole("button", { name: "Copy MCP connection" });
  expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([...settingsPaths, toolPath, toolPath].sort());
  fireEvent.click(copy);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(JSON.stringify(endpoint)));
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(container.textContent).not.toContain(endpoint.token);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Copy MCP connection" })).toBeNull());
  expect(calls).toEqual([
    { toolId: "settings.local_access.get", input: {} },
    { toolId: "settings.local_access.set", input: { localAccess: "locked" } },
    { toolId: "settings.local_access.set", input: { localAccess: "open" } },
  ]);
});

it("reports an unexpected read failure and shows the typed write refusal after retry", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  let reads = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (settingsPaths.includes(url)) return Response.json({ data: [] });
    expect(url).toBe(toolPath);
    const { toolId } = JSON.parse(String(init.body));
    if (toolId === "settings.local_access.set") {
      return Response.json({ code: "CONFLICT", error: "The setting changed. Refresh before saving." }, { status: 409 });
    }
    if (++reads === 1) {
      return Response.json({ code: "UNAVAILABLE", error: "Settings store unavailable. Bearer sample-secret-token" }, { status: 503 });
    }
    return Response.json({ data: { localAccess: "open" } });
  }));

  await act(async () => { renderPrivacy(); });
  const diagnostic = warn.mock.calls.flat().join(" ");
  expect(diagnostic).toContain("Settings store unavailable.");
  expect(diagnostic).toContain("UNAVAILABLE");
  expect(diagnostic).not.toContain("sample-secret-token");
  expect(screen.queryByText("Local access")).toBeNull();

  fireEvent.focus(window);
  const locked = await screen.findByRole("button", { name: "Locked" });
  fireEvent.click(locked);
  expect(await screen.findByText("The setting changed. Refresh before saving. (CONFLICT)")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Open" })).toHaveAttribute("aria-pressed", "true");
});

it("shows the server's reason when a mode change or a connection copy is refused", async () => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn() } });
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (settingsPaths.includes(url)) return Response.json({ data: [] });
    if (String(url).endsWith("/local-access/mcp-connection")) {
      return Response.json({ code: "SERVICE_UNAVAILABLE", error: "Check Local access and try copying again." }, { status: 503 });
    }
    const body = JSON.parse(String(init.body));
    if (body.toolId === "settings.local_access.set") {
      return Response.json({ code: "CONFLICT", error: "The Desktop app is restarting." }, { status: 409 });
    }
    return Response.json({ data: { localAccess: "locked" } });
  });
  vi.stubGlobal("fetch", fetch);
  renderPrivacy();
  fireEvent.click(await screen.findByRole("button", { name: "Copy MCP connection" }));
  await screen.findByText("Check Local access and try copying again. (SERVICE_UNAVAILABLE)");
  expect(screen.getByRole("status")).toHaveTextContent("Could not copy the connection. Check the current mode and clipboard permissions.");
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await screen.findByText("The Desktop app is restarting. (CONFLICT)");
  expect(screen.getByRole("status")).toHaveTextContent("Could not confirm the change. Reopen Privacy to check the current mode.");
});
