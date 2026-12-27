import { createHash } from "node:crypto";
import { adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission,
  ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId, type ToolRegistration } from "@jini-ai/core";
import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";
import { isNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { resolveExternalMcpOAuthStatus } from "@jini-ai/mcp/federation/hosted";
import { EXTERNAL_MCP_MANAGE_PERMISSION as manage } from "@jini-ai/mcp/external/agent-tools";
import { buildServerLogsRegistrations, serverLogsDerivedRisk } from "@jini-ai/observability/server-logs/tool-registrations";
import type { ServerLogSourcePort } from "@jini-ai/observability/server-logs/read-server-logs";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import { operationsMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
import { toolMetadata as serverLogsMetadata } from "#src/contracts/core/tool-metadata/server-logs";
import { assistantDaemonStatus, restartVerifiedDaemon } from "../lifecycle/daemon-supervisor.js";
import { getReadinessSnapshot } from "../lifecycle/readiness-state.js";

type Base = Pick<AssistantToolRegistryDeps, "workspaceId" | "authorize">;
type Server = Pick<ExternalMcpServerRecord, "serverId" | "version" | "updatedAt" | "authMode" | "oauthStatus">;
type Access = Base & Pick<AssistantToolRegistryDeps, "externalMcpToolApprovalRepo"> & {
  externalMcpServerRepo: { listByWorkspaceId(id: string): Promise<Server[]> };
  externalMcpOAuth?: { disconnect(input: { serverId: string }): Promise<void> };
};
const text = { type: "string", minLength: 1 };
const catalogModule = "server/runtime/composition/admin-operations.ts";
export const accessRisk: DerivedRiskByToolId = new Map([["external_mcp_list_grants", "none"], ["external_mcp_revoke", "mutates-durable-state"]]);
const restartRisk: DerivedRiskByToolId = new Map([["system_restart_assistant_daemon", "mutates-durable-state"]]);
export const diagnosticsRisk: DerivedRiskByToolId = new Map([...serverLogsDerivedRisk, ...restartRisk]);

function revision(...fields: unknown[]) {
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

async function grants(deps: Access) {
  const { workspaceId } = deps;
  const rows = await deps.externalMcpServerRepo.listByWorkspaceId(workspaceId);
  const approvals = await deps.externalMcpToolApprovalRepo?.listByWorkspaceId(workspaceId) ?? [];
  return {
    servers: rows.filter(row => row.authMode === "oauth").map(({ serverId, version, updatedAt, oauthStatus }) => ({
      serverId, oauthStatus: resolveExternalMcpOAuthStatus({ oauthStatus }), revision: revision(workspaceId, serverId, version, updatedAt, oauthStatus),
    })),
    approvals: approvals.map(({ serverId, toolName, grantedAt, grantedByPrincipalId, fingerprint }) => ({
      serverId, toolName, grantedAt, grantedByPrincipalId,
      revision: revision(workspaceId, serverId, toolName, grantedAt, grantedByPrincipalId, fingerprint),
    })),
  };
}

const staleGrant = () => new ToolInputError({ message: "This grant changed or is gone. Read external_mcp_list_grants again." });

/** Disconnect OAuth for a server whose listed revision is still current. */
async function disconnectServer(deps: Access, { serverId, revision: expected, current }: {
  serverId: string; revision: unknown; current: Awaited<ReturnType<typeof grants>>;
}) {
  if (!current.servers.some(row => row.serverId === serverId && row.revision === expected)) throw staleGrant();
  if (!deps.externalMcpOAuth) throw new ToolInputError({ message: "OAuth is unavailable on this site. Check the connection settings." });
  await deps.externalMcpOAuth.disconnect({ serverId });
  return { disconnected: true, restartRequired: true };
}

/** Remove one Always allow approval whose listed revision is still current. */
async function revokeApproval(deps: Access, { serverId, toolName, revision: expected, current }: {
  serverId: string; toolName: string; revision: unknown; current: Awaited<ReturnType<typeof grants>>;
}) {
  if (!current.approvals.some(row => row.serverId === serverId && row.toolName === toolName && row.revision === expected)) throw staleGrant();
  if (!await deps.externalMcpToolApprovalRepo?.delete({ workspaceId: deps.workspaceId, serverId, toolName })) throw staleGrant();
  return { removed: true };
}

async function revoke(deps: Access, input: Record<string, unknown>) {
  const { action, serverId, toolName, revision } = input;
  if (typeof serverId !== "string" || !serverId || !revision) throw staleGrant();
  const current = await grants(deps);
  if (action === "disconnect" && toolName === undefined) return disconnectServer(deps, { serverId, revision, current });
  if (action !== "revoke" || typeof toolName !== "string" || !toolName) {
    throw new ToolInputError({ message: "Use disconnect for OAuth alone or revoke with the exact tool name for Always allow." });
  }
  return revokeApproval(deps, { serverId, toolName, revision, current });
}

const authorization = { permission: manage };
/** The grant tools' catalog, exported so contract tests compare registrations with it. */
export const externalMcpGrantsCatalog: AgentToolDefinition[] = [
  { name: "external_mcp_list_grants", sideEffects: "none", authorization,
    description: "List this site's OAuth server IDs and statuses and per-tool Always allow grants with revisions for external_mcp_revoke.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "external_mcp_revoke", sideEffects: "mutates-durable-state", authorization,
    inputExample: { action: "revoke", serverId: "docs", toolName: "list", revision: "revision-from-grants" },
    description: "Disconnect OAuth without removing a server (action disconnect, omit toolName), or revoke one Always allow approval (action revoke, supply toolName). Copy the corresponding revision from external_mcp_list_grants.",
    inputSchema: { type: "object", additionalProperties: false, required: ["action", "serverId", "revision"],
      properties: { action: { type: "string", enum: ["disconnect", "revoke"] }, serverId: text, revision: text, toolName: text } } },
];

export function buildAccessTools(deps: Access, _options = {}): ToolRegistration[] {
  const execute = async (principalId: string, input?: Record<string, unknown>) => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize(deps), principalId, workspaceId: deps.workspaceId, permission: manage },
      { entityType: "integration", ...(typeof input?.serverId === "string" ? { entityId: input.serverId } : {}) });
    try {
      return await (input ? revoke(deps, input) : grants(deps));
    } catch (error) {
      if (error instanceof ToolInputError) throw error;
      throw new ToolInputError({ message: "Could not access the site's MCP grants. Check the connection settings and read the grants again." }, { cause: error });
    }
  };
  return buildDomainRegistrations({ domain: "external-mcp-grants", catalogModule, metadata: operationsMetadata,
    derivedRisk: accessRisk, catalog: indexCatalogById({ catalog: externalMcpGrantsCatalog }), handlers: {
      external_mcp_list_grants: ctx => execute(ctx.principal.id),
      external_mcp_revoke: ctx => execute(ctx.principal.id, requireInputRecord({ input: ctx.input })),
    } });
}

