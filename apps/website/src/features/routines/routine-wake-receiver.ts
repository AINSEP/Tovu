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
import { installRoutineWakeReceiver as installJiniWakeReceiver } from "@jini-ai/daemon";
import { isRoutineReconcileMessage } from "@tovu/contracts/routines";

type JiniReceiver = Parameters<typeof installJiniWakeReceiver>;
/** The `process`-like parent channel (`process.on('message')`/`process.off('message')`). */
export type RoutineWakeChannel = NonNullable<JiniReceiver[0]["channel"]>;

/**
 * Jini's wake receiver bound to Tovu's private reconcile message.
 * @returns a dispose that removes the listener (a no-op when nothing was installed).
 * @complexity O(1) per message.
 */
export function installRoutineWakeReceiver(required: Omit<JiniReceiver[0], "matches">, optional: JiniReceiver[1] = {}): () => void {
  return installJiniWakeReceiver({ ...required, matches: isRoutineReconcileMessage }, optional);
}
