import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import { createToolRegistry, type SurfaceEmission } from "@jini-ai/core";
import { createToolExecutor } from "@jini-ai/daemon";

import { createRouteDeps } from "#src/server/runtime/composition/app";
import { buildExternalMcpRegistrations } from "#src/features/external-mcp/tool-registrations";
import { readEnabledExternalMcpConfigs, saveExternalMcpServer } from "../../features/external-mcp/external-mcp-store.js";
import type { ExternalMcpToolDeps } from "@jini-ai/core/contracts/site/external-mcp-tool-ports";

import { startTestServer } from "../../server/__tests__/helpers/http-test-server.js";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";
import { MCP_UI_TOOL_CALLS_PATH, registerMcpUiToolCallsRoute } from "../mcp-ui-tool-calls-route.js";
import { SURFACE_DISMISSED_PARAM, SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";


/**
 * @file Real, non-mocked proof that `external_mcp_save`'s confirmation gate reaches the actual
 * allowlist a browser's "Add server" click posts to — the exact hop `mcp-ui-tool-calls-route.
 * static-publish.integration.test.ts`'s own module doc names as "previously-unproven": neither
 * `tool-registrations.external-mcp.test.ts` (this domain's own handler-level file, which calls
 * `surfaceExchanges.deliver()` directly) nor the catalog/wiring tests ever call this route, and
 * `deliver()` itself never consults `isMcpUiToolCallAllowed` — only `registerMcpUiToolCallsRoute`
 * does (`mcp-ui-tool-calls-route.ts:184`). That gap is exactly how `external_mcp_save` shipped
 * missing from `MCP_UI_REDEEMABLE_TOOL_IDS` (`assistant/mcp-ui-tool-calls.ts`) with every
 * handler-level test green — caught only by a live "Add server" click through the real admin dock
 * while attempting to recover a deleted connection (ADS-memory/reports/
 * 2026-09-08-dock-recovery-product-test.md, Part 2's verbatim transcript), which returned
 * `403 TOOL_NOT_ALLOWLISTED` instead of ever reaching `saveExternalMcpServer`. This file is the test
 * that would have caught it: `res.status === 202` here is proof the allowlist itself accepted this
 * specific tool id, not merely that the tool is declared and wired somewhere in source. Mirrors
 * `mcp-ui-tool-calls-route.media-trash-asset.integration.test.ts`'s shape exactly.
 */

const WORKSPACE_ID = "ws-mcp-ui-external-mcp-save-integration";
const PRINCIPAL = "principal-admin-1";

/** Builds the real tool surface for the external-mcp domain: one registry, one production-shaped
 *  executor (no `delegate`, matching `agent-daemon-server.ts`'s own construction), over the real
 *  hermetic `createRouteDeps()` fixture — same discipline as the media/static-publish integration
 *  tests this mirrors. */
function buildRealExternalMcpToolExecutor(surfaceExchanges: SurfaceExchangeStore) {
  const deps: ExternalMcpToolDeps = {
    ...createRouteDeps(),
    authorize: async () => ({ allowed: true, reason: "matched" }),
    workspaceId: WORKSPACE_ID,
  };

  const registry = createToolRegistry({});
  for (const registration of buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges })) {
    registry.register(registration);
  }
  const toolExecutor = createToolExecutor({ registry });
  return { toolExecutor, deps };
}

/** Pulls the exchange id out of the emitted mcp-ui surface's HTML — the way the rendered iframe
 *  would (same technique the media/static-publish integration tests use). */
function exchangeIdFromEmission(emission: SurfaceEmission): string {
  const resource = (emission.payload as { resource?: { resource?: { text?: string } } }).resource;
  assert.ok(resource, "the emitted surface must contain a resource");
  assert.ok(resource.resource, "the emitted resource must contain its body");
  const html = resource.resource.text;
  assert.ok(typeof html === "string", "the emitted resource must contain HTML text");
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}

test("real round trip: a browser confirmation click for external_mcp_save is accepted by the allowlist and actually saves the server", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { toolExecutor } = buildRealExternalMcpToolExecutor(surfaceExchanges);

  const emitted: SurfaceEmission[] = [];
  // This no-token round trip selects public access; token-authenticated servers must still refuse a blank token.
  const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: "external_mcp_save", input: { id: "higgsfield", transport: "streamable_http", authMode: "none" } }, { emitSurface: async (emission: SurfaceEmission) => {
      emitted.push(emission);
    } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1, "the connection form must be emitted before the call parks");
  const exchangeId = exchangeIdFromEmission(emitted[0]!);

  const app = express();
  app.use(express.json());
  registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({
      toolName: "external_mcp_save",
      params: {
        [SURFACE_EXCHANGE_ID_PARAM]: exchangeId,
        id: "higgsfield",
        transport: "streamable_http",
        url: "https://mcp.higgsfield.ai/mcp",
        allowedToolNames: "generate_image",
      },
    }),
  });

  const body = (await res.json()) as { delivered: boolean };
  // The load-bearing status code: if `external_mcp_save` were missing from
  // `MCP_UI_REDEEMABLE_TOOL_IDS`, this route refuses BEFORE ever touching the exchange
  // (`mcp-ui-tool-calls-route.ts:184`) and this would be 403 TOOL_NOT_ALLOWLISTED, not 202 — the
  // exact failure a live "Add server" click through the admin dock produced against the unfixed
  // build (ADS-memory/reports/2026-09-08-dock-recovery-product-test.md, Part 2).
  assert.equal(res.status, 202, `expected the allowlist to accept this delivery: ${JSON.stringify(body)}`);
  assert.equal(body.delivered, true);

  const executed = await pending;
  assert.equal(executed.status, "completed", `the parked call must resolve completed: ${JSON.stringify(executed)}`);
  const output = executed.output as { saved: boolean; server: { serverId: string; url: string | null } };
  assert.equal(output.saved, true);
  assert.equal(output.server.serverId, "higgsfield");
  assert.equal(output.server.url, "https://mcp.higgsfield.ai/mcp");
  assert.deepEqual(emitted.map(surface => (surface.payload as { resource: { resource: { uri: string } } }).resource.resource.uri), [
    `ui://tovu/secret-card/external_mcp_save/${exchangeId}`,
    `ui://tovu/secret-card/external_mcp_save/${exchangeId}`,
  ], "the real save outcome replaces the form under the engine's shared URI");
  assert.equal(surfaceExchanges.size(), 0);
});

