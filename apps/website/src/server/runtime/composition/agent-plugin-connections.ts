import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { createSharedOAuthOwnerStorage } from "#src/features/api-connections/shared-owner";
import type { SharedApiConnectionDeps } from "@jini-ai/integrations/api-connections/shared-api";
import type { ProjectStore, ProjectVaultScope } from "./project-store.js";
import { defineAdminSurfaceContribution } from "@jini-ai/agent-plugins/admin-surfaces";
import { notifyExternalMcpRosterChanged } from "#src/assistant/index";
import { ADMIN_SURFACES_FILENAME } from "#src/features/agent-plugins/admin-surfaces/surfaces";
import type { VaultRepoPort, KeyringPort, SecretSealerPort } from "@jini-ai/core/contracts/vault";
import type { HttpClientPort } from "@jini-ai/core/primitives";
import { resolvePublicOrigin } from "@jini-ai/core/contracts/site/public-origin";
import { createIssuedTokenMemories } from "@jini-ai/agent-plugins/lifecycle/tools";

import type { FormDefinitionRepoPort } from "@jini-ai/core/contracts/site/cms-forms";
import { getEffective, type SetValueRequired } from "@jini-ai/core/settings";

import type { CustomCredentialSetRepoPort } from "#src/features/custom-credentials/index";
import { loadFormDestinationRegistry } from "#src/features/form-destinations/registry";
import { FormDeliveryBindingsConflictError, writeFormDeliveryBindings } from "@jini-ai/cms/settings/site/form-delivery-write";
import { readFormDeliveryBindings } from "@jini-ai/cms/settings/site/form-delivery";

import { createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import type { RateLimitProfile } from "@jini-ai/core/contracts/site/http-kit-rate-limit";
import { createApiConnectionHost, type ApiConnectionHost } from "#src/features/api-connections/host";
import { createBundledClientNamespaceReader } from "@jini-ai/integrations/api-connections/bundled-client-namespace";
import type { ClientNamespaceFor } from "@jini-ai/core/contracts/site/integrations-api-connections";
import { readAgentPluginMetadata } from "@jini-ai/agent-plugins/manifest";
import { SELECTED_AGENT_PLUGIN_PACKAGES } from "#src/features/agent-plugins/bundled-catalog";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolveApiConnectionRuntime } from '../../../contracts/core/runtime-mode.js';
export { resolveApiConnectionRuntime };
import type { LoadPluginContributions } from "#src/features/agent-plugins/lifecycle";
import type { AgentPluginExecutableToolHost } from "#src/features/agent-plugins/executable-tools/host-bindings";
import { createAgentPluginToolCapabilities, createFrozenConnectionAccounts, createGuardedPluginHttp } from "@jini-ai/agent-plugins/connect/executable";
import { createAgentPluginAdminSurfaceHandlers, type AgentPluginAdminSurfaceHandlers } from "@jini-ai/agent-plugins/site/admin-surfaces/handlers";
import { createAdminSurfaceCapabilities } from "@jini-ai/agent-plugins/site/admin-surfaces/capabilities";
import { createIssuedSignInCollector } from "#src/features/agent-plugins/admin-surfaces/issued-sign-ins";
import { createAdminSurfacePublicConfig } from "#src/features/agent-plugins/admin-surfaces/public-config";
import { createSurfaceDeliveryBindings, type FormDeliveryBindingsStore } from "@jini-ai/agent-plugins/site/admin-surfaces/delivery-bindings";
import { deriveApiConnectionKey } from "@jini-ai/integrations/api-connections";
import { createSurfaceForms } from "@jini-ai/agent-plugins/site/admin-surfaces/forms";
import { createSurfaceConnections } from "#src/features/api-connections/surface-connections";
import { createTovuOAuthHttpPorts } from "#src/platform/oauth/endpoint-safety";
import { SETTINGS_WRITE_POLICIES } from "#src/features/settings/settings-write-policies";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "#src/features/agent-plugins/identity-read-policy";

/**
 * @file One site's binding of the three plugin-facing host seams that share a connection port:
 * plugin-declared API connections (sign-in, callback, tokens), the executable plugin-tool host
 * ports, and plugin-supplied admin-surface handlers. Called by both composition roots (`deps.ts`
 * for SQLite sites, `app.ts` for the in-memory one) so they cannot drift.
 *
 * The connection port is built ONCE and shared, so a tool call and a surface action see the same
 * ownership rule (a ref must be declared by the calling plugin in this workspace) and the same
 * limiter budget. Surfaces additionally get account actions by connection id, the plugin's settings
 * store (read-write; tools read the same store), public config and, when the site passes its form
 * settings, the plugin's own form-delivery bindings. Nothing here names a provider.
 */

