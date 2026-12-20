import { createChatMaintenanceForKernel, startChatExpirySweep as startSweep } from "@jini-ai/chat/store/runtime";
import { chatKernel, type ChatKernel } from "#src/platform/db/chat-kernel";
import type { SqliteConnectionSource } from "@jini-ai/db/kernel/sqlite";
import { awaitChatHistoryCompactionGate } from "./chat-history-compaction.js";

export type Maintenance = ReturnType<typeof createChatMaintenanceForKernel>;
const NOTHING_COMPACTED = { scanned: 0, rewritten: 0, skipped: 0, charsBefore: 0, charsAfter: 0 };

/** Jini's compaction pass, run only if the owner left "Compact chat history" on. Off, or a close before
 * settings load, compacts nothing, and Jini does not repeat the pass this process (a restart retries). */
export function gatedByHistorySetting({ maintenance, kernel }: { maintenance: Maintenance; kernel: ChatKernel }, _optional = {}): Maintenance {
  const compact = maintenance.compactFinishedRuns;
  if (!compact) return maintenance;
  return {
    ...maintenance,
    compactFinishedRuns: async (required, optional = {}) => {
      const enabled = await awaitChatHistoryCompactionGate({ kernel }, optional);
      if (!enabled || !(await enabled())) return NOTHING_COMPACTED;
      return compact(required, optional);
    },
  };
}

/** Maintenance authority stays at composition time; no owner-scoped store can sweep others.
 * `settingsGated` (the site composition) holds Jini's compaction pass until the owner's setting is admitted. */
export function startChatExpirySweep({ store, settingsGated = false }: { store: ChatKernel | SqliteConnectionSource; settingsGated?: boolean }, options: Parameters<typeof startSweep>[1] = {}): () => Promise<void> {
  const kernel = chatKernel({ store });
  const maintenance = createChatMaintenanceForKernel({ kernel });
  return startSweep({ maintenance: settingsGated ? gatedByHistorySetting({ maintenance, kernel }) : maintenance }, options);
}
