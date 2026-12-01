/** Host binding for Jini's saved-MCP-connection chooser (`@jini-ai/admin/screens/settings/ExternalMcpSharedChoice`):
 *  the live port over the host's integrations client, and the bound hook `ExternalMcpSettingsPanel`
 *  passes as the chooser's required `useExternalMcpSharedChoiceHook` prop. */
import { useExternalMcpSharedChoice, type ExternalMcpSharedChoiceController, type ExternalMcpSharedChoicePort } from '@jini-ai/admin/screens/settings/ExternalMcpSharedChoice.hooks';
import { integrationsApi } from '@/features/integrations/integrations-host-ports';
import { toAdminApiError } from '../../lib/admin-http/request';

/** The live port. Each method resolves `integrationsApi`'s method at call time, so a suite's
 *  `vi.spyOn(integrationsApi, ...)` still reaches it. */
export const externalMcpSharedChoicePort: ExternalMcpSharedChoicePort = {
  listSharedMcpConnections: ({ serverId }, _optional = {}) => integrationsApi.listSharedMcpConnections({ serverId }).catch(error => toAdminApiError({ error })),
  useSharedMcpConnection: ({ serverId, credentialId }) => integrationsApi.useSharedMcpConnection({ serverId, credentialId }).catch(error => toAdminApiError({ error })),
  stopSharedMcpConnection: ({ serverId }, _optional = {}) => integrationsApi.stopSharedMcpConnection({ serverId }).catch(error => toAdminApiError({ error })),
  useLocalMcpConnection: ({ serverId }, _optional = {}) => integrationsApi.useLocalMcpConnection({ serverId }).catch(error => toAdminApiError({ error })),
};

/** `useExternalMcpSharedChoice` with the live port bound — pass as `useExternalMcpSharedChoiceHook`. */
export function useHostExternalMcpSharedChoice({ serverId, onChanged }: { serverId: string; onChanged: () => void }, _options = {}): ExternalMcpSharedChoiceController {
  return useExternalMcpSharedChoice({ serverId, onChanged, port: externalMcpSharedChoicePort });
}
