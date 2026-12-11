/** Shared hosted sign-in path recognition; URL admission remains caller-owned. */

export const API_CONNECTION_SIGN_IN_PATH = "/api/admin/v1/workspaces/:workspaceId/agent-plugins/connections/sign-in/:handoffId";
export const EXTERNAL_MCP_SIGN_IN_PATH = "/api/admin/v1/workspaces/:workspaceId/mcp-servers/:serverId/oauth/sign-in";

// Workspace ids are generated as UUID/id tokens and the shipped seed is `workspace-local`.
// Keep this segment cookie-Path-safe because the handoff uses the admitted pathname as Path.
const WORKSPACE_ID_SEGMENT = "[A-Za-z0-9_-]+";
// Only these fixed templates feed the patterns; retain the exact segment/token checks and anchors.
const SIGN_IN_PATTERN = new RegExp(`^${API_CONNECTION_SIGN_IN_PATH.replace(":workspaceId", WORKSPACE_ID_SEGMENT).replace(":handoffId", "[A-Za-z0-9_-]{43}")}$`);
const MCP_SIGN_IN_PATTERN = new RegExp(`^${EXTERNAL_MCP_SIGN_IN_PATH.replace(":workspaceId", WORKSPACE_ID_SEGMENT).replace(":serverId", "[^/]+")}$`);

/** Recognizes only this host adapter's path; callers still own URL origin/scheme admission. */
export function isHostedSignInLinkPath(required: { readonly pathname: string }, _optional: Record<string, never> = {}): boolean {
  return SIGN_IN_PATTERN.test(required.pathname);
}

export function isHostedMcpSignInLinkPath(required: { readonly pathname: string }, _optional: Record<string, never> = {}): boolean {
  return MCP_SIGN_IN_PATTERN.test(required.pathname);
}

/**
 * Desktop sign-in handoff (RFC 8252 style). A site tab in the desktop app hands every sign-in link to
 * the default browser, which has none of the app session's cookies. The app first asks the site, on its
 * own session, to mint a one-use, short-lived link (`POST` the mint path with `{ path }`); only that
 * link leaves the app. Opening it gives the browser a session cookie scoped to that one sign-in path.
 */
export const SIGN_IN_HANDOFF_MINT_PATH = "/api/admin/v1/sign-in-handoffs";
export const SIGN_IN_HANDOFF_PATH = "/api/sign-in-handoff/:token";
