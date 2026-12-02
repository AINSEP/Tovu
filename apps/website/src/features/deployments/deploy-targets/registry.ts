import { loadDeployTargetRegistry as loadInstalled,
  loadBundledDeployTargetRegistry as loadBundled } from '@jini-ai/devops/deploy/site/deploy-targets/registry';
import { bundledContributionSources } from '../../agent-plugins/bundled-contribution-sources.js';
import { defineExecutablePluginContribution, loadPluginContributionsFromSource, type LoadPluginContributions } from '../../agent-plugins/lifecycle.js';

export const loadDeployTargetRegistry = (ctx: { workspaceId: string }, required: { loadContributions: LoadPluginContributions }) =>
  loadInstalled({ ...ctx, loadContributions: ({ definition, ...input }, options) =>
    required.loadContributions({ ...input, definition: defineExecutablePluginContribution(definition) }, options) });

export const loadBundledDeployTargetRegistry = (required: { sourceRoot: string }, _optional = {}) =>
  loadBundled({ ...required,
    bundledContributionSources,
    loadPluginContributionsFromSource: ({ plugin, definition }) =>
      loadPluginContributionsFromSource({ plugin, definition: defineExecutablePluginContribution(definition) }),
  });
