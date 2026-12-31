import { cliKeyStatus } from "#src/assistant/cli-provider-keys";
import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission, refuseUnexpectedKeysPort, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolHandler, type ToolRegistration,
} from "@jini-ai/core";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { assistantDetectAgentsRoute } from "@jini-ai/cms/admin-http/routes/assistant/detect-agents";
import { authorizeAssistantExecution, supportedProtocolOrReject } from "@jini-ai/cms/admin-http/routes/assistant/execution-shared";
import type { ListModelsFn } from "@jini-ai/cms/admin-http/routes/assistant/list-models";
import { resolveProviderProtocol } from "@jini-ai/agent-runtime/providers/tool-turn";
import { assistantTestAgentRoute } from "@jini-ai/cms/admin-http/routes/assistant/test-agent";
import { createPublishDestinationsRoute } from "@jini-ai/cms/admin-http/routes/system/publish-site/destinations";
import { deploymentOverviewRoute } from "@jini-ai/cms/admin-http/routes/system/deployment-overview";
import { selectConnectedDestination } from "@jini-ai/cms/publish/content/peer-registry";
import { getEffective } from "@jini-ai/core/settings";
import { SITE_KEY_MANAGE_PERMISSION } from "@jini-ai/user-management/identity/site-key-permission";

