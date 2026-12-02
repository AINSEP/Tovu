import { activateAssistantDaemon as activateDaemon, prepareAssistantPageBinding as prepareBinding } from "@jini-ai/admin/shell/lib/assistant-daemon-activation";

/** Both dock prewarm and first send demand Tovu's authenticated frontend-session service. */
export function activateAssistantDaemon(requiredArgs: { signal?: AbortSignal | undefined }, optionalArgs: { request?: typeof fetch } = {}): Promise<void> {
  return activateDaemon({ ...requiredArgs, endpoint: "/api/frontend-sessions/activate" }, optionalArgs);
}

/** Keep the host endpoint policy identical for page actions and assistant sends. */
export function prepareAssistantPageBinding(requiredArgs: Omit<Parameters<typeof prepareBinding>[0], "activate">, optionalArgs: Parameters<typeof prepareBinding>[1] & { activate?: typeof activateAssistantDaemon } = {}): Promise<string | undefined> {
  const { activate = activateAssistantDaemon, ...options } = optionalArgs;
  return prepareBinding({ ...requiredArgs, activate }, options);
}
