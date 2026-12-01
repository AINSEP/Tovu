import path from "node:path";
import { deployConfigGenerators } from "#src/features/deployments/index";
import { findCandidateDestination } from "@jini-ai/devops/deploy/site/publish-candidate";
import { PUBLISH_CANDIDATE_ORIGIN_KEY } from "#src/features/publish-trust/candidate-policy";
import { COMMITTED_JSON_CODEC, createFileProvisioning, PUBLISH_TRUST_CONFIG_PATH } from "@jini-ai/cms/publish/trust/provisioning";
import { nodeProvisioningFileIo } from "@jini-ai/cms/publish/trust/provisioning.node-io";
import { resolveCommittedConfigRoot } from "#src/features/publish-trust/host-settings";

/** Resolve committed configuration once at each caller's existing composition point.
 * The order preserves which setup failure surfaces first in the dialog versus tool catalog.
 */
export function composePublishDestination(
  { sourceRoot, order }: { sourceRoot: () => string; order: "provisioning-first" | "candidates-first" },
  _optional: Record<string, never> = {},
) {
  const readPaths = (_required: Record<string, never>, _optional: Record<string, never> = {}) => deployConfigGenerators.readBundledDeployConfigCandidatePaths({ sourceRoot: sourceRoot() });
  const openProvisioning = ({ root }: { root: string }, _optional: Record<string, never> = {}) => createFileProvisioning({ io: nodeProvisioningFileIo, codec: COMMITTED_JSON_CODEC, path: path.join(root, PUBLISH_TRUST_CONFIG_PATH) });
  // The tool catalog reads bundled paths before resolving the checkout; the HTTP module does so after opening provisioning.
  const earlyPaths = order === "candidates-first" ? readPaths({}) : undefined;
  const root = resolveCommittedConfigRoot();
  const provisioning = order === "provisioning-first" ? openProvisioning({ root }) : undefined;
  const candidatePaths = earlyPaths ?? readPaths({});
  const findCandidate = () => findCandidateDestination({ io: nodeProvisioningFileIo, resolvePath: ({ relative }) => path.join(root, relative), publicOriginKey: PUBLISH_CANDIDATE_ORIGIN_KEY }, { candidatePaths });
  return { findCandidate, provisioning: provisioning ?? openProvisioning({ root }) };
}
