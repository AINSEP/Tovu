import { useExternalMcpAddForm as jiniUseExternalMcpAddForm, useExternalMcpDriftCopy as jiniUseExternalMcpDriftCopy, type ExternalMcpAddFormController } from "@jini-ai/mcp/react/external-mcp/ExternalMcpSettingsPanel.hooks";
import { useWiredSourceConfigAddForm, type SourceConfigDependencies, type SourceConfigItem } from "@jini-ai/ui";

import { useAdminLocale } from "@/hooks/use-admin-locale.hooks";

import { t as tExternalMcp } from "@jini-ai/admin/screens/settings/external-mcp-i18n";
import {
  buildExternalMcpFieldSpecs,
  resolveExternalMcpEffectiveAuthMode,
  resolveExternalMcpEffectiveTransport,
  mergeSourceUpdate,
  validateExternalMcpOAuthIdentity,
} from "@jini-ai/admin/screens/settings/rules";
import { bindExternalMcp } from "@jini-ai/mcp/react/external-mcp/hooks/use-external-mcp.hooks";
import { bindExternalMcpAdmissions, type ExternalMcpAdmissionsPort } from "@jini-ai/mcp/react/external-mcp/hooks/use-external-mcp-admissions.hooks";
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
import { useFetchMutation, useFetchQuery } from "@jini-ai/ui/fetch-query";
import { hasPermission, useSerialWrites } from "@jini-ai/ui/panel-kit";
import { admissionRestartHelps } from "@jini-ai/admin/screens/settings/external-mcp-tool-drift";
import { describeAdmissionDrift } from "@jini-ai/admin/screens/settings/external-mcp-connection-drift";
import { EXTERNAL_MCP_DRIFT_COPY } from "@jini-ai/admin/screens/settings/external-mcp-drift-copy";
import { VERSION_CONFLICT_MESSAGE } from "@jini-ai/admin/shell/lib/version-conflict";
import { credentialText, formatCredentialHint, formatCredentialHints, translateCredentialMessage } from "@tovu/contracts/credential-copy";
import { integrationsApi } from "@/features/integrations/integrations-host-ports";
import { aiAssistantApi } from "@/features/ai-assistant/api/ai-assistant-api";
import { authApi } from "@/features/auth/api/auth-api";
import { ApiError, API_UNREACHABLE_CODE, describeApiError, REQUEST_TIMEOUT_CODE } from "@/lib/admin-http/request";
import { credentialDraftError } from "@/lib/credential-copy";
import { isVersionConflict } from "@/lib/shell-collaborators";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file `ExternalMcpSettingsPanel.tsx`'s own derived-value logic, split out per the
 * `<Name>.tsx`/`<Name>.hooks.tsx` pattern `TabBar.tsx`/`TabBar.hooks.tsx` establishes (admin
 * TSX-logic-sweep, 2026-09-05) — this repo's rule that a `.tsx` file carries no functions or derived
 * logic of its own.
 */

/** Bind the shared admin drift dictionary to the operator's locale. */
export function useExternalMcpDriftCopy(): Translate {
  return jiniUseExternalMcpDriftCopy({ useLocaleHook: useAdminLocale, translate: tExternalMcp });
}

/** The MCP controllers share the panel's host locale, HTTP clients and error policy. */
export const useExternalMcp = bindExternalMcp({
  hooks: { useAdminLocaleHook: useAdminLocale, useSerialWrites },
  deps: {
    port: integrationsApi, credentialText, formatCredentialHint, formatCredentialHints, translateCredentialMessage,
    credentialDraftError, describeApiError, VERSION_CONFLICT_MESSAGE, isVersionConflict, translate: tExternalMcp,
    mergeSourceUpdate, resolveExternalMcpEffectiveAuthMode, resolveExternalMcpEffectiveTransport,
    validateExternalMcpOAuthIdentity, now: Date.now,
  },
});

const defaultExternalMcpAdmissionsPort: ExternalMcpAdmissionsPort = {
  getAdmissions: () => integrationsApi.getExternalMcpAdmissions(),
  me: () => authApi.me(),
  restartAssistantDaemon: () => aiAssistantApi.restartAssistantDaemon(),
};

export const { isAssistantStartingError, useExternalMcpAdmissions, useWiredExternalMcpAdmissions } = bindExternalMcpAdmissions({
  hooks: { useCopyHook: useExternalMcpDriftCopy, useFetchQuery, useFetchMutation },
  deps: {
    port: defaultExternalMcpAdmissionsPort, hasPermission, describeAdmissionDrift, admissionRestartHelps,
    driftCopy: EXTERNAL_MCP_DRIFT_COPY, describeApiError,
    isApiError: (error): error is ApiError => error instanceof ApiError,
    apiUnreachableCode: API_UNREACHABLE_CODE, requestTimeoutCode: REQUEST_TIMEOUT_CODE,
    setTimeout, clearTimeout,
    reportRestartFailure: (error) => console.error("[external-mcp] Could not handle the restart result", describeErrorForLog({ err: error })),
  },
});

/** Jini owns draft reset and reactive field specs; the host supplies locale and field policy. */
export function useExternalMcpAddForm(input: {
  dependencies: SourceConfigDependencies<SourceConfigItem>;
  list: { addSourceToList: (source: SourceConfigItem) => void };
}): ExternalMcpAddFormController<ReturnType<typeof buildExternalMcpFieldSpecs>[number], ReturnType<typeof useWiredSourceConfigAddForm<SourceConfigItem>>> {
  // Pre-select sensible defaults the instant the form opens, so the two `select` fields never show
  // Jini's placeholder "Select…" state for a choice Tovu already has a real default for (matching
  // the server's own default-to-stdio/static_env behavior — see `rules.ts`'s
  // `resolveExternalMcpEffective*`). Guarded on "still blank" so it only ever runs on a fresh draft.
  return jiniUseExternalMcpAddForm({ ...input, useDriftCopyHook: useExternalMcpDriftCopy, useSourceConfigAddFormHook: useWiredSourceConfigAddForm<SourceConfigItem>, buildFieldSpecs: buildExternalMcpFieldSpecs, resolveTransport: resolveExternalMcpEffectiveTransport, resolveAuthMode: resolveExternalMcpEffectiveAuthMode });
}
