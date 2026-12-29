import { assistantRunFinalizerFor as engineRunFinalizerFor } from "@jini-ai/chat/server/run-finalizer";

import type { AssistantRunFinalizer } from "./entry.js";
import { engineOptionsFor, type AssistantRunFinalizerOptions } from "./options.js";

/**
 * @file The one run finalizer of a chat ledger. Every composition module that needs the
 * finalizer asks here with its ledger, so the routes, the daemon proxy and the idle check all
 * reach the same coordinator. The engine keeps the first caller's options and installs the
 * late-bound ports (`recoveryDaemon`, `onBecameIdle`, `onAttemptEnded`, `admit`, `reporter`) a
 * later caller supplies: an export app can construct the route module before serving composition
 * opts into boot recovery, and its prior-daemon port must reach the same coordinator rather than
 * freeze the earlier export defaults or create a second recovery engine.
 */

export function assistantRunFinalizerFor(required: AssistantRunFinalizerOptions, _optional = {}): AssistantRunFinalizer {
  return engineRunFinalizerFor(engineOptionsFor(required), {});
}