/** The restart tool's catalog, exported so contract tests compare its registration with it. */
export const assistantDaemonRestartCatalog: AgentToolDefinition[] = [{
  name: "system_restart_assistant_daemon", sideEffects: "mutates-durable-state", authorization: { permission: "system.write" },
  inputExample: { revision: "revision-from-status", pid: 123 },
  description: "Restart the locally supervised assistant. Interrupts active runs. Copy revision and pid (if running) from system_read_server_logs with includeStatus true. Recheck status after reconnecting.",
  inputSchema: { type: "object", additionalProperties: false, required: ["revision"], properties: { revision: text, pid: { type: "integer" } } },
}];

/** What system_read_server_logs adds to Jini's entry so the restart tool can read pid and revision. */
export const SERVER_LOGS_STATUS_SUFFIX = " Set includeStatus to true for module health, telemetry export status and supervised daemon restart readiness, pid and revision.";

type Diagnostics = Base & Pick<AssistantToolRegistryDeps, "observabilityEnabled" | "observability" | "telemetryStatus"> & { serverLogs: ServerLogSourcePort };
async function status(deps: Diagnostics, principalId: string) {
  for (const entityType of ["boot-module", "observability", "assistant-daemon"]) {
    await requireToolPermission({ authorize: adaptLegacyAuthorize(deps), principalId, workspaceId: deps.workspaceId, permission: "system.read" }, { entityType });
  }
  try {
    return readStatus(deps);
  } catch (error) {
    throw new ToolInputError({ message: "Could not read module health or telemetry. Check the server logs and retry." }, { cause: error });
  }
}

function readStatus(deps: Diagnostics) {
  const snapshot = getReadinessSnapshot();
  const enabled = deps.observabilityEnabled?.() ?? (!!deps.observability && !isNoopObservabilityPort(deps.observability));
  const providers = deps.telemetryStatus?.({}).map(provider => ({
    providerId: provider.providerId,
    exportEnabled: "exportEnabled" in provider && typeof provider.exportEnabled === "boolean" ? provider.exportEnabled : undefined,
    lastExport: provider.lastExport && { outcome: provider.lastExport.outcome, at: provider.lastExport.at, statusCode: provider.lastExport.statusCode },
    lastShutdown: provider.lastShutdown && { outcome: provider.lastShutdown.outcome, at: provider.lastShutdown.at },
  }));
  return { ok: snapshot.ok, modules: snapshot.modules.map(({ name, criticality, lifecycle }) => ({ name, criticality, status: lifecycle.status })),
    telemetry: { enabled, serviceName: enabled ? "tovu" : null, providers }, daemon: assistantDaemonStatus() };
}

export function buildDiagnostics(deps: Diagnostics, _options = {}): ToolRegistration[] {
  const logs = buildServerLogsRegistrations(deps).map((tool): ToolRegistration => {
    const schema = tool.descriptor.inputSchema as { properties: Record<string, unknown> };
    return { ...tool, descriptor: { ...tool.descriptor, metadata: serverLogsMetadata.system_read_server_logs,
      description: tool.descriptor.description + SERVER_LOGS_STATUS_SUFFIX,
      inputSchema: { ...schema, properties: { ...schema.properties, includeStatus: { type: "boolean" } } } },
      handler: async (ctx, options) => {
        const { includeStatus, ...input } = requireInputRecord({ input: ctx.input });
        const result = await tool.handler({ ...ctx, input }, options);
        return includeStatus === true ? { ...result as object, ...await status(deps, ctx.principal.id) } : result;
      } };
  });
  return [...logs, ...buildDomainRegistrations({ domain: "system-server-logs", catalogModule, metadata: operationsMetadata,
    derivedRisk: restartRisk, catalog: indexCatalogById({ catalog: assistantDaemonRestartCatalog }), handlers: {
      system_restart_assistant_daemon: async ctx => {
        await requireToolPermission({ authorize: adaptLegacyAuthorize(deps), principalId: ctx.principal.id, workspaceId: deps.workspaceId, permission: "system.write" }, { entityType: "assistant-daemon" });
        const { revision, pid } = requireInputRecord({ input: ctx.input });
        if (typeof revision !== "string" || (pid !== undefined && typeof pid !== "number")) throw new ToolInputError({ message: "Read the current daemon revision and process ID first." });
        const result = await restartVerifiedDaemon({ revision, pid });
        if (result.error) throw new ToolInputError({ message: result.error });
        return result;
      },
    } })];
}