import { ADMIN_ASSISTANT_PERMISSION, getExecutionCredential, getSiteAssistantCredential, resolveExecutionCredential, resolveSiteAssistantApiKey } from "#src/assistant/index";
import { readSubagentsBehavior } from "#src/assistant/subagent-settings";
import { adminStatusMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import { DEFAULT_OWNER_PASSWORD } from "#src/platform/site-dir/index";
import { generateSiteKey, readSiteKeyResetImpact, readSiteKeyStatus } from "#src/server/inbound/admin-http/routes/system/site-key";
import type { RouteDeps } from "#src/server/routes/types";
import { ensureSiteKeyForSite } from "./site-key-write-bindings.js";
import { siteKeyRecovery } from "./site-key-recovery.js";
import { publishDestinationReads } from "./admin-http/site-publish.js";
import { agentProbeFor, detectionSnapshotFor, modelListProbeFor } from "./modules/assistant-execution.js";
import { readDeploymentOverviewSnapshot } from "./modules/system-deploy.js";

/**
 * @file Read-only status the admin screens show and chat could not: the deployment overview, the site
 * key's source and health, which assistant keys are saved, the publishing destinations and whether
 * subagents are on. No key,
 * token or secret value, nor any part of one, is in any answer: saved-key hints and fingerprints are
 * left out, and a saved address is cut to its scheme and host.
 */

const DOMAIN = "admin-status";
const OVERVIEW = "system_get_deployment_overview";
const SITE_KEY = "system_get_site_key_status";
const ENSURE_SITE_KEY = "system_ensure_site_key";
const PREVIEW_SITE_KEY_RESET = "system_preview_site_key_reset";
const ASSISTANT_KEYS = "assistant_get_key_status";
const DESTINATIONS = "deployment_list_publish_destinations";
const PEERS = "publish_content_list_peers";
const DETECT_AGENTS = "assistant_detect_execution_agents";
const TEST_AGENT = "assistant_test_execution_agent";
const LIST_MODELS = "assistant_list_saved_provider_models";
const SUBAGENTS = "assistant_get_subagents_status";
const EMPTY_SCHEMA = { type: "object", additionalProperties: false, properties: {} } as const;

function read(name: string, permission: string, description: string) {
  return { name, description, sideEffects: "none" as const, authorization: { permission }, inputSchema: EMPTY_SCHEMA };
}

export const adminStatusCatalog = indexCatalogById<AgentToolDefinition>({ catalog: [
  read(OVERVIEW, "system.read", "Reads Deployment → Overview: runtime mode, whether the owner still uses the default password, whether the assistant's background service is known to have failed, database and uploads paths, and which required environment variables are set (never their values)."),
  read(SITE_KEY, SITE_KEY_MANAGE_PERMISSION, "Reads where this site's key comes from (environment variable, key file or nowhere) and whether it is healthy. Never returns the key or any part of it. Showing or entering the key stays on the Secrets screen."),
  { ...read(ENSURE_SITE_KEY, SITE_KEY_MANAGE_PERMISSION, "Set up this site's encryption key using the same safe initialization as the Secrets screen. Reports the existing key or creates one when safe. Refuses if saved credentials need a missing key. Returns the status and fingerprint only."), sideEffects: "mutates-durable-state", inputExample: {} },
  { ...read(PREVIEW_SITE_KEY_RESET, SITE_KEY_MANAGE_PERMISSION, "Preview the impact of starting fresh with the site key. Counts credentials that would be removed, affected two-step sign-ins, and webhooks that would need new signing secrets."), inputExample: {} },
  { ...read(ASSISTANT_KEYS, "admin.assistant.use", "Read personal and visitor assistant key status. Pass agentId to list a CLI's saved provider IDs and a page of supported providers. Use query and offset to search. Save or replace via credential_save kind cli-provider-key, target <agentId>/<providerId>. Never returns a key or any part of it."),
    inputSchema: { ...EMPTY_SCHEMA, properties: { agentId: { type: "string" }, query: { type: "string" }, offset: { type: "integer", minimum: 0 } } } },
  { ...read(DESTINATIONS, "system.read", "List prior publish destinations from the Deployment picker, including their hosting target, origin and last publish time. Includes saved peer destinations when you can read them."), inputExample: {} },
  read(PEERS, "publish_content.read", "Lists the publishing destinations: each one's name, address, whether it is the connected site and whether a key is saved for it. Never returns a key or any part of it."),
  {
    ...read(DETECT_AGENTS, ADMIN_ASSISTANT_PERMISSION, "List the execution agents installed on this host and their available versions and models. Set force to true to rescan."),
    inputSchema: { ...EMPTY_SCHEMA, properties: { force: { type: "boolean" } } },
    inputExample: { force: true },
  },
  {
    ...read(TEST_AGENT, ADMIN_ASSISTANT_PERMISSION, "Check whether a local execution agent is installed and signed in. Pass agentId from assistant_detect_execution_agents and optionally the chosen model. This runs the same probe as the execution settings."),
    inputSchema: { ...EMPTY_SCHEMA, required: ["agentId"], properties: { agentId: { type: "string" }, model: { type: "string" } } },
    inputExample: { agentId: "codex" },
  },
  {
    ...read(LIST_MODELS, ADMIN_ASSISTANT_PERMISSION, "Discover the model catalog on the current saved assistant provider. Choose credential admin for your own execution provider, or visitor for the site visitor chat. Uses the saved endpoint and requires a saved key. To add a key or send a test completion, open the AI Assistant screen."),
    inputSchema: { ...EMPTY_SCHEMA, required: ["credential"], properties: { credential: { type: "string", enum: ["admin", "visitor"] } } },
    inputExample: { credential: "admin" },
  },
  read(SUBAGENTS, "admin.assistant.use", "Reads whether subagents are on: true only when both the owner's subagents permission and your Prefer subagents preference are on, with each value. Only the owner changes the permission, on the AI Assistant screen; the preference is settings_set_value with namespace core.interface, key preferSubagents, scope user."),
] });

export const adminStatusRisk: DerivedRiskByToolId = new Map([[OVERVIEW, "none"], [SITE_KEY, "none"], [ENSURE_SITE_KEY, "mutates-durable-state"], [PREVIEW_SITE_KEY_RESET, "none"], [ASSISTANT_KEYS, "none"], [PEERS, "none"], [DESTINATIONS, "none"], [SUBAGENTS, "none"], [DETECT_AGENTS, "none"], [TEST_AGENT, "none"], [LIST_MODELS, "none"]]);

type HostReads = Pick<RouteDeps, "identityReady" | "ownerPrincipalId" | "userRepo" | "passwordHasher" | "siteBinding" | "siteStoragePaths" |
  "contentKernel" | "webhookSubscriptionRepo" | "adminExecutionCredentialRepo" | "siteAssistantCredentialRepo" | "siteAssistantSecretSealer" | "publishContentPeerRepo" |
  "assistantAgentInventory" | "loadDeployTargets" | "publishHistoryStore" | "settingsRepo" | "settingsUiTabsReady" | "siteTitleReady">;

/** Partial because the tool registry's type does not name these reads; the server always supplies them. */
export type AdminStatusToolDeps = Pick<RouteDeps, "workspaceId" | "authorize"> & Partial<HostReads> & { readonly listSavedProviderModels?: ListModelsFn };

function host<K extends keyof HostReads>(deps: AdminStatusToolDeps, keys: readonly K[]): AdminStatusToolDeps & Pick<HostReads, K> {
  if (keys.some((key) => deps[key] === undefined)) {
    throw new ToolInputError({ message: "This server was started without what this status check reads. Open the matching admin screen instead." });
  }
  return deps as AdminStatusToolDeps & Pick<HostReads, K>;
}

function allow(deps: AdminStatusToolDeps, principalId: string, permission: string, scope: { entityType?: string } = {}): Promise<void> {
  return requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId, permission }, scope);
}

