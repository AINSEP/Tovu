import { ToolAccessLoweringError } from "@jini-ai/core/tool-access-change";
import { agentPluginFilesRoute } from "@jini-ai/cms/admin-http/routes/agent-plugins/files";
import { agentPluginsListRoute } from "@jini-ai/cms/admin-http/routes/agent-plugins/list";
import { agentPluginSetEnabledRoute } from "@jini-ai/cms/admin-http/routes/agent-plugins/set-enabled";
import { loadAgentPluginConnectionStatuses } from "@jini-ai/agent-plugins/connect";
import { AgentPluginActivationsBusyError, AgentPluginActivationsUnreadableError, AgentPluginHostIncompatibleError, AgentPluginNotInstalledError, AgentPluginUpdateError } from "@jini-ai/agent-plugins/lifecycle";
import { PLUGIN_PACKAGE_FILE_LIMITS, readPluginPackageFiles } from "@jini-ai/plugins/host/node";


import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { provisionAgentPluginMcpServers, resolveAgentPluginMcpServers } from "#src/features/agent-plugins/federate-mcp";
import { grantDeclaredToolsToSignedInRows } from "#src/features/agent-plugins/grant-signed-in-defaults";
import { listInstalledPlugins, preferBundledAgentPluginDigests, readBundledAgentPluginDigests } from "#src/features/agent-plugins/lifecycle";
import { agentPluginMcpPortsOf } from "#src/features/agent-plugins/mcp-host-bindings";
import { setAgentPluginEnabled } from "#src/features/agent-plugins/set-enabled";
import { AgentPluginLinkedError } from "#src/features/agent-plugins/provider-plugin-link";
import { AgentPluginNotReadyError } from "@jini-ai/agent-plugins/site/soon-lock";
import { loadAgentPluginSearchCandidates } from "#src/features/agent-plugins/tool-registrations";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { type AdminJsonRouteMountOptions } from "#src/server/inbound/admin-http/admin-request-ports";
import { type AdminJsonRoutePortDeps, type AdminRouteAuthorization } from "@jini-ai/http-kit/admin/request-ports";
import type { AgentPluginsRouteDeps, AgentPluginsRouteRegistrar } from "#src/server/inbound/admin-http/routes/agent-plugins/deps";
import { apiConnectionSignInRoute } from "@jini-ai/cms/admin-http/routes/agent-plugins/connection-sign-in";
import type { Express, Response as ExpressResponse } from "express";
import type { ApiConnectionHost } from "#src/features/api-connections/host";
import { API_CONNECTION_SIGN_IN_PATH, browserBindingCookie } from "#src/features/api-connections/browser-binding";
import { getAuthedCredentialKind, getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import { API_CONNECTION_CALLBACK_MESSAGE_TYPE, renderOAuthCallbackPage } from "#src/server/inbound/public-http/routes/oauth/callback-page";
import { expressSendResponse, mountJiniRouteInPlace, type InPlaceResponseWriter } from "../../../../platform/express/jini-routes.js";

/**
 * @file K1 (RT-K1-adm-agent-plugins): registrars for the `agent-plugins` admin routes that are Jini
 * route specs (`@jini-ai/cms/admin-http/routes/agent-plugins/{list,files,set-enabled}`), mounted
 * behind the admin ports. A sibling of `agent-plugins.ts` (which composes the module and still
 * imports the hand-written non-JSON routes: install upload, admin surfaces, connection sign-in,
 * memory). `AgentPluginsRouteDeps` is read only here: each mount builds that route's own small deps,
 * binding the host's read model, lifecycle owner, MCP provisioning, error classes and copy.
 *
 * All three hand-written routes used `authorizeOrRespond`, so all three mount `"guarded"`.
 * Only set-enabled refused a bad body (`'enabled' must be a boolean`, 400) before reading the
 * session, so only its mount opts into `deferMissingPrincipal`; list and files read the session
 * first and keep failing in `authenticate`. (memory GET/PUT: `agent-plugin-memory-routes.ts`.)
 */

/** The two port fields a by-id mount passes; `authorize` is read per request (tests reassign it). */
function agentPluginPortDeps({ deps }: { deps: AgentPluginsRouteDeps }, _optional: Record<string, never> = {}): AdminJsonRoutePortDeps {
  return { workspaceId: deps.workspaceId, authorize: (params) => deps.authorize(params) };
}

/**
 * The port fields an id-free mount (list, files) passes. Their hand-written routes asked the host
 * authorizer with NO `entityType` key; the Jini spec must send a string, so it sends `""`, which is
 * dropped here before the authorizer sees it. `""` is not inert: the policy writer accepts an empty
 * resource type, and such a row would match `""` where an absent key matches nothing (review
 * rv1123i FIX 1). Set-enabled keeps `agentPluginPortDeps`: it names `"agent-plugin"` and the id.
 */
function idFreeAgentPluginPortDeps({ deps }: { deps: AgentPluginsRouteDeps }, _optional: Record<string, never> = {}): AdminJsonRoutePortDeps {
  return { workspaceId: deps.workspaceId, authorize: ({ entityType: _placeholder, ...params }) => deps.authorize(params) };
}

/** The unexpected-failure copy key (`sendAdminFailure`'s operation) and authorization each hand-written route used. */
function mountOptions(
  { operation, authorization }: { operation: string; authorization: AdminRouteAuthorization },
  optional: Pick<AdminJsonRouteMountOptions, "deferMissingPrincipal"> = {},
): AdminJsonRouteMountOptions {
  return { authorization, failure: { operation, code: "INTERNAL_ERROR" }, ...optional };
}

/** The `instanceof` checks set-enabled's refusal ladder asks, bound from the real classes. */
const AGENT_PLUGIN_SET_ENABLED_ERRORS = {
  toolAccessLowering: (error: unknown): error is ToolAccessLoweringError => error instanceof ToolAccessLoweringError,
  hostIncompatible: (error: unknown): error is AgentPluginHostIncompatibleError => error instanceof AgentPluginHostIncompatibleError,
  update: (error: unknown): error is AgentPluginUpdateError => error instanceof AgentPluginUpdateError,
  notReady: (error: unknown): error is AgentPluginNotReadyError => error instanceof AgentPluginNotReadyError,
  linked: (error: unknown): error is AgentPluginLinkedError => error instanceof AgentPluginLinkedError,
  notInstalled: (error: unknown): error is AgentPluginNotInstalledError => error instanceof AgentPluginNotInstalledError,
  activationsUnreadable: (error: unknown): error is AgentPluginActivationsUnreadableError => error instanceof AgentPluginActivationsUnreadableError,
  activationsBusy: (error: unknown): error is AgentPluginActivationsBusyError => error instanceof AgentPluginActivationsBusyError,
};

/** Tovu's fixed, path-free text for the two activation-record faults (the host path stays in the log). */
const AGENT_PLUGIN_SET_ENABLED_COPY = {
  activationsUnreadable:
    "This workspace's Agent Plugin activation record (activations.json) could not be read, so nothing was changed. " +
    "No Agent Plugin can be enabled or disabled until it is repaired — the server log names the file and the fault.",
  activationsBusy:
    "Another Tovu process was changing this workspace's Agent Plugin activation record at the same moment, so " +
    "nothing was changed. Try again; if this keeps happening, the server log names the lock file.",
};

/**
 * Best-effort: provisions `pluginId`'s auto-admitted remote MCP servers into the external-MCP store
 * (create-if-absent, never touching an existing row — see `federate-mcp.ts`'s header), logging
 * rather than throwing on failure. Caller-gated to the enable path only; see this file's own header.
 */
async function provisionAgentPluginMcpServersBestEffort(
  { deps, ...input }: { deps: AgentPluginsRouteDeps; readonly pluginId: string; readonly principalId: string },
  _optional: Record<string, never> = {},
): Promise<void> {
  try {
    const servers = await resolveAgentPluginMcpServers({ agentPluginLayout: deps.agentPluginLayout, workspaceId: deps.workspaceId, pluginId: input.pluginId });
    const result = await provisionAgentPluginMcpServers(
      deps.mcp,
      { workspaceId: deps.workspaceId, pluginId: input.pluginId, servers, principalId: input.principalId },
    );
    for (const failure of result.failed) {
      console.warn(`[agent-plugins] '${input.pluginId}': MCP provisioning for server '${failure.serverKey}' failed — ${failure.reason}`);
    }
    // An account signed in while the plugin was off gets the plugin's declared tools now: switching
    // on is the moment "on + connected" first holds (bug 2026-11-04, `grant-signed-in-defaults.ts`).
    await grantDeclaredToolsToSignedInRows({
      deps: { workspaceId: deps.workspaceId, agentPluginLayout: deps.agentPluginLayout, repo: deps.mcp.repo, applyAccess: deps.mcp.applyAccess, clock: deps.clock, notifyRosterChanged: () => deps.mcp.notifyRosterChanged({}, {}), ...agentPluginMcpPortsOf(deps.mcp) },
      pluginId: input.pluginId,
      servers,
    }, { skipServerKeys: result.failed.map((failure) => failure.serverKey) });
  } catch (error) {
    console.warn(
      `[agent-plugins] '${input.pluginId}': MCP provisioning could not run — ${describeErrorForLog({ err: error })}`,
    );
  }
}

/** `AGENT_PLUGINS_LIST`: the host's read model plus its per-plugin connection statuses. */
export const registerAgentPluginsListRoute: AgentPluginsRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: agentPluginsListRoute, deps: {
    ...idFreeAgentPluginPortDeps({ deps }),
    loadCandidates: () => loadAgentPluginSearchCandidates(deps),
    loadConnectionStatuses: () => loadAgentPluginConnectionStatuses({ workspaceId: deps.workspaceId,
      mcp: deps.externalMcpServerRepo, loadCards: deps.loadPluginCredentialCards, apiConnections: deps.apiConnections?.host, ...agentPluginMcpPortsOf(deps.mcp) }),
  } }, mountOptions({ operation: "routes/agent-plugins/list", authorization: "guarded" }));
};

