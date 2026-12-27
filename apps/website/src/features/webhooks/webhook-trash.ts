import { RecordVersionConflictError } from "@jini-ai/core/optimistic-concurrency";
import type { TrashActor, TrashPort } from "@jini-ai/cms/trash";
import { WEBHOOK_TRASH_ENTRY, WEBHOOK_TRASH_TYPE } from "../../contracts/core/webhook-trash-entry.js";
import type { WebhookSubscriptionRepoPort } from "@jini-ai/integrations/webhooks";
import { WebhookSubscriptionNotFoundError } from "@jini-ai/integrations/webhooks/site/subscriptions";

// The Trash registry reads the same entry, so it lives in the shared contracts both features use.
export { WEBHOOK_TRASH_ENTRY, WEBHOOK_TRASH_TYPE };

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
