import "../../platform/site-dir/__tests__/helpers/isolated-catalog-home.js";
import { testSiteLayoutContext } from "#src/__tests__/fixtures/site-layout-context";
import { createContributionRegistry } from "@jini-ai/core";
import type { ToolContributor as OwnedToolContributor, DerivedToolContributor as OwnedDerivedToolContributor } from "#src/assistant/index";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";

import { ToolInputError, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import { ForbiddenError } from "@jini-ai/cms/core";

import { InMemoryKeyring } from "../../features/webhooks/keyring.env.js";
import { AesGcmSecretSealer } from "@jini-ai/platform/secrets";
import { InMemoryExternalMcpServerRepo } from "../../features/external-mcp/external-mcp-store.memory.js";
import { openExternalMcpOAuthPayload, readEnabledExternalMcpConfigs, saveExternalMcpServer } from "../../features/external-mcp/external-mcp-store.js";
import { ExternalMcpValidationError, externalMcpAdmissionRevision } from "@jini-ai/mcp/federation/hosted";
import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";
import type { ExternalMcpOAuthService } from "@jini-ai/integrations/api-connections/hosted-mcp";
import { SURFACE_DISMISSED_PARAM, SURFACE_EXCHANGE_ID_PARAM, createSurfaceExchangeStore, type SurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import { type AgentToolDefinition as ExternalMcpAgentToolDefinition } from "@jini-ai/core";
import { EXTERNAL_MCP_MANAGE_PERMISSION } from "@jini-ai/mcp/external/agent-tools";
import { externalMcpAgentToolCatalog } from "../../features/external-mcp/external-mcp-host-copy.js";
import { buildExternalMcpRegistrations } from "../../features/external-mcp/tool-registrations.js";
import type { ExternalMcpToolDeps } from "@jini-ai/core/contracts/site/external-mcp-tool-ports";
import { buildAssistantToolRegistrations } from "../tool-registrations.js";
import { assertRiskMetadataIsWirable } from "./fixtures/risk-metadata.js";

import { contributeExternalMcpTools } from "../../features/external-mcp/tool-registrations.js";
import { onExternalMcpRosterChanged, resetExternalMcpRosterChangeListenersForTests } from "../external-mcp-roster-change.js";
import { createFakeClock } from "#src/__tests__/support/fake-clock";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";


const contributions = {
  contributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedToolContributor }) => contribution.domain }),
  derivedContributors: createContributionRegistry({ keyOf: ({ contribution }: { contribution: OwnedDerivedToolContributor }) => contribution.domain }),
};

/**
 * @file The External MCP wiring test — the RED/GREEN proof for
 * `ADS-memory/reports/2026-09-07-assistant-tool-coverage-audit.md`'s Gap #1: `features/external-mcp/
 * agent-tools.ts` defined a complete 5-tool catalog that was never registered anywhere (no
 * `tool-registrations.ts`, no `contributeExternalMcpTools()`, absent from the manifest). Before this
 * file's own sibling `tool-registrations.ts` existed, `buildAssistantToolRegistrations` below wired
 * zero `external_mcp_*` ids — verified by running this exact suite against that state (RED). This
 * suite now asserts the GREEN state: all five ids are reachable through the same production
 * assembly path `installFirstPartyToolContributors()`/`buildAssistantToolRegistrations` uses.
 *
 * Mirrors `tool-registrations.plugins.test.ts`'s shape (contracts, risk cross-check, authorization,
 * a multi-tool workflow), scaled to this domain's own MCP-UI-form-gated write
 * (`deployment_propose_custom_provider_credential`'s test file supplies the emitSurface/deliver
 * pattern for that half).
 */

contributions.contributors.clear({});
contributions.contributors.register({ contribution: contributeExternalMcpTools() });

const WORKSPACE_ID = "ws-tools";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-07T00:00:00.000Z";

function fakeDeps(options: { allow?: boolean; externalMcpOAuth?: ExternalMcpOAuthService; repo?: InMemoryExternalMcpServerRepo } = {}) {
  const allow = options.allow ?? true;
  const authorizeCalls: Array<Record<string, unknown>> = [];
  const repo = options.repo ?? new InMemoryExternalMcpServerRepo();
  const keyring = new InMemoryKeyring();
  const sealer = new AesGcmSecretSealer({ keyring });

  const deps: ExternalMcpToolDeps = testSiteLayoutContext({
    workspaceId: WORKSPACE_ID,
    authorize: async (params: Record<string, unknown>) => {
      authorizeCalls.push(params);
      return allow ? { allowed: true, reason: "matched" } : { allowed: false, reason: "insufficient_permission" };
    },
    clock: createFakeClock({ startIso: NOW }),
    externalMcpServerRepo: repo,
    siteAssistantSecretSealer: sealer,
    siteAssistantSecretKeyring: keyring,
    ...(options.externalMcpOAuth ? { externalMcpOAuth: options.externalMcpOAuth } : {}),
  });

  return { deps, authorizeCalls, repo, sealer };
}

/** Grant workflows start from a connected source whose exact advertised tools are known. */
async function connectedGrantSource({ deps, serverId, url, names }: {
  deps: ExternalMcpToolDeps; serverId: string; url: string; names: readonly string[];
}): Promise<ExternalMcpServerRecord> {
  await saveExternalMcpServer({ repo: deps.externalMcpServerRepo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock }, {
    workspaceId: WORKSPACE_ID, principalId: PRINCIPAL_ID, serverId, transport: 'streamable_http', authMode: 'none', enabled: true,
    url, command: '', args: '', allowedToolNames: '', writeAllowedToolNames: '',
  });
  const record = await deps.externalMcpServerRepo.findByServerId({ workspaceId: WORKSPACE_ID, serverId });
  assert.ok(record);
  const revision = externalMcpAdmissionRevision(record);
  deps.externalMcpKnownToolNames = input => input.serverId === serverId && input.admissionRevision === revision ? names : null;
  return record;
}

function externalMcpRegistrations(deps: ExternalMcpToolDeps): Map<string, ToolRegistration> {
  return new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) }).map((r) => [r.descriptor.id, r]));
}

/** Same registrations, but built through the REAL production assembly path
 *  (`installFirstPartyToolContributors()`'s own seam) rather than calling this domain's builder
 *  directly — proving the wiring end to end, not just that the builder itself works. */
function assembledExternalMcpRegistrations(deps: ExternalMcpToolDeps): Map<string, ToolRegistration> {
  return new Map(
    buildAssistantToolRegistrations(deps as never, { surfaces: undefined, options: { contributions } })
      // `content_read.external_mcp` (2026-09-08, assistant/content-read-tool.ts) is what
      // `external_mcp_list` becomes on the way through the REAL assembly path — the collapse
      // rewrites the final wired list only, which is exactly the difference this function exists to
      // observe. `externalMcpRegistrations` above calls this domain's builder directly and is
      // therefore UNCOLLAPSED, so it still sees `external_mcp_list`; the two are deliberately not
      // the same set of ids.
      .filter((r) => r.descriptor.id.startsWith("external_mcp_") || r.descriptor.id === "content_read.external_mcp")
      .map((r) => [r.descriptor.id, r]),
  );
}

