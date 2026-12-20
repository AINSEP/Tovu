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
const catalog = indexCatalogById<AgentToolDefinition>({ catalog: [
  {
    name: LOCAL_ACCESS_GET, authorization, sideEffects: "none",
    description:
      "Read the current local access security mode ('open' or 'locked') shared by all sites owned by this Tovu Desktop instance.\n" +
      "Use when: the site owner asks whether Tovu Desktop currently allows open same-machine access or requires Desktop and MCP credentials.\n" +
      "Don't use when: changing the local access mode (use local_access_set instead) or reading general site settings (use content_read.setting or settings_get instead).\n" +
      "Arguments: Takes no arguments; pass an empty object {}.\n" +
      "Returns: { localAccess } set to 'open' or 'locked'.\n" +
      "Side effects: None; read-only check against the owning Tovu Desktop host.\n" +
      "Fails when: authorization denies callers lacking admin.assistant.use, or throws ToolInputError if the caller is not the Tovu Desktop site owner, Desktop is disconnected, or unexpected keys are passed.\n" +
      'Keywords: local access mode, desktop security, open or locked. Example requests: "Is local access currently open or locked in Tovu Desktop?"; "Check my desktop local access setting".',
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: LOCAL_ACCESS_SET, authorization, sideEffects: "mutates-durable-state",
    description:
      "Switch the Tovu Desktop local access security mode between 'open' (trusts same-machine callers) and 'locked' (requires Desktop and MCP credentials).\n" +
      "Use when: the site owner explicitly asks to lock down or open local same-machine access for their Tovu Desktop instance.\n" +
      "Don't use when: only checking the current local access mode (use local_access_get instead) or changing per-site settings (use settings_set instead).\n" +
      "Arguments: localAccess — required string, either 'open' or 'locked'.\n" +
      "Returns: { localAccess } confirming the applied mode ('open' or 'locked').\n" +
      "Side effects: Persists the desktop-wide local access mode across all sites owned by this Tovu Desktop instance; modifies no site content.\n" +
      "Fails when: authorization denies callers lacking admin.assistant.use, or throws ToolInputError if the caller is not the Tovu Desktop site owner, Desktop is disconnected, unexpected keys are passed, or localAccess is not 'open' or 'locked'.\n" +
      'Keywords: lock desktop access, switch local access, same-machine security. Example requests: "Lock down local access in Tovu Desktop"; "Switch my desktop local access mode to open".',
    inputSchema: { type: "object", required: ["localAccess"], additionalProperties: false,
      properties: { localAccess: { type: "string", enum: ["open", "locked"] } } },
    inputExample: { localAccess: "locked" },
  },
] });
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
