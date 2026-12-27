import type { TrashEntry } from "@jini-ai/cms/trash";

/**
 * @file How the generic Trash stores a webhook subscription: its table, marker and display columns.
 * Webhooks moves a subscription to Trash and the Trash registry lists the type, so both read this
 * one entry.
 */

export const WEBHOOK_TRASH_TYPE = "webhook_subscription";

export const WEBHOOK_TRASH_ENTRY: TrashEntry = {
  entityType: WEBHOOK_TRASH_TYPE,
  label: "Webhook subscription",
  permission: "admin.integrations.manage",
  table: "webhook_subscriptions",
  idColumn: "id",
  workspaceColumn: "workspace_id",
  // Delivery only claims active subscriptions. Preserve the prior active or paused state on restore.
  marker: { kind: "status", column: "status", trashed: "disabled", restoreFallback: "paused" },
  versionColumn: "version",
  touchColumn: "updated_at",
  // The endpoint may contain user-supplied credentials. The label is enough for Trash display.
  display: { title: "webhook_subscriptions.label" },
};