test("SECURITY: a Cancel click for external_mcp_save also reaches the allowlist and reports the cancellation, not a 403", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { toolExecutor } = buildRealExternalMcpToolExecutor(surfaceExchanges);

  const emitted: SurfaceEmission[] = [];
  const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: "external_mcp_save", input: { id: "cancelled-one", transport: "streamable_http" } }, { emitSurface: async (emission: SurfaceEmission) => {
      emitted.push(emission);
    } });
  await new Promise((resolve) => setImmediate(resolve));
  const exchangeId = exchangeIdFromEmission(emitted[0]!);

  const app = express();
  app.use(express.json());
  registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({
      toolName: "external_mcp_save",
      params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, [SURFACE_DISMISSED_PARAM]: true },
    }),
  });

  assert.equal(res.status, 202, "Cancel must reach the exchange too — the allowlist gates the tool, not the decision");

  const executed = await pending;
  const output = executed.output as { saved: boolean; cancelled: boolean };
  assert.equal(output.saved, false);
  assert.equal(output.cancelled, true);
});

// Port test, not run in the sandbox: proves the browser's credential delivery stays out of model output.
test("a hosted token delivered by the human MCP-UI form is stored without echoing it to the model", async (t) => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const { toolExecutor, deps } = buildRealExternalMcpToolExecutor(surfaceExchanges);
  const emitted: SurfaceEmission[] = [];
  const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-token" }, toolId: "external_mcp_save", input: { id: "hosted-token", transport: "streamable_http", authMode: "static_env" } }, { emitSurface: async (emission: SurfaceEmission) => { emitted.push(emission); } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(emitted.length, 1);
  const exchangeId = exchangeIdFromEmission(emitted[0]!);
  const app = express();
  app.use(express.json());
  registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
  const baseUrl = await startTestServer(app, t);
  const secret = "n04-human-form-token";
  const response = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST", headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({ toolName: "external_mcp_save", params: {
      [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, id: "hosted-token", transport: "streamable_http", authMode: "static_env",
      url: "https://hosted.example/mcp", accessToken: secret,
    } }),
  });
  assert.equal(response.status, 202);
  const receipt = await response.json();
  assert.equal(receipt.delivered, true);
  assert.equal(JSON.stringify(receipt).includes(secret), false);
  const executed = await pending;
  assert.equal(executed.status, "completed");
  assert.equal((executed.output as { saved: boolean }).saved, true);
  assert.equal(JSON.stringify(executed).includes(secret), false);
  const resolved = await readEnabledExternalMcpConfigs({ deps: { repo: deps.externalMcpServerRepo, sealer: deps.siteAssistantSecretSealer }, workspaceId: deps.workspaceId });
  assert.deepEqual(resolved.configs.find(config => config.serverId === "hosted-token")!.target,
    { kind: "streamable_http", url: "https://hosted.example/mcp", headers: { authorization: `Bearer ${secret}` } });
});


test('a connection created after the card requires new approval and the old submission writes nothing', async t => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const { toolExecutor, deps } = buildRealExternalMcpToolExecutor(surfaceExchanges);
  const emitted: SurfaceEmission[] = [];
  const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: 'changed-basis' }, toolId: 'external_mcp_save',
    input: { id: 'changed-basis', transport: 'streamable_http', authMode: 'none' } }, { emitSurface: async emission => { emitted.push(emission); } });
  await new Promise(resolve => setImmediate(resolve));
  const exchangeId = exchangeIdFromEmission(emitted[0]!);
  await saveExternalMcpServer({ repo: deps.externalMcpServerRepo, sealer: deps.siteAssistantSecretSealer,
    keyring: deps.siteAssistantSecretKeyring, clock: deps.clock }, { workspaceId: WORKSPACE_ID, serverId: 'changed-basis',
    transport: 'streamable_http', url: 'https://current.example/mcp', authMode: 'none', enabled: true, command: '', args: '', allowedToolNames: '', writeAllowedToolNames: '', principalId: PRINCIPAL });
  const before = await deps.externalMcpServerRepo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: 'changed-basis' });
  assert.equal(before?.url, 'https://current.example/mcp');
  const writes = t.mock.method(deps.externalMcpServerRepo, 'updateIfVersion');
  const app = express(); app.use(express.json());
  registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
  const baseUrl = await startTestServer(app, t);
  const response = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, { method: 'POST',
    headers: { 'content-type': 'application/json', [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({ toolName: 'external_mcp_save', params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId,
      id: 'changed-basis', transport: 'streamable_http', authMode: 'none', url: 'https://stale.example/mcp' } }) });
  assert.equal(response.status, 202);
  const executed = await pending;
  assert.equal((executed.output as { saved: boolean }).saved, false);
  assert.match((executed.output as { message: string }).message, /request the card again/);
  assert.equal(writes.mock.callCount(), 0);
  assert.deepEqual(await deps.externalMcpServerRepo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: 'changed-basis' }), before);
});
