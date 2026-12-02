import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { bindAgentPluginUpload } from "@jini-ai/agent-plugins/site/install-upload";
import { createHash } from "node:crypto";
import path from "node:path";
import { lstat } from "node:fs/promises";
import * as yauzl from "yauzl";
import { parseAgentPluginManifest } from "@jini-ai/agent-plugins/lifecycle";
import { readInstalledAgentPluginIdentity } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { createYauzlAgentPluginArchiveReader, type YauzlPort } from "@jini-ai/agent-plugins/lifecycle/yauzl";
import { assertOwnedPluginPath } from "./memory.js";
import { containAgentPluginStatePath, createTovuAgentPluginLifecycle, installAgentPlugin, listInstalledPlugins, maxAgentPluginInstallArchiveBytes, stageForRemoval, restoreStagedTrees, removeFrozenPackageTree } from "./lifecycle.js";
import { agentPluginActivations } from "./activation-effects.js";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "./identity-read-policy.js";

/** Host wiring for Jini's install-upload owner. The published yauzl adapter is shared with
 * plugin-runtime/host-binding.ts for site-plugin uploads. */
export const { installUploadedAgentPlugin, previewUploadedAgentPlugin } = bindAgentPluginUpload({
  archiveReader: () => createYauzlAgentPluginArchiveReader({ yauzl: yauzl as unknown as YauzlPort }),
  lifecycle: {
    installAgentPlugin, listInstalledPlugins, stageForRemoval, restoreStagedTrees, removeFrozenPackageTree,
    setAgentPluginActivation: agentPluginActivations.setAgentPluginActivation,
    isAgentPluginRecordedAsBundled: agentPluginActivations.isAgentPluginRecordedAsBundled,
    resolveAgentPluginActivation: agentPluginActivations.resolveAgentPluginActivation,
  },
  createLifecycle: createTovuAgentPluginLifecycle,
  assertOwnedPluginPath,
  contain: containAgentPluginStatePath,
  parseManifest: required => parseAgentPluginManifest(required, TOVU_AGENT_PLUGIN_IDENTITY_READ),
  readInstallIdentity: required => readInstalledAgentPluginIdentity(required, TOVU_AGENT_PLUGIN_IDENTITY_READ),
  sha256: archive => createHash("sha256").update(archive).digest("hex"),
  maxAgentPluginInstallArchiveBytes,
  path,
  lstat,
  warnCleanup: ({ pluginId, error }) => console.warn(`[agent-plugins] retired package cleanup pending for '${pluginId}' ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`),
});