/**
 * The budget behind the `limiter` capability a plugin calls itself: per plugin key, one shared
 * window per site, sized to the largest per-instance budget a bundled provider needs (~240/min).
 * Budgets a plugin DECLARES on a connection (`budgets` in `jini-connections.json`) are enforced by
 * the host on every token read instead (`@jini-ai/integrations/api-connections` budgets, bound in `features/api-connections/host-bindings.ts`), whatever the plugin
 * calls here.
 */
const AGENT_PLUGIN_OUTBOUND_BUDGET: RateLimitProfile = { windowSeconds: 60, max: 240, burst: 40 };

/**
 * The origin the hosted callback is built on: an operator-set `TOVU_PUBLIC_URL` wins, the derived
 * listener origin fills the gap (the same precedence `agent_plugin_connect` uses for MCP callbacks).
 * A malformed or non-http(s) `TOVU_PUBLIC_URL` counts as unset.
 * @complexity O(1).
 */
export function apiConnectionPublicOrigin(
  required: { readonly env: Readonly<Record<string, string | undefined>>; readonly derivedPublicOrigin: string | undefined },
  _optional: Record<string, never> = {},
): string | undefined {
  return resolvePublicOrigin({
    configured: required.env.TOVU_PUBLIC_URL,
    derivedPublicOrigin: required.derivedPublicOrigin,
    invalidConfiguredOrigin: () => undefined,
  });
}

export interface AgentPluginConnectionsComposition {
  /** `AgentPluginConnectToolDeps.apiConnections` and the public callback route's host. */
  readonly apiConnections: { readonly host: ApiConnectionHost };
  /** `InstalledExtensionToolDeps.agentPluginTools`. */
  readonly agentPluginTools: AgentPluginExecutableToolHost;
  /** `AgentPluginsRouteDeps.adminSurfaceHost` (call `refresh` once at boot). */
  readonly adminSurfaceHost: AgentPluginAdminSurfaceHandlers;
  /** The Agent Plugin update's settings-snapshot owner (`UpdateAgentPluginRequired.snapshotSettings`):
   *  the plugin's setting keys and vault revisions, never values, because the update journal that
   *  records it is a plaintext file on disk. */
  readonly snapshotAgentPluginSettings: (required: { workspaceId: string; pluginId: string }, optional: Record<string, never>) => Promise<unknown>;
  /** The update's roster-reload port (`UpdateMcpDeps.notifyExternalMcpRosterChanged`), bound here so
   *  the HTTP route and the assistant tool, which both read `RouteDeps`, get the same one. */
  readonly notifyExternalMcpRosterChanged: () => Promise<void>;
}

/** What the admin-surface `deliveryBindings` port writes through: the site's settings ledger and its forms. */
export interface AgentPluginDeliveryBindingsDeps {
  /** The settings write deps; every write goes through the host chokepoint, authorized for the admin. */
  readonly settings: SetValueRequired["deps"];
  readonly forms: Pick<FormDefinitionRepoPort, "list">;
  readonly newBindingId: () => string;
}

/** `core.forms/deliveryBindings` through its owner's read and typed write. @complexity O(1) to build. */
function formDeliveryBindingsStore(required: { settings: SetValueRequired["deps"] }, _optional: Record<string, never> = {}): FormDeliveryBindingsStore {
  const { settings } = required;
  return {
    isConflict: ({ error }, _options = {}) => error instanceof FormDeliveryBindingsConflictError,
    read: ({ workspaceId }) => readFormDeliveryBindings({ settingsRepo: settings.repo, workspaceId, getEffective }),
    write: async ({ workspaceId, callerPrincipalId, value, expectedValue }) => { await writeFormDeliveryBindings({ writePolicies: SETTINGS_WRITE_POLICIES, deps: settings, workspaceId, callerPrincipalId, value }, { expectedValue }); },
  };
}

type SharedSiteConnections = Omit<SharedApiConnectionDeps, "storage"> & { readonly scope: ProjectVaultScope };

/** Owner storage is optional; a site without an immutable UUID keeps its existing local flow. */
export function sharedApiConnectionOptions(required: Omit<SharedSiteConnections, "scope" | "attachments" | "transaction"> & {
  readonly projectStore: ProjectStore | undefined;
}, _optional = {}): SharedSiteConnections | undefined {
  const { projectStore, ...site } = required;
  if (!projectStore || !site.siteId) return undefined;
  return { ...site, scope: projectStore.vault, attachments: projectStore.attachments, transaction: projectStore.transaction };
}

