import { createAssistantRunFinalizer as createFinalizer } from "@jini-ai/chat/server/run-finalizer";
import { finalizerOptions, type HostOptions } from "./options.js";

export type AssistantRunFinalizerOptions = HostOptions;
export type AssistantRunFinalizer = ReturnType<typeof createFinalizer>;

export function createAssistantRunFinalizer(options: HostOptions, _optional = {}): AssistantRunFinalizer {
  return createFinalizer(finalizerOptions(options));
}
