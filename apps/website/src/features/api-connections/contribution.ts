import { apiConnectionCallbackFieldRules } from './oauth-bindings.js';
import { loadDeclaredApiConnections as loadWithPorts } from '@jini-ai/integrations/api-connections/contribution';
import type { ClientNamespaceFor } from '@jini-ai/core/contracts/site/integrations-api-connections';
import { defineExecutablePluginContribution, type LoadPluginContributions } from '../agent-plugins/lifecycle.js';

/** This host's client-setting namespace: every plugin's client settings are named `TOVU_<PLUGIN>_OAUTH_<RUNTIME>_CLIENT_*`. */
const CLIENT_NAMESPACE = "TOVU_";

export function loadDeclaredApiConnections(
  required: { readonly workspaceId: string; readonly loadContributions: LoadPluginContributions },
  optional: { readonly clientNamespaceFor?: ClientNamespaceFor } = {},
) {
  return loadWithPorts({ workspaceId: required.workspaceId, clientNamespace: CLIENT_NAMESPACE,
    callbackFieldRules: apiConnectionCallbackFieldRules,
    loadContributions: ({ workspaceId, definition, onReadError }, options) => required.loadContributions({ workspaceId,
      definition: defineExecutablePluginContribution(definition, { onReadError }) }, options),
  }, optional);
}