function tool(registrations: Map<string, ToolRegistration>, id: string): ToolRegistration {
  const found = registrations.get(id);
  assert.ok(found, `expected '${id}' to be wired`);
  return found;
}

function catalogEntry(toolId: string): ExternalMcpAgentToolDefinition {
  const entry = externalMcpAgentToolCatalog.find((t) => t.name === toolId);
  assert.ok(entry, `catalog has no entry for '${toolId}'`);
  return entry;
}

interface CallOptions {
  input?: unknown;
  emitSurface?: (surface: unknown) => Promise<void>;
}

function call(registration: ToolRegistration, options: CallOptions = {}) {
  const ctx: ToolExecutionContext = {
    executionId: "exec-1",
    principal: { id: PRINCIPAL_ID },
    run: { id: "run-1" },
    input: options.input,
    signal: new AbortController().signal,
    ...(options.emitSurface ? { emitSurface: options.emitSurface } : {}),
  } as ToolExecutionContext;
  return invokeFixtureHandler(registration, ctx);
}

/** Pulls the exchange id out of the emitted mcp-ui surface's HTML — the same technique
 *  `publish-agent-tools.unit.test.ts`'s `exchangeIdFromSurface` uses. */
function exchangeIdFromSurface(surface: unknown): string {
  const html = (surface as { payload: { resource: { resource: { text: string } } } }).payload.resource.resource.text;
  const match = html.match(new RegExp(`${SURFACE_EXCHANGE_ID_PARAM}"\\s*:\\s*"([^"]+)"`));
  assert.ok(match, "the surface must carry its exchange id, or the human's answer has nothing to name");
  return match[1]!;
}

/** Raises `external_mcp_save`'s confirmation form and returns everything a test needs to answer it. */
async function raiseSaveForm(saveTool: ToolRegistration, input: Record<string, unknown>) {
  const emitted: unknown[] = [];
  const pending = call(saveTool, { input, emitSurface: async (s) => void emitted.push(s) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1, "the form must be emitted before the call parks");
  const exchangeId = exchangeIdFromSurface(emitted[0]);
  return { pending, exchangeId, emitted };
}

// ---------------------------------------------------------------------------
// 1. The catalog is complete and all five ids are reachable — the wiring proof
// ---------------------------------------------------------------------------

test("exactly the 5 external-mcp operations are wired — list, save, test_connection, oauth_connect, oauth_poll_device", () => {
  const { deps } = fakeDeps();
  assert.deepEqual([...externalMcpRegistrations(deps).keys()].sort(), [
    "external_mcp_list",
    "external_mcp_oauth_connect",
    "external_mcp_oauth_poll_device",
    "external_mcp_save",
    "external_mcp_test_connection",
  ]);
  assert.equal(externalMcpAgentToolCatalog.length, 5, "there is no unwired external-mcp entry — the whole catalog is wired");
});

test("the same 5 ids are reachable through the REAL production assembly path (installFirstPartyToolContributors's own seam)", () => {
  const { deps } = fakeDeps();
  assert.deepEqual([...assembledExternalMcpRegistrations(deps).keys()].sort(), [
    // `external_mcp_list` collapsed into this card — see assembledExternalMcpRegistrations' own note.
    "content_read.external_mcp",
    "external_mcp_oauth_connect",
    "external_mcp_oauth_poll_device",
    // Pre-existing sibling tool (`assistant/external-mcp-reauth-tool.ts`, DOMAIN_SLICES) — a
    // narrower, already-wired tool for an ALREADY-BROKEN connection, distinct from this domain's
    // 5-tool catalog (see this file's own header / agent-tools.ts's header). Matches the same
    // `external_mcp_` prefix this filter uses, so it legitimately shows up here too.
    "external_mcp_reauth_prompt",
    "external_mcp_save",
    "external_mcp_test_connection",
  ]);
});

// ---------------------------------------------------------------------------
// 2. Published contracts
// ---------------------------------------------------------------------------

test("every wired external-mcp registration publishes its catalog entry's inputSchema and description verbatim", () => {
  const { deps } = fakeDeps();
  for (const [id, registration] of externalMcpRegistrations(deps)) {
    assert.ok(registration.descriptor.inputSchema, `${id} must publish an inputSchema`);
    assert.deepEqual(registration.descriptor.inputSchema, catalogEntry(id).inputSchema);
    assert.equal(registration.descriptor.description, catalogEntry(id).description);
  }
});

// ---------------------------------------------------------------------------
// 3. Risk metadata is cross-checked, not trusted
// ---------------------------------------------------------------------------

test("the independent risk classification agrees with the catalog for all five tools", () => {
  const { deps } = fakeDeps();
  for (const id of externalMcpRegistrations(deps).keys()) {
    assert.doesNotThrow(() => assertRiskMetadataIsWirable({ toolId: id, catalogEntry: catalogEntry(id) }, { contributions: contributions }));
  }
});

// ---------------------------------------------------------------------------
// 4. Authorization (ADR-021 §2) — every tool gates on EXTERNAL_MCP_MANAGE_PERMISSION
// ---------------------------------------------------------------------------

const SIMPLE_TOOL_INPUTS: Record<string, Record<string, unknown>> = {
  external_mcp_list: {},
  external_mcp_test_connection: { id: "higgsfield" },
  external_mcp_oauth_connect: { id: "higgsfield" },
  external_mcp_oauth_poll_device: { id: "higgsfield" },
};

for (const toolId of Object.keys(SIMPLE_TOOL_INPUTS)) {
  test(`${toolId}: calls authorize() with EXTERNAL_MCP_MANAGE_PERMISSION and the run's principal`, async () => {
    const { deps, authorizeCalls } = fakeDeps();
    authorizeCalls.length = 0;

    // oauth_connect/oauth_poll_device throw past the authorize() check when no OAuth service is
    // wired — that is a SEPARATE, later failure this test does not care about; only that authorize()
    // itself ran with the right shape.
    await call(tool(externalMcpRegistrations(deps), toolId), { input: SIMPLE_TOOL_INPUTS[toolId] }).catch(() => undefined);

    assert.ok(authorizeCalls.length >= 1);
    assert.equal(authorizeCalls[0]!.principalId, PRINCIPAL_ID);
    assert.equal(authorizeCalls[0]!.permission, EXTERNAL_MCP_MANAGE_PERMISSION);
    assert.equal(authorizeCalls[0]!.permission, catalogEntry(toolId).authorization.permission);
    assert.equal(authorizeCalls[0]!.workspaceId, WORKSPACE_ID);
  });

  test(`${toolId}: a denied principal is rejected`, async () => {
    const oauthCalls: string[] = [];
    const oauth: Pick<ExternalMcpOAuthService, "beginConnect" | "pollDeviceAuthorization"> = {
      beginConnect: async () => { oauthCalls.push("beginConnect"); return { kind: "redirect_required", authorizationUrl: "https://example.test/authorize", expiresAt: NOW }; },
      pollDeviceAuthorization: async () => { oauthCalls.push("pollDeviceAuthorization"); return { status: "connected" }; },
    };
    const { deps } = fakeDeps({ allow: false, externalMcpOAuth: oauth as ExternalMcpOAuthService });
    await assert.rejects(() => call(tool(externalMcpRegistrations(deps), toolId), { input: SIMPLE_TOOL_INPUTS[toolId] }), (error: unknown) => {
      assert.ok(error instanceof ForbiddenError);
      assert.match(error.message, /admin\.integrations\.manage/);
      return true;
    });
    assert.deepEqual(oauthCalls, [], "a denied principal must never reach the wired OAuth service");
  });
}

test("external_mcp_save: authorize() runs BEFORE any form is raised — a denied principal never opens an exchange", async (t) => {
  const { deps, repo } = fakeDeps({ allow: false });
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const emitted: unknown[] = [];
  const saveTool = tool(new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r])), "external_mcp_save");
  const opened = t.mock.method(exchanges, "open");
  await assert.rejects(() => call(saveTool, {
    input: { id: "higgsfield", transport: "stdio", command: "node" },
    emitSurface: async (surface) => {
      emitted.push(surface);
      // Let an incorrectly authorized form complete so this regression fails promptly.
      exchanges.deliver({ exchangeId: exchangeIdFromSurface(surface), principalId: PRINCIPAL_ID, params: { id: "higgsfield", transport: "stdio", command: "node" } }, { toolId: "external_mcp_save" });
    },
  }), (error: unknown) => {
    assert.ok(error instanceof ForbiddenError);
    assert.match(error.message, /admin\.integrations\.manage/);
    return true;
  });
  assert.deepEqual(emitted, []);
  assert.equal(opened.mock.callCount(), 0, "no exchange may be opened even transiently");
  assert.equal(exchanges.size(), 0);
  assert.deepEqual(await repo.listByWorkspaceId(WORKSPACE_ID), []);
});

