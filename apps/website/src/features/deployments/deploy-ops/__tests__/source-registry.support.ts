import { loadDeployOpsRegistryFromSource as loadSource } from '@jini-ai/devops/deploy/site/deploy-ops/registry';
import { defineExecutablePluginContribution, loadPluginContributionsFromSource,
  type TrustedPluginPackage } from '../../../agent-plugins/lifecycle.js';

/** Same host contribution policy as the bundled loader; direct source access belongs to fixtures. */
export function loadDeployOpsRegistryFromSource(plugin: TrustedPluginPackage, _optional = {}) {
  return loadSource({ plugin, loadPluginContributionsFromSource: ({ plugin, definition, onReadError, importRefusalReason, importErrorReason }) =>
      loadPluginContributionsFromSource({ plugin, definition: defineExecutablePluginContribution(definition, { onReadError, importRefusalReason, importErrorReason }) }) });
}
