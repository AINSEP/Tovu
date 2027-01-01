import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import { createToolRegistry, ToolPermissionDeniedError, type SurfaceEmission } from "@jini-ai/core";
import { MCP_UI_EXPIRES_AT_META_KEY } from "@jini-ai/protocol/mcp-ui";
import { createToolExecutor } from "@jini-ai/daemon";

import { startTestServer } from "../../server/__tests__/helpers/http-test-server.js";
import { RUN_PRINCIPAL_HEADER } from "../daemon-access.js";
import { MCP_UI_TOOL_CALLS_PATH, registerMcpUiToolCallsRoute } from "../mcp-ui-tool-calls-route.js";
import {
  EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID,
  buildExternalMcpReauthRegistrations,
} from "../external-mcp-reauth-tool.js";
import { InMemoryExternalMcpServerRepo } from "../../features/external-mcp/external-mcp-store.memory.js";
import { saveExternalMcpServer } from "../../features/external-mcp/external-mcp-store.js";
import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import {
  SURFACE_EXCHANGE_ID_PARAM,
  createSurfaceExchangeStore,
  type SurfaceExchangeStore,
} from "@jini-ai/daemon/surface-exchanges";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";
import { nodeIntervalScheduler } from "#src/platform/express/jini-routes";
import { createRouteIncidentReporter } from "#src/server/__tests__/helpers/route-incident-reporter";


/**
 * @file Regression coverage for the re-auth surface (`external-mcp-reauth-tool.ts`) — the class of
 * bug the dispatch that built this file warns has shipped twice already (`assistant_ask_choice`,
 * `custom_credential_set_token`): a form/dialog renders correctly, but its submission 403s because
 * the tool id was never added to `isMcpUiToolCallPermitted`.
 *
 * Everything here runs against a SYNTHETIC connection in an in-memory repo — never the real
 * `content.db`, and never the live `higgsfield` row. `saveExternalMcpServer`/
 * `InMemoryExternalMcpServerRepo` are the same fixtures `external-mcp-oauth.test.ts` already uses for
 * this exact purpose.
 *
 * The property asserted is the REAL one, not the weaker "a status field changed": that an
 * expired-token connection raises the re-auth surface (a real `SurfaceEmission` is emitted, naming
 * the server), AND that the tool id is redeemable — a real HTTP round trip through
 * `mcp-ui-tool-calls-route.ts` returns 202, not the 403 `TOOL_NOT_ALLOWLISTED` an omitted id produces.
 *
 * Written and run against the pre-change code first (`external_mcp_reauth_prompt` absent from
 * `isMcpUiToolCallPermitted`), where "the redemption is not refused as unallowlisted" fails with
 * exactly that 403 — the required RED evidence for this dispatch's allowlist addition.
 */

const WORKSPACE = "workspace-1";
const SERVER_ID = "higgsfield-test";
const PRINCIPAL = "principal-admin-1";

async function makeOAuthServerFixture(status: "needs_reauth" | "connected" = "needs_reauth") {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const clock = { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => "2026-09-02T00:00:00.000Z" };

  await saveExternalMcpServer(
    { repo, sealer, keyring, clock },
    {
      workspaceId: WORKSPACE,
      serverId: SERVER_ID,
      label: "Higgsfield (test)",
      transport: "streamable_http",
      authMode: "oauth",
      enabled: true,
      command: "",
      url: "https://mcp.example.com/v1",
      args: "",
      allowedToolNames: "generate_video",
      writeAllowedToolNames: "",
      principalId: PRINCIPAL,
      oauth: {
        providerId: "higgsfield",
        grant: "authorization_code",
        clientId: "tovu-client",
        clientSecret: "s3cr3t",
        scopes: "video:generate",
      },
    },
  );

  // `saveExternalMcpServer` always writes a fresh row as `disconnected` — move it into the state
  // under test directly on the repo, mirroring how `reportAuthFailure` marks a row durable.
  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: SERVER_ID });
  assert.ok(record, "fixture setup: the row must exist immediately after saveExternalMcpServer");
  await repo.upsert({ ...record, oauthStatus: status });

  return repo;
}

