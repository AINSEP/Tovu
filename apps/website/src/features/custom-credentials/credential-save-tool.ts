import { ToolInputError, type AgentToolDefinition, type ToolRegistration } from '@jini-ai/core';
import { createCredentialSaveTools } from '@jini-ai/agent-plugins/connect';
import { customCredentialToolMetadata } from '../../contracts/core/tool-metadata/index.js';
import { CREDENTIAL_SAVE_TOOL_ID } from '../../contracts/headless/index.js';
import { CUSTOM_CREDENTIAL_CATEGORIES } from '@jini-ai/core/contracts/site/core-custom-credential-categories';
const messages = { oauthRefusal: 'This plugin connects by browser sign-in. Use agent_plugin_connect with its pluginId.', description: 'Open a secure card to save a missing credential or rotate a named credential on request. The person types the API key, token or password in a masked card; it is sealed server-side and never enters chat or model input. This one call waits for submit, cancel, expiry or abandonment. ' +
    'Choose kind: api for any third-party API, such as a payments or email API, DNS registrar or hosting API; media-provider for image/video generation keys; source-control for git repository commit and backup tokens; publish-host for static site hosting or object storage credentials; agent-plugin-token for an installed plugin personal access token fallback after agent_plugin_connect could not start OAuth sign-in; provider-settings to show a provider plugin’s manifest settings card (target is the pluginId from provider_status); plugin-provider for a provider whose installed plugin ships its own key card, which asks for the key and required public connection fields and saves through that domain’s existing owner. Prefer a plugin-declared card whenever one covers the task. ' +
    'Examples: create an API credential with {kind:"api",label:"payments",baseUrl:"https://api.example.test",category:"general"}; rotate a saved API token with {kind:"api",target:"hosting-prod"} (target is the exact saved label, username is preserved); save an image generation key with {kind:"media-provider",target:"image-provider"}; connect repository backups with {kind:"source-control",target:"<repository provider id>",label:"default"}; save a hosting connection with {kind:"publish-host",target:"<storage provider id>",prefill:{bucket:"my-site",region:"us-east-1"}}; use a plugin token with {kind:"agent-plugin-token",target:"<plugin id>"}; open a plugin’s own key card with {kind:"plugin-provider",target:"<provider id>"}. ' +
    'Discover targets first with content_read.custom_credential, media_list_providers, source_control_get_capabilities or deployment_get_static_publish_capabilities. Set target to the provider id; API creation takes no target (only label/baseUrl/category hints), and API rotation targets the exact saved label. If exactly one credential card is already pending, use it instead of opening another. Choose the card or saved key whose usedFor covers the task; do not ask the person. usedFor is display text, not permission or verification. API creation accepts optional label/baseUrl/category/worksFor prefill; without target it creates a new row and refuses a duplicate label. Publish prefill accepts only provider-declared non-secret fields. Never supply a secret in any argument. ' +
    'Before opening any key card, explain which service and purpose it is for. Refuse to open a replacement-token card for a saved working credential unless the person explicitly asked to replace that key. When explicitly asked to show provider settings, open kind provider-settings; opening the card does not save anything until the person submits. Never open secret-entry cards during a read-only request or to answer what a token is. Read saved metadata and answer in words first. Account-management access may require a separate plugin connection; do not overwrite a working sending key to obtain broader access. ' +
    'Permissions stay per kind: custom-credentials.write, admin.integrations.manage (media/plugin), source-control.credentials.write, deployments.credentials.write, admin.plugins.enable (provider-settings). Results retain each kind’s safe save status and errors; only API creation returns created/credential. Saving a media key does not verify it or add adapter support. External MCP server config, user creation, database destinations and app environment secrets use their own action tools. Saving a project key on a card attaches it to this site. After success retry the original request once.' };
const credentialSave = createCredentialSaveTools({ metadata: customCredentialToolMetadata, toolId: CREDENTIAL_SAVE_TOOL_ID, categories: CUSTOM_CREDENTIAL_CATEGORIES, messages, catalogModule: 'features/custom-credentials/credential-save-tool.ts' });

// Keep the search purpose specific to the requested action and the full shared card contract available.
const purpose = "Save an API key, token or password, or rotate a workspace credential, through a secure human form.";
/** Publish the credential kinds whose adapters are bound by this host. */
function hostCredentialSaveTool({ tool }: { tool: AgentToolDefinition }, _optional = {}): AgentToolDefinition {
  const inputSchema = structuredClone(tool.inputSchema) as {
    properties: { kind: { enum: string[] }; target: { description: string } };
  };
  inputSchema.properties.kind.enum = inputSchema.properties.kind.enum.filter(kind => kind !== 'cli-provider-key');
  inputSchema.properties.target.description = inputSchema.properties.target.description.replace(', or "<cli id>/<provider id>" for a CLI provider key', '');
  const description = tool.description
    .replace('saving (or replacing) a provider API key for a chat CLI, ', '')
    .replace(" | 'cli-provider-key'", '')
    .replace(/ For 'cli-provider-key', target is [^.]+\. /, ' ')
    .replace('; cli-provider-key: target', '')
    .replace('unavailable provider settings, CLI provider keys or card authorization, an unknown CLI or provider (the message lists the valid targets)', 'unavailable provider settings or card authorization');
  return { ...tool, purpose, description, inputSchema };
}

/** The package's unknown-kind refusal lists every kind, so name only the ones bound here. */
function hostKindRefusal({ handler }: { handler: ToolRegistration['handler'] }, _optional = {}): ToolRegistration['handler'] {
  return async (ctx, options) => {
    try {
      return await handler(ctx, options);
    } catch (error) {
      if (!(error instanceof ToolInputError) || !error.message.startsWith('Unknown credential kind.')) throw error;
      throw new ToolInputError({ message: error.message.replace(', provider-settings or cli-provider-key.', ' or provider-settings.') }, { cause: error });
    }
  };
}

export const credentialSaveCatalog = credentialSave.credentialSaveCatalog.map(tool => hostCredentialSaveTool({ tool }));
export const credentialSaveDerivedRisk = credentialSave.credentialSaveDerivedRisk;
export const buildCredentialSaveRegistrations: typeof credentialSave.buildCredentialSaveRegistrations = (required, optional) =>
  credentialSave.buildCredentialSaveRegistrations(required, optional).map(registration => {
    const tool = credentialSaveCatalog.find(entry => entry.name === registration.descriptor.id);
    if (!tool?.inputSchema) throw new Error("Credential save has no host input contract.");
    return { ...registration, handler: hostKindRefusal({ handler: registration.handler }),
      descriptor: { ...registration.descriptor, purpose, description: tool.description, inputSchema: tool.inputSchema } };
  });
