import { formatErrorForLog } from "@jini-ai/core";
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { useCachedLoader, useInvalidate } from "@jini-ai/ui/fetch-query";
import { useAdminBootScope } from "@jini-ai/admin/shell/lib/admin-boot-scope";
import { subscribeToSettingsRefresh } from "@jini-ai/admin/shell/lib/settings-refresh-bus";
import { bindExecutionConfig, useStoredAdminKey } from "@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config.hooks";
import { useExecutionConfigLedger } from "@jini-ai/admin/shell/components/AssistantDock/hooks/execution-config-ledger.hooks";
import { retryWhileUnreachable } from "@/lib/retry-unreachable";
import { DEFAULT_EXECUTION_CONFIG, loadAdminExecutionCredential, loadExecutionConfig } from "@/lib/execution-settings";
import { EXECUTION_NAMESPACE } from "@jini-ai/admin/shell/lib/execution-settings-ledger";
import { applyExecutionConfigChange, persistExecutionConfigWrite } from "../execution-config-write";

export const useExecutionConfig = bindExecutionConfig({
  hooks: {
    useBootScopeHook: useAdminBootScope, useCachedLoaderHook: useCachedLoader, useInvalidateHook: useInvalidate,
    useLedgerHook: useExecutionConfigLedger,
    useStoredKeyHook: useStoredAdminKey,
  },
  deps: {
    port: { loadConfig: loadExecutionConfig, loadCredential: loadAdminExecutionCredential, now: Date.now },
    initialConfig: DEFAULT_EXECUTION_CONFIG,
    namespace: EXECUTION_NAMESPACE,
    refresh: { window, document, subscribeToSettingsRefresh, EXECUTION_NAMESPACE },
    retry: retryWhileUnreachable,
    onConfigLoadFailure: (error) => console.error("[AssistantDock] failed to load execution config", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)),
    onStoredKeyLoadFailure: (error) => console.error("[AssistantDock] failed to load stored BYOK credential state", formatErrorForLog({ error }, TOVU_ERROR_REDACTION_OPTIONS)),
    applyChange: applyExecutionConfigChange,
    persistWrite: persistExecutionConfigWrite,
    modeFailureLog: "[AssistantDock] failed to save execution mode",
  },
});
