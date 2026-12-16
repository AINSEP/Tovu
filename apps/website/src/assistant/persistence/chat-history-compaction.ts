import { compactAttemptBases, compactChatEvents } from "@jini-ai/chat/store/runtime";
import { readEffectiveFailClosed, type SettingsRepoPort } from "@jini-ai/core/settings";
import { CHAT_HISTORY_COMPACTION_KEY, CHAT_HISTORY_COMPACTION_NAMESPACE } from "@tovu/contracts/assistant-chat-history-policy";
import type { ChatKernel } from "#src/platform/db/chat-kernel";

/** Ids per metadata page: small, so one batch holds a few large rows, never a burst of them. */
const COMPACTION_BATCH_SIZE = 25;

/** Whether the owner left "Compact chat history" on. Missing means on; a failed read means off,
 * so a broken ledger never rewrites chat rows. O(1), one setting read. */
export async function readChatHistoryCompactionEnabled(required: {
  settingsRepo: SettingsRepoPort; getEffective: typeof import("@jini-ai/core/settings").getEffective;
  settingsReady: Promise<void>; workspaceId: string; warn: (message: string) => void;
}, _optional = {}): Promise<boolean> {
  return readEffectiveFailClosed({
    settingsRepo: required.settingsRepo, getEffective: required.getEffective, settingsReady: required.settingsReady,
    namespace: CHAT_HISTORY_COMPACTION_NAMESPACE, key: CHAT_HISTORY_COMPACTION_KEY,
    scopeContext: { workspaceId: required.workspaceId },
    project: ({ setting }) => setting === null ? true : setting.value !== false,
    denied: () => false,
    deniedWarning: "[chat-history] Compact chat history setting unavailable; old chats are left as they are.",
    warn: required.warn,
  }, { readFailure: "deny" });
}

/** The one in-flight run per chat kernel, so a second start joins it instead of racing its rewrites. */
const running = new WeakMap<object, Promise<void>>();

/** Rewrite chats stored before Jini 0.7.25 into the compact form, once, in the background. Jini pages
 * by keyset and holds one row at a time; the small batch size and the deferral keep boot and memory flat.
 * Never throws: a failure is logged and the next boot retries (the rewrite is idempotent).
 * @returns Resolves when the run ends; a concurrent call returns the run already in flight.
 * @complexity O(rows) in batches of {@link COMPACTION_BATCH_SIZE}; peak memory is one row. */
export function runChatHistoryCompaction({ kernel, enabled, log }: {
  kernel: ChatKernel; enabled: () => Promise<boolean>; log: (message: string) => void;
}, { compactEvents = compactChatEvents, compactBases = compactAttemptBases }: {
  /** Test seam: the two Jini compactors. */
  compactEvents?: typeof compactChatEvents; compactBases?: typeof compactAttemptBases;
} = {}): Promise<void> {
  const current = running.get(kernel);
  if (current) return current;
  const run = (async () => {
    if (!(await enabled())) return;
    const batch = { batchSize: COMPACTION_BATCH_SIZE };
    const events = await compactEvents({ kernel }, batch);
    const bases = await compactBases({ kernel }, batch);
    if (events.rewritten + bases.rewritten > 0) log(`[chat-history] compacted ${events.rewritten} chat rows and ${bases.rewritten} attempt copies`);
  })().catch((error: unknown) => {
    log(`[chat-history] compaction stopped, it will retry next start: ${error instanceof Error ? error.name : "unknown error"}`);
  }).finally(() => { running.delete(kernel); });
  running.set(kernel, run);
  return run;
}

/** Boot hook for the owner process: queue one compaction behind the other background work and let
 * a closing store wait for it instead of closing the database under it.
 * @complexity O(1) to arm; the run itself is {@link runChatHistoryCompaction}. */
export function startChatHistoryCompaction({ kernel, enabled, defer, beforeStoreClose, log }: {
  kernel: ChatKernel; enabled: () => Promise<boolean>; log: (message: string) => void;
  defer?: (required: { start: () => void }, optional?: Record<string, never>) => void;
  beforeStoreClose: (required: { drain: () => Promise<void> }, optional?: Record<string, never>) => void;
}, optional: { compactEvents?: typeof compactChatEvents; compactBases?: typeof compactAttemptBases } = {}): void {
  let closing = false;
  let pending: Promise<void> = Promise.resolve();
  const start = (): void => {
    if (closing) return;
    pending = runChatHistoryCompaction({ kernel, enabled: async () => !closing && await enabled(), log }, optional);
  };
  beforeStoreClose({ drain: async () => { closing = true; await pending; } });
  if (defer) defer({ start });
  else start();
}
