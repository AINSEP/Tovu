import { createScreenshotCleanupClient } from "@jini-ai/admin/screens/storage/api/screenshot-cleanup-api";
import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { authenticatedAdminRequest } from "@/lib/admin-http/request";

/** The live client over this admin's `request` and workspace. */
/** The cleanup client supplies method and body alongside the path. The low-level
 * request helper only reads them from a separate RequestInit. */
export const screenshotCleanupClient = createScreenshotCleanupClient({
  request: ({ method = "POST", path, body }) => authenticatedAdminRequest({ method, path, body }),
  workspaceId: WORKSPACE_ID,
  path: ({ workspaceId }) => `/workspaces/${workspaceId}/storage/screenshots`,
}, {});
