import { bindPermanentDeleteTools, type PermanentDeleteRuntimeDeps } from "@jini-ai/cms/trash/permanent/tool-registrations";
import { createPermanentDeleteAgentToolCatalog, createPermanentDeleteSpecs } from "@jini-ai/cms/trash/permanent/agent-tools";
import { approvalToolHandler } from "../../contracts/core/human-confirm.js";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, refuseUnexpectedKeys, refuseUnexpectedKeysPort, type AgentToolDefinition, type DerivedRiskByToolId, type ToolExecutionContext, type ToolRegistration } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import type { ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { mediaProviderDeleteMetadata } from "../../contracts/core/tool-metadata/admin-parity.js";
import { requireChatDeleteGrant } from "../../contracts/core/chat-delete-grant.js";
import type { MediaProviderDeletePorts } from "../media-generation/provider-card-host.js";
import { notConfirmedResult } from "@jini-ai/daemon/surface-exchanges/human-confirm";
import type { ForgetRemovedEntity } from "@jini-ai/cms/trash";
import type { StaticPublishToolDeps } from "#src/features/deployments/publish-tool-deps";

/** Host binding (K3): the custom-credential guidance names this host's own read tool, which the engine catalog cannot know. */
export const PERMANENT_DELETE_SPECS = createPermanentDeleteSpecs({ customCredentialIdSource: "content_read.custom_credential" });
export const permanentDeleteAgentToolCatalog = createPermanentDeleteAgentToolCatalog({ specs: PERMANENT_DELETE_SPECS });

/** Extra host ports read by the injected adapter, beyond the existing domains' deps slices. */
export interface PermanentDeleteHostDeps {
  forgetRemovedMedia: ForgetRemovedEntity;
  contentKernel?: import("#src/platform/db/content-kernel").ContentKernel;
  loadDeployTargets: NonNullable<StaticPublishToolDeps["loadDeployTargets"]>;
}


export type PermanentDeleteToolDeps = PermanentDeleteRuntimeDeps;

export const { buildPermanentDeleteRegistrations, contributePermanentDeleteTools } = bindPermanentDeleteTools({
  host: { specs: PERMANENT_DELETE_SPECS, catalog: permanentDeleteAgentToolCatalog, approvalToolHandler, notConfirmedResult, refuseUnexpectedKeys: refuseUnexpectedKeysPort },
});

// The admin media provider row uses the same integrations permission.
const MEDIA_PROVIDER_WRITE_PERMISSION = "admin.integrations.manage";
const DELETE_MEDIA_PROVIDER = "media_delete_provider_credential";
const mediaProviderDeleteTool: AgentToolDefinition = {
  name: DELETE_MEDIA_PROVIDER, sideEffects: "deletes-durable-state",
  authorization: { permission: MEDIA_PROVIDER_WRITE_PERMISSION },
  description:
    "Permanently delete a saved media generation provider credential from this site after chat-delete grant verification and human danger confirmation.\n" +
    "Use when: the administrator explicitly asks to remove a saved media provider API key (such as 'openai') listed by media_list_providers.\n" +
    "Don't use when: saving or rotating a media provider key (use credential_save with kind 'media-provider' instead) or listing configured media providers (use media_list_providers instead).\n" +
    "Arguments: providerId — required non-empty provider id (1–200 chars, e.g. 'openai') from media_list_providers.\n" +
    "Returns: { removed: true, providerId } after confirmation and deletion, or { removed: false, ... } if declined.\n" +
    "Side effects: Shows a danger confirmation card (errorCode PERMANENT_DELETE) and, on confirmation, permanently removes the saved credential row from this site; does not revoke the key at the external provider.\n" +
    "Fails when: denies callers lacking admin.integrations.manage, refuses when chat permanent-deletes policy withholds the grant, or throws ToolInputError on missing/invalid providerId, unexpected keys, or missing credential.\n" +
    'Keywords: delete media API key, remove image provider key, purge media credential. Example requests: "Permanently delete my saved OpenAI media provider key"; "Remove the image generation API credential from this site".',
  inputExample: { providerId: "openai" },
  inputSchema: { type: "object", additionalProperties: false, required: ["providerId"],
    properties: { providerId: { type: "string", minLength: 1, maxLength: 200 } } },
};
export const mediaProviderDeleteCatalog = [mediaProviderDeleteTool] as const;
export const mediaProviderDeleteRisk: DerivedRiskByToolId = new Map([[DELETE_MEDIA_PROVIDER, "deletes-durable-state"]]);

export function buildMediaProviderDeleteRegistrations(
  { deps, surfaces }: { deps: MediaProviderDeletePorts; surfaces: ChatDeleteSurfaceDeps },
  _optional = {},
): ToolRegistration[] {
  const authorize = ({ ctx }: { ctx: ToolExecutionContext }) => requireToolPermission({
    authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId,
    principalId: ctx.principal.id, permission: MEDIA_PROVIDER_WRITE_PERMISSION,
  }, { entityType: "media" });
  const remove = approvalToolHandler({ surfaces,
    prepare: async ({ ctx }) => {
      const input = requireInputRecord({ input: ctx.input });
      refuseUnexpectedKeys({ input, allowed: ["providerId"] });
      const providerId = requireString({ input, key: "providerId" });
      await authorize({ ctx });
      await requireChatDeleteGrant({ surfaces, toolId: DELETE_MEDIA_PROVIDER, principalId: ctx.principal.id });
      return deps.prepareRemoval({ providerId });
    },
    describe: ({ prepared }) => ({ toolId: DELETE_MEDIA_PROVIDER, errorCode: "PERMANENT_DELETE",
      title: "Delete this media provider credential?", details: [{ label: "Provider", value: prepared.providerId }],
      warning: "The saved credential is deleted. The key itself can still be valid at its provider.",
      danger: true, confirmLabel: "Delete credential",
    }),
    run: async ({ ctx, prepared }) => {
      await authorize({ ctx });
      ctx.signal.throwIfAborted();
      await prepared.remove();
      return { removed: true, providerId: prepared.providerId };
    },
  }, { flag: "removed" });
  return buildDomainRegistrations({ domain: "media-provider-delete", catalogModule: "features/permanent-delete/tool-registrations.ts",
    catalog: indexCatalogById({ catalog: mediaProviderDeleteCatalog }), derivedRisk: mediaProviderDeleteRisk, metadata: mediaProviderDeleteMetadata,
    handlers: { [DELETE_MEDIA_PROVIDER]: remove },
  });
}
