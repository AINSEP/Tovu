import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPluginListRow } from "@jini-ai/admin/agent-plugins/models";
import type { AdminPluginDto } from "@jini-ai/core/contracts/site/cms-plugins";
import { defaultAgentPluginInstallPort } from "../hooks/agent-plugin-install-dependencies.hooks";
import { createFakePluginInstallPort } from "./plugin-install-port.fixture";
import { defaultAgentPluginMemoryPort } from "../hooks/agent-plugin-memory-dependencies.hooks";
import { createFakeAgentPluginsPort, defaultAgentPluginsPort } from "../hooks/agent-plugins-dependencies.hooks";
import { defaultPluginInstallPort } from "../hooks/plugin-install-dependencies.hooks";
import { createFakePluginsPort, defaultPluginsPort } from "../hooks/plugins-dependencies.hooks";
import type { PluginInstallPreview } from "@jini-ai/admin/screens/plugins/hooks/plugin-install-port.hooks";
import { ApiError } from "@/lib/admin-http/request";

/**
 * @file The plugin screens' ports: the live bindings' request shapes (method, path, body) through
 * the shared authenticated request seam, the agent-plugin zip digest, and the in-memory fakes'
 * refusal rules, which mirror the real routes so screen tests can rely on them.
 */

type FetchCall = { url: string; init: RequestInit };

