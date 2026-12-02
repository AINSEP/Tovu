/** Host settings API binding. The shared ledger read/diff-write rules live in @jini-ai/admin/core. */
import {
  loadNamespaceValues as loadValues, saveChangedEntries as saveEntries,
  type AdminSettingsPort, type LedgerCandidate,
} from "@jini-ai/admin/core";
import { settingsApi } from "./admin-http/settings-api";
import { ApiError } from "./admin-http/request";
import type { SettingScope } from "@jini-ai/core/settings";
const ledgerPort: Pick<AdminSettingsPort, "getSettingsEffective" | "setSetting"> = {
  getSettingsEffective: async (input) => (await settingsApi.getSettingsEffective(input)).data,
  setSetting: ({ namespace, key, scope, value }) => settingsApi.setSetting({ namespace, key, scope, valueJson: value }),
};
/** Preserve the API error boundary: only an unregistered namespace reads as empty, never transport failures. */
export function loadNamespaceValues({ namespace }: { namespace: string }, _options = {}): Promise<Map<string, unknown>> {
  return loadValues({ namespace, port: ledgerPort }, { isUnregisteredNamespace: ({ error }) => error instanceof ApiError && error.status === 404 });
}
/** Sequential diff writes retain the server's single settings transaction boundary. */
export function saveChangedEntries({ namespace, scope, candidates }: { namespace: string; scope: SettingScope; candidates: readonly LedgerCandidate[] }, _options = {}): Promise<readonly string[]> {
  return saveEntries({ namespace, scope, candidates, port: ledgerPort }, {});
}