/** `AGENT_PLUGIN_SET_ENABLED`: the shared lifecycle owner (or the test override), enable-only provisioning. */
export const registerAgentPluginSetEnabledRoute: AgentPluginsRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: agentPluginSetEnabledRoute, deps: {
    ...agentPluginPortDeps({ deps }),
    loadCandidates: () => loadAgentPluginSearchCandidates(deps),
    setEnabled: ({ pluginId, enabled, actor }) => (deps.setAgentPluginEnabled ?? setAgentPluginEnabled)({ agentPluginLayout: deps.agentPluginLayout, workspaceId: deps.workspaceId, pluginId, enabled, actor }),
    provisionMcpServers: ({ pluginId, principalId }) => provisionAgentPluginMcpServersBestEffort({ deps, pluginId, principalId }),
    notifyPluginLowered: ({ pluginId }) => deps.mcp.notifyRosterChanged({ lowered: { pluginIds: [pluginId] } }, {}),
    isError: AGENT_PLUGIN_SET_ENABLED_ERRORS,
    copy: AGENT_PLUGIN_SET_ENABLED_COPY,
    diagnose: ({ pluginId, causeMessage }) => { console.warn(`[agent-plugins] '${pluginId}': enable/disable refused — ${causeMessage}`); },
  } }, mountOptions({ operation: "routes/agent-plugins/set-enabled", authorization: "guarded" }, { deferMissingPrincipal: true }));
};

