import assert from "node:assert/strict";
import test from "node:test";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import { InMemoryKeyring } from "#src/features/webhooks/keyring.env";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryExternalMcpServerRepo } from "../../../external-mcp/external-mcp-store.memory.js";
import { saveExternalMcpServer } from "../../../external-mcp/external-mcp-store.js";
import { applyExternalMcpAccess, externalMcpAccessSnapshot } from "@jini-ai/mcp/federation/hosted";
import type { ExternalMcpServerRepoPort } from "@jini-ai/core/contracts/hosted-mcp";
import { applyAgentPluginToolRenames } from "../../apply-tool-renames.js";
import { provisionAgentPluginMcpServers } from "../../federate-mcp.js";
import { mcpTestPort } from "../fixtures/connection-service-ports.js";

/**
 * @file Lost updates in the two plugin writers of an external-MCP row (design S1): tool renames at
 * boot and adoption on enable. Each read the row, decided, then upserted `{ ...row }`; an admin's
 * disable that landed in between was silently re-enabled. The competing write is made deterministic
 * by running it right after the writer's first read of the row.
 */

const WORKSPACE = "workspace-1";
const SERVER = "supabase";
const PLUGIN = "supabase";
const URL_ = "https://mcp.example.com/mcp";
const NOW = "2026-11-17T12:00:00.000Z";
const clock = { nowMs: () => Date.parse(NOW) };

function renameLog({ messages }: { messages: string[] }, _options = {}) {
  return { info: (message: string) => messages.push(message), warn: (message: string) => messages.push(`warn: ${message}`) };
}

async function harness({ provisionedByPluginId }: { provisionedByPluginId: string | null }) {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const deps = { repo, sealer, keyring, clock };
  await saveExternalMcpServer(deps, { workspaceId: WORKSPACE, serverId: SERVER, label: "supabase", transport: "streamable_http", authMode: "none", enabled: true, command: "",
    url: URL_, args: "", allowedToolNames: "list_projects,get_logs", writeAllowedToolNames: "", principalId: "operator-1",
    ...(provisionedByPluginId === null ? {} : { provisionedByPluginId }) });
  const row = async () => (await repo.findByServerId({ workspaceId: WORKSPACE, serverId: SERVER }))!;
  const disable = async () => {
    const current = await row();
    await applyExternalMcpAccess({ repo, clock, workspaceId: WORKSPACE, serverId: SERVER, expected: externalMcpAccessSnapshot({ record: current }),
      access: { enabled: false, allowedToolNames: ["list_projects", "get_logs"], writeAllowedToolNames: [] }, principalId: "admin" });
  };
  /** The same repo, except that right after the first read of the row `onFirstRead` runs. */
  const racing = (onFirstRead: () => Promise<void>): ExternalMcpServerRepoPort => {
    let raced = false;
    return {
      listByWorkspaceId: repo.listByWorkspaceId.bind(repo),
      findByServerId: async (input) => { const found = await repo.findByServerId(input); if (!raced) { raced = true; await onFirstRead(); } return found; },
      upsert: repo.upsert.bind(repo), insert: repo.insert.bind(repo), updateIfVersion: repo.updateIfVersion.bind(repo),
      updateOAuthRuntime: repo.updateOAuthRuntime.bind(repo), deleteByServerId: repo.deleteByServerId.bind(repo),
      updateAccessIfCurrent: repo.updateAccessIfCurrent.bind(repo), tryClaimOAuthRefreshLease: repo.tryClaimOAuthRefreshLease.bind(repo),
      releaseOAuthRefreshLease: repo.releaseOAuthRefreshLease.bind(repo),
    };
  };
  return { deps, row, disable, racing };
}

test("tool renames: a disable that lands between the rename's read and write is not undone, and the rename still applies", async () => {
  const h = await harness({ provisionedByPluginId: PLUGIN });
  const logs: string[] = [];
  let reloads = 0;
  await applyAgentPluginToolRenames(
    { deps: testSiteLayoutContext({ workspaceId: WORKSPACE, externalMcpServerRepo: h.racing(h.disable), clock,
      listPlugins: async () => [{ pluginId: PLUGIN, servers: { supabase: { type: "streamable-http", url: URL_, renamedTools: { get_logs: "query_logs" } } } }],
      notifyRosterChanged: async () => { reloads += 1; } }),
    log: renameLog({ messages: logs }) },
  );
  const after = await h.row();
  assert.equal(after.enabled, false, "the rename restored the enabled flag it read before the admin's disable");
  assert.ok(after.allowedToolNames);
  assert.deepEqual(JSON.parse(after.allowedToolNames), ["list_projects", "query_logs"]);
  assert.deepEqual(logs.filter(line => line.startsWith("warn")), []);
  assert.equal(reloads, 1, "the renamed grants reach running runtimes");
});

test("a failed rename read preserves the row and the next attempt applies the rename and reloads", async () => {
  const h = await harness({ provisionedByPluginId: PLUGIN });
  const before = await h.row();
  const messages: string[] = [];
  let reloads = 0;
  const repo = h.racing(async () => { throw new Error("simulated rename read failure"); });
  const deps = testSiteLayoutContext({ workspaceId: WORKSPACE, externalMcpServerRepo: repo, clock,
    listPlugins: async () => [{ pluginId: PLUGIN, servers: { supabase: {
      type: "streamable-http", url: URL_, renamedTools: { get_logs: "query_logs" },
    } } }], notifyRosterChanged: async () => { reloads += 1; } });
  const input = { deps, log: renameLog({ messages }) };

  await applyAgentPluginToolRenames(input);
  assert.deepEqual(await h.row(), before);
  assert.equal(reloads, 0);
  assert.equal(messages.length, 1);
  assert.match(messages[0]!, /^warn: \[agent-plugins\] could not apply the 'supabase' plugin's tool renames to 'supabase':/);
  assert.match(messages[0]!, /simulated rename read failure/);
  const warning = messages[0];

  await applyAgentPluginToolRenames(input);
  const after = await h.row();
  assert.ok(after.allowedToolNames);
  assert.deepEqual(JSON.parse(after.allowedToolNames), ["list_projects", "query_logs"]);
  assert.equal(after.enabled, true);
  assert.equal(after.provisionedByPluginId, PLUGIN);
  assert.equal(reloads, 1);
  assert.equal(messages.length, 2);
  assert.equal(messages[0], warning);
  assert.match(messages[1]!, /^\[agent-plugins\] 'supabase': renamed saved tools/);
});

test("adoption: a disable that lands between the adoption's read and write is not undone, and the plugin still adopts the row", async () => {
  const h = await harness({ provisionedByPluginId: null });
  const result = await provisionAgentPluginMcpServers(mcpTestPort({ ...h.deps, repo: h.racing(h.disable) }), { workspaceId: WORKSPACE, pluginId: PLUGIN,
    servers: { [SERVER]: { type: "streamable-http", url: URL_ } }, principalId: "principal-1" });
  assert.deepEqual(result.adopted, [SERVER]);
  const after = await h.row();
  assert.equal(after.provisionedByPluginId, PLUGIN);
  assert.equal(after.enabled, false, "the adoption restored the enabled flag it read before the admin's disable");
});