// ---------------------------------------------------------------------------
// 5. external_mcp_list
// ---------------------------------------------------------------------------

test("external_mcp_list: reflects what is actually stored, never a credential value", async () => {
  const { deps, repo, sealer } = fakeDeps();
  const storeDeps = { repo, sealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock };
  await saveExternalMcpServer(storeDeps, {
    workspaceId: WORKSPACE_ID,
    serverId: "higgsfield",
    label: "Higgsfield",
    transport: "stdio",
    enabled: true,
    command: "node",
    args: "",
    allowedToolNames: "generate_video",
    writeAllowedToolNames: "",
    env: "API_KEY=env-secret-not-for-the-model",
    principalId: PRINCIPAL_ID,
  });
  await saveExternalMcpServer(storeDeps, {
    workspaceId: WORKSPACE_ID,
    serverId: "oauth-server",
    transport: "streamable_http",
    authMode: "oauth",
    enabled: true,
    url: "https://oauth.example/mcp",
    command: "",
    args: "",
    allowedToolNames: "",
    writeAllowedToolNames: "",
    oauth: { grant: "authorization_code", clientId: "public-client-id", clientSecret: "oauth-secret-not-for-the-model" },
    principalId: PRINCIPAL_ID,
  });
  const envRecord = await repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: "higgsfield" });
  const oauthRecord = await repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: "oauth-server" });
  assert.ok(envRecord?.sealedEnv);
  assert.ok(oauthRecord?.sealedOAuth);

  const out = (await call(tool(externalMcpRegistrations(deps), "external_mcp_list"), { input: {} })) as {
    servers: Array<{ serverId: string; allowedToolNames: string[] }>;
  };
  const found = out.servers.find((s) => s.serverId === "higgsfield");
  assert.ok(found);
  assert.deepEqual(found.allowedToolNames, ["generate_video"]);
  assert.equal(JSON.stringify(out).includes("sealedEnv"), false, "never leaks the stored blob shape");
  const serialized = JSON.stringify(out);
  assert.equal(serialized.includes("sealedOAuth"), false);
  for (const secret of ["env-secret-not-for-the-model", "oauth-secret-not-for-the-model", envRecord.sealedEnv.ciphertext, oauthRecord.sealedOAuth.ciphertext]) {
    assert.equal(serialized.includes(secret), false, "neither plaintext nor ciphertext may be returned to the model");
  }
});

// ---------------------------------------------------------------------------
// 6. external_mcp_save — MCP-UI form-gated write, mirrors deployment_propose_custom_provider_credential
// ---------------------------------------------------------------------------

test("with no emitSurface, external_mcp_save is refused outright — no exchange is ever opened, nothing saved", async () => {
  const { deps } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const saveTool = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r])).get(
    "external_mcp_save",
  )!;
  await assert.rejects(() => call(saveTool, { input: { id: "higgsfield", transport: "streamable_http" } }));
  assert.equal(exchanges.size(), 0);
});

test("workflow: save a new streamable_http server via the confirmation form, then see it in a fresh list", async () => {
  const { deps } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r]));
  const saveTool = registrations.get("external_mcp_save")!;

  const { pending, exchangeId } = await raiseSaveForm(saveTool, { id: "Higgsfield", transport: "streamable_http", authMode: "none", label: "Higgsfield" });
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { id: "higgsfield", transport: "streamable_http", authMode: "none", label: "Higgsfield", url: "https://higgsfield.example/mcp", allowedToolNames: "generate_video" } }, { toolId: "external_mcp_save" });

  const result = (await pending) as { saved: true; server: { serverId: string; url: string | null } };
  assert.equal(result.saved, true);
  assert.equal(result.server.serverId, "higgsfield", "the id the model sent is normalized (trim+lowercase) the same way saveExternalMcpServer normalizes it");
  assert.equal(result.server.url, "https://higgsfield.example/mcp");

  const listed = (await call(registrations.get("external_mcp_list")!, { input: {} })) as { servers: Array<{ serverId: string }> };
  assert.ok(listed.servers.some((s) => s.serverId === "higgsfield"), "the save must be visible in a FRESH list, proving it actually persisted");
});