/** Builds the real tool surface: one registry, one production-shaped executor (no `delegate`, no
 *  mocks) over the real `external_mcp_reauth_prompt` handler — same construction
 *  `mcp-ui-tool-calls-route.ask-choice.integration.test.ts` uses for its own tool. */
function buildRealReauthToolExecutor(repo: InMemoryExternalMcpServerRepo, surfaceExchanges: SurfaceExchangeStore) {
  const registry = createToolRegistry({});
  for (const registration of buildExternalMcpReauthRegistrations({ workspaceId: WORKSPACE, externalMcpServerRepo: repo, authorize: async () => {} }, { surfaceExchanges })) {
    registry.register(registration);
  }
  return createToolExecutor({ registry });
}

/** Pulls the exchange id out of the emitted mcp-ui surface's HTML — the way the rendered iframe would. */
function exchangeIdFromEmission(emission: SurfaceEmission): string {
  const resource = (emission.payload as { resource?: { resource?: { text?: string } } }).resource;
  const html = resource?.resource?.text ?? "";
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the administrator's acknowledgement has nothing to name");
  return match[1]!;
}

test("reauth notice requires integration management before reading the connection", async (t) => {
  const repo = await makeOAuthServerFixture();
  const lookup = t.mock.method(repo, "findByServerId", async () => assert.fail("denied notice must not read the connection"));
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const denied = new ToolPermissionDeniedError({ message: "permission denied", permission: "admin.integrations.manage", reason: "no_grant" });
  const registration = buildExternalMcpReauthRegistrations({ workspaceId: WORKSPACE, externalMcpServerRepo: repo,
    authorize: async ({ ctx, serverId }) => {
      assert.equal(ctx.principal.id, PRINCIPAL);
      assert.equal(serverId, SERVER_ID);
      throw denied;
    },
  }, { surfaceExchanges }).find((entry) => entry.descriptor.id === EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID)!;
  const emitted: SurfaceEmission[] = [];
  await assert.rejects(async () => registration.handler({ executionId: "denied", principal: { id: PRINCIPAL }, run: { id: "denied" },
    input: { id: SERVER_ID }, signal: new AbortController().signal }, { emitSurface: async (emission) => { emitted.push(emission); } }), (error) => error === denied);
  assert.equal(lookup.mock.callCount(), 0);
  assert.deepEqual(emitted, []);
  assert.equal(surfaceExchanges.size(), 0);
});

test("an expired-token connection raises the re-auth surface, naming the server", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const emitted: SurfaceEmission[] = [];
  const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } }, { emitSurface: async (emission: SurfaceEmission) => {
      emitted.push(emission);
    } });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(emitted.length, 1, "the notice must be emitted before the call parks");
  const resource = (emitted[0]!.payload as { resource?: { resource?: { text?: string; _meta?: Record<string, unknown> } } }).resource?.resource;
  // Like every requireHumanConfirm card: the exchange deadline, so the chat can count it down.
  assert.ok(Number(resource?._meta?.[MCP_UI_EXPIRES_AT_META_KEY]) > Date.now(), "the notice must carry its countdown deadline");
  const html = resource?.text ?? "";
  assert.match(html, /Higgsfield \(test\)/, "the dialog must name the actual server, not a generic message");
  assert.match(html, /Integrations → External MCP/, "the dialog must point at the existing Integrations authorize flow");

  // Deliver the acknowledgement so the parked call resolves and the test does not leak a timer.
  const exchangeId = exchangeIdFromEmission(emitted[0]!);
  const delivered = surfaceExchanges.deliver({ exchangeId, params: {}, principalId: PRINCIPAL }, { toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID });
  assert.equal(delivered.ok, true);
  const executed = await pending;
  assert.equal(executed.status, "completed");
  assert.deepEqual(executed.output, {
    promptShown: true,
    acknowledged: true,
    serverId: SERVER_ID,
    label: "Higgsfield (test)",
    currentStatus: "needs_reauth",
    note:
      "The administrator acknowledged the reconnect notice for \"Higgsfield (test)\". Its status is still " +
      "'needs_reauth' — ask them to confirm they finished in Integrations → External MCP before retrying, or " +
      "call this tool again once they say they have.",
  });
});

