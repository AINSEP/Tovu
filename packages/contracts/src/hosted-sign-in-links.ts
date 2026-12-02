/** Shared hosted sign-in path recognition; URL admission remains caller-owned. */

export const API_CONNECTION_SIGN_IN_PATH = "/api/admin/v1/workspaces/:workspaceId/agent-plugins/connections/sign-in/:handoffId";
export const EXTERNAL_MCP_SIGN_IN_PATH = "/api/admin/v1/workspaces/:workspaceId/mcp-servers/:serverId/oauth/sign-in";

// Only these fixed templates feed the patterns; retain the exact segment/token checks and anchors.
const SIGN_IN_PATTERN = new RegExp(`^${API_CONNECTION_SIGN_IN_PATH.replace(":workspaceId", "[^/]+").replace(":handoffId", "[A-Za-z0-9_-]{43}")}$`);
const MCP_SIGN_IN_PATTERN = new RegExp(`^${EXTERNAL_MCP_SIGN_IN_PATH.replace(":workspaceId", "[^/]+").replace(":serverId", "[^/]+")}$`);

/** Recognizes only this host adapter's path; callers still own URL origin/scheme admission. */
export function isHostedSignInLinkPath(required: { readonly pathname: string }, _optional: Record<string, never> = {}): boolean {
  return SIGN_IN_PATTERN.test(required.pathname);
}

export function isHostedMcpSignInLinkPath(required: { readonly pathname: string }, _optional: Record<string, never> = {}): boolean {
  return MCP_SIGN_IN_PATTERN.test(required.pathname);
}
