import {
  buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor,
} from "@jini-ai/core";
import type { LocalAccess } from "@tovu/contracts/local-access";
import { LOCAL_ACCESS_GET, LOCAL_ACCESS_SET, toolMetadata } from "#src/contracts/core/tool-metadata/local-access";

export interface LocalAccessToolHost {
  mode(): LocalAccess | undefined;
  set(required: { localAccess: LocalAccess }): Promise<{ localAccess: LocalAccess }>;
  isOwner(required: { principalId: string }): Promise<boolean>;
}

const authorization = { permission: "admin.assistant.use" };
/** Exported so contract tests compare the wired tools with their catalog entries. */
export const localAccessAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: LOCAL_ACCESS_GET, authorization, sideEffects: "none",
    description: "Read the local access mode shared by all sites owned by this Tovu Desktop instance.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: LOCAL_ACCESS_SET, authorization, sideEffects: "mutates-durable-state",
    description: "Switch local access for this Tovu Desktop instance. Open trusts same-machine callers. Locked requires Desktop and MCP credentials.",
    inputSchema: { type: "object", required: ["localAccess"], additionalProperties: false,
      properties: { localAccess: { type: "string", enum: ["open", "locked"] } } },
    inputExample: { localAccess: "locked" },
  },
];
const catalog = indexCatalogById<AgentToolDefinition>({ catalog: localAccessAgentToolCatalog });
const risk: DerivedRiskByToolId = new Map([[LOCAL_ACCESS_GET, "none"], [LOCAL_ACCESS_SET, "mutates-durable-state"]]);

/** Discovery is advisory. Both operator and assistant execution check the current owner again. */
export async function canManageLocalAccess({ host, principalId }: {
  host: LocalAccessToolHost | undefined; principalId: string;
}, _optional = {}): Promise<boolean> {
  return !!host && !!principalId && principalId !== "anonymous-visitor" && host.mode() !== undefined
    && await host.isOwner({ principalId });
}

async function invoke({ host, principalId, input, write }: {
  host: LocalAccessToolHost | undefined; principalId: string; input: unknown; write: boolean;
}) {
  if (!host || !await canManageLocalAccess({ host, principalId })) {
    throw new ToolInputError({ message: "Only the site owner in Tovu Desktop can manage local access." });
  }
  const current = host.mode();
  if (!current) throw new ToolInputError({ message: "Desktop is disconnected." });
  const fields = requireInputRecord({ input });
  refuseUnexpectedKeys({ input: fields, allowed: write ? ["localAccess"] : [] });
  if (!write) return { localAccess: current };
  const { localAccess } = fields;
  if (localAccess !== "open" && localAccess !== "locked") {
    throw new ToolInputError({ message: "Choose open or locked for localAccess." });
  }
  // An unchanged mode can still need reconciliation. Main serializes and deduplicates writes.
  const result = await host.set({ localAccess });
  return { localAccess: result.localAccess };
}

/** Evaluation sees the real descriptors. Without an owned host all calls fail closed. */
export function contributeLocalAccessTools({ host }: { host: LocalAccessToolHost | undefined }, _optional = {}): ToolContributor<unknown, unknown> {
  const domain = "local-access";
  return { domain, risk, build: () => buildDomainRegistrations({
    domain, catalogModule: "features/settings/local-access-tools.ts", catalog, derivedRisk: risk, metadata: toolMetadata,
    handlers: {
      [LOCAL_ACCESS_GET]: ctx => invoke({ host, principalId: ctx.principal.id, input: ctx.input, write: false }),
      [LOCAL_ACCESS_SET]: ctx => invoke({ host, principalId: ctx.principal.id, input: ctx.input, write: true }),
    },
  }) };
}