test("an unanswered reconnect notice expires without claiming an acknowledgement", async (t) => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }, { idleTtlMs: 1_000 });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);
  const emitted: SurfaceEmission[] = [];
  const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-expired" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } }, { emitSurface: async (emission) => {
    emitted.push(emission);
  } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1);
  assert.equal(surfaceExchanges.size(), 1);

  t.mock.timers.tick(1_000);
  const executed = await pending;

  assert.equal(executed.status, "completed");
  assert.deepEqual(executed.output, {
    promptShown: true,
    acknowledged: false,
    reason: "expired",
    serverId: SERVER_ID,
    label: "Higgsfield (test)",
    currentStatus: "needs_reauth",
    note: 'The administrator did not respond to the reconnect notice for "Higgsfield (test)" before it expired.',
  });
  assert.equal(surfaceExchanges.size(), 0);
});

test("without a dialog channel, an unlabelled OAuth server returns reconnect instructions using its id", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: SERVER_ID });
  assert.ok(record);
  await repo.upsert({ ...record, label: null });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-headless" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } });

  assert.equal(executed.status, "completed");
  assert.deepEqual(executed.output, {
    promptShown: false,
    serverId: SERVER_ID,
    label: SERVER_ID,
    note: 'This execution context cannot show an interactive dialog. Tell the administrator directly: "higgsfield-test" needs to be reconnected — open Integrations → External MCP and click Reconnect on higgsfield-test.',
  });
  assert.equal(surfaceExchanges.size(), 0);
});

test("an OAuth server without a provider or client identity refuses reauthentication", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: SERVER_ID });
  assert.ok(record);
  await repo.upsert({ ...record, oauthProviderId: null, oauthClientId: null });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-no-client" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } });

  assert.equal(executed.status, "failed");
  assert.match(executed.error ?? "", /is disconnected/);
  assert.match(executed.error ?? "", /Do not retry this tool/);
  assert.equal(surfaceExchanges.size(), 0);
});

