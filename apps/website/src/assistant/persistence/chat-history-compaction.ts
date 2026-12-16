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

/** Per chat kernel, the owner's "Compact chat history" reader. The expiry sweep starts while the store
 * opens, before settings exist, so it waits on this and composition fills it in once the ledger is up. */
const gates = new WeakMap<object, { promise: Promise<() => Promise<boolean>>; admit: (enabled: () => Promise<boolean>) => void }>();

function gateFor({ kernel }: { kernel: object }, _optional = {}) {
  let gate = gates.get(kernel);
  if (!gate) {
    let admit!: (enabled: () => Promise<boolean>) => void;
    gate = { promise: new Promise(resolve => { admit = resolve; }), admit };
    gates.set(kernel, gate);
  }
  return gate;
}

/** Composition hands the setting reader to the sweep's compaction pass (Jini compacts once per process).
 * @complexity O(1). */
export function admitChatHistoryCompaction({ kernel, enabled }: { kernel: object; enabled: () => Promise<boolean> }, _optional = {}): void {
  gateFor({ kernel }).admit(enabled);
}

/** The reader once composition admits it; `undefined` if `signal` aborts first (the store is closing),
 * so a sweep stopped before settings came up never hangs the close. @complexity O(1). */
export function awaitChatHistoryCompactionGate({ kernel }: { kernel: object }, { signal }: { signal?: AbortSignal } = {}): Promise<(() => Promise<boolean>) | undefined> {
  const waiting = gateFor({ kernel }).promise;
  if (!signal) return waiting;
  if (signal.aborted) return Promise.resolve(undefined);
  return Promise.race([waiting, new Promise<undefined>(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true }))]);
}
