import { toolMetadata } from '@jini-ai/core/tool-metadata/recovery';
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { refuseUnexpectedKeys } from "@jini-ai/core";
import type { GatewayDeps } from "../../contracts/core/gated-mutations/gateway.js";
import { confirm as gatewayConfirm, execute as gatewayExecute, plan as gatewayPlan } from "../../contracts/core/gated-mutations/gateway.js";
import type { DbOpsPort } from "@jini-ai/core/contracts/site/gated-mutations-ports";
import { acquireOperationLock, isOperationInFlight, releaseOperationLock } from "../../contracts/core/operation-lock.js";
import { humanConfirmedToolHandler } from "#src/contracts/core/human-confirm";
import { buildRestoreHooks, type BuildRestoreHooksInput } from "./gated-hooks.js";
import { toRecoveryResult } from "@jini-ai/db/recovery/restore-hooks";
import type { SiteStatusPort } from "@jini-ai/core/contracts/site/recovery-reconcile-interrupted-migration";
import { createRecoveryAgentToolCatalog } from "@jini-ai/db/recovery/agent-tools";
import { bindRecoveryTools, type RecoveryToolDeps as RecoveryReadDeps } from "@jini-ai/db/recovery/tool-registrations";

/** Host binding (K3): the catalog's guidance names this host's own backup tools, its `.tovu.zip`
 * export screen and its restore-point read tools, which the engine catalog cannot know. */
export const recoveryAgentToolCatalog = createRecoveryAgentToolCatalog({
  backupWorkflowGuidance: "For private full-site repository backups, call source_control_get_capabilities to discover installed hosts (including disabled ones), then site_backup_plan → site_backup_push. Portable .tovu.zip exports are available under Admin → Sites → Export.",
  restorePointIdSource: "content_read.backup_restore_point or content_read.database_restore_point",
}, { resolveDeepLinkCitation: "INV-04" });

/** The shared recovery readers plus the host's full restore operations and gateway. */
export interface RecoveryToolDeps extends RecoveryReadDeps, Pick<BuildRestoreHooksInput, "idGen" | "databaseLedgerRepo" | "migrationRunsRepo"> {
  dbOps: DbOpsPort;
  siteStatusRepo: SiteStatusPort;
  gatedMutations: { gatewayDeps: GatewayDeps };
}

/** Keep in sync with the private list in @jini-ai/cms/admin-http/routes/recovery/disclosure. */
const RECOVERY_DISCLOSURE_COVERED_CATEGORIES = ["posts_pages", "plugin_table"] as const;

export const { buildRecoveryRegistrations, contributeRecoveryTools } = bindRecoveryTools<RecoveryToolDeps>({
  catalog: recoveryAgentToolCatalog, metadata: toolMetadata, catalogModule: "@jini-ai/db/recovery/agent-tools.ts",
  readPermission: "backup.read", restorePermission: "backup.restore", coveredCategories: RECOVERY_DISCLOSURE_COVERED_CATEGORIES,
  capabilityGuidance: {
    fullSiteBackup: {
      discoveryTool: "source_control_get_capabilities", planTool: "site_backup_plan", pushTool: "site_backup_push",
      guidance: "Discover installed source-control hosts, including disabled hosts, before choosing a private repository. Enable the chosen plugin and configure its connection through the secure card. Plan and review the private full-site backup before pushing; rendered static output commits are separate.",
    },
    portableExport: { href: "/admin/sites", guidance: "Admin → Sites → Export creates a portable .tovu.zip." },
  },
  authorize: ({ deps: routeDeps, ctx, permission, entityType }) => requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission }, { entityType }),
  operationLock: { acquireOperationLock, releaseOperationLock }, isOperationInFlight,
  refuseUnexpectedKeys, buildRestoreHooks, gatewayPlan, gatewayConfirm, gatewayExecute, toRecoveryResult, humanConfirmedToolHandler,
  dialog: {
    errorCode: "RECOVERY", title: "Restore the site's data?", restorePointLabel: "Restore point",
    warning:
      "Your current data will be replaced with this restore point. Anything changed since then is lost. " +
      "No restore point is taken first, so this can't be undone.",
    confirmLabel: "Replace current data",
  },
});
