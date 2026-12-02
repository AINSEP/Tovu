import { createNodeSharedOAuthDisconnect } from '@jini-ai/integrations/api-connections/shared-oauth-disconnect';

export const { inspectSharedOAuthDisconnect, disconnectSharedOAuth } = createNodeSharedOAuthDisconnect({
  ownerWorkspaceId: 'project',
  copy: {
    changed: 'This saved connection or its site grants changed. Review the disconnect confirmation again.',
    revocationUnavailable: 'Provider revocation is not available in this owner window.',
  },
});
