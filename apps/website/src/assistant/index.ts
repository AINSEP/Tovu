/** Curated assistant entry for composition roots. RouteDeps and credentials-deps.ts use narrow
 * type ports because type-only barrel imports expand their high-fan-in dependency graph.
 * Keep leaf contracts with their owners; composition roots can use this entry.
 */
// ---------------------------------------------------------------------------------------------
// A — Site Assistant (public/visitor-facing runtime)
//
// The anonymous-visitor chat's server-side surface (ADR-054, SPEC-046). Consumed almost entirely by
// `apps/website/src/server/runtime/composition/modules/site-assistant.ts`'s SSE route composition.
// ---------------------------------------------------------------------------------------------
export { createSiteCapabilityRegistry } from "./site/capability-registry.js";

export { resolveBoundedHistory } from "./site/history.js";
export type { SiteAssistantHistoryTurn } from "./site/history.js";

export { resolveSiteAssistantMode } from "./site/mode.js";

// ---------------------------------------------------------------------------------------------
// B — Assistant Settings & Credentials (admin CRUD + shared public-runtime read)
//
// Straddles the admin CRUD routes, both
// composition roots (`app.ts`/`deps.ts`), and the public-runtime read path (`isPublicAssistantEnabled`,
// `resolveSiteAssistantApiKey`) — which is why it is its own section rather than folded into A or C.
// ---------------------------------------------------------------------------------------------
export {
  ensurePublicAssistantSettingDefinitions,
  getPublicAssistantSettings,
  setPublicAssistantSettings,
  isPublicAssistantEnabled,
  ADMIN_ASSISTANT_PERMISSION,
  PublicAssistantSettingsValidationError,
} from "../features/settings/public-assistant-settings.js";
export { resolvePublicAssistantAvailability } from "./public-assistant-availability.js";

export {
  getSiteAssistantCredential,
  setSiteAssistantCredential,
  deleteSiteAssistantCredential,
  resolveSiteAssistantApiKey,
  SiteAssistantCredentialValidationError,
  SiteAssistantSecretStoreUnconfiguredError,
} from "./site-credential-store.js";
export type {
  ResolvedSiteAssistantCredential,
} from "./site-credential-store.js";
// ADR-006 rule-of-two in-memory adapter — `apps/website/src/server/runtime/composition/app.ts`'s hermetic composition root.
export { InMemorySiteAssistantCredentialRepo } from "./site-credential-store.memory.js";

// ---------------------------------------------------------------------------------------------
// C — BYOK In-Process Execution (admin)
//
// The admin dock's provider-direct "API · BYOK" run path (ADR-049), a second execution mode
// alongside the Local CLI daemon proxy in section D. Consumed by `apps/website/src/server/runtime/composition/modules/assistant-byok.ts`
// (the composition point) plus the execution-credential CRUD routes.
// ---------------------------------------------------------------------------------------------
export {
  getExecutionCredential,
  setExecutionCredential,
  deleteExecutionCredential,
  // The read path, exported alongside the CRUD three because it now has a SECOND consumer beyond
  // `byok-credential.ts`'s stored port: `server/runtime/composition/modules/assistant-execution.ts`'s
  // `probeCredentialResolvers` opens the same row so a probe can run against a key the browser does not hold.
  resolveExecutionCredential,
  ExecutionCredentialValidationError,
  ExecutionCredentialSecretStoreUnconfiguredError,
} from "./execution-credential-store.js";
export { InMemoryAdminExecutionCredentialRepo } from "./execution-credential-store.memory.js";

export { ensureExecutionSettingDefinitions } from "./execution-mode-settings.js";

// `createRequestSuppliedExecutionCredentialPort` (the request-only port variant) has no external
// caller today — kept internal. `createStoredExecutionCredentialPort` is the one
// `assistant-byok.ts` actually constructs.
export { createStoredExecutionCredentialPort } from "./byok-credential.js";