function stubFetch(body: unknown = {}): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }));
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("defaultAgentPluginInstallPort", () => {
  it("POSTs the zip bytes with the expected digest and replace flag", async () => {
    const calls = stubFetch({ agentPlugin: { pluginId: "p" } });
    const file = new File(["zip-bytes"], "plugin.zip");
    await defaultAgentPluginInstallPort.installZip({ file, sha256: "ab12" });
    await defaultAgentPluginInstallPort.installZip({ file, sha256: "ab12", replace: true });
    expect(calls.map((call) => call.url)).toEqual([
      expect.stringMatching(/\/agent-plugins\/install\/zip\?expectedSha256=ab12&replace=false$/),
      expect.stringMatching(/\/agent-plugins\/install\/zip\?expectedSha256=ab12&replace=true$/),
    ]);
    expect(calls[0]?.init.method).toBe("POST");
    const sent = calls[0]?.init.body as Blob;
    expect(sent.type).toBe("application/zip");
    expect(await sent.text()).toBe("zip-bytes");
  });

  it("hashes a file to its lower-case hex SHA-256", async () => {
    await expect(defaultAgentPluginInstallPort.sha256({ file: new File(["abc"], "a.zip") }))
      .resolves.toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("defaultAgentPluginMemoryPort", () => {
  it("PUTs a note to the plugin's encoded memory endpoint", async () => {
    const calls = stubFetch({ notes: [], learned: [] });
    await defaultAgentPluginMemoryPort.saveNote({ pluginId: "acme/notes", entryPath: "a.md", text: "hi" });
    expect(calls[0]?.url).toMatch(/\/agent-plugins\/acme%2Fnotes\/memory$/);
    expect(calls[0]?.init.method).toBe("PUT");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ entryPath: "a.md", text: "hi" });
  });
});

describe("defaultPluginInstallPort", () => {
  it("previews and installs a folder source as JSON on the folder endpoints", async () => {
    const calls = stubFetch({ plugin: {} });
    const body = { source: { kind: "folder" as const, path: "/plugins/acme" } };
    await defaultPluginInstallPort.preview(body as never);
    await defaultPluginInstallPort.install(body as never);
    expect(calls.map((call) => call.url)).toEqual([
      expect.stringMatching(/\/plugins\/install\/preview$/),
      expect.stringMatching(/\/plugins\/install$/),
    ]);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual(body);
  });
});

describe("createFakePluginInstallPort", () => {
  it("refuses an install whose consent digest no longer matches the preview", async () => {
    const port = createFakePluginInstallPort({ preview: { digest: "d1" } as PluginInstallPreview });
    await expect(port.install({ expectedDigest: "stale" } as never)).rejects.toMatchObject({ status: 409, code: "PLUGIN_CHANGED_SINCE_PREVIEW" });
    expect(port.installed).toEqual([]);
  });
});

describe("createFakeAgentPluginsPort", () => {
  it("refuses to toggle a plugin that is not installed", async () => {
    const port = createFakeAgentPluginsPort({ agentPlugins: [{ pluginId: "a", enabled: false } as AgentPluginListRow] });
    await expect(port.setAgentPluginEnabled({ pluginId: "missing", input: { enabled: true } })).rejects.toThrow("fake port: 'missing' is not installed");
  });
});

describe("createFakePluginsPort refusals mirror the real routes", () => {
  const userPlugin = { id: "user", source: "site", enabled: false } as AdminPluginDto;
  const builtIn = { id: "core", source: "built-in", enabled: false } as AdminPluginDto;

  it("refuses to toggle an unknown plugin", async () => {
    const port = createFakePluginsPort({ plugins: [userPlugin] });
    await expect(port.setPluginEnabled({ id: "missing", patch: { enabled: true } })).rejects.toThrow("fake plugin not found: missing");
  });

  it("refuses to uninstall an unknown, built-in, or already-trashed plugin", async () => {
    const port = createFakePluginsPort({ plugins: [userPlugin, builtIn] });
    await expect(port.uninstallPlugin({ id: "missing" })).rejects.toMatchObject({ status: 404, code: "PLUGIN_NOT_FOUND" });
    await expect(port.uninstallPlugin({ id: "core" })).rejects.toMatchObject({ status: 422, code: "PLUGIN_NOT_UNINSTALLABLE" });
    await expect(port.uninstallPlugin({ id: "user" })).resolves.toEqual({ pluginId: "user", trashed: true });
    await expect(port.uninstallPlugin({ id: "user" })).rejects.toMatchObject({ status: 409, code: "PLUGIN_IN_TRASH" });
  });

  it("refuses to uninstall a plugin that is still enabled", async () => {
    const port = createFakePluginsPort({ plugins: [{ ...userPlugin, enabled: true }] });
    await expect(port.uninstallPlugin({ id: "user" })).rejects.toMatchObject({ status: 409, code: "PLUGIN_ENABLED" });
    expect(port.plugins.map((plugin) => plugin.id)).toEqual(["user"]);
  });

  it("answers 404 for package files it has no listing for", async () => {
    const port = createFakePluginsPort({ plugins: [userPlugin] });
    await expect(port.getPluginFiles({ id: "user" })).rejects.toMatchObject({ status: 404, code: "PLUGIN_NOT_FOUND" });
  });

  it("lists an empty default store and preserves explicitly declared install sources", async () => {
    await expect(createFakePluginsPort().listPlugins()).resolves.toEqual({ plugins: [] });
    await expect(createFakePluginsPort({ installSources: [] }).listPlugins()).resolves.toEqual({ plugins: [], installSources: [] });
    const port = createFakePluginsPort({ plugins: [userPlugin], installSources: ["zip", "folder"] });
    await expect(port.listPlugins()).resolves.toEqual({ plugins: [userPlugin], installSources: ["zip", "folder"] });
  });

  it("enables a legacy row without conflicts metadata and persists the exact route echo", async () => {
    const port = createFakePluginsPort({ plugins: [userPlugin] });
    await expect(port.setPluginEnabled({ id: "user", patch: { enabled: true } })).resolves.toEqual({
      plugin: { id: "user", version: "1", enabled: true, updatedAt: "1970-01-01T00:00:00.000Z" }, changeSetId: "fake-cs-1",
    });
    await expect(port.listPlugins()).resolves.toEqual({ plugins: [{ ...userPlugin, enabled: true }] });
    const refused = port.uninstallPlugin({ id: "user" });
    await expect(refused).rejects.toBeInstanceOf(ApiError);
    await expect(refused).rejects.toMatchObject({
      status: 409, code: "PLUGIN_ENABLED", message: "plugin 'user' is enabled and must be disabled everywhere before it can be uninstalled",
    });
    await port.setPluginEnabled({ id: "user", patch: { enabled: false } });
    await expect(port.listPlugins()).resolves.toEqual({ plugins: [userPlugin] });
  });
});

it.each([
  {
    method: "GET", path: "/agent-plugins", body: undefined, response: { agentPlugins: [] },
    send: () => defaultAgentPluginsPort.listAgentPlugins(),
  },
  {
    method: "PATCH", path: "/agent-plugins/acme%2Fwriter", body: { enabled: true },
    response: { agentPlugin: { pluginId: "acme/writer", enabled: true } },
    send: () => defaultAgentPluginsPort.setAgentPluginEnabled({ pluginId: "acme/writer", input: { enabled: true } }),
  },
  {
    method: "GET", path: "/agent-plugins/acme%2Fwriter/files", body: undefined, response: { files: [] },
    send: () => defaultAgentPluginsPort.getAgentPluginFiles({ pluginId: "acme/writer" }),
  },
  {
    method: "GET", path: "/plugins/acme%2Fstats/provider-settings", body: undefined, response: { pluginId: "acme/stats", fields: [] },
    send: () => defaultPluginsPort.getProviderSettings({ id: "acme/stats" }),
  },
  {
    method: "PUT", path: "/plugins/acme%2Fstats/provider-settings", body: { values: { endpoint: "https://stats.example.test" } },
    response: { pluginId: "acme/stats", fields: [{ key: "endpoint", value: "https://stats.example.test" }] },
    send: () => defaultPluginsPort.saveProviderSettings({ id: "acme/stats", values: { endpoint: "https://stats.example.test" } }),
  },
  {
    method: "PUT", path: "/project-keys/key%2F47/use", body: { use: false },
    response: { keyId: "key/47", usedByThisSite: false, usedBy: ["other"], appliesAt: "now" },
    send: () => defaultPluginsPort.useProjectKey!({ keyId: "key/47", use: false }),
  },
])("preserves the request and result for $method $path", async ({ method, path, body, response, send }) => {
  const endpoint = `/api/admin/v1/workspaces/workspace-local${path}`;
  const fetchPort = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== endpoint || (init?.method ?? "GET") !== method) {
      return Response.json({ error: "Unexpected plugin endpoint" }, { status: 404 });
    }
    return Response.json(response);
  });
  vi.stubGlobal("fetch", fetchPort);
  await expect(send()).resolves.toEqual(response);
  expect(fetchPort).toHaveBeenCalledTimes(1);
  const init = fetchPort.mock.calls[0]?.[1];
  expect(init?.body === undefined ? undefined : JSON.parse(String(init.body))).toEqual(body);
});