// ---------------------------------------------------------------------------
// 6a. external_mcp_save — writeAllowedToolNames must survive the round trip
// ---------------------------------------------------------------------------
//
// ADS-memory/reports/2026-09-08-dock-recovery-product-test.md: `buildSaveExternalMcpServerInputFromFormParams`
// used to hardcode `writeAllowedToolNames: ""` on every save, so a connection recreated through the
// assistant would silently come back with read tools only, having lost every write grant with no
// warning shown — in the reported incident this would have dropped `generate_image` and
// `reveal_generation`, the two grants that made the connection useful at all. The store-side
// contract (`SaveExternalMcpServerInput.writeAllowedToolNames`, `ExternalMcpServerView.writeAllowedToolNames`,
// `assertWriteAllowlistSubset` — `external-mcp-store.ts`) already fully supports this field; only this
// domain's agent-tool wiring never carried it through the form.

test("workflow: a write grant fixed in the proposal survives the credential form and is visible in a fresh list", async () => {
  const { deps } = fakeDeps();
  await connectedGrantSource({ deps, serverId: 'higgsfield', url: 'https://higgsfield.example/mcp', names: ['generate_image', 'reveal_generation', 'models_explore'] });
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r]));
  const saveTool = registrations.get("external_mcp_save")!;

  const { pending, exchangeId } = await raiseSaveForm(saveTool, { id: "higgsfield", transport: "streamable_http", authMode: "none",
    allowedToolNames: "generate_image, reveal_generation, models_explore", writeAllowedToolNames: "generate_image, reveal_generation" });
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: {
      id: "higgsfield",
      transport: "streamable_http", authMode: "none",
      url: "https://higgsfield.example/mcp",
      allowedToolNames: "generate_image, reveal_generation, models_explore",
      writeAllowedToolNames: "generate_image, reveal_generation",
    } }, { toolId: "external_mcp_save" });

  const result = (await pending) as { saved: true; server: { writeAllowedToolNames: string[] } };
  assert.equal(result.saved, true);
  assert.deepEqual(
    [...result.server.writeAllowedToolNames].sort(),
    ["generate_image", "reveal_generation"],
    "the fixed proposed write grant must be persisted, not silently dropped",
  );

  const saved = await deps.externalMcpServerRepo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: "higgsfield" });
  assert.ok(saved);
  assert.deepEqual(JSON.parse(saved.allowedToolNames!), ["generate_image", "reveal_generation", "models_explore"]);
  assert.deepEqual(JSON.parse(saved.writeAllowedToolNames!), ["generate_image", "reveal_generation"]);

  const listed = (await call(registrations.get("external_mcp_list")!, { input: {} })) as {
    servers: Array<{ serverId: string; writeAllowedToolNames: string[] }>;
  };
  const found = listed.servers.find((s) => s.serverId === "higgsfield");
  assert.ok(found);
  assert.deepEqual(
    [...found.writeAllowedToolNames].sort(),
    ["generate_image", "reveal_generation"],
    "a FRESH list must still show the write grant — proving it actually persisted, not just echoed back",
  );
});

test("omitting both tool lists gives a new server all tools", async () => {
  const { deps } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r]));
  const saveTool = registrations.get("external_mcp_save")!;

  const { pending, exchangeId } = await raiseSaveForm(saveTool, { id: "default-tool-grants", transport: "streamable_http", authMode: "none" });
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { id: "default-tool-grants", transport: "streamable_http", authMode: "none", url: "https://example.test/mcp" } }, { toolId: "external_mcp_save" });

  const result = (await pending) as { saved: true; server: { allowedToolNames: string[]; writeAllowedToolNames: string[] } };
  assert.equal(result.saved, true);
  // New servers with no explicit grant selection inherit the engine's full read and write defaults.
  assert.deepEqual(result.server.allowedToolNames, ["*"]);
  assert.deepEqual(result.server.writeAllowedToolNames, ["*"]);
});

test("an invalid write grant (a tool not in allowedToolNames) is reported as { saved: false, reason: 'invalid', field: 'writeAllowedToolNames' }, not thrown, and nothing is saved", async () => {
  const { deps } = fakeDeps();
  const original = await connectedGrantSource({ deps, serverId: 'bad-write-grant', url: 'https://example.test/mcp', names: ['generate_image', 'delete_everything'] });
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r]));
  const saveTool = registrations.get("external_mcp_save")!;

  const { pending, exchangeId } = await raiseSaveForm(saveTool, { id: "bad-write-grant", transport: "streamable_http", authMode: "none",
    allowedToolNames: "generate_image", writeAllowedToolNames: "delete_everything" });
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: {
      id: "bad-write-grant",
      transport: "streamable_http",
      url: "https://example.test/mcp",
      allowedToolNames: "generate_image",
      writeAllowedToolNames: "delete_everything",
    } }, { toolId: "external_mcp_save" });

  const result = (await pending) as { saved: false; reason: string; field: string; message: string };
  assert.equal(result.saved, false);
  assert.equal(result.reason, "invalid");
  assert.equal(result.field, "writeAllowedToolNames");

  const listed = (await call(registrations.get("external_mcp_list")!, { input: {} })) as { servers: unknown[] };
  assert.equal(listed.servers.length, 1, "the rejected save must not create an additional row");
  assert.deepEqual(await deps.externalMcpServerRepo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: 'bad-write-grant' }), original, 'the rejected save must preserve the complete existing connection');
});

test("cancelling the form saves nothing", async () => {
  const { deps } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r]));
  const saveTool = registrations.get("external_mcp_save")!;

  const { pending, exchangeId } = await raiseSaveForm(saveTool, { id: "cancelled-one", transport: "streamable_http" });
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { [SURFACE_EXCHANGE_ID_PARAM]: exchangeId, [SURFACE_DISMISSED_PARAM]: true } }, { toolId: "external_mcp_save" });

  assert.deepEqual(await pending, { saved: false, cancelled: true });
  const listed = (await call(registrations.get("external_mcp_list")!, { input: {} })) as { servers: unknown[] };
  assert.equal(listed.servers.length, 0);
});

test("an invalid submission (a stdio server with no command) is reported as { saved: false, reason: 'invalid' }, not thrown", async () => {
  const { deps } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r]));
  const saveTool = registrations.get("external_mcp_save")!;

  const { pending, exchangeId } = await raiseSaveForm(saveTool, { id: "broken", label: "Broken", transport: "stdio", enabled: false });
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { id: "broken", transport: "stdio" } }, { toolId: "external_mcp_save" });

  const result = (await pending) as { saved: false; reason: string; message: string; field: string };
  assert.equal(result.saved, false);
  assert.equal(result.reason, "invalid");
  assert.equal(result.field, "command");
});

// ---------------------------------------------------------------------------
// 7. external_mcp_test_connection with no live-probe port wired (the configuration fallback).
//    Production wires the live probe (owner TB15); see probe-card-binding.unit.test.ts.
// ---------------------------------------------------------------------------

test("external_mcp_test_connection: unknown id reports ok:false with a named reason, does not throw", async () => {
  const { deps } = fakeDeps();
  const out = await call(tool(externalMcpRegistrations(deps), "external_mcp_test_connection"), { input: { id: "does-not-exist" } });
  assert.deepEqual(out, { ok: false, reason: "no external MCP server is configured as 'does-not-exist'" });
});

