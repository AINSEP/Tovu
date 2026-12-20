import { tovuConnectDeps } from "#src/features/agent-plugins/connect-bindings";
/**
 * @file Agent Plugin tool wiring for this product. The skill tool, its per-call gate, plugin search,
 * plugin memory tools and the note tool live in `@jini-ai/agent-plugins/lifecycle/host-tools`, and
 * that file carries their design notes. This file keeps the host names, binds the
 * host-tools ports to this product (`host-tool-ports.ts`), adds this product's guidance overlays
 * (`@jini-ai/agent-plugins/site/host-plugin-guidance`), and wires the static connect domain.
 */
import {
  agentPluginSearchDerivedRisk,
  buildAgentPluginSearchRegistrations as buildHostAgentPluginSearchRegistrations,
  loadAgentPluginSearchCandidates as loadHostAgentPluginSearchCandidates,
  registerInstalledAgentPluginTools as registerHostAgentPluginTools,
  type IdentifiedAgentPluginSearchCandidate, WRITE_PLUGIN_NOTE, pluginNoteRisk,
} from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { agentPluginsToolMetadata as toolMetadata } from '../../contracts/core/tool-metadata/index.js';
import type { ApplyExtensionApprovalPolicy } from "#src/contracts/headless/assistant-tool-approval-policy";
import { pluginNoteCatalog, pluginNoteHandler } from "./write-note-tool.js";
import type { OperatorLocaleDeps, AgentPluginLayout } from "@jini-ai/core/contracts/headless/plugin-host";
import { deliverHostPluginGuidance, isHostPluginFileRequest } from "@jini-ai/agent-plugins/site/host-plugin-guidance";
import { agentPluginOverlaysDir } from "./host-overlays-dir.js";
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, type DerivedRiskByToolId, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { AGENT_PLUGIN_CONNECT_TOOL_ID } from "./card-host-bindings.js";
import { agentPluginConnectAgentToolCatalog, agentPluginConnectDerivedRisk } from "#src/features/agent-plugins/connect-bindings";
import { runAgentPluginConnect } from "@jini-ai/agent-plugins/connect";
import {
  saveAgentPluginToken,
  type AgentPluginAccessTokenToolDeps,
} from "./access-token-tool.js";
import type { ToolContributor } from "@jini-ai/core";
import { agentPluginHostToolPorts } from "./host-tool-ports.js";
import { localCliSkillCandidates, type LocalCliSkillOptions } from "./local-cli-skills.js";

/**
 * Registers every installed plugin of one workspace on `registry`, with the real gate. Each guidance
 * answer carries this product's overlay for that plugin (`@jini-ai/agent-plugins/site/host-plugin-guidance`): its `GUIDANCE.md`
 * after any maturity notice, and its `host/` files. `optional.overlaysDir` defaults to the shipped
 * overlays.
 */
export async function registerInstalledAgentPluginTools(
  { registry, ctx }: { registry: { register: (registration: ToolRegistration) => void }; ctx: { readonly workspaceId: string; readonly agentPluginLayout: AgentPluginLayout; readonly withExtensionApprovalPolicy: ApplyExtensionApprovalPolicy } },
  optional: { overlaysDir?: string | undefined } = {},
): Promise<void> {
  await registerHostAgentPluginTools({ registry, workspaceId: ctx.workspaceId, ports: agentPluginHostToolPorts(ctx),
    withExtensionApprovalPolicy: ctx.withExtensionApprovalPolicy }, { hostGuidance: {
    isFileRequest: isHostPluginFileRequest,
    deliver: (required, notice) => deliverHostPluginGuidance({ ...required, overlaysDir: optional.overlaysDir ?? agentPluginOverlaysDir() }, notice),
  } });
}

/** The narrow slice of the route-deps bag `search_agent_plugin_local` reads. Declared structurally,
 *  so `assistant/tool-registrations.ts` can fold this into `AssistantToolRegistryDeps`. */
export interface AgentPluginSearchToolDeps {
  readonly workspaceId: string;
  readonly agentPluginLayout: AgentPluginLayout;
}

type AgentPluginSearchRegistrationDeps = AgentPluginSearchToolDeps & { authorize: Parameters<typeof adaptLegacyAuthorize>[0]["authorize"] };

/** "Soon" plugins are locked off (`soon-lock.ts`, owner 2026-11-10). Jini builds the search tool's
 *  description and has no hook for this, so Tovu appends it to the registration. */
const SOON_PLUGIN_SEARCH_NOTE = "A result with maturity 'soon' isn't ready and can't be turned on: never offer to enable, connect or use it; you may say it's coming soon.";
function withSoonNote<T extends { readonly description?: string }>(entry: T): T {
  return { ...entry, description: `${entry.description ?? ""} ${SOON_PLUGIN_SEARCH_NOTE}`.trim() };
}

/** Every installed plugin of one workspace, enabled or not, as a search candidate. Also read by the
 *  admin installed-plugin listing, so an unflagged plugin on Tovu's host Soon list
 *  (`HOST_SOON_AGENT_PLUGINS`) shows as Soon there; a manifest flag still wins. */