export {
  createSiteAssistantErrorReporter,
  siteAssistantIncident,
  type SiteAssistantErrorReporter,
  type SiteAssistantErrorLogEntry,
} from "./site/public-errors.js";

export { createAdminCommandSurface } from "./admin-command-surface.js";
export type { AdminCommandSurface, AdminCommandSurfaceDeps } from "./admin-command-surface.js";

// ---------------------------------------------------------------------------------------------
// D — Admin Daemon Proxy / Process Composition
//
// Consumed by `apps/website/src/server/runtime/composition/modules/assistant.ts` (the Local CLI daemon-proxy composition — most of these
// files have exactly one external importer, this module) plus `src/index.ts` (the process entry
// point, for daemon-lifecycle concerns).
// ---------------------------------------------------------------------------------------------
export { A2UI_ACTIONS_PATH } from "./a2ui-actions-route.js";
export { AGENT_DAEMON_TOKEN_ENV_VAR, ensureAgentDaemonToken, ensureToolExecToken } from "./daemon-access.js";
// Process-spawning daemon lifecycle belongs to server/runtime/lifecycle/daemon-supervisor.ts;
// re-exporting it here would create an assistant -> server dependency.
export { isMcpUiToolCallPermitted } from "./mcp-ui-tool-calls.js";
export { MCP_UI_TOOL_CALLS_PATH } from "./mcp-ui-tool-calls-route.js";
export { RUN_PRINCIPAL_HEADER } from "./daemon-access.js";
export type { RunOwnerRegistry } from "./daemon-access.js";

// External MCP stores and the shared HTTP adapter used by the admin probe.
export { InMemoryExternalMcpToolApprovalRepo } from "./external-mcp-tool-approval-adapters.js";

// The probe opens the same transports as federation.
export { connectMcpHttpSession } from "./mcp-federation/adapter.http.js";
export { connectStdioProbeSession } from "./mcp-federation/bootstrap.js";

// Roster writers announce changes here; runtime subscriptions use the leaf or daemon port.
export {
  notifyExternalMcpRosterChanged,
} from "./external-mcp-roster-change.js";

// ---------------------------------------------------------------------------------------------
// E2 — AI-Tool Contribution Registry
//
// Host contribution contracts: see tool-contribution-registry.ts for ownership and dependency direction.
// ---------------------------------------------------------------------------------------------
export type { DerivedToolContributor, ToolContributor } from "./tool-registrations.js";

// A SIBLING registry, not a field on `ToolContributor` above: a resource's "how do I copy myself"
// contribution to `content_duplicate` (`features/content-duplication/`) is a different concern from
// its "what tools do I expose" contribution — see `duplicate-resource-registry.ts`'s own header for
// the full rationale, including why the actual `registerDuplicateResourceHandler` calls live at the
// composition root (`tool-catalog-manifest.ts`) rather than inside each resource feature itself.
export { registerDuplicateResourceHandler, listDuplicateResourceHandlers, resetDuplicateResourceHandlersForTests } from "./duplicate-resource-registry.js";

// ---------------------------------------------------------------------------------------------
// F — Chat History Persistence (composition-root wiring)
//
// `persistence/store-factory.ts` picks the concrete `ChatStoreFactory` (SQLite vs. in-memory) —
// Category 3, an ADR-006 composition root selecting an adapter, not a leak. Consumed by
// `apps/website/src/server/runtime/composition/app.ts` and `apps/website/src/server/runtime/composition/deps.ts`.
// ---------------------------------------------------------------------------------------------
export { createChatBulkDeletionFor, createChatStoreFactory, createInMemoryChatHistory } from "./persistence/store-factory.js";
export { createChatRunLedger, type ChatRunLedger, type RunSettlement } from "./persistence/run-ledger.js";

// Kernel-backed session-id store; memory-only composition uses the Jini factory directly.
export { createSqliteAgentSessionStore } from "./persistence/agent-session-store.js";

export { cliKeyWriter } from "./cli-provider-keys.js";
export { createSiteAgentPermissionApprovals } from "./personal-connected-tool-approval.js";
