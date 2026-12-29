import { isRecord, type ToolContributor, type ToolRegistration } from "@jini-ai/core";

import {
  getExecutionCredential, setExecutionCredential, type AdminExecutionCredentialRepoPort,
} from "#src/assistant/execution-credential-store";
import type { SettingsToolDeps } from "#src/features/settings/tool-registrations";
import type { RouteDeps } from "#src/server/routes/types";

/**
 * @file The assistant changes Max tokens through the generic settings tools, which only write the
 * `core.execution.byok.maxTokens` setting. A turn on a saved key reads the limit stored beside that
 * key, so a change has to reach that row too. Composed here because `features/settings` must not
 * import `assistant`.
 */

type LimitDeps = Pick<RouteDeps, "workspaceId" | "clock" | "siteAssistantSecretSealer" | "siteAssistantSecretKeyring"> & {
  /** Optional only because the tool registry's type does not name it; the server always supplies it. */
  adminExecutionCredentialRepo?: AdminExecutionCredentialRepoPort;
};

/** The limit a call asks for: a number, `null` for "no limit" (clearing, or the setting's unset
 *  `0`), or `undefined` when the call does not change the limit. */
function requestedTokenLimit({ toolId, input }: { toolId: string; input: unknown }): number | null | undefined {
  const record = { value: input };
  if (!isRecord(record)) return undefined;
  const { namespace, key, value } = record.value;
  if (namespace !== "core.execution" || key !== "byok.maxTokens") return undefined;
  if (toolId === "settings_clear_value" || value === 0) return null;
  return typeof value === "number" && value > 0 ? value : undefined;
}

/** Only the caller's own row, and only one that exists (a row with no limit too, as a save from the
 *  admin screen does), so a settings change never creates a credential row. */
async function writeStoredLimit({ deps, principalId, maxTokens }: { deps: LimitDeps; principalId: string; maxTokens: number | null }): Promise<void> {
  const { adminExecutionCredentialRepo: repo, workspaceId } = deps;
  if (!repo) return;
  const scope = { workspaceId, principalId };
  if ((await getExecutionCredential({ repo }, scope)).updatedAt === null) return;
  await setExecutionCredential(
    { repo, sealer: deps.siteAssistantSecretSealer, keyring: deps.siteAssistantSecretKeyring, clock: deps.clock },
    { ...scope, maxTokens },
  );
}

function withLimitWriteThrough({ registration, deps }: { registration: ToolRegistration; deps: LimitDeps }): ToolRegistration {
  const toolId = registration.descriptor.id;
  if (toolId !== "settings_set_value" && toolId !== "settings_clear_value") return registration;
  return { ...registration, handler: async (ctx, options) => {
    // Read before the call: the change applied must be the one the card showed.
    const maxTokens = requestedTokenLimit({ toolId, input: ctx.input });
    // The settings tool runs first: its permission and validation refusals must also stop this write.
    const result = await registration.handler(ctx, options);
    if (maxTokens !== undefined) await writeStoredLimit({ deps, principalId: ctx.principal.id, maxTokens });
    return result;
  } };
}

/** The Settings contributor, with a BYOK token limit change also applied to the saved key. */
export function withByokTokenLimitWriteThrough<TSurfaces>(
  required: { contributor: ToolContributor<SettingsToolDeps, TSurfaces> },
): ToolContributor<SettingsToolDeps & LimitDeps, TSurfaces> {
  const { contributor } = required;
  return { ...contributor, build: (deps, surfaces) =>
    contributor.build(deps, surfaces).map((registration) => withLimitWriteThrough({ registration, deps })) };
}
