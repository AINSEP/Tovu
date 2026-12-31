import { useMemo } from "react";
import { loadAdminExecutionCredential, saveAdminExecutionCredential } from "../lib/execution-settings";
import { resolveByokFooterStatusLine, type AdminByokSaveState } from "@jini-ai/integrations/react/admin-credentials/byok-footer-status";
import { useExecutionCredential, type UseExecutionCredentialInput, type ExecutionCredentialController, type ExecutionCredentialEffects } from "@jini-ai/ui";

import type { AdminExecutionCredential } from "@jini-ai/core/contracts/site/api-ai-assistant-api-types";
import { ApiError, describeApiError as describeApiErrorDefault } from "../lib/admin-http/request";
import { clearLegacyLocalCredential, readLegacyLocalCredential } from "../lib/execution-settings";
import { EXECUTION_NAMESPACE, hasTypedAdminKey } from "@jini-ai/admin/shell/lib/execution-settings-ledger";

import { settingsRefreshPort } from "../lib/shell-collaborators";
import { aiAssistantApi } from "../features/ai-assistant/api/ai-assistant-api";
import { STORED_KEY_OTHER_PROVIDER_COPY, hasUsableKey, storedKeyBlocksProbe, storedKeyIsForOtherEndpoint as storedKeyIsForOtherEndpointRule } from "@jini-ai/admin/shell/lib/stored-credential-endpoint";
import { defaultAdminExecutionCredentialPort } from "./admin-execution-credential-dependencies.hooks";
import type { AdminExecutionCredentialPort } from "@jini-ai/admin/shell/hooks/admin-execution-credential-port.hooks";
import { storedCredentialHint, SECRET_STORE_UNCONFIGURED_COPY } from "../lib/credential-copy";
import { useAdminLocale } from "./use-admin-locale.hooks";

/** Host adapter for the shared write-only credential controller; footer/error copy remains product-owned. */

/** Overrides layered on the shared default (`lib/api.ts`'s `describeApiError`), mirroring
 *  `features/ai-assistant/rules.ts`'s identical pattern for the sibling site-credential codes.
 *
 * @complexity Time/space: O(1).
 * @overallScore 100
 */
function describeAdminExecutionCredentialError({ e, fallback }: { e: unknown; fallback: string }, _options = {}): string {
  if (e instanceof ApiError) {
    if (e.code === "EXECUTION_CREDENTIAL_VALIDATION_ERROR") return e.message || "That value was rejected.";
    // Same fail-closed translation `features/ai-assistant/rules.ts`'s `describeApiError` gives the
    // sibling site-credential code — the server has no site key to encrypt under, and that is
    // an operator-actionable server fact, not a problem with the key that was just typed.
    if (e.code === "SECRET_STORE_UNCONFIGURED")
      return SECRET_STORE_UNCONFIGURED_COPY;
  }
  return describeApiErrorDefault({ e, fallback });
}

export type AdminExecutionCredentialController = ExecutionCredentialController<AdminExecutionCredential>;
const executionCredentialEffects: ExecutionCredentialEffects<AdminExecutionCredential> = {
  namespace: EXECUTION_NAMESPACE,
  refreshPort: settingsRefreshPort,
  readLegacyCredential: readLegacyLocalCredential,
  clearLegacyCredential: clearLegacyLocalCredential,
  describeError: ({ error, fallback }) => describeAdminExecutionCredentialError({ e: error, fallback }),
  hasTypedKey: hasTypedAdminKey,
  storedKeyIsForOtherEndpoint: storedKeyIsForOtherEndpointRule,
  hasUsableKey,
  storedKeyBlocksProbe,
  credentialHint: storedCredentialHint,
};
/** Bind host policy and migration; the package owns save/refresh ordering and draft clearing. */
export function useAdminExecutionCredential(
  { input, port, useExecutionCredentialHook }: {
    input: UseExecutionCredentialInput;
    port: AdminExecutionCredentialPort;
    useExecutionCredentialHook: typeof useExecutionCredential<AdminExecutionCredential>;
  },
  _optional: Record<string, never> = {},
): AdminExecutionCredentialController {
  return useExecutionCredentialHook({ ...input, port, effects: executionCredentialEffects }, {});
}

/**
 * Binds the real `loadAdminExecutionCredential`/`saveAdminExecutionCredential` — see
 * `admin-execution-credential-dependencies.hooks.ts`.
 *
 * The zero-argument-port half of the `useX(dependencies)` / `useWiredX()` pair, so
 * `SettingsUi.tsx`/`AiAssistant.tsx` compose this and a test composes {@link useAdminExecutionCredential}
 * with `createFakeAdminExecutionCredentialPort`.
 */
export function useWiredAdminExecutionCredential(
  input: UseExecutionCredentialInput,
  _optional: Record<string, never> = {},
): AdminExecutionCredentialController {
  const locale = useAdminLocale();
  const { providerId } = input.byok;
  const port = useMemo<AdminExecutionCredentialPort>(() => ({
    ...defaultAdminExecutionCredentialPort,
    loadAdminExecutionCredential: () => loadAdminExecutionCredential({ providerId }),
    // Address the same provider in both the save request and the following credential read.
    saveAdminExecutionCredential: ({ patch }) => patch.apiKey !== undefined
      ? saveAdminExecutionCredential(patch, { providerId: patch.providerId === undefined ? providerId : patch.providerId })
      : defaultAdminExecutionCredentialPort.saveAdminExecutionCredential({ patch }),
  }), [providerId]);
  return useAdminExecutionCredential({ input: { ...input, locale }, port, useExecutionCredentialHook: useExecutionCredential }, {});
}

/**
 * Remove key on the AI page's paste-and-Connect form: clears the admin's stored key for this
 * provider through the existing DELETE route, then asks every credential reader to reload. A
 * failure is thrown in plain words, for the form to show.
 */
export async function removeAdminExecutionKey(
  { providerId }: { providerId: string | null },
  _optional: Record<string, never> = {},
): Promise<void> {
  try {
    await aiAssistantApi.deleteAdminExecutionCredential({ providerId });
  } catch (error) {
    throw new Error(describeAdminExecutionCredentialError({ e: error, fallback: "The saved key could not be removed. Try again." }));
  }
  settingsRefreshPort.publish({ namespaces: [EXECUTION_NAMESPACE] }, {});
}

/**
 * The admin's binding of the neutral footer status rule to Jini's `AdminByokKeyFooter`
 * `resolveByokFooterStatusLine` port: the port hands the screen's `t`, the rule takes copy, so
 * the admin's English copy is translated here once per render.
 *
 * @complexity Time/space: O(1).
 */
export function resolveAdminByokFooterStatusLine(
  { status, isStored }: { status: AdminByokSaveState["status"]; isStored: boolean },
  { storedKeyIsForOtherEndpoint = false, t = (key: string) => key }: { storedKeyIsForOtherEndpoint?: boolean; t?: (key: string) => string } = {},
): string | null {
  const copy = {
    saving: t("Saving…"),
    saved: t("Saved to the server, encrypted."),
    otherEndpoint: t(STORED_KEY_OTHER_PROVIDER_COPY),
    stored: t("Stored on the server, encrypted. Paste a new key to replace it."),
    enterKey: t("Paste your key, then press Save key."),
  };
  return resolveByokFooterStatusLine({ status, isStored, copy }, { storedKeyIsForOtherEndpoint });
}
