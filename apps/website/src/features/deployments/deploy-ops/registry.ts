import { loadBundledDeployOpsRegistry as loadBundled,
  readBundledDeployOpsDescriptors as readBundled, loadDeployOpsRegistry as loadInstalled } from '@jini-ai/devops/deploy/site/deploy-ops/registry';
import { formatErrorForLog } from '@jini-ai/core';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { TOVU_ERROR_REDACTION_OPTIONS } from '@tovu/contracts/secret-redaction';
import { readFileSync } from 'node:fs';
import { bundledAgentPluginsDir } from '#src/platform/site-dir/index';
import { bundledContributionSources } from '../../agent-plugins/bundled-contribution-sources.js';
import { defineExecutablePluginContribution, type LoadPluginContributions, loadPluginContributionsFromSource, readTrustedPluginFile } from '../../agent-plugins/lifecycle.js';

export function loadBundledDeployOpsRegistry(required: { sourceRoot: string }, _optional = {}) {
  return loadBundled({ ...required,
    bundledContributionSources,
    loadPluginContributionsFromSource: ({ plugin, definition, onReadError, importRefusalReason, importErrorReason }) =>
      loadPluginContributionsFromSource({ plugin, definition: defineExecutablePluginContribution(definition, { onReadError, importRefusalReason, importErrorReason }) }),
  });
}

export function readBundledDeployOpsDescriptors(required: { sourceRoot: string }, _optional = {}) {
  return readBundled({ ...required, bundledContributionSources, readFileSync });
}

export function loadDeployOpsRegistry(ctx: { workspaceId: string }, required: { loadContributions: LoadPluginContributions },
  { reporter }: { reporter?: Pick<ErrorReporter, 'record'> } = {}) {
  return loadInstalled({ ...ctx, sourceRoot: bundledAgentPluginsDir(), bundledContributionSources, readTrustedPluginFile,
    loadContributions: ({ definition, onReadError, importRefusalReason, importErrorReason, ...input }, options) => required.loadContributions({ ...input,
      definition: defineExecutablePluginContribution(definition, { onReadError, importRefusalReason, importErrorReason }) }, options),
    warn: error => console.warn('[deploy-ops] deploy ops could not be loaded; installed plugin packages could not be read', formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)),
  }, reporter ? { reporter } : {});
}