test("real round trip: an mcp-ui acknowledgement of external_mcp_reauth_prompt's dialog is redeemed, not refused as unallowlisted", async (t) => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const emitted: SurfaceEmission[] = [];
  const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } }, { emitSurface: async (emission: SurfaceEmission) => {
      emitted.push(emission);
    } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1);
  const exchangeId = exchangeIdFromEmission(emitted[0]!);

  const app = express();
  app.use(express.json());
  registerMcpUiToolCallsRoute({ app, deps: { scheduler: nodeIntervalScheduler, toolExecutor, surfaceExchanges }, errors: createRouteIncidentReporter().errors });
  const baseUrl = await startTestServer(app, t);

  const res = await fetch(`${baseUrl}${MCP_UI_TOOL_CALLS_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [RUN_PRINCIPAL_HEADER]: PRINCIPAL },
    body: JSON.stringify({
      toolName: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID,
      params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId },
    }),
  });

  // This is the exact failure class the dispatch warns has shipped twice: a 403 with this body,
  // raised by `mcp-ui-tool-calls-route.ts`'s own `isMcpUiToolCallPermitted` gate before the exchange
  // delivery is ever reached — i.e. before `external_mcp_reauth_prompt` was added to
  // `isMcpUiToolCallPermitted`.
  const body = (await res.json()) as { delivered?: boolean; error?: string; code?: string };
  assert.equal(res.status, 202, `expected the delivery to be accepted, not refused as unallowlisted: ${JSON.stringify(body)}`);
  assert.equal(body.delivered, true);

  const executed = await pending;
  assert.equal(executed.status, "completed", `parked call must resolve completed: ${JSON.stringify(executed)}`);
  const output = executed.output as { acknowledged?: boolean; serverId?: string };
  assert.equal(output.acknowledged, true);
  assert.equal(output.serverId, SERVER_ID);
});

test("degrades to the existing terminal error when the connection is not OAuth-authenticated, rather than raising a broken dialog", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const clock = { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => "2026-09-02T00:00:00.000Z" };
  await saveExternalMcpServer(
    { repo, sealer, keyring, clock },
    {
      workspaceId: WORKSPACE,
      serverId: "static-server",
      label: "",
      transport: "stdio",
      authMode: "static_env",
      enabled: true,
      command: "npx",
      args: "",
      allowedToolNames: "",
      writeAllowedToolNames: "",
      principalId: PRINCIPAL,
    },
  );

  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);
  const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: "static-server" } });

  assert.equal(executed.status, "failed");
  assert.match(executed.error ?? "", /'static-server' does not use OAuth authorization/);
  assert.equal(surfaceExchanges.size(), 0, "no dialog, and therefore no exchange, may be left open for a connection with nothing to reconnect");
});

test("degrades to the existing terminal error when the connection does not exist", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);
  const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: "no-such-server" } });

  assert.equal(executed.status, "failed");
  assert.match(executed.error ?? "", /is disconnected/);
  assert.match(executed.error ?? "", /Do not retry this tool/);
});

test("idempotent under two concurrent failures for the SAME connection: only one exchange opens", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const emittedA: SurfaceEmission[] = [];
  const emittedB: SurfaceEmission[] = [];
  const callA = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-a" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } }, { emitSurface: async (e) => {
    emittedA.push(e);
  } });
  const callB = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-b" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } }, { emitSurface: async (e) => {
    emittedB.push(e);
  } });

  // Let A open its exchange first (module-level `Set` check happens synchronously before any await
  // inside the handler, so ordering here is deterministic within one microtask flush).
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(emittedA.length, 1, "the first call must raise a dialog");
  assert.equal(emittedB.length, 0, "the second call must NOT raise a second dialog for the same connection");
  assert.equal(surfaceExchanges.size(), 1, "exactly one exchange may be open for this connection at a time");

  // B must resolve immediately with an "already showing" result rather than hang waiting on an
  // exchange it never opened.
  const resultB = await callB;
  assert.equal(resultB.status, "completed");
  assert.deepEqual(resultB.output, {
    promptShown: false,
    alreadyShowing: true,
    serverId: SERVER_ID,
    label: "Higgsfield (test)",
    note: 'A reconnect notice for "Higgsfield (test)" is already showing. Do not open another — wait for the administrator to answer that one.',
  });

  // Clean up A's still-open exchange so the process has nothing left pending.
  const exchangeId = exchangeIdFromEmission(emittedA[0]!);
  surfaceExchanges.deliver({ exchangeId, params: {}, principalId: PRINCIPAL }, { toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID });
  await callA;
});

// A notice is visible only to the admin whose run raised it, so admin B's run must get its own
// dialog instead of "already showing" for one only admin A can see.
test("a second admin's run for the same connection raises its own notice, not 'already showing'", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const emittedA: SurfaceEmission[] = [];
  const emittedB: SurfaceEmission[] = [];
  const callA = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-a" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } }, { emitSurface: async (e) => {
    emittedA.push(e);
  } });
  const callB = toolExecutor.execute({ principal: { id: "principal-other-admin" }, run: { id: "run-b" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } }, { emitSurface: async (e) => {
    emittedB.push(e);
  } });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(emittedA.length, 1);
  assert.equal(emittedB.length, 1, "the other admin must see a notice of their own");
  assert.equal(surfaceExchanges.size(), 2);

  surfaceExchanges.deliver({ exchangeId: exchangeIdFromEmission(emittedA[0]!), params: {}, principalId: PRINCIPAL }, { toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID });
  surfaceExchanges.deliver({ exchangeId: exchangeIdFromEmission(emittedB[0]!), params: {}, principalId: "principal-other-admin" }, { toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID });
  await Promise.all([callA, callB]);
});

// A cancelled run must close its notice at once. Before, the exchange sat open for its idle TTL and
// the guard stayed set, silently suppressing every re-auth prompt for that server meanwhile.
test("cancelling the run closes the notice and clears the guard, so the next failure raises a fresh one", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const controller = new AbortController();
  const emittedA: SurfaceEmission[] = [];
  const callA = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-a" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } }, { signal: controller.signal, emitSurface: async (e) => {
    emittedA.push(e);
  } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(surfaceExchanges.size(), 1);
  const staleExchangeId = exchangeIdFromEmission(emittedA[0]!);

  controller.abort();
  await callA;
  assert.equal(surfaceExchanges.size(), 0, "the aborted run's notice must be closed, not left for its TTL");
  const late = surfaceExchanges.deliver({ exchangeId: staleExchangeId, params: {}, principalId: PRINCIPAL }, { toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID });
  assert.deepEqual(late, { ok: false, reason: "unknown-or-closed" });

  const emittedB: SurfaceEmission[] = [];
  const callB = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-b" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } }, { emitSurface: async (e) => {
    emittedB.push(e);
  } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emittedB.length, 1, "the guard must be clear once the cancelled run's notice closed");
  surfaceExchanges.deliver({ exchangeId: exchangeIdFromEmission(emittedB[0]!), params: {}, principalId: PRINCIPAL }, { toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID });
  await callB;
});

// ---------------------------------------------------------------------------
// 500-redact defect (RED->GREEN): `parseReauthServerId` used to reject a missing/non-string `id`
// with a bare `Error`, which `@jini-ai/daemon`'s `ToolExecutor` tags `errorKind: 'internal'` —
// exactly the classification `@jini-ai/http-kit`'s `delegatedToolExecuteRoute` SEC-005-redacts into
// a message-stripped 500. It now throws `ToolInputError`, mirroring
// `features/post/tool-registrations.ts`'s fix shape. Asserted through the real `ToolExecutor` this
// file's other tests already drive — `errorKind` is the exact field the wire-level 400/500 split
// reads.
// ---------------------------------------------------------------------------

test("external_mcp_reauth_prompt called with no 'id' fails with errorKind 'validation' (400), not a redacted 'internal' (500)", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-1" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: {} }, { emitSurface: async () => {} });

  assert.equal(executed.status, "failed");
  assert.equal(executed.errorKind, "validation", `expected 'validation', got ${JSON.stringify(executed)}`);
  assert.match(executed.error ?? "", /'id' is required/);
});

test("nullish reauth input is rejected as a validation error", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  // null fails at the shared object gate. A call that sends no input at all is a call with no
  // arguments (Jini core), so it reaches validation, which names the missing id.
  const expectedError = new Map<unknown, string>([
    [null, `${EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID}: send one input object containing the tool's fields.`],
    [undefined, `${EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID}: 'id' is required.`],
  ]);
  for (const [input, error] of expectedError) {
    const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-nullish-input" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input });

    assert.equal(executed.status, "failed");
    assert.equal(executed.errorKind, "validation");
    assert.equal(executed.error, error);
  }
  assert.equal(surfaceExchanges.size(), 0);
});

