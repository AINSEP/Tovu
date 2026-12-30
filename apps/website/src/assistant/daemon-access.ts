/** Tovu route/env/header bindings for Jini's credential and ownership policies. */
import type { RunLifecycle } from "@jini-ai/daemon";
import { startupSecretEnvironment } from '#src/platform/secrets/startup-secrets';
import type { Express } from "express";
import type { ServerRoute } from "@jini-ai/core/contracts/server";
import { createNodeCredentialCrypto, authorizeDaemonRequest, createRouteAccessPolicy,
  ensureAgentDaemonToken as ensureDaemonToken, adoptAndEnsureDaemonSecret, authorizeRunOwnership, listOwnedRuns,
  createRunScopedCredentials as createDaemonRunCredentials } from "@jini-ai/daemon/run-credentials";
import type { RunOwnerRegistry, RunScopedCallerResolver } from "@jini-ai/daemon/run-credentials";
import { attachmentLookupRoutes, ATTACHMENT_LOOKUP_ROUTE_PATH, RUN_FEDERATED_TOOLS_PATH, type AttachmentLookup, type DaemonRouteHost } from "@jini-ai/daemon/http";
import { createDaemonAuthMiddleware, createRunOwnershipMiddleware, createOwnedRunListHandler as createDaemonOwnedRunListHandler } from "@jini-ai/http-kit/middleware";
export { createRunOwnerRegistry } from "@jini-ai/daemon/run-credentials";
export type { RunOwnerRegistry, RunScopedCredentials } from "@jini-ai/daemon/run-credentials";
export const AGENT_DAEMON_TOKEN_ENV_VAR = "TOVU_AGENT_DAEMON_TOKEN";
/** The server's tool RPC secret (ADR-070), separate from the daemon token. */
export const TOOL_EXEC_TOKEN_ENV_VAR = "TOVU_TOOL_EXEC_TOKEN";
export const RUN_PRINCIPAL_HEADER = "x-tovu-principal-id";
/** The daemon's local registrations shadow these same-named descriptors from the site. */
export const LOCAL_TOOL_IDS_HEADER = "x-tovu-local-tool-ids";
export const DELEGATED_TOOL_CALLS_PATH = "/api/delegated-tool-calls";
/** Jini's prefix for a connected tool server's tools. Named here because the slim daemon may not load
 * `@jini-ai/mcp/federation`, which alone exports it (ADR-070); a test keeps the two equal. */
export const FEDERATED_TOOL_ID_PREFIX = "mcp__";
/** The site's catalog narrowed to connected tool servers: small enough for a live run to poll. */
export const FEDERATED_TOOL_CATALOG_PATH = "/internal/tool-catalog-federated";
const RUN_SCOPED_ROUTES: readonly { method: string; path: RegExp }[] = [
  { method: "GET", path: /^\/api\/runs\/[^/]+$/ },
  { method: "POST", path: /^\/api\/runs\/[^/]+\/cancel$/ },
  { method: "GET", path: /^\/api\/tools\/[^/]+$/ },
  { method: "GET", path: new RegExp(`^${RUN_FEDERATED_TOOLS_PATH}$`) },
  { method: "GET", path: /^\/api\/components\/[^/]+$/ },
  { method: "GET", path: /^\/api\/active$/ },
  { method: "GET", path: /^\/api\/agents$/ },
  { method: "POST", path: /^\/api\/delegated-tool-calls$/ },
];


const crypto = createNodeCredentialCrypto({}, {});
const routes = createRouteAccessPolicy({ runPathPrefix: "/api/runs", delegatedToolCallsPath: DELEGATED_TOOL_CALLS_PATH,
  eventStreamSuffix: "/events", allowedRoutes: RUN_SCOPED_ROUTES }, {});
const daemonTokenHolder: NodeJS.ProcessEnv = {};
/** Keep the server's proxy capability in memory; custom env records retain their existing DI contract. */
export function ensureAgentDaemonToken({ env }: { env?: NodeJS.ProcessEnv }, optional = {}): string {
  if (env !== undefined && env !== process.env) return ensureDaemonToken({ env, envVarName: AGENT_DAEMON_TOKEN_ENV_VAR, crypto }, optional);
  return adoptAndEnsureDaemonSecret({ env: process.env, holder: daemonTokenHolder, envVarName: AGENT_DAEMON_TOKEN_ENV_VAR, crypto },
    { ...optional, readOperatorSecrets: startupSecretEnvironment });
}
/** Resolve this server's authority; an explicit scope never falls back to another scope's holder. */
export function currentAgentDaemonToken({ env = process.env }: { env?: NodeJS.ProcessEnv }, _optional: Record<string, never> = {}): string | undefined {
  return env[AGENT_DAEMON_TOKEN_ENV_VAR] ?? (env === process.env ? daemonTokenHolder[AGENT_DAEMON_TOKEN_ENV_VAR] : undefined);
}
// Module memory, never `process.env`: every `...process.env` child (plugin hosts, the import fork,
// CLI agents) would otherwise inherit it. The daemon receives it only over private startup/control IPC.
const toolExecTokenHolder: NodeJS.ProcessEnv = {};
/**
 * Mints the per-boot tool RPC token once, adopting (and removing from `env`) an operator-set value.
 * @returns The token, the same for the life of this process.
 */