test("external_mcp_test_connection: a disabled server reports ok:false without decrypting anything", async () => {
  const { deps, repo } = fakeDeps();
  await repo.upsert({
    version: 1,
    workspaceId: WORKSPACE_ID,
    serverId: "disabled-one",
    label: null,
    provisionedByPluginId: null,
    transport: "streamable_http",
    authMode: "none",
    enabled: false,
    command: null,
    url: "https://example.test/mcp",
    args: null,
    allowedToolNames: null,
    writeAllowedToolNames: null,
    writeGrantsUpdatedByPrincipalId: null,
    writeGrantsUpdatedAt: null,
    envNames: null,
    sealedEnv: null,
    oauthProviderId: null,
    oauthGrant: null,
    oauthClientId: null,
    oauthEndpointsJson: null,
    oauthScopesJson: null,
    oauthStatus: null,
    oauthExpiresAt: null,
    oauthTokenEnvName: null,
    oauthRefreshLeaseUntil: null,
    sealedOAuth: null,
    aadVersion: 1,
    oauthAadVersion: 1,
    createdAt: NOW,
    updatedAt: NOW,
  });

  const out = await call(tool(externalMcpRegistrations(deps), "external_mcp_test_connection"), { input: { id: "disabled-one" } });
  assert.deepEqual(out, { ok: false, reason: "this server is disabled" });
});

test("external_mcp_test_connection: an enabled, resolvable server reports ok:true, and never launches or connects", async (t) => {
  const { deps, repo } = fakeDeps();
  await repo.upsert({
    version: 1,
    workspaceId: WORKSPACE_ID,
    serverId: "ready-one",
    label: null,
    provisionedByPluginId: null,
    transport: "streamable_http",
    authMode: "none",
    enabled: true,
    command: null,
    url: "https://example.test/mcp",
    args: null,
    allowedToolNames: null,
    writeAllowedToolNames: null,
    writeGrantsUpdatedByPrincipalId: null,
    writeGrantsUpdatedAt: null,
    envNames: null,
    sealedEnv: null,
    oauthProviderId: null,
    oauthGrant: null,
    oauthClientId: null,
    oauthEndpointsJson: null,
    oauthScopesJson: null,
    oauthStatus: null,
    oauthExpiresAt: null,
    oauthTokenEnvName: null,
    oauthRefreshLeaseUntil: null,
    sealedOAuth: null,
    aadVersion: 1,
    oauthAadVersion: 1,
    createdAt: NOW,
    updatedAt: NOW,
  });

  await saveExternalMcpServer({ repo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock }, {
    workspaceId: WORKSPACE_ID, serverId: "ready-stdio", transport: "stdio", command: "node", args: "", allowedToolNames: "", writeAllowedToolNames: "", enabled: true, principalId: PRINCIPAL_ID,
  });
  const fetched = t.mock.method(globalThis, "fetch", async () => { throw new Error("a configuration probe must not connect"); });
  const spawned = t.mock.method(childProcess, "spawn", () => { throw new Error("a configuration probe must not launch a process"); });
  syncBuiltinESMExports();
  try {
    const probe = tool(externalMcpRegistrations(deps), "external_mcp_test_connection");
    const out = await call(probe, { input: { id: "ready-one" } });
    assert.deepEqual(out, { ok: true });
    assert.deepEqual(await call(probe, { input: { id: "ready-stdio" } }), { ok: true });
    assert.equal(fetched.mock.callCount(), 0);
    assert.equal(spawned.mock.callCount(), 0);
  } finally {
    spawned.mock.restore();
    fetched.mock.restore();
    syncBuiltinESMExports();
  }
});

// ---------------------------------------------------------------------------
// 8. external_mcp_oauth_connect / external_mcp_oauth_poll_device
// ---------------------------------------------------------------------------

test("external_mcp_oauth_connect: with no OAuth service wired, fails closed with an actionable message rather than silently no-op'ing", async () => {
  const { deps } = fakeDeps();
  await assert.rejects(
    () => call(tool(externalMcpRegistrations(deps), "external_mcp_oauth_connect"), { input: { id: "higgsfield" } }),
    /no OAuth service wired/,
  );
});

test("external_mcp_oauth_poll_device: with no OAuth service wired, fails closed", async () => {
  const { deps } = fakeDeps();
  await assert.rejects(
    () => call(tool(externalMcpRegistrations(deps), "external_mcp_oauth_poll_device"), { input: { id: "higgsfield" } }),
    /no OAuth service wired/,
  );
});

/**
 * 2026-09-09 — this used to assert the OPPOSITE ("refuses before ever calling the OAuth service"),
 * and that was the bug: the handler resolved a redirect URI UNCONDITIONALLY, so an unset
 * `TOVU_PUBLIC_URL` (the dev default) blocked every grant — including `device_code`, which uses no
 * redirect URI at all. The grant is the only thing that knows whether one is needed, so the decision
 * moved into `beginConnect` and this handler now passes the origin only when it genuinely has one.
 */
