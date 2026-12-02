import { createRecoveryAgentToolCatalog } from "@jini-ai/db/recovery/agent-tools";

/** Host binding (K3): the catalog's guidance names this host's own backup tools, its `.tovu.zip`
 * export screen and its restore-point read tools, which the engine catalog cannot know. */
export const recoveryAgentToolCatalog = createRecoveryAgentToolCatalog({
  backupWorkflowGuidance: "For private full-site repository backups, call source_control_get_capabilities to discover installed hosts (including disabled ones), then site_backup_plan → site_backup_push. Portable .tovu.zip exports are available under Admin → Sites → Export.",
  restorePointIdSource: "content_read.backup_restore_point or content_read.database_restore_point",
}, { resolveDeepLinkCitation: "INV-04" });

/** Mirrors `apps/website/src/server/inbound/admin-http/routes/recovery/disclosure.ts`'s own `COVERED_CATEGORIES` constant exactly — that
 * route-local const is not exported, so this is a deliberate, disclosed duplication rather than a
 * reach into a route file's private state. Keep the two in sync if either changes. */
const RECOVERY_DISCLOSURE_COVERED_CATEGORIES = ["posts_pages", "plugin_table"] as const;

// Tool names, product routes and confirmation wording belong to Tovu, not the recovery engine.
export const recoveryToolHostCopy = {
  readPermission: "backup.read", restorePermission: "backup.restore",
  coveredCategories: RECOVERY_DISCLOSURE_COVERED_CATEGORIES,
  capabilityGuidance: {
    fullSiteBackup: {
      discoveryTool: "source_control_get_capabilities", planTool: "site_backup_plan", pushTool: "site_backup_push",
      guidance: "Discover installed source-control hosts, including disabled hosts, before choosing a private repository. Enable the chosen plugin and configure its connection through the secure card. Plan and review the private full-site backup before pushing; rendered static output commits are separate.",
    },
    portableExport: { href: "/admin/sites", guidance: "Admin → Sites → Export creates a portable .tovu.zip." },
  },
  dialog: {
    errorCode: "RECOVERY", title: "Restore the site's data?", restorePointLabel: "Restore point",
    warning:
      "Your current data will be replaced with this restore point. Anything changed since then is lost. " +
      "No restore point is taken first, so this can't be undone.",
    confirmLabel: "Replace current data",
  },
};