export function ensureToolExecToken({ env = process.env, holder = toolExecTokenHolder }: { env?: NodeJS.ProcessEnv; holder?: NodeJS.ProcessEnv }, optional = {}): string {
  // Jini owns adopt-then-delete-then-ensure; Tovu injects its secret-file resolver.
  return adoptAndEnsureDaemonSecret({ env, holder, envVarName: TOOL_EXEC_TOKEN_ENV_VAR, crypto }, { ...optional, readOperatorSecrets: startupSecretEnvironment });
}
/** The minted tool RPC token, or `undefined` before {@link ensureToolExecToken} ran. */
export function currentToolExecToken(_required = {}, _optional = {}): string | undefined {
  return toolExecTokenHolder[TOOL_EXEC_TOKEN_ENV_VAR];
}
/**
 * Mounts the daemon's attachment lookup (the server's chat-attachment tools read the daemon-owned
 * store through it) behind its own full-daemon-token gate, so the gate does not depend on what the daemon mounts later (the route reads its own 64 KB body). Run-scoped credentials are refused.
 */
export function registerDaemonAttachmentLookup({ app, store, host, mountRoutes }: { app: Pick<Express, "post">; store: AttachmentLookup; host: DaemonRouteHost; mountRoutes: (required: { routes: readonly ServerRoute[] }) => void },
  { env = process.env }: { env?: NodeJS.ProcessEnv } = {}): void {
  // The gate is one Express layer for this method and path, mounted just ahead of the route list, so it answers (or lets the request on) before the route reads its body.
  app.post(ATTACHMENT_LOOKUP_ROUTE_PATH, requireAgentDaemonToken({ env }, {}));
  mountRoutes({ routes: attachmentLookupRoutes({ store, host }) });
}
interface AgentDaemonTokenGateOptions {
  env?: NodeJS.ProcessEnv; exemptPaths?: readonly string[]; runScopedCallers?: RunScopedCallerResolver; validateDelegatedRunId?: boolean;
}
export function requireAgentDaemonToken(required: AgentDaemonTokenGateOptions, optional = {}) {
  const { env = process.env, exemptPaths, runScopedCallers, validateDelegatedRunId } = required;
  return createDaemonAuthMiddleware({ authorizationHeaderName: "authorization",
    authorize: ({ request }, gateOptions) => authorizeDaemonRequest({ request,
      env: env === process.env ? { [AGENT_DAEMON_TOKEN_ENV_VAR]: currentAgentDaemonToken({}, {}) } : env,
      envVarName: AGENT_DAEMON_TOKEN_ENV_VAR, principalHeaderName: RUN_PRINCIPAL_HEADER,
      authorizationHeaderName: "authorization", crypto, routes }, { ...gateOptions,
      ...(exemptPaths ? { exemptPaths } : {}), ...(runScopedCallers ? { runScopedCallers } : {}) }) },
    { ...optional, ...(validateDelegatedRunId === undefined ? {} : { validateDelegatedRunId }) });
}
export function requireRunOwnership({ registry, lifecycle }: { registry: RunOwnerRegistry; lifecycle: Pick<RunLifecycle, "get"> }, optional = {}) {
  return createRunOwnershipMiddleware({ principalHeaderName: RUN_PRINCIPAL_HEADER,
    isEventStream: ({ path }) => path.endsWith("/events"),
    authorize: (input) => authorizeRunOwnership({ ...input, principalHeaderName: RUN_PRINCIPAL_HEADER, registry,
      runExists: async ({ runId }) => (await lifecycle.get({ runId })) !== undefined }, {}) }, optional);
}
export function createOwnedRunListHandler({ lifecycle, registry }: { lifecycle: RunLifecycle; registry: RunOwnerRegistry }, optional = {}) {
  return createDaemonOwnedRunListHandler({ principalHeaderName: RUN_PRINCIPAL_HEADER,
    listRuns: (required, options) => lifecycle.list(required, options),
    filterOwnedRuns: (input) => listOwnedRuns({ ...input, registry, principalHeaderName: RUN_PRINCIPAL_HEADER }, {}) }, optional);
}
export function createRunScopedCredentials(required: { principalOfLiveRun: (required: { runId: string }) => string | undefined }, optional = {}) {
  return createDaemonRunCredentials({ ...required, crypto }, optional);
}
