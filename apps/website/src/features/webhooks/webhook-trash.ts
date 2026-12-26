import { RecordVersionConflictError } from "@jini-ai/core/optimistic-concurrency";
import type { TrashActor, TrashEntry, TrashPort } from "@jini-ai/cms/trash";
import type { WebhookSubscriptionRepoPort } from "@jini-ai/integrations/webhooks";
import { WebhookSubscriptionNotFoundError } from "@jini-ai/integrations/webhooks/site/subscriptions";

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

interface WebhookTrashDeps {
  trash: TrashPort;
  clock: { nowIso(): string };
  webhookSubscriptionRepo: WebhookSubscriptionRepoPort;
}

export async function trashWebhookSubscription(
  { deps, workspaceId, subscriptionId, actor }: {
    deps: WebhookTrashDeps; workspaceId: string; subscriptionId: string; actor: TrashActor;
  },
  { expectedVersion }: { expectedVersion?: number } = {},
) {
  const identity = { workspaceId, id: subscriptionId };
  const subscription = await deps.webhookSubscriptionRepo.findById(identity);
  if (!subscription) throw new WebhookSubscriptionNotFoundError({ message: `webhook subscription '${subscriptionId}' was not found` });
  const version = expectedVersion ?? subscription.version;
  const at = deps.clock.nowIso();
  const result = await deps.trash.trash({
    workspaceId, entityType: WEBHOOK_TRASH_TYPE, entityId: subscriptionId, actor,
    display: { title: subscription.label }, at, expectedVersion: version,
  });
  if (!result.ok) {
    // The refusal carries no version, so read the current basis for the caller's retry.
    const current = await deps.webhookSubscriptionRepo.findById(identity);
    throw new RecordVersionConflictError({ recordKind: "webhook subscription", recordId: subscriptionId,
      expectedVersion: version, currentVersion: current?.version ?? null });
  }
  if (result.noop) return { subscription };
  return {
    subscription: { ...subscription, status: "disabled" as const, disabledAt: at, updatedAt: at,
      version: result.version ?? subscription.version },
  };
}
