import { ToolInputError } from "@jini-ai/core";
import { createPublishContentFromTool } from "@jini-ai/cms/publish/content/publish-tool";
import { resolveRuntimeMode } from "#src/contracts/core/runtime-mode";
import { resolvePublishDestinationCredential } from "./destination-credential.js";
import { confirmPeerImport, executePeerImport } from "./peer-transport-binding.js";
import { planPublishToPeer } from "./push-plan.js";
import type { PublishContentToolDeps } from "./tool-deps.js";
import type { TovuPublishPorts } from "./tovu-publish-ports.js";
import { applyPublishCriteria, parsePublishContentToolInput, preparePublishConfirmation, PUBLISH_CONTENT_CAPABILITY, toPublishReportRows } from "./ui/index.js";

function parseSelection({ input }: { input: Record<string, unknown> }) {
  const criteria = parsePublishContentToolInput({ input });
  if (input.all !== undefined && typeof input.all !== "boolean") {
    throw new ToolInputError({ message: "'all' must be a boolean." });
  }
  if (!criteria.items?.length && !criteria.types?.length && input.all !== true) {
    throw new ToolInputError({ message: "Choose what to publish with items or types. Use all:true only when asked to publish everything pending." });
  }
  return criteria;
}

/**
 * @file Host binding for `@jini-ai/cms`'s autonomous `publishContentFromTool`: supplies this app's
 * runtime-mode resolver, its destination-credential resolution (sealed key or connected handshake,
 * with the deps this app names them), its bound plan builder and peer transport, its publish-dialog
 * policy, and the `admin.publish_content` capability id its criteria errors are prefixed with. The
 * selection, plan, confirm and execute logic lives in the package.
 */
export const publishContentFromTool = createPublishContentFromTool<PublishContentToolDeps, TovuPublishPorts>({
  host: {
    resolveRuntimeMode,
    resolveCredential: resolvePublishDestinationCredential,
    planPublishToPeer,
    peerTransport: { confirmPeerImport, executePeerImport },
    ui: { applyPublishCriteria, parsePublishContentToolInput: parseSelection, preparePublishConfirmation, toPublishReportRows },
    criteriaCapabilityId: PUBLISH_CONTENT_CAPABILITY.id,
  },
});
