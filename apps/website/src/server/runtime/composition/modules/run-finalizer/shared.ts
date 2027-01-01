import { assistantRunFinalizerFor as sharedFinalizer, type AssistantRunFinalizer } from "@jini-ai/chat/server/run-finalizer";
import { finalizerOptions, type HostOptions } from "./options.js";

// Routes and the daemon proxy must share the ledger's coordinator, including late boot recovery ports.
export function assistantRunFinalizerFor(options: HostOptions, _optional = {}): AssistantRunFinalizer {
  return sharedFinalizer(finalizerOptions(options));
}
