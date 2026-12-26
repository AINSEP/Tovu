import { EXECUTION_PROVIDER_KEYS_KEY, EXECUTION_PROVIDER_KEYS_NAMESPACE } from "@tovu/contracts/execution-provider-keys";
import type { RouteDeps } from "#src/server/routes/types";

export type ProviderKeyPreferenceDeps = Pick<RouteDeps, "workspaceId" | "settingsRepo" | "getEffective" | "executionSettingsReady">;

export async function readSeparateProviderKeys(
  { deps, principalId }: { deps: ProviderKeyPreferenceDeps; principalId: string }, _optional = {},
): Promise<boolean> {
  await deps.executionSettingsReady;
  const setting = await deps.getEffective({
    deps: { repo: deps.settingsRepo },
    namespace: EXECUTION_PROVIDER_KEYS_NAMESPACE,
    key: EXECUTION_PROVIDER_KEYS_KEY,
    scopeContext: { workspaceId: deps.workspaceId, principalId },
  });
  return setting?.value !== false;
}
