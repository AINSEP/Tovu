import type { UseAdminLocaleHook } from "@jini-ai/admin/react/kit";
import { useAdminThemeBoundary } from "@/admin-themes/use-admin-theme.hooks";
import { useWiredAdminExecutionCredential } from "@/hooks/use-admin-execution-credential.hooks";
import { useTovuSettingsExecution } from "@/hooks/use-tovu-execution-adapters.hooks";
import { useTovuExecutionPolicy } from "@/hooks/use-tovu-execution-policy.hooks";
import { useWiredSettingsLocaleSync } from "@/integrations/jini-admin/settings-locale-sync.hooks";
import { AiAssistant } from "./AiAssistant";
import { useAdminExecutionMode } from "./hooks/use-admin-execution-mode.hooks";
import { useAiAssistantTab, useWiredAiAssistant } from "./hooks/use-ai-assistant.hooks";

/**
 * The `/admin/ai-assistant` page: the screen with this app's live hooks bound.
 *
 * Bound here, not in `panels.tsx`: that file loads with the admin itself, so every hook it imports is
 * downloaded before the first page shows. This file loads when the page is opened.
 */
export function AiAssistantPanel({ tabId, useAdminLocaleHook }: { tabId: string | null; useAdminLocaleHook: UseAdminLocaleHook }) {
  const useLocale = () => useAdminLocaleHook({}, {});
  return (
    <AiAssistant tabId={tabId} useAdminLocaleHook={useLocale} useWiredAdminLocaleHook={useLocale}
      useAdminExecutionModeHook={useAdminExecutionMode} useAdminExecutionCredentialHook={useWiredAdminExecutionCredential}
      useTovuSettingsExecutionHook={useTovuSettingsExecution} useExecutionPolicy={useTovuExecutionPolicy}
      useAiAssistantHook={useWiredAiAssistant} useAiAssistantTabHook={useAiAssistantTab}
      useAdminThemeBoundaryHook={useAdminThemeBoundary} useAiAssistantLocaleSyncHook={useWiredSettingsLocaleSync} />
  );
}
