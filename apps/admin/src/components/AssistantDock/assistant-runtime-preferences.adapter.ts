/** Bind the runtime preferences to the same per-person ledger and live feed as chat display. */
import { useFetchQuery, useInvalidate } from '@jini-ai/ui/fetch-query';
import { CHAT_DISPLAY_NAMESPACE } from '@jini-ai/admin/shell/components/AssistantDock/chat-display-preferences';
import { DEFAULT_ASSISTANT_RUNTIME_PREFERENCES, loadAssistantRuntimePreferences, saveAssistantRuntimePreferences } from '@jini-ai/admin/shell/components/AssistantDock/assistant-runtime-preferences';
import {
  useAssistantRuntimePreferences, type AssistantRuntimePreferencesController, type AssistantRuntimePreferencesPort,
} from '@jini-ai/admin/shell/components/AssistantDock/hooks/use-assistant-runtime-preferences.hooks';

import { chatDisplayLedgerAdapter } from "./chat-display-preferences.adapter";
const { ledger } = chatDisplayLedgerAdapter;

/** Ready for the gear's query controller; errors propagate like display saves. */
export const assistantRuntimePreferencesPort: AssistantRuntimePreferencesPort = {
  load: (_input = {}, _options = {}) => loadAssistantRuntimePreferences({ port: ledger }),
  save: ({ next, previous }, _options = {}) => saveAssistantRuntimePreferences({ port: ledger, next, previous }),
  subscribe: chatDisplayLedgerAdapter.subscribe,
};

/** Composition hook used by the dock; the controller itself only receives an injected port. */
export function useAssistantRuntimePreferencesPreference(
  { enabled = true }: { enabled?: boolean } = {},
): AssistantRuntimePreferencesController {
  // A closed settings dialog shares the cache but should not initiate its own ledger read.
  const useRuntimeQuery: typeof useFetchQuery = (input, options) =>
    useFetchQuery(input, { ...options, enabled: enabled && options?.enabled !== false });
  return useAssistantRuntimePreferences({
    port: assistantRuntimePreferencesPort, namespace: CHAT_DISPLAY_NAMESPACE, defaults: DEFAULT_ASSISTANT_RUNTIME_PREFERENCES,
    useFetchQuery: useRuntimeQuery, useInvalidate,
  });
}
