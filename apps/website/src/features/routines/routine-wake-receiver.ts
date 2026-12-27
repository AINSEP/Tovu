/**
 * @file The site child's half of the routine wake relay (P3-T1b.T). The desktop main process sends
 * `{ type: 'routines.reconcile', reason: 'wake' }` over the child's private `ipc` channel when the
 * machine resumes; this turns that one message into `reconcile({ reason: 'wake' }, {})`.
 *
 * Why it is installed only for a verified desktop-eligible serving boot: only that boot runs the
 * routine scheduler, so on any other boot the message has nothing to wake. The message is an
 * accelerator, never consent or ownership: the scheduler's lease still decides whether anything
 * fires, and a late timer classifies the catch-up if the message never arrives. No HTTP endpoint or
 * renderer bridge reaches this; the parent channel is the only input.
 */
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { errorMessageOf } from "@jini-ai/core/primitives";
import { isRoutineReconcileMessage } from "@tovu/contracts/routines";

/** The `process`-like parent channel (`process.on('message')`/`process.off('message')`). */
export interface RoutineWakeChannel {
  on: (event: "message", listener: (message: unknown) => void) => unknown;
  off: (event: "message", listener: (message: unknown) => void) => unknown;
}

type RoutineWakeReceiverLogEntry = Readonly<{ event: "routine-wake-reconcile-failed"; error: string }>;

/**
 * Listens on `channel` for the exact reconcile message and routes it to `reconcile`. A rejection
 * or synchronous throw is logged, never rethrown: an uncaught error in a `message` listener would
 * crash the serving site over a hint it can safely miss.
 * @param channel the parent channel; undefined when the child was not spawned with `ipc`.
 * @returns a dispose that removes the listener (a no-op when nothing was installed).
 * @complexity O(1) per message.
 */
export function installRoutineWakeReceiver(
  { channel, reconcile, eligible, log }: {
    channel: RoutineWakeChannel | undefined;
    reconcile: (input: { reason: "wake" }, optional: Record<string, never>) => Promise<unknown>;
    eligible: boolean;
    /** The serving site's diagnostic logger, injected (required) so a failure lands where the host logs. */
    log?: (entry: RoutineWakeReceiverLogEntry) => void;
  },
  { onError }: { onError?: (required: { error: unknown }) => void } = {},
): () => void {
  if (!eligible || channel === undefined) return () => {};
  const onMessage = (message: unknown): void => {
    if (!isRoutineReconcileMessage({ value: message })) return;
    const fail = (error: unknown): void => {
      // A hint must never crash the serving child through its reporting callback.
      orFallbackSync({ work: () => {
        if (onError) onError({ error });
        else log?.({ event: "routine-wake-reconcile-failed", error: errorMessageOf({ error }) });
      }, fallback: undefined, step: "Report a routine wake failure" });
    };
    try {
      void reconcile({ reason: "wake" }, {}).catch(fail);
    } catch (error) {
      fail(error);
    }
  };
  channel.on("message", onMessage);
  return () => { channel.off("message", onMessage); };
}