type AgentPluginConnectionsRequired = {
  readonly workspaceId: string; readonly loadContributions: LoadPluginContributions;
  readonly vaultRepo: VaultRepoPort; readonly keyring: KeyringPort; readonly sealer: SecretSealerPort;
  readonly customCredentialRepo: CustomCredentialSetRepoPort;
  readonly clock: { nowMs(): number; nowIso(): string }; readonly http: HttpClientPort;
  readonly env: Readonly<Record<string, string | undefined>>; readonly derivedPublicOrigin: string | undefined;
  /** Setting names the bundled plugins' manifests declare as public config (`bundledPublicConfigNames`); absent, only the host's own shapes are readable. */
  readonly publicConfigNames?: readonly string[];
  /** Prefix each plugin's manifest declares for its client settings; absent, the bundled plugins' own manifests are read. */
  readonly clientNamespaceFor?: ClientNamespaceFor;
};

/** The bundled plugins' own `plugin.json` declarations (never an installed plugin's). @complexity O(1) per call. */
function bundledClientNamespaceFor(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): ClientNamespaceFor {
  const resolveFrom = createRequire(import.meta.url);
  return createBundledClientNamespaceReader({
    pluginIds: new Set(SELECTED_AGENT_PLUGIN_PACKAGES.keys()),
    readManifest: ({ pluginId }) => {
      try { return JSON.parse(readFileSync(resolveFrom.resolve(`${SELECTED_AGENT_PLUGIN_PACKAGES.get(pluginId)}/plugin.json`), "utf8")); }
      catch (error) {
        console.debug("Could not read a bundled plugin manifest", describeErrorForLog({ err: error }));
        return null;
      }
    },
    readClientNamespace: ({ value }) => readAgentPluginMetadata({ value }, TOVU_AGENT_PLUGIN_IDENTITY_READ).metadata.clientNamespace,
  });
}

/** The shared connection host and the runtime it was resolved for. */
function createConnectionHost(required: AgentPluginConnectionsRequired, optional: { readonly shared?: SharedSiteConnections } = {}) {
  const { workspaceId, loadContributions, clock, http, env } = required;
  const runtime = resolveApiConnectionRuntime({ env });
  const host = createApiConnectionHost({
    workspaceId, loadContributions, clientNamespaceFor: required.clientNamespaceFor ?? bundledClientNamespaceFor(), vaultRepo: required.vaultRepo, keyring: required.keyring, sealer: required.sealer,
    customCredentialRepo: required.customCredentialRepo, clock,
    // The installed-app redirect is `http://127.0.0.1:<port>` (RFC 8252 loopback), and the OAuth guard
    // checks redirect URIs like endpoints, so desktop admits plaintext loopback there. Nothing is
    // fetched from loopback because of it: the guarded transport still refuses private addresses.
    oauthHttp: createTovuOAuthHttpPorts({ http }, { allowLoopbackHttp: runtime === "desktop" }), pluginHttp: createGuardedPluginHttp({ http }),
    runtime, env,
    publicOrigin: () => apiConnectionPublicOrigin({ env, derivedPublicOrigin: required.derivedPublicOrigin }),
  }, optional.shared ? { shared: { ...optional.shared, storage: createSharedOAuthOwnerStorage({ scope: optional.shared.scope, clock }) } } : {});
  return { host, runtime };
}

/** The per-call delivery-bindings port factory: one plugin, workspace and signed-in admin per call. */
function deliveryBindingsPortFor(required: { readonly delivery: AgentPluginDeliveryBindingsDeps; readonly host: ReturnType<typeof createConnectionHost>["host"]; readonly workspaceId: string; readonly loadContributions: LoadPluginContributions }, _optional = {}) {
  const { delivery, host, workspaceId, loadContributions } = required;
  return (scope: { readonly pluginId: string; readonly workspaceId: string; readonly principalId?: string }) => createSurfaceDeliveryBindings({
    ...scope, siteWorkspaceId: workspaceId, forms: delivery.forms, newBindingId: delivery.newBindingId, bindings: formDeliveryBindingsStore({ settings: delivery.settings }), deriveConnectionRef: deriveApiConnectionKey,
    declaredConnectionIds: async ({ pluginId }) => (await host.listConnections({ pluginId })).map((connection) => connection.descriptor.connectionId),
    contributedAdapterIds: async ({ workspaceId: scopeWorkspaceId, pluginId }) => (await loadFormDestinationRegistry({ workspaceId: scopeWorkspaceId }, { loadContributions })).list()
      .filter((destination) => destination.pluginId === pluginId).map((destination) => destination.descriptor.id),
  });
}

