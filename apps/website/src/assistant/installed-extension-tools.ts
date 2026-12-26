/**
 * @file Attaches the assistant's optional extension tools — installed-extension tools (Agent
 * Plugins, Agent Skills, enabled plugin-capability tools), then MCP federation — onto one
 * `ToolRegistry`, in that fixed order, for both real processes (`agent-daemon-server.ts` and
 * `admin-command-surface.ts`).
 *
 * The installed-extension registrar itself is INJECTED ({@link InstalledExtensionRegistrar}), not
 * imported: its three families are feature code, and `assistant/` importing them by value closed
 * the `assistant <-> features/agent-plugins` / `assistant <-> features/plugins` module cycles
 * `check:architecture` refuses. The real one is
 * `server/runtime/composition/installed-extension-tools.ts`'s `registerInstalledExtensionTools`,
 * passed by both composition roots.
 *
 * Both real callers need the installed pass to run, and be fully applied to the registry, BEFORE
 * they snapshot that registry into a `search_tools` index (`buildToolCatalogQuery` — a one-shot FTS
 * build; a tool registered after it is executable but invisible to search): `agent-daemon-server.ts`
 * awaits `installed` directly inside `start()`, before its own `buildToolCatalogQuery`;
 * `admin-command-surface.ts` exposes the same promise as its returned surface's `ready` field, which
 * `modules/assistant-byok.ts`'s turn route awaits once before dispatching a turn.
 */
import { createToolRegistrationScope, toolRegistryRevision, type ToolRegistration, type ToolRegistry } from "@jini-ai/core";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { toolApprovalPolicyFor } from "./assistant-tool-approval-policy.js";
import { withSurfaceToolRefusals } from "./surface-tool-refusals.js";

import type { PluginCapabilityToolDeps } from "../features/plugin-runtime/capability-tool-registrations.js";
import type { PluginDiscoveryRecord } from "@jini-ai/core/contracts/site/host-node";

import type { FederationRuntime } from "@jini-ai/mcp/federation";
import { createFederationRuntime } from "./external-mcp-federation-runtime.js";
import type { ResolvedFederatedConnection } from "@jini-ai/mcp/federation";
import type { McpSessionPort } from "@jini-ai/mcp/federation";
import type { FederationReloadResult } from "@jini-ai/mcp/federation";
import type { FederationDeps } from "./mcp-federation/registrations.js";

/** Everything an {@link InstalledExtensionRegistrar} needs from its caller: the plugin-capability
 *  family's own deps (`workspaceId`, `authorize`, `postRepo`, `pluginActivationRepo` —
 *  {@link PluginCapabilityToolDeps}), plus `discoverPlugins`, the one field that family's own
 *  `registerEnabledPluginCapabilityTools` declares as an inline addition rather than part of that
 *  type (see that function's own signature). The agent-plugin and skill registrars also receive the layouts captured at boot;
 *  skill bundled-file paths use that same site binding. */
export interface InstalledExtensionToolDeps extends Omit<PluginCapabilityToolDeps, "postRead"> {
  readonly postRepo: import("@jini-ai/cms/posts/post").PostRepoPort;
  readonly executablePluginToolRegistry?: ToolRegistry;
  readonly agentPluginLayout: import("@jini-ai/core/contracts/headless/plugin-host").AgentPluginLayout;
  readonly skillLayout: import("@jini-ai/agentic/skills/site/layout").SkillLayout;
  readonly siteBinding: { readonly dir: string };
  readonly discoverPlugins: () => Promise<readonly PluginDiscoveryRecord[]>;
  /** Host ports for executable Agent Plugin tools; omitted, that family is not registered. */
  readonly agentPluginTools?: import("../features/agent-plugins/executable-tools/host-bindings.js").AgentPluginExecutableToolHost;
  /** The process's confirmation transport, for plugin tools that ask before acting. */
  readonly surfaces?: AssistantSurfaceDeps;
}

/** Registers every installed Agent Plugin, installed Agent Skill, and enabled plugin-runtime
 *  capability tool onto `registry`. Must never reject — each family degrades to a `console.warn`
 *  prefixed with `log`. See `server/runtime/composition/installed-extension-tools.ts` for the real
 *  one. */
export type InstalledExtensionRegistrar = (
  required: {
  registry: { readonly register: (registration: ToolRegistration) => void; readonly has?: ToolRegistry["has"]; readonly list?: ToolRegistry["list"];
    refreshInstalledAgentPlugins?: () => Promise<void>;
    replaceAgentPluginRegistrations?: (required: { registrations: readonly ToolRegistration[] }, optional?: Record<string, never>) => void };
  deps: InstalledExtensionToolDeps;
  log: string;
  },
  optional?: Record<string, never>,
) => Promise<void>;

/** The federation half of {@link attachAssistantToolExtensions}'s deps — everything
 *  `createFederationRuntime` needs beyond the registry and the log prefix it already receives from
 *  its caller. See `external-mcp-federation-runtime.ts` for what each field does. */