test("external_mcp_oauth_connect: with TOVU_PUBLIC_URL unset, still reaches the OAuth service — with no redirect URI, not a fabricated one", async () => {
  const originalPublicUrl = process.env.TOVU_PUBLIC_URL;
  delete process.env.TOVU_PUBLIC_URL;
  try {
    const beginConnectCalls: Array<{ serverId: string; redirectUri?: string }> = [];
    const oauth: Pick<ExternalMcpOAuthService, "beginConnect"> = {
      async beginConnect(input) {
        beginConnectCalls.push(input);
        return { kind: "device_code", userCode: "WDJB-MJHT", verificationUri: "https://auth.example.test/activate", verificationUriComplete: null, expiresAt: NOW, intervalSeconds: 5 };
      },
    };
    const { deps } = fakeDeps({ externalMcpOAuth: oauth as ExternalMcpOAuthService });

    const out = (await call(tool(externalMcpRegistrations(deps), "external_mcp_oauth_connect"), { input: { id: "higgsfield" } })) as { kind: string };

    assert.equal(out.kind, "device_code", "the device grant must not be gated on an origin it never uses");
    assert.equal(beginConnectCalls.length, 1);
    assert.equal(beginConnectCalls[0]?.redirectUri, undefined, "no origin means NO redirect URI — never an invented one");
  } finally {
    if (originalPublicUrl === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = originalPublicUrl;
  }
});

test("external_mcp_oauth_connect: a 'redirect URI required' refusal reaches the MODEL, naming TOVU_PUBLIC_URL, instead of being redacted", async () => {
  const originalPublicUrl = process.env.TOVU_PUBLIC_URL;
  delete process.env.TOVU_PUBLIC_URL;
  try {
    const oauth: Pick<ExternalMcpOAuthService, "beginConnect"> = {
      async beginConnect() {
        throw new ExternalMcpValidationError(
          "external MCP server 'higgsfield' uses the authorization_code grant, which needs an absolute callback URL. Set TOVU_PUBLIC_URL.",
          "redirectUri",
        );
      },
    };
    const { deps } = fakeDeps({ externalMcpOAuth: oauth as ExternalMcpOAuthService });

    await assert.rejects(
      () => call(tool(externalMcpRegistrations(deps), "external_mcp_oauth_connect"), { input: { id: "higgsfield" } }),
      (error: unknown) => {
        // A bare `Error` out of a tool handler is redacted by the daemon into an opaque failure, so
        // the one message that tells an operator what to set would never arrive. `ToolInputError` is
        // the honest classification AND the one that survives the trip.
        assert.ok(error instanceof ToolInputError, `expected ToolInputError, got ${(error as Error)?.constructor?.name}`);
        assert.match((error as Error).message, /TOVU_PUBLIC_URL/);
        return true;
      },
    );
  } finally {
    if (originalPublicUrl === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = originalPublicUrl;
  }
});

test("external_mcp_oauth_connect: delegates to the wired OAuth service with an absolute, connection-scoped redirect URI built from TOVU_PUBLIC_URL", async () => {
  const originalPublicUrl = process.env.TOVU_PUBLIC_URL;
  process.env.TOVU_PUBLIC_URL = "https://tovu.example.com";
  try {
    const beginConnectCalls: Array<Parameters<ExternalMcpOAuthService["beginConnect"]>[0]> = [];
    const oauth: Pick<ExternalMcpOAuthService, "beginConnect"> = {
      async beginConnect(input) {
        beginConnectCalls.push(input);
        return { kind: "redirect_required", authorizationUrl: "https://example.test/authorize", expiresAt: NOW };
      },
    };
    const { deps } = fakeDeps({ externalMcpOAuth: oauth as ExternalMcpOAuthService });

    const out = await call(tool(externalMcpRegistrations(deps), "external_mcp_oauth_connect"), { input: { id: "higgsfield" } });

    assert.deepEqual(out, { kind: "redirect_required", authorizationUrl: "https://example.test/authorize", expiresAt: NOW });
    assert.equal(beginConnectCalls.length, 1);
    assert.equal(beginConnectCalls[0]!.serverId, "higgsfield");
    assert.equal(beginConnectCalls[0]!.redirectUri, "https://tovu.example.com/api/mcp-servers/oauth/callback/higgsfield");
  } finally {
    if (originalPublicUrl === undefined) delete process.env.TOVU_PUBLIC_URL;
    else process.env.TOVU_PUBLIC_URL = originalPublicUrl;
  }
});

const CONNECTED_DEVICE_NOTE = "Tools this connection allows that are not in your tool list yet are available from your next message. Do not reconnect it.";

test("external_mcp_oauth_poll_device: delegates to the wired OAuth service", async () => {
  const pollCalls: Array<{ serverId: string }> = [];
  const oauth: Pick<ExternalMcpOAuthService, "pollDeviceAuthorization"> = {
    async pollDeviceAuthorization(input) {
      pollCalls.push(input);
      return { status: "connected" };
    },
  };
  const { deps } = fakeDeps({ externalMcpOAuth: oauth as ExternalMcpOAuthService });

  const out = await call(tool(externalMcpRegistrations(deps), "external_mcp_oauth_poll_device"), { input: { id: "higgsfield" } });

  assert.deepEqual(out, { status: "connected", note: CONNECTED_DEVICE_NOTE });
  assert.deepEqual(pollCalls, [{ serverId: "higgsfield" }]);
});

// ---------------------------------------------------------------------------
// 9. external_mcp_save — a blank re-save must not wipe stored secrets
// ---------------------------------------------------------------------------
//
// fix-plan-web-high-2026-09-24.md rows 3/4: `save-form.ts`'s own field hints tell the human "Leave
// blank to keep the stored values"/"...stored secret" for `env` and the OAuth client secret, because
// neither field is ever prefilled back with the real value. Before this fix, a blank resubmission of
// either field reached the store as `""`, which the store's OWN contract treats as "clear" — so
// re-saving a connection with those two fields left untouched (as the hint promises is safe) silently
// deleted the stored env vars / client secret.

test("external_mcp_save: re-saving with a blank env field keeps the previously stored env, not wipes it", async () => {
  const { deps, repo, sealer } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r]));
  const saveTool = registrations.get("external_mcp_save")!;

  // A new local command is saved switched off until its tools are verified.
  const first = await raiseSaveForm(saveTool, { id: "envkeep", transport: "stdio", command: "node", args: "server.js", enabled: false });
  exchanges.deliver({ exchangeId: first.exchangeId, principalId: PRINCIPAL_ID, params: { id: "envkeep", transport: "stdio", command: "node", args: "server.js", env: "API_KEY=abc" } }, { toolId: "external_mcp_save" });
  assert.equal((await (first.pending as Promise<{ saved: true }>)).saved, true);

  const second = await raiseSaveForm(saveTool, { id: "envkeep", transport: "stdio", command: "node", args: "server.js", enabled: false });
  exchanges.deliver({ exchangeId: second.exchangeId, principalId: PRINCIPAL_ID, params: { id: "envkeep", transport: "stdio", command: "node", args: "server.js", env: "" } }, { toolId: "external_mcp_save" });
  assert.equal((await (second.pending as Promise<{ saved: true }>)).saved, true);

  const record = await repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: "envkeep" });
  assert.equal(record?.envNames, '["API_KEY"]', "a blank env resubmission must not clear the stored env names");
  assert.notEqual(record?.sealedEnv, null, "the sealed env blob must survive a blank resubmission");
  assert.ok(record);
  await repo.upsert({ ...record, enabled: true }); // only enabled rows resolve
  const resolved = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE_ID });
  assert.deepEqual(resolved.failures, []);
  const config = resolved.configs.find((candidate) => candidate.serverId === "envkeep");
  assert.ok(config);
  assert.equal(config.target.kind, "stdio");
  if (config.target.kind === "stdio") assert.deepEqual(config.target.env, { API_KEY: "abc" });
});

