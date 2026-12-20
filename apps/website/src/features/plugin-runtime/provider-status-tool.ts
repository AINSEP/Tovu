import { createProviderStatusTools } from '@jini-ai/agent-plugins/lifecycle/host-tools';
import { pluginRuntimeToolMetadata as toolMetadata } from '../../contracts/core/tool-metadata/index.js';
const authorization = { permission: 'admin.plugins.read' };
const messages = {
  description:
    "Inspect presence-only configuration status and manifest field requirements for installed provider plugins (analytics, error tracking, observability/tracing).\n" +
    "Use when: checking whether provider plugins are enabled, configured, missing required settings, unreadable, or quarantined, or discovering the settingsCard tool/input to open a provider's settings.\n" +
    "Don't use when: saving or editing a provider plugin's settings (use credential_save with kind 'provider-settings' instead) or listing non-provider site plugins (use content_read.plugin or plugins_list instead).\n" +
    "Arguments: pluginId — optional provider plugin id (e.g. from plugins_list) to inspect one plugin; omit to list all installed provider plugins.\n" +
    "Returns: Per-plugin status records with pluginId, enabled, configured, missing, store ('site'|'project'), usedByThisSite, keyId, usedBy, appliesAt ('now'|'restart'|'failed'), unreadable, quarantine, manifest fields (required, requiredUnless, requiredWhen, options, defaults, hints), and settingsCard; never returns secret values.\n" +
    "Side effects: None; read-only status inspection.\n" +
    "Fails when: authorization denies callers lacking " + authorization.permission + ", or throws ToolInputError if unexpected arguments are passed or pluginId matches no installed provider plugin.\n" +
    'Keywords: provider plugin status, analytics settings, missing plugin config. Example requests: "Which analytics or tracing plugins are configured?"; "Check what settings are missing for my error tracking plugin".',
  pluginIdDescription: "Optional provider plugin id, e.g. from plugins_list.",
  unknownPlugin: ({ pluginId }: { pluginId: unknown }) => `No installed provider plugin '${String(pluginId)}'. Call provider_status without pluginId, or plugins_list.`,
  unexpectedInput: "provider_status takes only an optional pluginId.",
};
export const { providerStatusAgentToolCatalog, providerStatusDerivedRisk, buildProviderStatusRegistrations } = createProviderStatusTools({ metadata: toolMetadata, authorization, messages, catalogModule: 'features/plugin-runtime/provider-status-tool.ts' });