export async function loadAgentPluginSearchCandidates(ctx: { readonly workspaceId: string; readonly agentPluginLayout: AgentPluginLayout }, _optional = {}): Promise<readonly IdentifiedAgentPluginSearchCandidate[]> {
  return loadHostAgentPluginSearchCandidates({ workspaceId: ctx.workspaceId, ports: agentPluginHostToolPorts(ctx) });
}

/** The `search_agent_plugin_local` registration; its handler reads the installed plugins per call.
 *  Jini's handler loads its own candidates; the host's Soon list reaches it through the
 *  `hostMaturity` port (`host-tool-ports.ts`), so a host-listed Soon plugin is shown as coming soon
 *  and never offered for enable. Enabling one is still refused in plain words. */
export function buildAgentPluginSearchRegistrations(routeDeps: AgentPluginSearchRegistrationDeps, optional: { localCli?: LocalCliSkillOptions } = {}): ToolRegistration[] {
  const ports = agentPluginHostToolPorts(routeDeps);
  return buildHostAgentPluginSearchRegistrations({ workspaceId: routeDeps.workspaceId, ports,
    requirePermission: (input, entity) => requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), ...input }, entity) },
    // Skills of the owner's local agent CLIs join the installed plugins in this one search (none when hosted).
    { list: async ({ workspaceId }) => [...await loadHostAgentPluginSearchCandidates({ workspaceId, ports }), ...localCliSkillCandidates(optional.localCli)] })
    .map(registration => ({ ...registration, descriptor: withSoonNote(registration.descriptor) }));
}

/**
 * Contributes `search_agent_plugin_local` to the assistant's STATIC tool catalog — called once by
 * `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`, the ordinary seam every
 * other domain's `contribute<Domain>Tools()` uses.
 */
export function contributeAgentPluginSearchTools(): ToolContributor<AgentPluginSearchRegistrationDeps, unknown> {
  return { domain: "agent-plugin-search", build: deps => buildAgentPluginSearchRegistrations(deps), risk: agentPluginSearchDerivedRisk };
}

/**
 * Builds the `agent_plugin_connect` registration (`connect-tool.ts`, S-G1 of the 2026-09-27
 * Supabase-agent-plugin v2 plan) — pure catalog/schema construction plus one handler closure that
 * hands straight off to `runAgentPluginConnect`, matching `buildAgentPluginSearchRegistrations`'s
 * shape immediately above. Kept in this file rather than in `connect-tool.ts` itself so every
 * static tool this domain contributes is wired from the one place, the same split that file already
 * uses for `search_agent_plugin_local`.
 */
export function buildAgentPluginConnectRegistrations(routeDeps: AgentPluginAccessTokenToolDeps & OperatorLocaleDeps, surfaces: AssistantSurfaceDeps): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    [WRITE_PLUGIN_NOTE]: pluginNoteHandler({ deps: routeDeps }, { layout: routeDeps.agentPluginLayout }),
    // Both handlers forward `optional`: it carries `emitSurface`, the only channel their card can use.
    [AGENT_PLUGIN_CONNECT_TOOL_ID]: async (ctx, optional) => {
      const input = requireInputRecord({ input: ctx.input });
      const pluginId = requireString({ input: input, key: "pluginId" });
      return runAgentPluginConnect({ routeDeps: tovuConnectDeps(routeDeps), surfaces, ctx, pluginId }, {
        ...optional,
        // Retained sign-ins use the common fixed access card; the OAuth callback retains its own defaults.
        saveToken: ({ ctx, pluginId }, execution = {}) => saveAgentPluginToken({
          routeDeps, surfaces, ctx: { ...ctx, input: { pluginId } },
        }, execution),
      });
    },
    // Token cards reuse credential_save's save lifecycle through the injected adapter above.
  };

  return buildDomainRegistrations({ metadata: toolMetadata,
    domain: "agent-plugin-connect",
    catalogModule: "features/agent-plugins/connect-bindings.ts",
    catalog: indexCatalogById({ catalog: agentPluginConnectDomainCatalog }),
    handlers,
    derivedRisk: agentPluginConnectDomainRisk,
  });
}

/** The connect domain wires sign-in and notes; token persistence remains owned by credential_save. */
export const agentPluginConnectDomainCatalog = [...agentPluginConnectAgentToolCatalog, ...pluginNoteCatalog];
const agentPluginConnectDomainRisk: DerivedRiskByToolId = new Map([...agentPluginConnectDerivedRisk, ...pluginNoteRisk]);

/** Contributes plugin sign-in and notes to the assistant's static
 *  tool catalog — called once by `apps/website/src/server/runtime/composition/tool-catalog-manifest.ts`'s `installFirstPartyToolContributors()`. */
export function contributeAgentPluginConnectTools(): ToolContributor<AgentPluginAccessTokenToolDeps & OperatorLocaleDeps, AssistantSurfaceDeps> {
  return { domain: "agent-plugin-connect", build: buildAgentPluginConnectRegistrations, risk: agentPluginConnectDomainRisk };
}