/** Scheme and host only: a saved address can carry a token in its user part, path or query. */
function originOf(url: string | null): string | null {
  return url && URL.canParse(url) ? new URL(url).origin : null;
}

/** The overview route itself, so chat and the screen cannot answer differently. */
function overviewHandler(deps: AdminStatusToolDeps): ToolHandler {
  return async (ctx) => {
    const h = host(deps, ["identityReady", "ownerPrincipalId", "userRepo", "passwordHasher", "siteBinding", "siteStoragePaths"]);
    const result = await deploymentOverviewRoute.handle({
      input: {},
      authorize: ({ permission, entityType }) => allow(deps, ctx.principal.id, permission, entityType === undefined ? {} : { entityType }),
      deps: {
        workspaceId: h.workspaceId, identityReady: h.identityReady, ownerPrincipalId: h.ownerPrincipalId,
        userRepo: { findByPrincipalId: (args) => h.userRepo.findByPrincipalId(args) },
        passwordHasher: { verify: (args) => h.passwordHasher.verify(args) },
        defaultOwnerPassword: DEFAULT_OWNER_PASSWORD,
        buildSnapshot: ({ defaultOwnerPasswordUnsafe }) => readDeploymentOverviewSnapshot({ deps: h, defaultOwnerPasswordUnsafe }),
      },
    });
    if (!result.ok) throw new ToolInputError({ message: "The deployment status could not be read. Open Deployment → Overview to see why." });
    return result.value;
  };
}

function siteKeyHandler(deps: AdminStatusToolDeps): ToolHandler {
  return async (ctx) => {
    await allow(deps, ctx.principal.id, SITE_KEY_MANAGE_PERMISSION);
    const h = host(deps, ["siteBinding"]);
    const { status, state, runtimeMode } = await readSiteKeyStatus({ siteBinding: h.siteBinding, contentKernel: h.contentKernel });
    return {
      state, healthy: state === "active", source: status.source, runtimeMode, problem: status.reason ?? null,
      keyFilePath: status.source === "file" ? status.keyFilePath : null,
    };
  };
}

/** Give the model the route's actionable refusal without allowing key material through chat. */
function siteKeyActionResult({ result }: { result: Awaited<ReturnType<typeof generateSiteKey>> }, _optional = {}) {
  if (result.status < 400) return result.body;
  const detail = result.body.detail;
  throw new ToolInputError({ message: typeof detail === "string" ? detail : "Open Secrets → Site key to check the site's key status." });
}

