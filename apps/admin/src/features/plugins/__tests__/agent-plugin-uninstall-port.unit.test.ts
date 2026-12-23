import { describe, expect, it } from "vitest";

import { agentPluginsScreenPort, createAgentPluginUninstall } from "../agent-plugin-uninstall-port";

/**
 * @file The Agent Plugins screen's uninstall request: one DELETE on the plugin, with the memory choice
 * in the body. Before this port existed the screen had no uninstall at all for an uploaded plugin.
 */

function recordingSend() {
  const sent: Array<{ path: string; method: string; body?: unknown }> = [];
  return { sent, send: async (required: { path: string; method: string; body?: unknown }) => { sent.push(required); return { uninstalled: true }; } };
}

describe("createAgentPluginUninstall", () => {
  it("deletes the plugin by id and keeps its memory unless the owner chose to delete it", async () => {
    const { sent, send } = recordingSend();
    await createAgentPluginUninstall({ send, workspaceId: "ws-1" })({ pluginId: "site-notes", input: {} });
    expect(sent).toEqual([{ path: "/workspaces/ws-1/agent-plugins/site-notes", method: "DELETE", body: { deleteMemory: false } }]);
  });

  it("sends deleteMemory only when it is exactly true, and encodes the id", async () => {
    const { sent, send } = recordingSend();
    const uninstall = createAgentPluginUninstall({ send, workspaceId: "ws-1" });
    await uninstall({ pluginId: "a b/c", input: { deleteMemory: true } });
    expect(sent[0]).toEqual({ path: "/workspaces/ws-1/agent-plugins/a%20b%2Fc", method: "DELETE", body: { deleteMemory: true } });
  });

  it("lets the server's refusal reach the screen", async () => {
    const uninstall = createAgentPluginUninstall({ send: async () => { throw new Error("Built-in plugins cannot be uninstalled."); }, workspaceId: "ws-1" });
    await expect(uninstall({ pluginId: "built-in", input: {} })).rejects.toThrow("Built-in plugins cannot be uninstalled.");
  });
});

describe("agentPluginsScreenPort", () => {
  it("offers both calls the screen needs before it shows an Uninstall button", () => {
    expect(typeof agentPluginsScreenPort.listAgentPlugins).toBe("function");
    expect(typeof agentPluginsScreenPort.uninstallAgentPlugin).toBe("function");
  });
});
