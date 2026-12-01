import { aiAssistantApi } from "../../features/ai-assistant/api/ai-assistant-api";
import { analyticsApi } from "../../integrations/jini-admin/analytics-module.hooks";
import { authApi } from "../../features/auth/api/auth-api";
import { collectionsApi } from "../../features/collections/collections-host-ports";
import { commentsHostPorts } from "@/integrations/jini-admin/comments-ports";
import { databaseApi } from "../../features/database/api/database-api";
import { deploymentApi } from "@/features/deployment/deployment-host-ports";
import { formsApi } from "../../features/forms/forms-host-ports";
import { fsFilesApi } from "../../features/fs-files/api/fs-files-api";
import { importExportApi } from "../../features/import-export/api/import-export-api";
import { integrationsApi } from "@/features/integrations/integrations-host-ports";
import { mailStatusApi } from "../../features/email/api/mail-status-api";
import { mediaApi } from "../../features/media/api/media-api";
import { membersApi } from "../../features/members/api/members-api";
import { menusApi } from "../../features/menus/menus-host-ports";
import { observabilityApi } from "../../features/observability/api/observability-api";
import { pagesApi } from "../../features/pages/api/pages-api";
import { pluginsApi } from "../../features/plugins/plugins-host-ports";
import { postsApi } from "../../features/posts/posts-host-ports";
import { providersApi } from "../../features/providers/providers-host-ports";
import { publishContentApi } from "../../features/publish-content/hooks/publish-content-dependencies.hooks";
import { recoveryApi } from "../../features/recovery/api/recovery-api";
import { rolesApi } from "../../features/roles/api/roles-api";
import { securityApi } from "@/features/security/security-host-ports";
import { settingsApi } from "../admin-http/settings-api";
import { sitesApi } from "../../features/sites/api/sites-api";
import { sourceControlApi } from "@/features/source-control/source-control-host-ports";
import { taxonomyApi } from "../../features/taxonomy/taxonomy-host-ports";
import { themesApi } from "../../features/themes/api/themes-api";
import { trashApi } from "../../features/trash/api/trash-api";
import { usersApi } from "../../features/users/api/users-api";
import { widgetsApi } from "../../features/widgets/widgets-host-ports";
import { workspaceHostPort } from "../../features/workspace/hooks/workspace-dependencies.hooks";

// This table characterized the Dashboard queue read; moderation and settings have their own suites.
const commentsApi = { listCommentsQueue: commentsHostPorts.commentsApi.listCommentsQueue };

/** Every admin API client object the request-shape table calls; a member must belong to exactly one. */
export const API_CLIENTS: Record<string, object> = { aiAssistantApi, analyticsApi, authApi, collectionsApi, commentsApi, databaseApi, deploymentApi, formsApi, fsFilesApi, importExportApi, integrationsApi, mailStatusApi, mediaApi, membersApi, menusApi, observabilityApi, pagesApi, pluginsApi, postsApi, providersApi, publishContentApi, recoveryApi, rolesApi, securityApi, settingsApi, sitesApi, sourceControlApi, taxonomyApi, themesApi, trashApi, usersApi, widgetsApi, workspaceHostPort };
