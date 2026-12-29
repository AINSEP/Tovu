import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, requestOnce } from "@/lib/admin-http/request";
import { createAdminToolInvoke } from "@/lib/admin-http/tool-invoke";
import { agentPluginsScreenPort, createAgentPluginUninstall } from "../agent-plugin-uninstall-port";

/**
 * @file The Agent Plugins screen sends its selected plugin and memory choice in one tool call.
 */

afterEach(() => vi.unstubAllGlobals());

function recordingUninstall(responseBody: object = { uninstalled: true }, { status = 200 } = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    new Response(JSON.stringify(responseBody), { status, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  const invoke = createAdminToolInvoke({ request: requestOnce, workspaceId: "ws-1" });
  return { fetch, uninstall: createAgentPluginUninstall({ invoke }) };
}

describe("createAgentPluginUninstall", () => {
  it("deletes the plugin by id and keeps its memory unless the owner chose to delete it", async () => {
    const { fetch, uninstall } = recordingUninstall();
    await uninstall({ pluginId: "site-notes", input: {} });
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/admin/v1/workspaces/ws-1/tools/call", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ toolId: "plugins_uninstall", input: { family: "agent-plugin", pluginId: "site-notes", deleteMemory: false } }),
    }));
  });

  it("sends the memory deletion choice and preserves the id in the JSON body", async () => {
    const { fetch, uninstall } = recordingUninstall();
    await uninstall({ pluginId: "a b/c", input: { deleteMemory: true } });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      toolId: "plugins_uninstall", input: { family: "agent-plugin", pluginId: "a b/c", deleteMemory: true },
    });
  });

  it("lets the server's refusal reach the screen", async () => {
    const message = "Built-in plugins cannot be uninstalled.";
    const { uninstall } = recordingUninstall({ code: "AGENT_PLUGIN_NOT_UNINSTALLABLE", error: message }, { status: 409 });
    const error = await uninstall({ pluginId: "built-in", input: {} }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: "AGENT_PLUGIN_NOT_UNINSTALLABLE", message });
  });
});

describe("agentPluginsScreenPort", () => {
  it("offers both calls the screen needs before it shows an Uninstall button", () => {
    expect(typeof agentPluginsScreenPort.listAgentPlugins).toBe("function");
    expect(typeof agentPluginsScreenPort.uninstallAgentPlugin).toBe("function");
  });
});