/** `AGENT_PLUGIN_FILES`: the contained Node package-file reader over this workspace's layout. */
export const registerAgentPluginFilesRoute: AgentPluginsRouteRegistrar = ({ errors, app, deps }, _options = {}) => {
  mountAdminJsonRoute({ errors, app, spec: agentPluginFilesRoute, deps: {
    ...idFreeAgentPluginPortDeps({ deps }),
    agentPluginLayout: { forWorkspace: (required) => deps.agentPluginLayout.forWorkspace(required) },
    // An upgraded bundled plugin's superseded package is dropped first, so this browses the
    // version the running build ships rather than whichever digest the walk reached first.
    listPluginPackages: async ({ workspaceRoot }) => preferBundledAgentPluginDigests(
      await listInstalledPlugins({ workspaceRoot }),
      await readBundledAgentPluginDigests({ workspaceRoot }),
    ),
    readPluginPackageFiles: (required) => readPluginPackageFiles(required),
    packageFileLimits: PLUGIN_PACKAGE_FILE_LIMITS,
  } }, mountOptions({ operation: "routes/agent-plugins/files", authorization: "guarded" }));
};

/** The host's admin-session helpers read only `res.locals`; the Jini route hands the same locals. */
function localsAsResponse({ locals }: { locals: Readonly<Record<string, unknown>> }, _optional: Record<string, never> = {}): ExpressResponse {
  return { locals } as unknown as ExpressResponse;
}

