import { createHash } from "node:crypto";
import { adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission,
  ToolInputError, type DerivedRiskByToolId, type ToolRegistration } from "@jini-ai/core";
import type { ExternalMcpServerRecord } from "@jini-ai/core/contracts/hosted-mcp";
import { isNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { resolveExternalMcpOAuthStatus } from "@jini-ai/mcp/federation/hosted";
import { EXTERNAL_MCP_MANAGE_PERMISSION as manage } from "@jini-ai/mcp/external/agent-tools";
import { buildServerLogsRegistrations, serverLogsDerivedRisk } from "@jini-ai/diagnostics/server-logs/tool-registrations";
import type { ServerLogSourcePort } from "@jini-ai/diagnostics/server-logs/read-server-logs";
import type { AssistantToolRegistryDeps } from "#src/assistant/tool-registrations";
import { operationsMetadata } from "#src/contracts/core/tool-metadata/admin-parity";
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

async function revoke(deps: Access, input: Record<string, unknown>) {
  const { action, serverId, toolName } = input;
  const stale = new ToolInputError({ message: "This grant changed or is gone. Read external_mcp_list_grants again." });
  if (typeof serverId !== "string" || !serverId || !input.revision) throw stale;
  const current = await grants(deps);
  if (action === "disconnect" && toolName === undefined) {
    if (!current.servers.some(row => row.serverId === serverId && row.revision === input.revision)) throw stale;
    if (!deps.externalMcpOAuth) throw new ToolInputError({ message: "OAuth is unavailable on this site. Check the connection settings." });
    await deps.externalMcpOAuth.disconnect({ serverId });
    return { disconnected: true, restartRequired: true };
  }
  if (action !== "revoke" || typeof toolName !== "string" || !toolName) {
    throw new ToolInputError({ message: "Use disconnect for OAuth alone or revoke with the exact tool name for Always allow." });
  }
  if (!current.approvals.some(row => row.serverId === serverId && row.toolName === toolName && row.revision === input.revision)) throw stale;
  if (!await deps.externalMcpToolApprovalRepo?.delete({ workspaceId: deps.workspaceId, serverId, toolName })) throw stale;
  return { removed: true };
}

export function buildAccessTools(deps: Access, _options = {}): ToolRegistration[] {
  const authorization = { permission: manage };
  const execute = async (principalId: string, input?: Record<string, unknown>) => {
    await requireToolPermission({ authorize: adaptLegacyAuthorize(deps), principalId, workspaceId: deps.workspaceId, permission: manage },
      { entityType: "integration", ...(typeof input?.serverId === "string" ? { entityId: input.serverId } : {}) });
    try {
      return await (input ? revoke(deps, input) : grants(deps));
    } catch (error) {
      if (error instanceof ToolInputError) throw error;
      throw new ToolInputError({ message: "Could not access the site's MCP grants. Check the connection settings and read the grants again." });
    }
  };
  return buildDomainRegistrations({ domain: "external-mcp-grants", catalogModule, metadata: operationsMetadata,
    derivedRisk: accessRisk, catalog: indexCatalogById({ catalog: [
      { name: "external_mcp_list_grants", sideEffects: "none", authorization,
        description:
          "List this site's OAuth-authenticated external MCP server statuses and per-tool 'Always allow' approval grants along with their optimistic-concurrency revisions.\n" +
          "Use when: reviewing connected OAuth MCP servers or standing 'Always allow' tool grants, or obtaining the exact revision needed before calling external_mcp_revoke.\n" +
          "Don't use when: disconnecting OAuth or revoking an approval (use external_mcp_revoke instead) or listing all configured external MCP servers including non-OAuth ones (use external_mcp_list instead).\n" +
          "Arguments: Takes no arguments; pass an empty object {}.\n" +
          "Returns: { servers: [{ serverId, oauthStatus, revision }], approvals: [{ serverId, toolName, grantedAt, grantedByPrincipalId, revision }] }; copy revision into external_mcp_revoke.\n" +
          "Side effects: None; read-only query of the workspace's external MCP server and tool-approval repositories.\n" +
          "Fails when: authorization denies callers lacking admin.integrations.manage, or throws ToolInputError if reading the site's MCP grants fails.\n" +
          'Keywords: MCP grants, always allow approvals, OAuth connections. Example requests: "Show all Always allow permissions for external MCP tools"; "List my connected OAuth MCP servers".',
        inputSchema: { type: "object", additionalProperties: false, properties: {} } },
      { name: "external_mcp_revoke", sideEffects: "mutates-durable-state", authorization,
        inputExample: { action: "revoke", serverId: "docs", toolName: "list", revision: "revision-from-grants" },
        description:
          "Disconnect an external MCP server's OAuth authorization without deleting the server config, or revoke one per-tool 'Always allow' grant.\n" +
          "Use when: the administrator asks to disconnect OAuth for an external MCP server or remove a remembered 'Always allow' approval, after reading its current revision from external_mcp_list_grants.\n" +
          "Don't use when: only inspecting existing grants (use external_mcp_list_grants instead) or prompting the administrator to renew an expired sign-in (use external_mcp_reauth_prompt instead).\n" +
          "Arguments: action — 'disconnect' (OAuth disconnect; omit toolName) or 'revoke' (remove Always allow; requires exact toolName); serverId — server id from external_mcp_list_grants; revision — matching SHA-256 revision from external_mcp_list_grants; toolName — required only for action 'revoke'.\n" +
          "Returns: { disconnected: true, restartRequired: true } for action 'disconnect', or { removed: true } for action 'revoke'.\n" +
          "Side effects: Disconnects OAuth credentials for the server or deletes the stored tool-approval row; never deletes the external MCP server configuration row itself.\n" +
          "Fails when: authorization denies callers lacking admin.integrations.manage, or throws ToolInputError if serverId/revision is missing or stale, action/toolName combination is invalid, OAuth is unavailable on this site, or the grant was already removed.\n" +
          'Keywords: revoke MCP permission, disconnect OAuth, remove always allow. Example requests: "Revoke the Always allow approval for the docs list tool"; "Disconnect OAuth on my external MCP integration".',
        inputSchema: { type: "object", additionalProperties: false, required: ["action", "serverId", "revision"],
          properties: { action: { type: "string", enum: ["disconnect", "revoke"] }, serverId: text, revision: text, toolName: text } } },
    ] }), handlers: {
      external_mcp_list_grants: ctx => execute(ctx.principal.id),
      external_mcp_revoke: ctx => execute(ctx.principal.id, requireInputRecord({ input: ctx.input })),
    } });
}

type Diagnostics = Base & Pick<AssistantToolRegistryDeps, "observabilityEnabled" | "observability" | "telemetryStatus"> & { serverLogs: ServerLogSourcePort };
async function status(deps: Diagnostics, principalId: string) {
  for (const entityType of ["boot-module", "observability", "assistant-daemon"]) {
    await requireToolPermission({ authorize: adaptLegacyAuthorize(deps), principalId, workspaceId: deps.workspaceId, permission: "system.read" }, { entityType });
  }
  try {
    return readStatus(deps);
  } catch {
    throw new ToolInputError({ message: "Could not read module health or telemetry. Check the server logs and retry." });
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
    return { ...tool, descriptor: { ...tool.descriptor,
      description: tool.descriptor.description + " Set includeStatus to true for module health, telemetry export status and supervised daemon restart readiness, pid and revision.",
      inputSchema: { ...schema, properties: { ...schema.properties, includeStatus: { type: "boolean" } } } },
      handler: async (ctx, options) => {
        const { includeStatus, ...input } = requireInputRecord({ input: ctx.input });
        const result = await tool.handler({ ...ctx, input }, options);
        return includeStatus === true ? { ...result as object, ...await status(deps, ctx.principal.id) } : result;
      } };
  });
  return [...logs, ...buildDomainRegistrations({ domain: "system-server-logs", catalogModule, metadata: operationsMetadata,
    derivedRisk: restartRisk, catalog: indexCatalogById({ catalog: [{
      name: "system_restart_assistant_daemon", sideEffects: "mutates-durable-state", authorization: { permission: "system.write" },
      inputExample: { revision: "revision-from-status", pid: 123 },
      description:
        "Restart the locally supervised assistant daemon process after verifying its current status revision and optional PID.\n" +
        "Use when: the administrator asks to restart a stuck or misbehaving supervised assistant daemon after reading its revision and pid via system_read_server_logs with includeStatus: true.\n" +
        "Don't use when: only checking daemon health or logs (use system_read_server_logs with includeStatus: true instead) or restarting a full site server in Tovu Desktop (use site_power instead).\n" +
        "Arguments: revision — required non-empty status revision string from system_read_server_logs (includeStatus: true); pid — optional integer process id of the running daemon from that status.\n" +
        "Returns: The verified daemon restart result from restartVerifiedDaemon; recheck status after reconnecting.\n" +
        "Side effects: Restarts the supervised assistant daemon process and interrupts any active assistant runs; writes no site content.\n" +
        "Fails when: authorization denies callers lacking system.write, or throws ToolInputError if revision/pid types are invalid or restartVerifiedDaemon returns an error (such as stale revision, PID mismatch, or unsupervised daemon).\n" +
        'Keywords: restart daemon, reboot assistant, recover agent process. Example requests: "Restart the assistant daemon process"; "Reboot the local AI daemon because it is stuck".',
      inputSchema: { type: "object", additionalProperties: false, required: ["revision"], properties: { revision: text, pid: { type: "integer" } } },
    }] }), handlers: {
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
