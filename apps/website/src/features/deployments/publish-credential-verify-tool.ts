import { publishCredentialVerifyMetadata as metadata } from "#src/contracts/core/tool-metadata/index";
import {
  adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, refuseUnexpectedKeys, requireInputRecord, requireString, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type DerivedRiskByToolId, type ToolContributor, type ToolExecutionContext, type ToolRegistration,
} from "@jini-ai/core";
import type { StaticPublishToolDeps } from "./publish-tool-deps.js";
import { listPublishCredentials, type PublishCredentialReadDeps } from "./publish-credentials/store.js";
import { verifyPublishCredentialById } from "./static-publish/verify.js";

/**
 * @file The chat form of the publish key's "Verify" button. It answers only whether the host accepted
 * the saved key; the key itself is never part of the result.
 */

export type PublishCredentialVerifyToolDeps = Pick<
  StaticPublishToolDeps,
  "workspaceId" | "authorize" | "vendorCredentialSetRepo" | "siteAssistantSecretSealer" | "publishCredentialVerificationCache" | "observability" | "fetchFn"
> & Pick<PublishCredentialReadDeps, "loadDeployTargets"> & Pick<Parameters<typeof verifyPublishCredentialById>[0], "clock">;

const VERIFY = "deployment_verify_publish_credential";
const PERMISSION = "system.publish";

export const publishCredentialVerifyCatalog: readonly AgentToolDefinition[] = [
  { name: VERIFY, sideEffects: "mutates-durable-state", authorization: { permission: PERMISSION },
    description: "Check with the host that a saved publish key still works. Arguments: providerId (a host from deployment_get_static_publish_capabilities) and, when that host has several saved keys, label.",
    inputExample: { providerId: "example-host" },
    inputSchema: { type: "object", additionalProperties: false, required: ["providerId"], properties: {
      providerId: { type: "string", minLength: 1, maxLength: 200 }, label: { type: "string", minLength: 1, maxLength: 200 },
    } } },
];
export const publishCredentialVerifyRisk: DerivedRiskByToolId = new Map([[VERIFY, "mutates-durable-state"]]);

type SavedKey = Awaited<ReturnType<typeof listPublishCredentials>>[number];

/** The named key, else the host's default, else its only one. Ambiguity is returned to the model to ask about. */
function pickKey({ keys, providerId, label }: { keys: readonly SavedKey[]; providerId: string; label: string | undefined }, _optional = {}): SavedKey {
  const forHost = keys.filter(key => key.providerId === providerId && (label === undefined || key.label === label));
  const picked = forHost.find(key => key.defaultFor.includes(key.providerId)) ?? (forHost.length === 1 ? forHost[0] : undefined);
  if (picked) return picked;
  if (forHost.length === 0) throw new ToolInputError({ message: "No saved publish key matches that host and label. Add one on the publishing screen." });
  throw new ToolInputError({ message: `That host has several saved keys. Pass label as one of: ${forHost.map(key => key.label).join(", ")}.` });
}

async function verify({ deps, ctx }: { deps: PublishCredentialVerifyToolDeps; ctx: ToolExecutionContext }, _optional = {}) {
  const input = requireInputRecord({ input: ctx.input });
  refuseUnexpectedKeys({ input, allowed: ["providerId", "label"] });
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: PERMISSION }, { entityType: "site-publish" });
  const providerId = requireString({ input, key: "providerId" });
  const label = input.label === undefined ? undefined : requireString({ input, key: "label" });
  const read = { repo: deps.vendorCredentialSetRepo, sealer: deps.siteAssistantSecretSealer, loadDeployTargets: deps.loadDeployTargets };
  const key = pickKey({ keys: await listPublishCredentials(read, { workspaceId: deps.workspaceId }), providerId, label });
  ctx.signal.throwIfAborted();
  const verification = await verifyPublishCredentialById(
    { ...read, cache: deps.publishCredentialVerificationCache, clock: deps.clock,
      ...(deps.observability ? { observability: deps.observability } : {}), ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) },
    { workspaceId: deps.workspaceId, id: key.id },
    // The error's class only: its message can carry the provider account login.
    { onHealError: error => console.warn(`[publish-credentials] account-label heal skipped: ${error instanceof Error ? error.constructor.name : "non-Error from account-label update"}`) },
  );
  if (!verification) throw new ToolInputError({ message: "That publish key is no longer saved." });
  return { providerId, label: key.label, ...verification };
}

export function buildPublishCredentialVerifyRegistrations(deps: PublishCredentialVerifyToolDeps, _optional = {}): ToolRegistration[] {
  return buildDomainRegistrations({
    domain: "publish-credential-verify", catalogModule: "features/deployments/publish-credential-verify-tool.ts", metadata,
    catalog: indexCatalogById({ catalog: publishCredentialVerifyCatalog }), derivedRisk: publishCredentialVerifyRisk,
    handlers: { [VERIFY]: ctx => verify({ deps, ctx }) },
  });
}

export function contributePublishCredentialVerifyTools(_required: Record<string, never> = {}, _optional = {}): ToolContributor<PublishCredentialVerifyToolDeps, unknown> {
  return { domain: "publish-credential-verify", build: deps => buildPublishCredentialVerifyRegistrations(deps), risk: publishCredentialVerifyRisk };
}
