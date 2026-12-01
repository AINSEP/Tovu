import { WORKSPACE_ID } from "@jini-ai/admin/shell/lib/admin-http/config";
import { authenticatedAdminRequest, request } from "@/lib/admin-http/request";
import { createDeploymentApi } from "@jini-ai/admin/deployment/api/deployment-api";

/**
 * @file The admin's deployment bindings: `@jini-ai/admin`'s deployment API client bound once to this
 * host's authenticated requests and workspace.
 */

/** The admin API calls of the deployment feature, over this host's requests. */
export const deploymentApi = createDeploymentApi({ request, authenticatedRequest: authenticatedAdminRequest, workspaceId: WORKSPACE_ID });