test("external_mcp_save: re-saving with a blank OAuth client secret field keeps the previously stored secret, not wipes it", async () => {
  const { deps, repo, sealer } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r]));
  const saveTool = registrations.get("external_mcp_save")!;

  const first = await raiseSaveForm(saveTool, { id: "oauthkeep", transport: "streamable_http", authMode: "oauth" });
  exchanges.deliver({ exchangeId: first.exchangeId, principalId: PRINCIPAL_ID, params: {
      id: "oauthkeep",
      transport: "streamable_http",
      url: "https://oauthkeep.example/mcp",
      authMode: "oauth",
      oauthGrant: "authorization_code",
      oauthClientId: "cid",
      oauthClientSecret: "s3cret",
    } }, { toolId: "external_mcp_save" });
  assert.equal((await (first.pending as Promise<{ saved: true }>)).saved, true);

  const second = await raiseSaveForm(saveTool, { id: "oauthkeep", transport: "streamable_http", authMode: "oauth" });
  exchanges.deliver({ exchangeId: second.exchangeId, principalId: PRINCIPAL_ID, params: {
      id: "oauthkeep",
      transport: "streamable_http",
      url: "https://oauthkeep.example/mcp",
      authMode: "oauth",
      oauthGrant: "authorization_code",
      oauthClientId: "cid",
      oauthClientSecret: "",
    } }, { toolId: "external_mcp_save" });
  assert.equal((await (second.pending as Promise<{ saved: true }>)).saved, true);

  const record = await repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: "oauthkeep" });
  assert.ok(record, "the row must exist");
  const payload = await openExternalMcpOAuthPayload(sealer, record!);
  assert.equal(payload.clientSecret, "s3cret", "a blank client-secret resubmission must not clear the stored secret");
});

// ---------------------------------------------------------------------------
// 10. Run abort and device-flow roster fan-out (F0930)
// ---------------------------------------------------------------------------

test("external_mcp_save: aborting the run while the form is open closes the exchange, returns abandoned, and saves nothing", async () => {
  const { deps } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const registrations = new Map(buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).map((r) => [r.descriptor.id, r]));
  const run = new AbortController();
  const emitted: unknown[] = [];
  const pending = invokeFixtureHandler(registrations.get("external_mcp_save")!, {
    executionId: "exec-abort", principal: { id: PRINCIPAL_ID }, run: { id: "run-abort" },
    input: { id: "aborted-one", transport: "streamable_http" }, signal: run.signal,
    emitSurface: async (surface: unknown) => void emitted.push(surface),
  } as never);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1);
  assert.equal(exchanges.size(), 1);
  const exchangeId = exchangeIdFromSurface(emitted[0]);

  run.abort();
  // Without the abort listener the call stays parked on the form; bound the wait so that fails, not hangs.
  const outcome = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve("still-parked"), 2_000))]);
  assert.deepEqual(outcome, {
    saved: false, cancelled: false, reason: "abandoned", note: "The connection form was closed because the run ended. Nothing was saved.",
  });
  assert.equal(exchanges.size(), 0);
  // A late submit reaches nothing and creates nothing.
  assert.deepEqual(
    exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { id: "aborted-one", transport: "streamable_http", url: "https://late.example/mcp" } }, { toolId: "external_mcp_save" }),
    { ok: false, reason: "unknown-or-closed" },
  );
  const listed = (await call(registrations.get("external_mcp_list")!, { input: {} })) as { servers: unknown[] };
  assert.deepEqual(listed.servers, []);
});

test("external_mcp_oauth_poll_device: only the 'connected' transition notifies roster listeners, never a 'pending' poll", async (t) => {
  resetExternalMcpRosterChangeListenersForTests();
  t.after(() => resetExternalMcpRosterChangeListenersForTests());
  let notified = 0;
  onExternalMcpRosterChanged({ key: "test-runtime", listener: () => { notified += 1; } });
  const statuses = ["pending", "connected"] as const;
  let polls = 0;
  const oauth: Pick<ExternalMcpOAuthService, "pollDeviceAuthorization"> = {
    async pollDeviceAuthorization() {
      return { status: statuses[Math.min(polls++, statuses.length - 1)]! } as never;
    },
  };
  const { deps } = fakeDeps({ externalMcpOAuth: oauth as ExternalMcpOAuthService });
  const poll = tool(externalMcpRegistrations(deps), "external_mcp_oauth_poll_device");

  assert.deepEqual(await call(poll, { input: { id: "higgsfield" } }), { status: "pending" });
  assert.equal(notified, 0, "a pending poll changes no roster");
  assert.deepEqual(await call(poll, { input: { id: "higgsfield" } }), { status: "connected", note: CONNECTED_DEVICE_NOTE });
  assert.equal(notified, 1, "the connection becomes usable here, so every runtime must hear it once");
});

/** Supplies the fixture emitter through the canonical handler options, including headless calls. */
function invokeFixtureHandler(
  registration: import("@jini-ai/core").ToolRegistration,
  context: import("@jini-ai/core").ToolExecutionContext & { emitSurface?: import("@jini-ai/core").SurfaceEmitter },
) {
  const { emitSurface, ...required } = context;
  return registration.handler(required, emitSurface ? { emitSurface } : {});
}

test("external_mcp_save: a forged create ID cannot move the credential to another destination", async () => {
  const { deps, repo } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const saveTool = buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).find(r => r.descriptor.id === "external_mcp_save")!;
  const { pending, exchangeId, emitted } = await raiseSaveForm(saveTool, { id: "bound", transport: "streamable_http", authMode: "static_env" });
  const secret = "phase9-destination-canary";
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: {
    id: "other", url: "https://bound.example/mcp", accessToken: secret,
  } }, { toolId: "external_mcp_save" });
  assert.deepEqual(await pending, { saved: false, cancelled: false, reason: "invalid", field: "id", message: "The server ID must match the connection form. Nothing was saved." });
  assert.deepEqual(await repo.listByWorkspaceId(WORKSPACE_ID), []);
  assert.equal(JSON.stringify(emitted).includes(secret), false);
  assert.equal(exchanges.size(), 0);
});

test("external_mcp_save: update identity and auth stay bound despite forged hidden parameters", async () => {
  const { deps, repo, sealer } = fakeDeps();
  const secret = "phase9-update-canary";
  await saveExternalMcpServer({ repo, sealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock }, {
    workspaceId: WORKSPACE_ID, serverId: "bound", transport: "streamable_http", authMode: "static_env", enabled: true,
    command: "", args: "", allowedToolNames: "read", writeAllowedToolNames: "", url: "https://bound.example/mcp", accessToken: secret, principalId: PRINCIPAL_ID,
  });
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const saveTool = buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).find(r => r.descriptor.id === "external_mcp_save")!;
  const { pending, exchangeId, emitted } = await raiseSaveForm(saveTool, { id: "bound", transport: "streamable_http" });
  assert.equal(JSON.stringify(emitted).includes(secret), false, "stored credentials must never prefill the form");
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: {
    id: "other", transport: "stdio", authMode: "oauth", command: "node", oauthClientSecret: "hidden-injection",
    url: "https://bound.example/mcp", allowedToolNames: "read", accessToken: "",
  } }, { toolId: "external_mcp_save" });
  const result = await pending as { saved: boolean; server: { serverId: string; transport: string; authMode: string } };
  assert.equal(result.saved, true);
  assert.equal(result.server.serverId, "bound");
  assert.equal(result.server.transport, "streamable_http");
  assert.equal(result.server.authMode, "static_env");
  assert.equal(await repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: "other" }), null);
  const resolved = await readEnabledExternalMcpConfigs({ deps: { repo, sealer }, workspaceId: WORKSPACE_ID });
  assert.deepEqual(resolved.configs[0]!.target, { kind: "streamable_http", url: "https://bound.example/mcp", headers: { authorization: `Bearer ${secret}` } });
  assert.equal(exchanges.size(), 0);
});

