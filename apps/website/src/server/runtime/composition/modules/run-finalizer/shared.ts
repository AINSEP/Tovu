import { assistantRunFinalizerFor as sharedFinalizer, type AssistantRunFinalizer } from "@jini-ai/chat/server/run-finalizer";
import { finalizerOptions, type HostOptions } from "./options.js";

// The engine shares coordinators by ledger identity. Reuse the retry adapter for late port updates.
const sharedLedgers = new WeakMap<HostOptions["ledger"], HostOptions["ledger"]>();

/**
 * @file The one run finalizer of a chat ledger. Every composition module that needs the
 * finalizer asks here with its ledger, so the routes, the daemon proxy and the idle check all
 * reach the same coordinator.
 */
// Chat routes and the daemon proxy meet on the same ledger instance. Sharing this coordinator
// avoids a browser-triggered recovery creating an independent boot/finalization engine.
// Routes and the daemon proxy must share the ledger's coordinator, including late boot recovery ports.
export function assistantRunFinalizerFor(options: HostOptions, _optional = {}): AssistantRunFinalizer {
  /** Each late-bound port a later caller supplies replaces the shared coordinator's earlier one. */
  // An export app can construct the route module before serving composition opts into boot
  // recovery. Install its prior-daemon port on the same coordinator rather than freezing the
  // earlier export defaults or creating a second recovery engine.
  const engine = finalizerOptions(options);
  const ledger = sharedLedgers.get(options.ledger) ?? engine.ledger;
  sharedLedgers.set(options.ledger, ledger);
  return sharedFinalizer({ ...engine, ledger });
}