/**
 * Builds the shared connection port and the three seams over it.
 * @param required.customCredentialRepo - The site's saved custom credentials (an admin's own OAuth client lives there).
 * @param required.http - The site's guarded outbound HTTP client (OAuth, plugin hooks and plugin tools all use it).
 * @param required.env - Host configuration plugin client names resolve in (`process.env` in production).
 * @param required.derivedPublicOrigin - The listener origin, for the hosted callback when `TOVU_PUBLIC_URL` is unset.
 * @param optional.deliveryBindings - The site's settings and forms; absent, surfaces get no `deliveryBindings`.
 * @complexity O(1); every lookup is deferred to call time.
 */
export function composeAgentPluginConnections(
  required: AgentPluginConnectionsRequired,
  optional: { readonly deliveryBindings?: AgentPluginDeliveryBindingsDeps; readonly shared?: SharedSiteConnections } = {},
): AgentPluginConnectionsComposition {
  const { workspaceId, loadContributions, clock, http, env } = required;
  const { host, runtime } = createConnectionHost(required, { shared: optional.shared });
  const limiter = createRateLimiter({ profile: AGENT_PLUGIN_OUTBOUND_BUDGET, clock });
  const connections = host.toolConnections;
  // One plugin-settings store: surfaces write it, tools (and later form delivery) only read it.
  const state = (scope: { readonly workspaceId: string; readonly pluginId: string }) => host.pluginState.readerFor(scope);
  const apiOrigins = host.apiOriginsFor;
  // ONE frozen-account map: the executable-tool registrar binds a confirmed call's accounts, and the
  // admin-surface connections port enforces them for an action the assistant ran.
  const frozen = createFrozenConnectionAccounts();
  const tools = createAgentPluginToolCapabilities({ connections, http, limiter, frozen, state, apiOrigins });
  // ONE token memory for both seams: a plugin's tools and surface handlers share module scope, so a
  // token a handler obtained must be withheld from a tool's output too, and the reverse.
  const issuedTokens = createIssuedTokenMemories();
  const signIns = createIssuedSignInCollector();
  const delivery = optional.deliveryBindings;
  const deliveryBindingsFor = delivery && deliveryBindingsPortFor({ delivery, host, workspaceId, loadContributions });
  const capabilities = createAdminSurfaceCapabilities({
    tools, publicConfig: createAdminSurfacePublicConfig({ env, publicNames: required.publicConfigNames ?? [] }),
    stateFor: (scope) => host.pluginState.forPlugin(scope),
    connectionsFor: ({ pluginId, workspaceId: scopeWorkspaceId, principalId, signal }) => createSurfaceConnections({
      host, pluginId, workspaceId: scopeWorkspaceId, principalId, signal, frozen, onSignInIssued: (issued) => signIns.record(issued),
    }),
  }, delivery && deliveryBindingsFor ? {
    deliveryBindingsFor,
    formsFor: ({ workspaceId: scopeWorkspaceId, principalId }) => createSurfaceForms({
      siteWorkspaceId: workspaceId, workspaceId: scopeWorkspaceId,
      ...(principalId === undefined ? {} : { principalId }),
      forms: delivery.forms, authorize: delivery.settings.authorize,
    }),
  } : {});
  const adminSurfaceHost = createAgentPluginAdminSurfaceHandlers({ workspaceId, filename: ADMIN_SURFACES_FILENAME, loadContributions, capabilities, issuedTokens, hostKind: runtime,
    log: (line) => console.warn(`[admin-surfaces] ${line}`) }, { signIns });
  const surfaceDefinition = defineAdminSurfaceContribution({ filename: ADMIN_SURFACES_FILENAME });
  return {
    apiConnections: { host },
    agentPluginTools: { loadContributions, connections, http, limiter, state, apiOrigins, issuedTokens, frozen,
      adminSurfaces: { host: adminSurfaceHost, source: {
        list: async ({ workspaceId: scopeWorkspaceId }) => (await loadContributions({ workspaceId: scopeWorkspaceId, definition: surfaceDefinition }, { requireActive: true, orderByPluginId: true })).items,
      } },
    },
    adminSurfaceHost,
    snapshotAgentPluginSettings: ({ workspaceId: scopeWorkspaceId, pluginId }) => host.pluginState.describe({ workspaceId: scopeWorkspaceId, pluginId }),
    notifyExternalMcpRosterChanged: () => notifyExternalMcpRosterChanged(),
  };
}
