import { isRecord, type ToolContributor, type ToolRegistration } from "@jini-ai/core";

import {
  getExecutionCredential, setExecutionCredential, type AdminExecutionCredentialRepoPort,
} from "#src/assistant/execution-credential-store";
import type { SettingsToolDeps } from "#src/features/settings/tool-registrations";
import type { RouteDeps } from "#src/server/routes/types";

/**
 * @file The assistant changes Max tokens through the generic settings tools, which only write the
 * `core.execution.byok.maxTokens` setting. A turn on a saved key reads the limit stored beside that
 * key, so removing the limit has to reach that row too. Composed here because `features/settings`
 * must not import `assistant`.
 */

type LimitDeps = Pick<RouteDeps, "workspaceId" | "clock" | "siteAssistantSecretSealer" | "siteAssistantSecretKeyring"> & {
  /** Optional only because the tool registry's type does not name it; the server always supplies it. */
  adminExecutionCredentialRepo?: AdminExecutionCredentialRepoPort;
};

/** True for the two calls that mean "no limit": clearing the setting, or setting it to its unset `0`. */
function removesTokenLimit({ toolId, input }: { toolId: string; input: unknown }): boolean {
  const record = { value: input };
  if (!isRecord(record)) return false;
  const { namespace, key, value } = record.value;
  if (namespace !== "core.execution" || key !== "byok.maxTokens") return false;
  return toolId === "settings_clear_value" || (toolId === "settings_set_value" && value === 0);
}

/** Only the caller's own row, and only when it holds a limit, so no empty row is ever created. */
async function clearStoredLimit({ deps, principalId }: { deps: LimitDeps; principalId: string }): Promise<void> {
  const { adminExecutionCredentialRepo: repo, workspaceId } = deps;
  if (!repo) return;
  const scope = { workspaceId, principalId };
  if ((await getExecutionCredential({ repo }, scope)).maxTokens === null) return;
  await setExecutionCredential(
    { repo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock },
    { ...scope, maxTokens: null },
  );
}

function withLimitClear({ registration, deps }: { registration: ToolRegistration; deps: LimitDeps }): ToolRegistration {
  const toolId = registration.descriptor.id;
  if (toolId !== "settings_set_value" && toolId !== "settings_clear_value") return registration;
  return { ...registration, handler: async (ctx, options) => {
    // The settings tool runs first: its permission and validation refusals must also stop this write.
    const result = await registration.handler(ctx, options);
    if (removesTokenLimit({ toolId, input: ctx.input })) await clearStoredLimit({ deps, principalId: ctx.principal.id });
    return result;
  } };
}

/** The Settings contributor, with "remove the BYOK token limit" also applied to the saved key. */
export function withByokTokenLimitClear<TSurfaces>(
  required: { contributor: ToolContributor<SettingsToolDeps, TSurfaces> },
): ToolContributor<SettingsToolDeps & LimitDeps, TSurfaces> {
  const { contributor } = required;
  return { ...contributor, build: (deps, surfaces) =>
    contributor.build(deps, surfaces).map((registration) => withLimitClear({ registration, deps })) };
}