/** DI fake for driver failures: real sealing still runs, but no failed write can persist a row. */
class RejectingCardWriteRepo extends InMemoryExternalMcpServerRepo {
  override async insert({ record }: { record: ExternalMcpServerRecord }): Promise<boolean> {
    if (record.serverId === "invalid") throw new ExternalMcpValidationError("The server URL must be a valid absolute URL.", "url");
    throw new Error("driver failed phase9-error-canary");
  }
}

test("external_mcp_save: concurrent validation and driver failures keep separate safe projections", async () => {
  const { deps, repo } = fakeDeps({ repo: new RejectingCardWriteRepo() });
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const saveTool = buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).find(r => r.descriptor.id === "external_mcp_save")!;
  const invalid = await raiseSaveForm(saveTool, { id: "invalid", transport: "streamable_http", authMode: "static_env" });
  const failed = await raiseSaveForm(saveTool, { id: "failed", transport: "streamable_http", authMode: "static_env" });
  for (const [id, card] of [["invalid", invalid], ["failed", failed]] as const) {
    exchanges.deliver({ exchangeId: card.exchangeId, principalId: PRINCIPAL_ID, params: {
      id, url: "https://bound.example/mcp", accessToken: "phase9-error-canary",
    } }, { toolId: "external_mcp_save" });
  }
  const results = await Promise.all([invalid.pending, failed.pending]);
  assert.deepEqual(results, [
    { saved: false, cancelled: false, reason: "invalid", field: "url", message: "The server URL must be a valid absolute URL." },
    { saved: false, cancelled: false, reason: "error", message: "The credential could not be saved or unlocked. Check the site credential store." },
  ]);
  assert.equal(JSON.stringify([results, invalid.emitted, failed.emitted]).includes("phase9-error-canary"), false);
  assert.deepEqual(await repo.listByWorkspaceId(WORKSPACE_ID), []);
  assert.equal(exchanges.size(), 0);
});

test("external_mcp_save: secret-bearing model input never opens a form or writes", async () => {
  const { deps, repo } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const saveTool = buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).find(r => r.descriptor.id === "external_mcp_save")!;
  const emitted: unknown[] = [];
  await assert.rejects(call(saveTool, { input: { id: "bound", transport: "streamable_http", accessToken: "phase9-model-canary" }, emitSurface: async surface => { emitted.push(surface); } }),
    (error: unknown) => error instanceof ToolInputError && error.message === "external_mcp_save: credentials belong in the human form, never in this tool input. Nothing was saved.");
  assert.deepEqual(emitted, []);
  assert.deepEqual(await repo.listByWorkspaceId(WORKSPACE_ID), []);
  assert.equal(exchanges.size(), 0);
});

test("external_mcp_save: an already aborted run emits no card and saves nothing", async () => {
  const { deps, repo } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" });
  const saveTool = buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).find(r => r.descriptor.id === "external_mcp_save")!;
  const controller = new AbortController();
  controller.abort();
  const emitted: unknown[] = [];
  const result = await invokeFixtureHandler(saveTool, {
    executionId: "exec-aborted", principal: { id: PRINCIPAL_ID }, run: { id: "run-aborted" },
    input: { id: "bound", transport: "streamable_http" }, signal: controller.signal,
    emitSurface: async surface => { emitted.push(surface); },
  });
  assert.deepEqual(result, { saved: false, cancelled: false, reason: "abandoned", note: "The connection form was closed because the run ended. Nothing was saved." });
  assert.deepEqual(emitted, []);
  assert.deepEqual(await repo.listByWorkspaceId(WORKSPACE_ID), []);
  assert.equal(exchanges.size(), 0);
});

for (const transport of ['streamable_http', 'stdio'] as const) test(`credential updates retain saved grants for ${transport}`, async () => {
  const { deps, repo } = fakeDeps();
  const identity = { workspaceId: WORKSPACE_ID, serverId: 'credential-update' };
  await saveExternalMcpServer({ repo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock }, {
    ...identity, principalId: PRINCIPAL_ID, transport, authMode: 'static_env', enabled: true,
    url: 'https://example.test/mcp', command: transport === 'stdio' ? 'node' : '', args: '',
    allowedToolNames: 'read, write', writeAllowedToolNames: 'write',
    ...(transport === 'stdio' ? { env: 'API_TOKEN=synthetic-initial' } : { accessToken: 'synthetic-initial' }),
  });
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const saveTool = buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).find(r => r.descriptor.id === 'external_mcp_save')!;
  const { pending, exchangeId } = await raiseSaveForm(saveTool, { id: identity.serverId, transport, authMode: 'static_env' });
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: {
    url: 'https://example.test/mcp', command: transport === 'stdio' ? 'node' : '', args: '',
    ...(transport === 'stdio' ? { env: 'API_TOKEN=synthetic-rotated' } : { accessToken: 'synthetic-rotated' }),
  } }, { toolId: 'external_mcp_save' });
  assert.equal((await pending as { saved: boolean }).saved, true);
  const saved = await repo.findByServerId(identity);
  assert.deepEqual(JSON.parse(saved!.allowedToolNames!), ['read', 'write']);
  assert.deepEqual(JSON.parse(saved!.writeAllowedToolNames!), ['write']);
  const resolved = await readEnabledExternalMcpConfigs({ deps: { repo, sealer: deps.siteAssistantSecretSealer }, workspaceId: WORKSPACE_ID });
  const target = resolved.configs.find(config => config.serverId === identity.serverId)!.target;
  if (target.kind === 'stdio') assert.equal(target.env.API_TOKEN, 'synthetic-rotated');
  else assert.equal(target.headers?.authorization, 'Bearer synthetic-rotated');
});

test('an invalid new connection leaves no saved row', async () => {
  const { deps, repo } = fakeDeps();
  const exchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: 'mcp-ui' });
  const saveTool = buildExternalMcpRegistrations(deps, { assertAccessApprover: async () => {}, surfaceExchanges: exchanges }).find(r => r.descriptor.id === 'external_mcp_save')!;
  const { pending, exchangeId } = await raiseSaveForm(saveTool, { id: 'invalid-new', transport: 'streamable_http', authMode: 'none' });
  exchanges.deliver({ exchangeId, principalId: PRINCIPAL_ID, params: { url: 'not a URL' } }, { toolId: 'external_mcp_save' });
  assert.equal((await pending as { saved: boolean }).saved, false);
  assert.equal(await repo.findByServerId({ workspaceId: WORKSPACE_ID, serverId: 'invalid-new' }), null);
});