function siteKeyAction({ deps, action }: { deps: AdminStatusToolDeps; action: "ensure" | "preview" }, _optional = {}): ToolHandler {
  return async ctx => {
    await allow(deps, ctx.principal.id, SITE_KEY_MANAGE_PERMISSION);
    const input = requireInputRecord({ input: ctx.input ?? {} });
    if (Object.keys(input).length) throw new ToolInputError({ message: "This action takes no arguments. Enter any existing key on the Secrets screen." });
    if (action === "preview") {
      const h = host(deps, ["siteBinding", "webhookSubscriptionRepo"]);
      return siteKeyActionResult({ result: await readSiteKeyResetImpact({ deps: h, siteKey: siteKeyRecovery }) });
    }
    const h = host(deps, ["siteBinding"]);
    const result = await generateSiteKey({ deps: h, siteKey: { ensureSiteKeyForSite } });
    const { outcome, fingerprint } = siteKeyActionResult({ result });
    if (outcome !== "already-active") ctx.noteDurableChange?.();
    return { outcome, fingerprint };
  };
}

function savedKey(view: { isSet: boolean; model: string | null; baseUrl: string | null; updatedAt: string | null }) {
  return { saved: view.isSet, model: view.model, endpoint: originOf(view.baseUrl), updatedAt: view.updatedAt };
}

async function visitorChatKey(deps: AdminStatusToolDeps, principalId: string) {
  const { allowed } = await deps.authorize({ principalId, workspaceId: deps.workspaceId, permission: ADMIN_ASSISTANT_PERMISSION });
  if (!allowed) return { note: "Only someone who can manage the assistant can see the visitor chat key." };
  const h = host(deps, ["siteAssistantCredentialRepo"]);
  const view = await getSiteAssistantCredential({ repo: h.siteAssistantCredentialRepo }, { workspaceId: deps.workspaceId });
  return { ...savedKey(view), provider: view.provider };
}

function assistantKeysHandler(deps: AdminStatusToolDeps): ToolHandler {
  return async (ctx) => {
    const principalId = ctx.principal.id;
    await allow(deps, principalId, "admin.assistant.use");
    const h = host(deps, ["adminExecutionCredentialRepo"]);
    const input = requireInputRecord({ input: ctx.input ?? {} });
    if (Object.keys(input).length) return cliKeyStatus(h, principalId, input);
    // No sealer: without one the store never opens the key, so there is no hint to leak.
    const own = await getExecutionCredential({ repo: h.adminExecutionCredentialRepo }, { workspaceId: deps.workspaceId, principalId });
    return {
      assistantKey: { ...savedKey(own), protocol: own.protocol, provider: own.providerId },
      visitorChatKey: await visitorChatKey(deps, principalId),
      verification: "No test result is stored for these keys. Test connection on the settings screen checks one.",
    };
  };
}

function peersHandler(deps: AdminStatusToolDeps): ToolHandler {
  return async (ctx) => {
    await allow(deps, ctx.principal.id, "publish_content.read", { entityType: "publish-content-peer" });
    const h = host(deps, ["publishContentPeerRepo"]);
    const rows = await h.publishContentPeerRepo.listByWorkspace({ workspaceId: deps.workspaceId });
    const connectedId = selectConnectedDestination({ rows })?.id ?? null;
    return { peers: rows.map((row) => ({
      id: row.id, label: row.label, address: originOf(row.baseUrl), connected: row.id === connectedId, hasSavedKey: row.sealed !== null,
    })) };
  };
}

