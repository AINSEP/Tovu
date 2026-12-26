import { withFollowUps } from "@jini-ai/cms/trash";
import { createTableTrashAdapter } from "@jini-ai/cms/trash/sql";
import { TRASH_TABLES } from "#src/features/trash/repo.sqlite";
import type { TrashDb } from "#src/features/trash/db-port";
import { WEBHOOK_TRASH_ENTRY } from "#src/features/webhooks/webhook-trash";

export function createWebhookTrashAdapter({ kernel }: { kernel: TrashDb }, _optional = {}) {
  const stampDisabled = ({ workspaceId, entityId, at }: { workspaceId: string; entityId: string; at: string | null }) =>
    kernel.run(db => db.updateTable("webhook_subscriptions").set({ disabled_at: at })
      .where("workspace_id", "=", workspaceId).where("id", "=", entityId).execute()).then(() => undefined);
  return withFollowUps({ adapter: createTableTrashAdapter({ entry: WEBHOOK_TRASH_ENTRY, kernel, tables: TRASH_TABLES }) }, {
    afterHide: stampDisabled,
    afterUnhide: input => stampDisabled({ ...input, at: null }),
  });
}
