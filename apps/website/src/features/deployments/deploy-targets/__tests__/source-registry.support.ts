import { loadDeployTargetRegistryFromSource as loadSource } from '@jini-ai/devops/deploy/site/deploy-targets/registry';
import { defineExecutablePluginContribution, loadPluginContributionsFromSource,
  type TrustedPluginPackage } from '../../../agent-plugins/lifecycle.js';

/** Direct source access for fixtures, with the bundled loader's contained-import policy. */
export function loadDeployTargetRegistryFromSource(plugin: TrustedPluginPackage, _optional = {}) {
  return loadSource({ plugin, loadPluginContributionsFromSource: ({ plugin, definition }) =>
    loadPluginContributionsFromSource({ plugin, definition: defineExecutablePluginContribution(definition) }) });
}