interface AttachAssistantToolExtensionsFederationDeps {
  readonly deps: FederationDeps;
  readonly presetRegistry?: import("@jini-ai/mcp/federation").FederatedMcpPresetRegistry;
  readonly resolveConnections: () => Promise<readonly ResolvedFederatedConnection[]>;
  readonly onAdmitted?: (result: FederationReloadResult) => void;
  readonly connect?: (connection: ResolvedFederatedConnection) => Promise<McpSessionPort>;
}

export interface AttachAssistantToolExtensionsDeps extends InstalledExtensionToolDeps {
  readonly federation: AttachAssistantToolExtensionsFederationDeps;
  /** The installed-extension pass — injected by the composition root; see this file's header. */
  readonly registerInstalled: InstalledExtensionRegistrar;
}

export interface AssistantToolExtensions {
  /** The injected `registerInstalled`'s own promise, unchanged — resolves once installed Agent
   *  Plugins, Agent Skills and enabled plugin-capability tools have all been attempted. */
  readonly installed: Promise<void>;
  /** Not started here — see this function's own doc for why. */
  readonly federation: FederationRuntime;
}

/**
 * THE ONE REGISTRAR both processes call: installed-extension tools, then (once that settles) the
 * federation runtime, in that fixed order. A federated/extension id collision must drop only
 * the federated connection instead of preventing the installed extension family from registering.
 *
 * `federation` is built, not started: {@link createFederationRuntime} performs no I/O until its
 * `start()`/`reload()` is called, so returning it un-started here costs nothing and lets each caller
 * (the daemon starts it eagerly in `start()`; BYOK starts it lazily, on the first API-mode turn)
 * decide its own timing without this function knowing either policy.
 *
 * @complexity O(1) beyond what the injected `registerInstalled` and
 * {@link createFederationRuntime} themselves cost.
 * @overallScore 100
 */
export function attachAssistantToolExtensions(
  { registry, deps, log }: { registry: ToolRegistry; deps: AttachAssistantToolExtensionsDeps; log: string }, _optional = {},
): AssistantToolExtensions {
  // Extension ids come from installed data, so check the factory's explicit behavior metadata
  // at the registration boundary too. A new family cannot silently bypass the native guard.
  // Live skills replace discovery methods and attach a refresh hook. Forward those writes to
  // the executor's registry so the guarded registration view cannot strand their lifecycle.
  const liveRegistry = registry as ToolRegistry & { refreshInstalledSkills?: () => Promise<boolean>; refreshInstalledAgentPlugins?: () => Promise<void> };
  let agentPluginScope: ReturnType<typeof createToolRegistrationScope> | undefined;
  const installedRegistry = {
    get has() { return registry.has; },
    set has(value: ToolRegistry["has"]) { registry.has = value; },
    get list() { return registry.list; },
    set list(value: ToolRegistry["list"]) { registry.list = value; },
    get refreshInstalledSkills() { return liveRegistry.refreshInstalledSkills; },
    set refreshInstalledSkills(value: (() => Promise<boolean>) | undefined) { liveRegistry.refreshInstalledSkills = value; },
    get refreshInstalledAgentPlugins() { return liveRegistry.refreshInstalledAgentPlugins; },
    set refreshInstalledAgentPlugins(value: (() => Promise<void>) | undefined) { liveRegistry.refreshInstalledAgentPlugins = value; },
    replaceAgentPluginRegistrations({ registrations }: { registrations: readonly ToolRegistration[] }, _options = {}) {
      for (const registration of registrations) toolApprovalPolicyFor({ registration });
      if (!agentPluginScope && registrations.length === 0) return;
      agentPluginScope ??= createToolRegistrationScope({ registry });
      agentPluginScope.replace({ registrations: registrations.map(withSurfaceToolRefusals) });
    },
    register(registration: ToolRegistration) {
      toolApprovalPolicyFor({ registration });
      registry.register(withSurfaceToolRefusals(registration));
    },
  };
  const installed = deps.registerInstalled({ registry: installedRegistry, deps: { ...deps, executablePluginToolRegistry: registry }, log });
  const federation = createFederationRuntime({
    registry,
    presetRegistry: deps.federation.presetRegistry,
    deps: deps.federation.deps,
    resolveConnections: deps.federation.resolveConnections,
    after: installed,
    beforeReload: async () => {
      await installed;
      const revision = toolRegistryRevision({ registry });
      await liveRegistry.refreshInstalledAgentPlugins?.();
      return toolRegistryRevision({ registry }) !== revision;
    },
    log,
    ...(deps.federation.onAdmitted ? { onAdmitted: deps.federation.onAdmitted } : {}),
    ...(deps.federation.connect ? { connect: deps.federation.connect } : {}),
  });
  return { installed, federation };
}