function destinationsHandler(deps: AdminStatusToolDeps): ToolHandler {
  return async (ctx) => {
    if (Object.keys(requireInputRecord({ input: ctx.input ?? {} })).length > 0) {
      throw new ToolInputError({ message: "Listing publish destinations takes no arguments." });
    }
    const h = host(deps, ["loadDeployTargets", "publishContentPeerRepo", "publishHistoryStore"]);
    const reads = {
      ...publishDestinationReads({ deps: h }),
      mayReadPeers: async ({ principalId }: { principalId: string }) =>
        (await deps.authorize({ principalId, workspaceId: deps.workspaceId, permission: "publish_content.read" })).allowed,
    };
    const result = await createPublishDestinationsRoute({ deps: reads }).handle({
      input: undefined, deps: reads, context: { id: ctx.principal.id },
      authorize: ({ permission, entityType }) => allow(deps, ctx.principal.id, permission, entityType === undefined ? {} : { entityType }),
    });
    if (!result.ok) throw new ToolInputError({ message: "Could not read publish destinations. Open Deployment to review them." });
    // History can contain signed URLs. The picker uses a full address, but the assistant only needs its origin.
    return { destinations: result.value.map(row =>
      ({ id: row.id, kind: row.kind, label: row.label, url: originOf(row.url), lastPublishedAt: row.lastPublishedAt,
        ...("target" in row ? { target: row.target } : { peerId: row.peerId }),
        ...(row.kind === "deploy" ? { status: row.status } : {}) })) };
  };
}

function subagentsHandler(deps: AdminStatusToolDeps): ToolHandler {
  return async (ctx) => {
    await allow(deps, ctx.principal.id, "admin.assistant.use");
    const h = host(deps, ["settingsRepo", "settingsUiTabsReady", "siteTitleReady", "ownerPrincipalId"]);
    return readSubagentsBehavior({
      deps: { settingsRepo: h.settingsRepo, getEffective, settingsReady: h.siteTitleReady, workspaceId: h.workspaceId },
      permissionsReady: h.settingsUiTabsReady, ownerPrincipalId: await h.ownerPrincipalId, principalId: ctx.principal.id,
    });
  };
}

function detectAgentsHandler(deps: AdminStatusToolDeps): ToolHandler {
  const detectAgents = detectionSnapshotFor({ deps });
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input ?? {} });
    const result = await assistantDetectAgentsRoute.handle({
      input: { force: input.force === true },
      deps: { manageAssistantPermission: ADMIN_ASSISTANT_PERMISSION, detectAgents },
      authorize: ({ permission, entityType }) => allow(deps, ctx.principal.id, permission, { entityType }),
    });
    // The route projects runtime inventory to the same fields the execution settings show.
    if (!result.ok) throw new ToolInputError({ message: "Could not read the installed execution agents." });
    return result.value;
  };
}

function testAgentHandler(deps: AdminStatusToolDeps): ToolHandler {
  const testAgent = agentProbeFor({ deps });
  return async (ctx) => {
    const parsed = assistantTestAgentRoute.parse({ body: ctx.input, params: {}, query: {} });
    if (!parsed.ok) throw new ToolInputError({ message: "Provide an agentId and an optional model." });
    try {
      const result = await assistantTestAgentRoute.handle({
        input: parsed.value,
        deps: { manageAssistantPermission: ADMIN_ASSISTANT_PERMISSION, testAgent },
        authorize: ({ permission, entityType }) => allow(deps, ctx.principal.id, permission, { entityType }),
      }, { signal: ctx.signal });
      if (!result.ok) throw new ToolInputError({ message: "Could not check the local execution agent." });
      return result.value;
    } catch (error) {
      // The route deliberately rejects a missing id after its permission check.
      if (error instanceof RouteRefusalError && !parsed.value.agentId) {
        throw new ToolInputError({ message: "'agentId' is required. Use assistant_detect_execution_agents to find it." }, { cause: error });
      }
      throw error;
    }
  };
}