/** Headers `res.redirect` writes itself from the request's `Accept`, or that are appended, not set. */
const REDIRECT_WRITTEN_HEADERS = new Set(["location", "content-type", "content-length", "set-cookie"]);

/**
 * Writes the sign-in start's answer as the hand-written handler did (review rv1123i FIX 2). The 302
 * goes through Express's own `res.redirect`, so its body, Content-Type, Content-Length and
 * `Vary: Accept` follow the request's `Accept` — a browser asking for HTML gets Express's HTML body,
 * not the plain-text one the route builds. Every other answer (the 403 JSON, the 400 page) went
 * through `res.send`, so it goes through `expressSendResponse`. The route's other headers are set
 * first and each `Set-Cookie` is appended, keeping any cookie an earlier middleware set.
 * @complexity O(headers + body bytes).
 */
const expressRedirectOrSend: InPlaceResponseWriter = async (required) => {
  const { response, res } = required;
  const location = response.status === 302 ? response.headers.get("location") : null;
  if (location === null) { await expressSendResponse(required); return; }
  await response.body?.cancel();
  response.headers.forEach((value, name) => { if (!REDIRECT_WRITTEN_HEADERS.has(name)) res.set(name, value); });
  for (const cookie of response.headers.getSetCookie()) res.append("Set-Cookie", cookie);
  res.redirect(302, location);
};

/**
 * Hosted sign-in start (Jini `apiConnectionSignInRoute`), mounted beneath the /api/admin session
 * middleware where the hand-written inline handler stood (`<anonymous>` row kept) and written as it
 * wrote ({@link expressRedirectOrSend}). Binds the path, the session helpers (which throw without a
 * gate-attached credential, as before), the handoff store, the binding cookie and Tovu's failure page.
 * @complexity O(1) setup.
 */
export function registerApiConnectionSignInRoute({ app, deps }: { app: Express; deps: { readonly workspaceId: string; readonly host: ApiConnectionHost } }, _optional: Record<string, never> = {}): void {
  mountJiniRouteInPlace({ app, route: apiConnectionSignInRoute({
    path: API_CONNECTION_SIGN_IN_PATH,
    workspaceId: deps.workspaceId,
    credentialKind: ({ locals }) => getAuthedCredentialKind(localsAsResponse({ locals })),
    actorId: ({ locals }) => getAuthedPrincipal(localsAsResponse({ locals })).id,
    forbidden: { message: "Sign-in links need a signed-in admin session.", permission: "admin.assistant.use" },
    takeHandoff: (input) => deps.host.signInHandoffs.take(input),
    bindingCookie: ({ browserBinding }) => browserBindingCookie({ browserBinding }),
    messageType: API_CONNECTION_CALLBACK_MESSAGE_TYPE,
    renderPage: renderOAuthCallbackPage,
  }) }, { anonymous: true, writeResponse: expressRedirectOrSend });
}
