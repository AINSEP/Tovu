import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { authenticatedAdminRequest, request } from "@/lib/admin-http/request";
import { createDeploymentApi } from "@jini-ai/admin/deployment/api/deployment-api";

/**
 * @file The admin's deployment bindings: `@jini-ai/admin`'s deployment API client bound once to this
 * host's authenticated requests and workspace.
 */

/** One app deploy the site asked a host for. "accepted" means the host took the request, not that
 * the app is live. */
export interface DeployHistoryRow {
  kind: string;
  target: string;
  projectName: string;
  url: string;
  status: string;
  publishedAt: string;
  triggeredBy: "admin_ui" | "agent_tool";
  deploymentId?: string;
}

/** The admin API calls of the deployment feature, over this host's requests. */
export const deploymentApi = {
  ...createDeploymentApi({ request, authenticatedRequest: authenticatedAdminRequest, workspaceId: WORKSPACE_ID }),
  listDeployHistory: () => request<{ deploys: DeployHistoryRow[] }>(`/api/admin/v1/workspaces/${WORKSPACE_ID}/system/deploy-history`),
};
