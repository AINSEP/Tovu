import assert from "node:assert/strict";
import test from "node:test";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { createSystemClock } from "@jini-ai/platform/system";
import type { SurfaceEmission } from "@jini-ai/core";
import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";
import type { ExternalMcpToolDeps } from "@jini-ai/core/contracts/site/external-mcp-tool-ports";
import { buildExternalMcpRegistrations } from "#src/features/external-mcp/tool-registrations";
import { InMemoryExternalMcpServerRepo } from "#src/features/external-mcp/external-mcp-store.memory";
import { createAssistantExternalMcpProbe, probeExternalMcpServer } from "#src/server/runtime/composition/external-mcp-probe";

const now = "2026-12-21T00:00:00.000Z";
const key = { workspaceId: "stdio-probe-site", serverId: "local" };
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
/** A local command as chat first saves it: switched off, with no allowed tools. */
const draft: ExternalMcpServerRecord = { ...key, label: "Local", provisionedByPluginId: null, transport: "stdio", authMode: "none", enabled: false,
  command: "example-mcp", url: null, args: "[]", allowedToolNames: "[]", writeAllowedToolNames: "[]",
  writeGrantsUpdatedByPrincipalId: null, writeGrantsUpdatedAt: null, envNames: null, sealedEnv: null,
  oauthProviderId: null, oauthGrant: null, oauthClientId: null, oauthEndpointsJson: null, oauthScopesJson: null,
  oauthStatus: null, oauthExpiresAt: null, oauthTokenEnvName: null, oauthRefreshLeaseUntil: null,
  sealedOAuth: null, aadVersion: 1, oauthAadVersion: 1, createdAt: now, updatedAt: now, version: 1 };

async function fixture() {
  const repo = new InMemoryExternalMcpServerRepo();
  await repo.upsert(draft);
  const launched: string[] = [];
  const local = createAssistantExternalMcpProbe({}, { connect: async ({ spec }) => {
    launched.push(spec.command);
    return { listTools: async () => [{ name: "read", inputSchema: {} }], callTool: async () => ({}), close: async () => {} } as never;
  } });
  const surfaces = { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: { newId: () => "stdio-exchange" }, defaultChannel: "mcp-ui" }),
    assertAccessApprover: async () => {} };
  const deps = { workspaceId: key.workspaceId, clock: { nowMs: () => Date.parse(now) }, externalMcpServerRepo: repo, siteAssistantSecretSealer: {},
    externalMcpKnownToolNames: local.knownToolNames, authorize: async () => ({ allowed: true, reason: "matched" }) } as unknown as ExternalMcpToolDeps;
  return { repo, launched, local, surfaces, deps };
}

test("a saved local command can be listed and then turned on with its tools from chat", async t => {
  const f = await fixture();
  const controller = new AbortController();
  t.after(() => controller.abort());

  const listed = await f.local.probe({ deps: f.deps, serverId: key.serverId });
  assert.equal(listed.ok, true, JSON.stringify(listed.body));
  assert.deepEqual(f.launched, ["example-mcp"]);

  const save = buildExternalMcpRegistrations(f.deps, f.surfaces).find(entry => entry.descriptor.id === "external_mcp_save")!.handler;
  const emissions: SurfaceEmission[] = [];
  const pending = save({ executionId: "execution", principal: { id: "person" }, run: { id: "chat" }, signal: controller.signal,
    input: { id: key.serverId, enabled: true, allowedToolNames: "read" } }, { emitSurface: async emission => { emissions.push(emission); } });
  await turn();
  assert.equal(emissions.length, 1);
  f.surfaces.surfaceExchanges.deliver({ exchangeId: "stdio-exchange", principalId: "person", params: { decision: "confirm" } }, { toolId: "external_mcp_save" });
  assert.equal((await pending as { saved: boolean }).saved, true);
  const saved = await f.repo.findByServerId(key);
  assert.equal(saved!.enabled, true);
  assert.equal(saved!.allowedToolNames, '["read"]');
});

test("the admin probe still does not start a local command", async () => {
  const f = await fixture();
  const result = await probeExternalMcpServer({ deps: f.deps, serverId: key.serverId });
  assert.equal(result.ok, false);
  assert.equal(result.body.code, "PROBE_UNSUPPORTED_TRANSPORT");
});