async function readSavedProvider({ deps, principalId, credential }: { deps: AdminStatusToolDeps; principalId: string; credential: unknown }) {
  const { siteAssistantSecretSealer: sealer, workspaceId } = host(deps, ["siteAssistantSecretSealer"]);
  if (credential === "admin") {
    const { adminExecutionCredentialRepo: repo } = host(deps, ["adminExecutionCredentialRepo"]);
    return resolveExecutionCredential({ deps: { repo, sealer }, input: { workspaceId, principalId } });
  }
  if (credential === "visitor") {
    const { siteAssistantCredentialRepo: repo } = host(deps, ["siteAssistantCredentialRepo"]);
    const saved = await resolveSiteAssistantApiKey({ deps: { repo, sealer }, input: { workspaceId } });
    return saved && { ...saved, protocol: resolveProviderProtocol({ provider: saved.provider }) };
  }
  throw new ToolInputError({ message: "Choose credential 'admin' for your execution provider or 'visitor' for the site visitor chat." });
}

function savedProviderProtocol({ protocol }: { protocol: string | null }) {
  try {
    return supportedProtocolOrReject({ protocol: protocol ?? "" });
  } catch (error) {
    if (!(error instanceof RouteRefusalError)) throw error;
    throw new ToolInputError({ message: "Model discovery is unavailable for this saved provider protocol. Check the provider on the AI Assistant screen." }, { cause: error });
  }
}

function listSavedProviderModelsHandler(deps: AdminStatusToolDeps): ToolHandler {
  const listModels = deps.listSavedProviderModels ?? modelListProbeFor({ deps: {} });
  return async ctx => {
    const principalId = ctx.principal.id;
    await authorizeAssistantExecution({ permission: ADMIN_ASSISTANT_PERMISSION,
      authorize: ({ permission, entityType }) => allow(deps, principalId, permission, { entityType }) });
    const input = requireInputRecord({ input: ctx.input ?? {} });
    refuseUnexpectedKeysPort(input, ["credential"]);
    // Endpoint and key come from the same saved snapshot. Chat cannot override either one.
    const saved = await readSavedProvider({ deps, principalId, credential: input.credential });
    if (!saved?.apiKey.trim() || !saved.baseUrl) throw new ToolInputError({ message: "Save a provider key and endpoint on the AI Assistant screen first." });
    const protocol = savedProviderProtocol({ protocol: saved.protocol });
    ctx.signal.throwIfAborted();
    const result = await listModels({ protocol, baseUrl: saved.baseUrl, apiKey: saved.apiKey });
    // A provider can echo authentication data in arbitrary response fields.
    if (!result.ok) return { ok: false, message: "The saved provider did not return a model list. Check its configuration on the AI Assistant screen." };
    const models = (result.models ?? []).map(model => model.id).filter(id => !id.includes(saved.apiKey));
    return { ok: true, models };
  };
}

/** @complexity O(1) to build; each read is bounded by the workspace's saved destinations. */
export function buildAdminStatusRegistrations({ deps }: { deps: AdminStatusToolDeps }): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: DOMAIN, catalogModule: "server/runtime/composition/admin-status-tools.ts", catalog: adminStatusCatalog,
    derivedRisk: adminStatusRisk, metadata: adminStatusMetadata,
    handlers: {
      [OVERVIEW]: overviewHandler(deps), [SITE_KEY]: siteKeyHandler(deps),
      [ENSURE_SITE_KEY]: siteKeyAction({ deps, action: "ensure" }), [PREVIEW_SITE_KEY_RESET]: siteKeyAction({ deps, action: "preview" }),
      [ASSISTANT_KEYS]: assistantKeysHandler(deps), [PEERS]: peersHandler(deps), [DESTINATIONS]: destinationsHandler(deps), [SUBAGENTS]: subagentsHandler(deps),
      [DETECT_AGENTS]: detectAgentsHandler(deps), [TEST_AGENT]: testAgentHandler(deps), [LIST_MODELS]: listSavedProviderModelsHandler(deps),
    },
  });
}

/** Installed once by `tool-catalog-manifest.ts`, beside the other first-party contributors. */
export function contributeAdminStatusTools(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): ToolContributor<AdminStatusToolDeps, unknown> {
  return { domain: DOMAIN, risk: adminStatusRisk, build: (deps) => buildAdminStatusRegistrations({ deps }) };
}
