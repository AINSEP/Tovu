import { type PluginCredentialCard } from "@jini-ai/core/contracts/credentials";
import { bundledAgentPluginsDir } from "./site-paths.js";
import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { type LoadPluginContributions, createTovuAgentPluginLifecycle, type TrustedPluginPackage } from "#src/features/agent-plugins/lifecycle";
import { createCredentialCardsContribution, mergePluginCredentialCards } from "@jini-ai/agent-plugins/connect";
import { parseDeployTargetsFile } from '@jini-ai/devops/deploy';
import { parseSourceControlProvidersFile } from "#src/features/source-control/provider-registry";
import { parseMailAdaptersFile } from "#src/features/agent-plugins/mail-adapter-registry";
import type { AgentPluginLayout } from "@jini-ai/core/contracts/headless/plugin-host";
import { readProviderPluginLink } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import type { LoadPluginCredentialCards } from "@jini-ai/agent-plugins/connect";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "#src/features/agent-plugins/identity-read-policy";
import type { OriginRegistryPort } from "@jini-ai/core/contracts/server/verified-origin";
import { withLoginCallbackUrl } from "./plugin-login-callback-url.js";


type ReadFile = (required: { plugin: TrustedPluginPackage; filename: string }, optional?: Record<string, never>) => Promise<string>;

type Warn = (message: string) => void;

function isApiCard({ card }: { card: PluginCredentialCard }, _options = {}): boolean {
  return card.saveKind === undefined || card.saveKind === 'api';
}

/** Read only descriptors contributed by the declaring package, through the lifecycle's contained port.
 * Missing or invalid descriptors grant no ownership; a parsed card may explicitly own its API label.
 * Cross-plugin label conflicts are refused by the existing merge. O(descriptors); no modules execute.
 */
async function ownsDestination({ plugin, card, readFile, warn }: { plugin: TrustedPluginPackage; card: PluginCredentialCard; readFile: ReadFile; warn: Warn }, _options = {}): Promise<boolean> {
  // A provider settings card writes only the provider plugin this agent plugin declares itself the face of.
  if (card.saveKind === 'provider-settings') return card.saveTarget !== undefined && card.saveTarget === await linkedProviderOf({ plugin, readFile, warn });
  const identities = await readOwnedIdentities({ plugin, readFile, warn });
  if (card.saveTarget !== undefined && !identities.has(card.saveTarget)) return false;
  if (isApiCard({ card }) && card.ownedApiLabel === card.label) return true;
  const identity = isApiCard({ card }) ? card.label : card.saveTarget ?? card.providerId;
  return identities.has(identity);
}

/** Bind active trusted contributions once; lookups remain fresh for activation changes.
 * Ownership checks and duplicate refusals cannot change a domain store. O(plugins + cards).
 */
export function createPluginCredentialCardsLoader({ agentPluginLayout, loadMailCards }: { agentPluginLayout: AgentPluginLayout; loadMailCards: LoadPluginCredentialCards }, options: { loadContributions?: LoadPluginContributions; readFile?: ReadFile; onRefusal?: (refusal: string) => void; loginCallbackOrigin?: OriginRegistryPort } = {}): LoadPluginCredentialCards {
  const warn = options.onRefusal ?? (message => console.warn(`[plugin-credential-cards] ${message}`));
  let lifecycle: ReturnType<typeof createTovuAgentPluginLifecycle> | undefined;
  // Tool catalogs can be built before a site is bound; only a lookup needs the fixed layout.
  const owner = () => lifecycle ??= createTovuAgentPluginLifecycle({ layout: agentPluginLayout }, { bundledSourceRoot: bundledAgentPluginsDir() });
  const readFile: ReadFile = options.readFile ?? (({ plugin, filename }) => owner().readTrustedPluginFile({ plugin, filename }));
  const credentialCards = createCredentialCardsContribution(TOVU_AGENT_PLUGIN_IDENTITY_READ);
  // Built per lookup: a sign-in provider's redirect URI names the workspace being asked about.
  const definitionFor = (workspaceId: string) => ({ ...credentialCards, load: async ({ plugin, descriptor }: Parameters<typeof credentialCards.load>[0]) => {
    if (!await ownsDestination({ plugin, card: descriptor, readFile, warn })) return `credential card '${descriptor.providerId}' from '${plugin.pluginId}' was refused: destination is not owned by this plugin`;
    const card = { ...descriptor, pluginId: plugin.pluginId };
    return options.loginCallbackOrigin ? withLoginCallbackUrl({ plugin, card, workspaceId, origin: options.loginCallbackOrigin, readFile, warn }) : card;
  } });
  return async workspaceId => {
    const mailCards = await loadMailCards(workspaceId);
    try {
      const loadContributions = options.loadContributions ?? owner().loadPluginContributions;
      const result = await loadContributions({ workspaceId, definition: definitionFor(workspaceId) }, { requireActive: true, orderByPluginId: true });
      for (const refusal of result.refusals) warn(refusal);
      return mergePluginCredentialCards({ mailCards, manifestCards: result.items }, { onRefusal: warn });
    } catch (error) {
      warn(`Optional manifest cards could not be loaded; retaining mail cards and domain defaults. Cause: ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`);
      return mailCards;
    }
  };
}

