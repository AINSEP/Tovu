import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
import { isDaemonRunId } from "#src/contracts/core/assistant-run-events";
import { createChatRunLedger as createLedger } from "@jini-ai/chat/store/runtime";
import { chatKernel, type ChatKernel } from "#src/platform/db/chat-kernel";
import { redactAssistantReply } from "./reply-redaction.js";
import type { SqliteConnectionSource } from "@jini-ai/db/kernel/sqlite";
import type { ChatRunLedger } from "@jini-ai/chat/store/runtime";
export type { ChatRunLedger, RunSettlement, RunRef } from "@jini-ai/chat/store/runtime";
/** Adapt the shared run ledger and summarize only a newly committed terminal settlement.
 * Attribution lookup failure is diagnostic only and preserves the committed settlement result.
 * @complexity O(1) indexed reads/writes; event projection remains with the shared ledger.
 */
export function createChatRunLedger({ store }: { store: ChatKernel | SqliteConnectionSource }, { tracker }: { tracker?: Tracker } = {}): ChatRunLedger {
  // The ledger hands the same policy to its durable run store, so saved progress is scrubbed too.
  const ledger = createLedger({ kernel: chatKernel({ store }), isDaemonRunId }, { redactAssistantReply });
  return { ...ledger,
    async settle(required, optional) {
      const changed = await ledger.settle(required, optional);
      if (!changed || !tracker) return changed;
      const run = await ledger.durable?.find({ runId: required.runId }, {}).catch(error => {
        tracker.error({ error: new Error(`Run analytics attribution lookup could not complete. ${formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)}`) }, { context: { operation: "assistant.run.product-event" } });
        return null;
      });
      if (run?.principalId) void tracker.capture({ name: "assistant_run_finished", userId: run.principalId }, { properties: { chatSurface: "admin", logicalRunId: required.messageId, outcome: required.status, eventId: `assistant-finish:${required.messageId}` } });
      return changed;
    } };
}
