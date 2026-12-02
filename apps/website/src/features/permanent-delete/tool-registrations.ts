import { bindPermanentDeleteTools, type PermanentDeleteRuntimeDeps } from "@jini-ai/cms/trash/permanent/tool-registrations";
import { createPermanentDeleteAgentToolCatalog, createPermanentDeleteSpecs } from "@jini-ai/cms/trash/permanent/agent-tools";
import { approvalToolHandler } from "../../contracts/core/human-confirm.js";
import { refuseUnexpectedKeysPort as refuseUnexpectedKeys } from "@jini-ai/core";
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
  host: { specs: PERMANENT_DELETE_SPECS, catalog: permanentDeleteAgentToolCatalog, approvalToolHandler, notConfirmedResult, refuseUnexpectedKeys },
});
