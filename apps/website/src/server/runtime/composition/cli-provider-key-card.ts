import { createCliProviderKeySaveAdapter } from "@jini-ai/agent-plugins/connect";
import { AGENT_DEFS } from "@jini-ai/agent-runtime";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { askThenReport } from "@jini-ai/daemon/surface-exchanges";
import { defineSecretCardTool } from "@jini-ai/ui/mcp-ui/secret-card";
import { cliKeyWriter } from "#src/assistant/cli-provider-keys";
import { tovuProviderSettingsCardIdentity } from "#src/features/custom-credentials/tovu-credential-card-identity";

type CardDeps = Parameters<typeof cliKeyWriter>[0] & Pick<Parameters<typeof adaptLegacyAuthorize>[0], "authorize">;

/** The private card that saves a provider key for one command-line assistant into its owner's vault. */
export function cliProviderKeyCard({ deps, surfaces }: { deps: CardDeps; surfaces: AssistantSurfaceDeps }, _optional = {}) {
  return createCliProviderKeySaveAdapter({ toolId: tovuProviderSettingsCardIdentity.toolId,
    app: tovuProviderSettingsCardIdentity.formApp, cards: { defineSecretCardTool }, askThenReport,
    surfaceExchanges: surfaces.surfaceExchanges, clis: () => AGENT_DEFS, save: cliKeyWriter(deps),
    authorize: ({ ctx }) => requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }),
      workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission: "admin.assistant.use" }),
  });
}
