import { resolveBundledHostSignals } from '@jini-ai/agent-plugins/site/host-signals';
import { evaluateHostSignals, selectCoreHostSignalDeclaration } from '@tovu/contracts/host-signals';
import { bundledContributionSources } from './bundled-contribution-sources.js';
import { bundledAgentPluginsDir } from '#src/platform/site-dir/product-root';
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from './identity-read-policy.js';

/** Resolve current host facts inside the feature owner's fallback boundary, including discovery failures. */
export function resolveHostSignals({ env = process.env }: { env?: NodeJS.ProcessEnv } = {}, _options = {}) {
  return resolveBundledHostSignals({ env, sources: bundledContributionSources, evaluateHostSignals, selectCoreHostSignalDeclaration, get bundledSourceRoot() { return bundledAgentPluginsDir({}, { env }); } }, TOVU_AGENT_PLUGIN_IDENTITY_READ);
}