function warnIgnored({ plugin, filename, cause, warn }: { plugin: TrustedPluginPackage; filename: string; cause: string; warn: Warn }, _options = {}): void {
  warn(`'${filename}' from '${plugin.pluginId}' was ignored, so it grants no ownership: ${cause}`);
}

/** The provider plugin this agent plugin declares itself the face of (`identity.ts`), or undefined.
 *  An unreadable manifest grants nothing. */
async function linkedProviderOf({ plugin, readFile, warn }: { plugin: TrustedPluginPackage; readFile: ReadFile; warn: Warn }, _options = {}): Promise<string | undefined> {
  try { return readProviderPluginLink({ manifest: JSON.parse(await readFile({ plugin, filename: 'plugin.json' })) }, TOVU_AGENT_PLUGIN_IDENTITY_READ); }
  catch (error) {
    warnIgnored({ plugin, filename: 'plugin.json', cause: formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS), warn });
    return undefined;
  }
}

/** Actual descriptors grant identity ownership; display text alone never does. O(descriptors). */
async function readOwnedIdentities({ plugin, readFile, warn }: { plugin: TrustedPluginPackage; readFile: ReadFile; warn: Warn }, _options = {}): Promise<Set<string>> {
  const identities = new Set([plugin.pluginId]);
  const sources = [
    { filename: 'jini-deploy-targets.json', parse: parseDeployTargetsFile },
    { filename: 'jini-source-control.json', parse: ({ raw }: { raw: string }, _options = {}) => parseSourceControlProvidersFile({ raw }) },
    { filename: 'jini-mail-adapters.json', parse: parseMailAdaptersFile },
  ];
  for (const source of sources) {
    const parsed = await readIdentityDescriptor({ plugin, readFile, warn, ...source });
    if (!parsed?.ok) continue;
    for (const entry of parsed.descriptors) {
      identities.add(entry.id);
      if ('credentialLabel' in entry) identities.add(entry.credentialLabel);
    }
  }
  return identities;
}

type ParseIdentityDescriptor = typeof parseDeployTargetsFile | typeof parseSourceControlProvidersFile | typeof parseMailAdaptersFile;

async function readIdentityDescriptor({ plugin, filename, parse, readFile, warn }: {
  plugin: TrustedPluginPackage; filename: string; parse: ParseIdentityDescriptor; readFile: ReadFile; warn: Warn;
}, _options = {}): Promise<ReturnType<ParseIdentityDescriptor> | undefined> {
  let result: ReturnType<ParseIdentityDescriptor>;
  try {
    result = parse({ raw: await readFile({ plugin, filename }) });
  } catch (error) {
    // Missing or broken descriptors grant no ownership.
    // Most plugins ship only some of these files.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') warnIgnored({ plugin, filename, cause: formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS), warn });
    return undefined;
  }
  if (!result.ok) warnIgnored({ plugin, filename, cause: result.reason, warn });
  return result;
}