// A connection id the model got wrong, or a connection with nothing to reconnect, is a refusal the
// model can act on — not a server fault. These three used to leave the handler as `Error`s, which the
// executor files as `internal` (an incident id and a 500) instead of `validation`.
test("a reconnect notice for an unknown connection id is a validation refusal naming the reconnect step", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-unknown-id" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: "no-such-server" } });

  assert.equal(executed.status, "failed");
  assert.equal(executed.errorKind, "validation", `expected 'validation', got ${JSON.stringify(executed)}`);
  assert.match(executed.error ?? "", /"no-such-server" is disconnected/);
  assert.match(executed.error ?? "", /Do not retry this tool/);
  assert.equal(surfaceExchanges.size(), 0);
});

test("a reconnect notice for a connection with no OAuth client identity is a validation refusal", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const record = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: SERVER_ID });
  assert.ok(record, "fixture setup: the row must exist");
  await repo.upsert({ ...record, oauthProviderId: null, oauthClientId: null });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-no-client-kind" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } });

  assert.equal(executed.errorKind, "validation", `expected 'validation', got ${JSON.stringify(executed)}`);
  assert.match(executed.error ?? "", /Higgsfield \(test\)" is disconnected/);
  assert.equal(surfaceExchanges.size(), 0);
});

test("a reconnect notice for a connection that does not use OAuth is a validation refusal naming that connection", async () => {
  const repo = new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });
  const clock = { nowMs() { return Date.parse(this.nowIso()); }, nowIso: () => "2026-09-02T00:00:00.000Z" };
  await saveExternalMcpServer({ repo, sealer, keyring, clock }, {
    workspaceId: WORKSPACE, serverId: "static-server-kind", label: "", transport: "stdio", authMode: "static_env", enabled: true,
    command: "npx", args: "", allowedToolNames: "", writeAllowedToolNames: "", principalId: PRINCIPAL,
  });
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);

  const executed = await toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-not-oauth-kind" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: "static-server-kind" } });

  assert.equal(executed.errorKind, "validation", `expected 'validation', got ${JSON.stringify(executed)}`);
  assert.match(executed.error ?? "", /'static-server-kind' does not use OAuth authorization/);
  assert.equal(surfaceExchanges.size(), 0);
});

