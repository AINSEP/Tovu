/** Live credential clients shared by Secrets, Deployment and other host screens. */
import { createHttpPublishCredentials, createHttpCustomCredentials, createHttpCredentialCopy } from '@jini-ai/admin/security/adapters/http';
import type { SecurityTransportPort } from '@jini-ai/admin/security';
import { WORKSPACE_ID } from '@jini-ai/admin/shell/lib/admin-http/config';
import { mediaTransport } from './media-ports';

/** The host's credential client under its own 11 method names, so Deployment and lib call sites keep
 * their shape; composed from the shared Jini publish, custom and Shared Keys clients.
 * @example createSecurityClient({ transport: mediaTransport });
 */
export function createSecurityClient({ transport }: { transport: SecurityTransportPort }, { workspaceId = WORKSPACE_ID }: { workspaceId?: string } = {}) {
  const workspacePath = `/workspaces/${workspaceId}`;
  return { ...createHttpPublishCredentials({ transport, workspacePath }), ...createHttpCredentialCopy({ transport, workspacePath }), ...createHttpCustomCredentials({ transport, workspacePath }) };
}
export const securityApi = createSecurityClient({ transport: mediaTransport });
