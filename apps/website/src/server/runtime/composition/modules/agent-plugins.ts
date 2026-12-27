import { registerPluginExportFilesRoute } from "#src/server/inbound/public-http/routes/agent-plugin-surfaces/export-files";
import { registerAgentPluginMemoryRoutes } from "./agent-plugin-memory-routes.js";
import { registerAgentPluginFilesRoute } from "./agent-plugins-routes.js";
import { registerAgentPluginInstallRoute } from "./agent-plugin-install-route.js";
import { registerAgentPluginsListRoute } from "./agent-plugins-routes.js";
import { registerAgentPluginSetEnabledRoute } from "./agent-plugins-routes.js";
import { registerAgentPluginUninstallRoute } from "./agent-plugin-uninstall-route.js";
import { registerAgentPluginAdminSurfaceRoutes } from "./agent-plugin-admin-surfaces-routes.js";
import { registerAdminSurfaceFilesRoute } from "./agent-plugin-surface-files-route.js";
import { registerApiConnectionOAuthCallbackRoute } from "#src/server/runtime/composition/public-oauth-callbacks";
import { registerApiConnectionSignInRoute } from "./agent-plugins-routes.js";
import { EXTERNAL_MCP_OAUTH_CALLBACK_PER_IP, createRateLimiter } from "#src/contracts/core/rate-limit/rate-limit";
import type { RouteDeps } from "#src/server/routes/types";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";

/**
 * @file The `agent-plugins` server module (2026-09-09) — mirrors `modules/plugins.ts`'s own
 * structure for the separate `.tovu-plugin` site/runtime family.
 *
 * `AgentPluginsRouteDeps` (`apps/website/src/server/inbound/admin-http/routes/agent-plugins/deps.ts`) is a structural subset of
 * `RouteDeps` (`workspaceId`/`authorize` only — see that file's own header for why this domain
 * needs no wider slice), so `RouteDeps` satisfies it with no cast, same as `widgets.ts`'s own
 * rationale for its module deps.
 *
 * Registers the admin Agent Plugins screen's two routes: `AGENT_PLUGINS_LIST` (the read) and
 * `AGENT_PLUGIN_SET_ENABLED` (the enable/disable toggle, added 2026-09-09 by the visual-redesign
 * workstream this file's prior revision named as the toggle's owner), plus `AGENT_PLUGIN_FILES`
 * (the eye button's read-only package viewer, 2026-09-13). All take the same narrow
 * `AgentPluginsRouteDeps` slice; see `set-enabled.ts`'s own header for why that mutation is
 * `authorizeOrRespond`-gated rather than `executeCommand`-wrapped, and what that costs.
 * `AGENT_PLUGIN_INSTALL_ZIP` (2026-10-06) is the "Add a plugin" upload; see the registrar `agent-plugin-install-route.ts`.
 * Plugin-owned admin surfaces (2026-10-20): the session-gated list/bootstrap/action routes in
 * `admin-surfaces.ts`, and the PUBLIC surface-files route (see its header for why it carries no
 * session), which therefore must not sit under `/api/admin`.
 * Plugin-declared API connections (2026-10-20): the PUBLIC OAuth callback their hosted sign-in
 * returns to, registered only when the composition provides them (`deps.apiConnections`). It is
 * session-less for the reason its own header gives (it reads a separate browser-binding cookie),
 * so it also sits outside `/api/admin`, with its own
 * per-IP limiter instance sized like the external-MCP callback's (same anonymous, exchange-costly shape).
 * Its hosted sign-in links open through the session-gated sign-in route (`agent-plugins-routes.ts`, Jini `apiConnectionSignInRoute`), which
 * binds the starting browser before redirecting to the provider.
 */
export function createAgentPluginsModule(deps: RouteDeps): ServerModuleHandle<RouteRegistration> {
  const callbackLimiter = createRateLimiter({ profile: EXTERNAL_MCP_OAUTH_CALLBACK_PER_IP, clock: deps.clock });
  return {
    name: "agent-plugins",
    registerRoutes: ({ errors, app }, _options = {}) => {
      registerAgentPluginsListRoute({ errors, app, deps });
      registerAgentPluginSetEnabledRoute({ errors, app, deps });
      registerAgentPluginUninstallRoute({ errors, app, deps });
      registerAgentPluginFilesRoute({ errors, app, deps });
      registerAgentPluginInstallRoute({ errors, app, deps });
      registerAgentPluginMemoryRoutes({ errors, app, deps });
      registerAgentPluginAdminSurfaceRoutes({ errors, app, deps });
      registerAdminSurfaceFilesRoute({ errors, app, deps });
      registerPluginExportFilesRoute({ errors, app, deps });
      if (deps.apiConnections) {
        registerApiConnectionSignInRoute({ app, deps: { workspaceId: deps.workspaceId, host: deps.apiConnections.host } });
        registerApiConnectionOAuthCallbackRoute({ app, deps: { host: deps.apiConnections.host, callbackLimiter } });
      }
    },
  };
}