/** Raises the notice, applies `whileOpen` to the stored row, then acknowledges it. */
async function acknowledgeAfter(whileOpen: (repo: InMemoryExternalMcpServerRepo) => Promise<void>) {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const toolExecutor = buildRealReauthToolExecutor(repo, surfaceExchanges);
  const emitted: SurfaceEmission[] = [];
  const pending = toolExecutor.execute({ principal: { id: PRINCIPAL }, run: { id: "run-ack" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID } },
    { emitSurface: async (emission: SurfaceEmission) => { emitted.push(emission); } });
  await new Promise((resolve) => setImmediate(resolve));
  await whileOpen(repo);
  surfaceExchanges.deliver({ exchangeId: exchangeIdFromEmission(emitted[0]!), params: {}, principalId: PRINCIPAL }, { toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID });
  const executed = await pending;
  assert.equal(executed.status, "completed");
  return executed.output as { currentStatus: string; note: string };
}

test("a connection reconnected while the notice was open is reported connected, with a retry-now note", async () => {
  const output = await acknowledgeAfter(async (repo) => {
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: SERVER_ID });
    assert.ok(row);
    await repo.upsert({ ...row, oauthStatus: "connected" });
  });
  assert.equal(output.currentStatus, "connected");
  assert.equal(output.note, '"Higgsfield (test)" is reconnected. Retry the original failed call now.');
});

test("a connection deleted while the notice was open is reported disconnected", async () => {
  const output = await acknowledgeAfter(async (repo) => {
    assert.equal(await repo.deleteByServerId({ workspaceId: WORKSPACE, serverId: SERVER_ID }), true);
  });
  assert.equal(output.currentStatus, "disconnected");
  assert.match(output.note, /still 'disconnected'/);
});

test("the registration's own handler refuses an absent input with the domain's id validation", async () => {
  const repo = await makeOAuthServerFixture("needs_reauth");
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registration = buildExternalMcpReauthRegistrations({ workspaceId: WORKSPACE, externalMcpServerRepo: repo, authorize: async () => {} }, { surfaceExchanges })
    .find((r) => r.descriptor.id === EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID);
  assert.ok(registration);
  await assert.rejects(() => registration.handler({ executionId: "exec-1", principal: { id: PRINCIPAL }, run: { id: "run-1" }, input: undefined,
    signal: new AbortController().signal } as Parameters<typeof registration.handler>[0], {}) as Promise<unknown>,
  (error: unknown) => error instanceof Error && error.message === `${EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID}: 'id' is required.`);
});

test("cancellation during connection lookup cannot open a stale reconnect notice", async t => {
  const repo = await makeOAuthServerFixture();
  const controller = new AbortController();
  const find = repo.findByServerId.bind(repo);
  t.mock.method(repo, "findByServerId", async (input: Parameters<typeof find>[0]) => {
    const record = await find(input);
    controller.abort();
    return record;
  });
  const surfaceExchanges = createSurfaceExchangeStore({
    scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui",
  }, { idleTtlMs: 1_000 });
  const executor = buildRealReauthToolExecutor(repo, surfaceExchanges);
  const emitted: SurfaceEmission[] = [];
  const pending = executor.execute({
    principal: { id: PRINCIPAL }, run: { id: "run-cancel" }, toolId: EXTERNAL_MCP_REAUTH_PROMPT_TOOL_ID, input: { id: SERVER_ID },
  }, { signal: controller.signal, emitSurface: async emission => { emitted.push(emission); } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(controller.signal.aborted, true);
  assert.equal(surfaceExchanges.size(), 0);
  assert.deepEqual(emitted, []);
  await pending;
});
