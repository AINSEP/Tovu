import type { BatchableTool } from "@jini-ai/core";
import { withBatchInput } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/cms/core";
import { buildToolGapsRegistrations, toolGapsDerivedRisk } from "./tool-gaps-tool.js";
import type { ToolGapsToolDeps } from "@jini-ai/core/contracts/site/assistant-host-ports";
import { isChatToolAllowed } from "./assistant-permanent-deletes-policy.js";
import { DEFAULT_PERMANENT_DELETES_POLICY, PERMANENT_DELETE_TOOLS } from "../contracts/headless/index.js";
import type { AssistantPermanentDeletesPolicy } from "@jini-ai/core/contracts/site/headless-assistant-permanent-deletes-policy";
import { readChatPermanentDeletesPolicy } from "./permanent-delete-settings.js";
import { chatDeleteRefusal } from "../contracts/core/chat-delete-grant.js";
import { type ChatDeleteSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import { applyToolApprovalPolicy } from "./tool-approval-policy.js";
import { toolApprovalPolicyFor } from "./assistant-tool-approval-policy.js";
import { getEffective as getEffectiveSetting, LANGUAGE_NAMESPACE } from "@jini-ai/core/settings";
import type { SitesListToolDeps } from "../features/sites/index.js";
/**
 * @file ADR-049 Decision 4's assembly point: the single place that composes every domain's agent
 * tools into the list registered into the assistant's `ToolRegistry` (`kernel.ts`), so a run's tool
 * calls execute through `@jini-ai/daemon`'s `ToolExecutor`.
 *
 * Each domain owns its handlers, model-facing projections, and risk classification in its own
 * `tool-registrations.ts`. This assembly checks cross-domain tool-id and risk invariants.
 *
 * First-party domain contributors are installed explicitly by
 * `server/runtime/composition/tool-catalog-manifest.ts`; see `tool-contribution-registry.ts`
 * for the dependency direction that prevents runtime module cycles.
 * To wire a domain through that registry, give it a `contribute<Domain>Tools()` function and
 * add the call to `installFirstPartyToolContributors()`. Assistant-owned tools use
 * {@link DOMAIN_SLICES}. Each catalog entry must be wired or explicitly declared unwired;
 * `buildDomainRegistrations` refuses gaps.
 */
import type { CommentsToolDeps } from "../features/comments/tool-registrations.js";
import { buildAdminScreenLinkRegistrations, adminScreenLinkDerivedRisk } from "./admin-screen-link-tool.js";
import { buildAskChoiceRegistrations, askChoiceDerivedRisk } from "./ask-choice-tool.js";
import { buildComponentCatalogRegistrations, componentCatalogDerivedRisk } from "./component-catalog-tool.js";
import type { AdminChartProviderSnapshot } from "@jini-ai/core/contracts/headless/chart-providers";
import { buildExternalMcpReauthRegistrations, externalMcpReauthDerivedRisk, type ExternalMcpReauthToolDeps } from "./external-mcp-reauth-tool.js";
import { buildDemoA2uiRegistrations, demoA2uiDerivedRisk } from "./demo-a2ui-tool.js";
import { buildDemoChoicesRegistrations, demoChoicesDerivedRisk } from "./demo-choices-tool.js";
import { buildDemoImageRegistrations, demoImageDerivedRisk } from "./demo-image-tool.js";
import { buildRenderUiRegistrations, renderUiDerivedRisk } from "./render-ui-tool.js";
import { createSurfaceExchangeStore } from "@jini-ai/daemon/surface-exchanges";
import type { AssistantSurfaceDeps } from "@jini-ai/core/contracts/site/daemon-surface-exchanges";
import type { PermanentDeleteHostDeps } from "../features/permanent-delete/tool-registrations.js";
import { currentToolIdFor, deriveContentReadRegistrations } from "./content-read-tool.js";
import { applyBatchInputs } from "./batch-tool-inputs.js";
import type { AssistantToolContributions as GenericToolContributions } from "./tool-contribution-registry.js";

import type { ContentTypesToolDeps } from "@jini-ai/cms/content-types";
import type { CustomCredentialsToolDeps } from "../features/custom-credentials/tool-registrations.js";
import type { DatabaseToolDeps } from "../features/database/tool-registrations.js";
import type { DeployOpsToolDeps } from "../features/deployments/deploy-ops/run-ops.js";
import type { DeploymentsToolDeps } from "../features/deployments/tool-registrations.js";
import type { StaticPublishToolDeps } from "#src/features/deployments/publish-tool-deps";
import type { EntriesToolDeps } from "@jini-ai/cms/entries/site/tool-registrations";
import type { ExternalMcpToolDeps } from "@jini-ai/core/contracts/site/external-mcp-tool-ports";
import type { SourceControlToolDeps } from "../features/source-control/tool-registrations.js";
import type { SiteBackupToolDeps } from "../features/site-backup/backup-service.js";
import type { PluginsToolDeps } from "../features/plugin-runtime/tool-registrations.js";
import type { AgentPluginSearchToolDeps } from "../features/agent-plugins/tool-registrations.js";
import type { PostToolDeps } from "../features/post/tool-registrations.js";
import type { PublishContentToolDeps } from "../features/publish-content/tool-deps.js";
import type { PagesToolDeps } from "../features/pages/tool-host.js";
import type { RecoveryToolDeps } from "../features/recovery/tool-registrations.js";
import type { SettingsToolDeps } from "../features/settings/tool-registrations.js";
import type { SiteInspectionToolDeps } from "../features/site-inspection/index.js";
import type { SitesToolDeps } from "../features/sites/index.js";
// This file's own real wiring for `SitesToolDeps.isSiteSwitcherEnabled` — that field is deliberately
// NOT defaulted inside `features/sites/deps.ts`; this file fills it into `enrichedRouteDeps` (a
// caller's own override wins). The flag lives in
// `platform/site-dir` so the assistant never imports the server composition root.
import { isSiteSwitcherEnabled as REAL_IS_SITE_SWITCHER_ENABLED } from "../platform/site-dir/index.js";
// Same pattern for `SitesToolDeps.devRestart` (OD-S1): the `npm run dev` restart channel,
// `null` outside `dev.mjs`. Read from the env here so `features/sites` never reads `process.env` itself.
import { devRestartPortFromEnv } from "../platform/dev-supervisor/index.js";
import { warmSiteServerForAgent } from "../platform/dev-host/warm-site-agent.js";
import type { TaxonomyToolDeps } from "../features/taxonomy/tool-registrations.js";
import type { ThemeToolDeps } from "../features/theme/asset-operations.js";
import type { SetActiveThemeToolDeps } from "../features/theme/set-active-theme-tool.js";
import type { ChangeSetToolDeps } from "@jini-ai/cms/change-sets/tool-registrations";
import type { WorkspaceToolDeps } from "@jini-ai/cms/workspace";
import type { FormsToolDeps } from "../features/forms/tool-registrations.js";
import type { IdentityToolDeps } from "@jini-ai/user-management/server";
import type { IntegrationsToolDeps } from "../features/webhooks/tool-registrations.js";
import type { MediaToolDeps, MediaTrashToolDeps } from "../features/media/tool-registrations.js";
import type { TrashToolDeps } from "../features/trash/tool-registrations.js";
import type { TrashItemToolDeps } from "../features/trash/trash-item-tool.js";
import type { MediaGenerationToolDeps } from "../features/media-generation/tool-registrations.js";
import type { MediaImportToolDeps } from "@jini-ai/cms/media/site-import/bindings";
import type { MembersToolDeps } from "../features/members/tool-registrations.js";
import type { MenusToolDeps } from "../features/navigation/tool-registrations.js";
import type { NewsletterToolDeps } from "../features/newsletter/tool-registrations.js";
import type { NewsletterDeliveryToolDeps } from "../features/newsletter/delivery/tool-registrations.js";
import type { RedirectsPackageToolDeps as RedirectsToolDeps } from "@jini-ai/cms/redirects";
import type { SeoToolDeps } from "@jini-ai/cms/seo/site/tool-registrations";
import type { SiteEvidenceToolDeps } from "../features/site-evidence/tool-registrations.js";
import type { WidgetsToolDeps } from "../features/widgets/tool-registrations.js";
import { applyTargetScope, isReadOnlyTool, ToolInputError, assertToolIsWirable, mergeDerivedRiskMaps, type DerivedRiskByToolId, type ToolRegistration, type AgentToolDefinition, type ToolExecutionContext, type ToolExecutionOptions } from "@jini-ai/core";
import type { PeerSiteReads as GenericPeerSiteReads, AssistantHistoryHostDeps } from "./host-contracts.js";
import type { ProviderConfigSource } from "@jini-ai/core/contracts/site/composition-provider-config-source";
import type { ToolAttemptAuditSink } from "@jini-ai/core/contracts/site/daemon-tool-audit";
import { nowIso } from "@jini-ai/core/primitives";
import { createSystemClock, createRandomUuidGenerator } from "@jini-ai/platform/system";
import { createTimeoutScheduler } from "@jini-ai/daemon/scheduler";

/** Compatibility names bind neutral contracts only where the full assistant is assembled. */
export type ToolContributor = import("@jini-ai/core").ToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps>;
export type DerivedToolContributor = import("@jini-ai/core").DerivedToolContributor<AssistantToolRegistryDeps, AssistantSurfaceDeps>;
export type AssistantToolContributions = GenericToolContributions<AssistantToolRegistryDeps, AssistantSurfaceDeps>;
export type PeerSiteReads = GenericPeerSiteReads<AssistantToolRegistryDeps>;
export type DuplicateResourceHandlerContributor = import("@jini-ai/core/contracts/site/assistant-tool-contributions").DuplicateResourceHandlerContributor<AssistantToolRegistryDeps>;


/**
 * The union of every wired domain's own narrow tool-deps contract — never `server/routes/types`'s
 * `RouteDeps` (ADR-049 forbids that dependency here). This is
 * the one place that needs every domain at once: {@link buildAssistantToolRegistrations} fans
 * the SAME deps bag out to every domain's builder, so its parameter (and {@link ToolContributor.build}'s
 * field type below) must satisfy every domain's own declared shape simultaneously. Each domain still
 * only ever imports its own slice — this union is assembled here, in the one file whose whole job is
 * seeing every domain at once, not re-exported for any domain to depend on.
 *
 * `server/routes/*` composition roots satisfy this structurally by constructing an object with every
 * field every domain declares — today via `RouteDeps` plus each admin section's own additive
 * `*RouteDeps` extension (`MembersRouteDeps`, `NewsletterRouteDeps`, `UsersRouteDeps`, ...). A
 * composition root that returns a narrower type (for example `NewsletterRouteDeps` alone) will fail
 * this assignment at compile time for any field only a DIFFERENT extension declares.
 */
export type AssistantToolRegistryDeps = import("@jini-ai/cookie-consent/site/tool-registrations").ConsentToolDeps & ToolGapsToolDeps & import("@jini-ai/agentic/skills/site/install-tool").SkillsInstallToolDeps & import("@jini-ai/analytics/site/tool-registrations").AnalyticsToolDeps &
  { peerSiteReads?: PeerSiteReads; toolAttemptAuditSink: ToolAttemptAuditSink;
    commerce?: import("./host-contracts.js").CommerceToolHost;
    identityReady: Promise<void>;
    siteStoragePaths: ReturnType<typeof import("#src/server/runtime/composition/site-paths").resolveSiteStoragePaths>;
    observability: import("@jini-ai/core/contracts/observability").ObservabilityPort;
    observabilityEnabled?: () => boolean;
    telemetryStatus?: import("@jini-ai/cms/system-status/tool-registrations").ObservabilityStatusDeps["telemetryStatus"];
    siteUpdateRuntime?: import("../features/site-update/tools.js").SiteUpdateCheckRuntime | null;
    apiConnections?: { host: import("../features/api-connections/host.js").ApiConnectionHost };
    // Dynamically installed provider/project-key contributors consume these narrow ports too.
    projectKeys?: import("@jini-ai/user-management/project-keys/service").ProjectKeysPort;
    providerAppliesAt?: (required: { pluginId: string }) => "now" | "restart" | "failed";
    reapplyProvider?: (required: { pluginId: string }) => Promise<import("@jini-ai/plugins/host").PluginProviderApplyResult>;
    providerConfig?: ProviderConfigSource;
    // The site's live chart-provider read, the same one `/internal/component-catalog` serves the daemon.
    chartProviderSnapshot?: (input: Record<string, never>, options?: Record<string, never>) => Promise<AdminChartProviderSnapshot>;
    pluginRuntimeReady?: Promise<void>; siteTitleReady?: Promise<void>;
  } &
  AssistantHistoryHostDeps &
  import("@jini-ai/cms/posts/content-stats-tool").ContentStatsToolDeps &
  import("../features/mail-status/tool-registrations.js").MailStatusToolDeps &
  Pick<import("@jini-ai/platform/mail/feedback-setup").MailFeedbackSetupDeps, "listCustomCredentials" | "mailWebhookSecretLabels"> &
  Required<Pick<import("@jini-ai/platform/mail/use-readiness").MailUseReadinessDeps, "evaluateNewsletterLaunchGate">> &
  DeployOpsToolDeps & CommentsToolDeps &
  PermanentDeleteHostDeps &
  { getEffective: typeof getEffectiveSetting } &
  ContentTypesToolDeps &
  CustomCredentialsToolDeps &
  DatabaseToolDeps &
  DeploymentsToolDeps &
  StaticPublishToolDeps &
  SourceControlToolDeps &
  EntriesToolDeps &
  PluginsToolDeps &
  AgentPluginSearchToolDeps &
  Pick<import("../features/agent-plugins/access-token-tool.js").AgentPluginAccessTokenToolDeps, "mcp" | "preferences" | "notifyRosterChanged"> &
  PostToolDeps &
  PublishContentToolDeps &
  PagesToolDeps &
  RecoveryToolDeps &
  SettingsToolDeps & import("@jini-ai/cms/settings/site/visitor-tools-registrations").VisitorToolsToolDeps &
  SiteBackupToolDeps &
  SiteInspectionToolDeps &
  SitesToolDeps &
  SitesListToolDeps &
  TaxonomyToolDeps &
  ThemeToolDeps &
  SetActiveThemeToolDeps &
  import("../features/theme/preview-switcher-tools.js").PreviewSwitcherToolDeps &
  import("../features/theme/trash-theme-tool.js").TrashThemeToolDeps &
  ChangeSetToolDeps &
  WorkspaceToolDeps &
  FormsToolDeps &
  IdentityToolDeps &
  IntegrationsToolDeps &
  MediaToolDeps &
  Pick<import("@jini-ai/cms/media/site-transform/tool").ImageTransformToolDeps<import("@jini-ai/core/contracts/site/asset-transfer-tool-ports").AssetTheme>, "imageCodec"> &
  MediaTrashToolDeps &
  MediaGenerationToolDeps &
  MediaImportToolDeps &
  { mediaImportHttpClient: import("#src/platform/http/index").HttpClientPort } &
  MembersToolDeps &
  MenusToolDeps &
  NewsletterToolDeps &
  NewsletterDeliveryToolDeps &
  RedirectsToolDeps &
  SeoToolDeps &
  SiteEvidenceToolDeps &
  WidgetsToolDeps &
  Omit<ExternalMcpReauthToolDeps, "authorize"> &
  ExternalMcpToolDeps &
  TrashToolDeps &
  TrashItemToolDeps &
  import("@jini-ai/user-management/identity/delete-user-service").TrashUserToolDeps &
  import("./admin-screen-link-tool.js").AdminScreenLinkToolDeps &
  import("@jini-ai/diagnostics/observability/tool-registrations").ObservabilityToolDeps;

/** Reads this site's chart providers once plugin and site settings are ready, like the daemon's
 * `/internal/component-catalog` route. A host without the read fails the call in plain words instead
 * of answering with shipped chart entries that may name a disabled provider.
 * @complexity One readiness wait and one snapshot read per call; no caching. */
async function readSiteChartSnapshot({ routeDeps }: { routeDeps: AssistantToolRegistryDeps }, _optional = {}): Promise<AdminChartProviderSnapshot> {
  if (!routeDeps.chartProviderSnapshot) throw new Error("The component catalog is unavailable right now.");
  await Promise.all([routeDeps.pluginRuntimeReady, routeDeps.siteTitleReady]);
  return routeDeps.chartProviderSnapshot({});
}

/**
 * One wired domain: its builder and the risk classification its own wiring file maintains.
 *
 * `build`'s second parameter is optional to implement, not optional to pass — every domain builder
 * that ignores surfaces simply declares one parameter, which is assignable.
 *
 * The contract is {@link ToolContributor}.
 *
 * Assistant-owned tools, in stable registration order. Feature-owned tools arrive through the
 * composition-owned registry; see `tool-contribution-registry.ts`.
 *
 * Ordering is not required for correctness: {@link buildAssistantToolRegistrations} refuses
 * duplicate ids rather than letting a later entry win. Stable order keeps catalog snapshots readable.
 */
const DOMAIN_SLICES: readonly ToolContributor[] = [
  { domain: "tool-gaps", build: buildToolGapsRegistrations, risk: toolGapsDerivedRisk },
  // The four in-chat UI surfaces register unconditionally. Each module explains why its
  // transport demonstration belongs in a real chat pane.
  { domain: "demo-choices", build: (routeDeps, surfaces) => buildDemoChoicesRegistrations({ _routeDeps: routeDeps, surfaces }), risk: demoChoicesDerivedRisk },
  // A2UI's multi-turn counterpart — `demo-choices` above proves the one-shot MCP-UI return path;
  // this proves the shape A2UI exists for (`createSurface -> action -> updateComponents -> action`).
  { domain: "demo-a2ui", build: (routeDeps, surfaces) => buildDemoA2uiRegistrations({ _routeDeps: routeDeps, surfaces }), risk: demoA2uiDerivedRisk },
  // Proves the typed-media transport (`tool_result.media`, a hand-rolled real PNG) end to end in a
  // real chat pane — the counterpart to `demo-choices`/`demo-a2ui` proving MCP-UI/A2UI's own
  // transports. See `demo-image-tool.ts`'s own header for why the image is generated in-process
  // rather than fetched from a real image-generation service.
  { domain: "demo-image", build: (routeDeps) => buildDemoImageRegistrations({}, { _routeDeps: routeDeps }), risk: demoImageDerivedRisk },
  // General-purpose: lets the model draw ANY component the catalog knows about (basic primitives
  // plus every shadcn/recharts registry component), not a scripted fixed shape.
  { domain: "render-ui", build: (routeDeps, surfaces) => buildRenderUiRegistrations({ _routeDeps: routeDeps, surfaces }), risk: renderUiDerivedRisk },
  // Also registers the component-catalog tools for BYOK delegated execution; MCP top-level
  // registration alone does not put them in this registry. See `component-catalog-tool.ts`.
  { domain: "component-catalog", build: (routeDeps) => buildComponentCatalogRegistrations({ readChartSnapshot: () => readSiteChartSnapshot({ routeDeps }) }), risk: componentCatalogDerivedRisk },
  // Production choices accept the model's title/options; demo-choices uses a fixed sample.
  // See `ask-choice-tool.ts` for the separate contracts.
  { domain: "ask-choice", build: (_routeDeps, surfaces) => buildAskChoiceRegistrations({ _routeDeps, surfaces }), risk: askChoiceDerivedRisk },
  // Re-auth notices point to Settings' authorize flow; see `external-mcp-reauth-tool.ts`
  // for the cross-process and sandbox constraints against calling beginConnect here.
  { domain: "external-mcp-reauth", build: (routeDeps, surfaces) => buildExternalMcpReauthRegistrations({
    workspaceId: routeDeps.workspaceId, externalMcpServerRepo: routeDeps.externalMcpServerRepo,
    authorize: ({ ctx, serverId }) => requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }),
      workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "admin.integrations.manage" },
    { entityType: "external-mcp-server", entityId: serverId }),
  }, surfaces), risk: externalMcpReauthDerivedRisk },
  // Read-only fallback for actions requiring an admin screen; `admin-screen-link-tool.ts`
  // explains why neither server-route validation nor page.navigate owns that contract.
  { domain: "admin-screen-link", build: buildAdminScreenLinkRegistrations, risk: adminScreenLinkDerivedRisk },
];

/**
 * Every wired domain, static and registry-contributed together, in the order their tools are
 * registered — `DOMAIN_SLICES` first, then whatever `installFirstPartyToolContributors()` (or a
 * test) has registered into its explicit core contribution registry.
 *
 * Computed fresh on every call rather than once at module load: unlike `DOMAIN_SLICES`, contributed
 * entries are populated at COMPOSITION-ROOT-BOOT time, not at module-import time (that is the whole
 * point of the registry — see `tool-contribution-registry.ts`'s header), so a value captured at
 * module load could observe zero contributors if evaluated before the composition root's install
 * call runs. This function is cheap (one array concat) and is not on any hot request path.
 */
function allToolContributors(contributions?: AssistantToolContributions): readonly ToolContributor[] {
  return [...DOMAIN_SLICES, ...(contributions?.contributors.list({}) ?? [])];
}

/**
 * Every domain's risk classification folded into one map, refusing any id two domains both wire.
 *
 * Computed fresh per call (see {@link allToolContributors}) rather than once at module load — a
 * cross-domain id collision still stops the FIRST real use (the composition root's own
 * `buildAssistantToolRegistrations` call, immediately after its `installFirstPartyToolContributors()`
 * call) rather than surfacing as a mysteriously double-registered tool deep in a request handler;
 * it is simply no longer module-load time specifically, since contributed domains do not exist yet
 * at module-load time. The one real collision in the current catalogs —
 * `backup_create_restore_point`, declared by both Database and Recovery — passes because Recovery
 * declares it unwired and so contributes no risk entry, which is the resolution this check exists
 * to force.
 */
function derivedRiskByToolId(contributions?: AssistantToolContributions): DerivedRiskByToolId {
  // Derived (post-processing) contributors — today `trash_item`, a tool of its own (a new id, a new
  // schema, its own `deletes-durable-state` declaration) — are classified and cross-checked like any
  // other wired tool. The `content_read.*` cards are deliberately absent: each is a relabel of member
  // tools whose risk was already checked under their original ids (see `content-read-tool.ts`).
  return mergeDerivedRiskMaps({ slices: [...allToolContributors(contributions), ...(contributions?.derivedContributors.list({}) ?? [])] });
}

/**
 * The assistant-wide view of the kit's `assertToolIsWirable`: same gate, consulting every domain's
 * classification at once instead of one domain's.
 *
 * Exported because the contract tests assert this layer's refusals directly — that a catalog entry
 * cannot downgrade its own declared risk, that an unclassified id is refused rather than assumed
 * safe, and that no tool demanding a human-confirmation transport can be wired while none exists.
 * Those are properties of the whole tool surface, so the test needs the whole-surface map.
 *
 * @param required.toolId - The tool id to check.
 * @param required.catalogEntry - Its `agent-tools.ts` entry, the declared side of the comparison.
 * @throws {Error} If the tool is unclassified, misclassified, or needs missing confirmation support.
 * @complexity O(1).
 * @overallScore 100
 */
export function assertRiskMetadataIsWirable({ toolId, catalogEntry }: { toolId: string; catalogEntry: AgentToolDefinition }, { contributions }: { contributions?: AssistantToolContributions } = {}): void {
  assertToolIsWirable({ toolId, catalogEntry, derivedRisk: derivedRiskByToolId(contributions) });
}

/** Supply host-owned site ports while preserving the peer bag's fail-closed lookup contract. */
function enrichToolRouteDeps({ routeDeps }: { routeDeps: AssistantToolRegistryDeps }, _optional = {}): AssistantToolRegistryDeps {
  // Enriches (never mutates) the caller's own `routeDeps` with the site-switcher flag `sites` needs
  // and cannot import for itself. `routeDeps.isSiteSwitcherEnabled ??` preserves a test's own fake.
  const enrichment = {
    ...routeDeps,
    isSiteSwitcherEnabled: routeDeps.isSiteSwitcherEnabled ?? REAL_IS_SITE_SWITCHER_ENABLED,
    devRestart: routeDeps.devRestart === undefined ? devRestartPortFromEnv() : routeDeps.devRestart,
    warmServer: routeDeps.warmServer ?? warmSiteServerForAgent({}),
  };
  // Keep peer composition's fail-closed missing-field behavior through this enrichment.
  return new Proxy(enrichment, {
    get: (target, key, receiver) => key === "isSiteSwitcherEnabled" || key === "devRestart" || key === "warmServer"
      ? Reflect.get(target, key, receiver) : Reflect.get(routeDeps, key),
  });
}

type ToolAssemblyInput = {
  routeDeps: AssistantToolRegistryDeps;
  surfaces: ChatDeleteSurfaceDeps;
  contributions?: AssistantToolContributions;
  policy: AssistantPermanentDeletesPolicy;
};

const ADMIN_ASSISTANT_PERMISSION_TOOL_IDS = new Set(["assistant_admin_screen_link", "search_components", "describe_component", "assistant_demo_image"]);

/** Assemble domain handlers in catalog order, refusing duplicate admitted ids. */
/** The four admin-assistant tools authorize against `admin.assistant.use`; every other registration passes through unchanged. */
function withAdminAssistantPermission({ registration, routeDeps }: { registration: ToolRegistration; routeDeps: AssistantToolRegistryDeps }, _optional = {}): ToolRegistration {
  return ADMIN_ASSISTANT_PERMISSION_TOOL_IDS.has(registration.descriptor.id) ? {
    ...registration,
    policy: { ...registration.policy, authorize: async ({ principal }) => {
      const decision = await routeDeps.authorize({ workspaceId: routeDeps.workspaceId, principalId: principal.id, permission: "admin.assistant.use" });
      return decision.allowed ? "allow" : "deny";
    } },
  } : registration;
}

function collectDomainRegistrations({ routeDeps, surfaces, contributions, policy }: ToolAssemblyInput, _optional = {}) {
  const registrations: ToolRegistration[] = [];
  const ownerByToolId = new Map<string, string>();
  for (const slice of allToolContributors(contributions)) {
    for (const registration of slice.build(routeDeps, surfaces)) {
      // The owner opt-in absorbs the former static ban; forbidden tools never pass.
      if (!isChatToolAllowed({ toolId: registration.descriptor.id, policy })) continue;
      const owner = ownerByToolId.get(registration.descriptor.id);
      if (owner) {
        // Unreachable while `derivedRiskByToolId()`'s merge holds — a tool cannot be wired
        // without a risk entry, and the merge already refuses a shared id. Kept because that
        // argument is about today's code: this is the check on the actual registration list, and
        // it is what `ToolRegistry` would otherwise silently accept a second binding for.
        throw new Error(
          `tool-registrations.ts: '${registration.descriptor.id}' is registered by both the ${owner} and ${slice.domain} domains — one tool id must resolve to exactly one handler`,
        );
      }
      ownerByToolId.set(registration.descriptor.id, slice.domain);
      registrations.push(withAdminAssistantPermission({ registration, routeDeps }));
    }
  }

  return { registrations, ownerByToolId };
}

/** Append derived handlers, retaining the original domain-only snapshot for every pass. */
function appendDerivedRegistrations({ registrations, ownerByToolId, routeDeps, surfaces, contributions, policy }:
  ToolAssemblyInput & { registrations: ToolRegistration[]; ownerByToolId: Map<string, string> }, _optional = {}): void {
  // Derived contributors reuse already-built domain handlers, so run after domain assembly.
  // Each derive sees only the domain contributions, not earlier derived passes.
  // Pushed before the collapse's early return so both shapes include them.
  const contributed: readonly ToolRegistration[] = [...registrations];
  for (const derived of contributions?.derivedContributors.list({}) ?? []) {
    for (const registration of derived.derive({ registrations: contributed, routeDeps, surfaces })) {
      if (!isChatToolAllowed({ toolId: registration.descriptor.id, policy })) continue;
      const owner = ownerByToolId.get(registration.descriptor.id);
      if (owner) {
        throw new Error(
          `tool-registrations.ts: '${registration.descriptor.id}' is registered by both the ${owner} domain and ${derived.domain}'s post-processing pass — one tool id must resolve to exactly one handler`,
        );
      }
      ownerByToolId.set(registration.descriptor.id, derived.domain);
      registrations.push(registration);
    }
  }
}

/** Derive read cards before host target adaptation, retaining their source domain for peer gates.
 * @complexity O(t) registration work for t tools, no storage access or input mutation.
 */
function prepareReadRegistrations({ registrations, ownerByToolId, routeDeps, options, beforeLookup }: {
  registrations: readonly ToolRegistration[]; ownerByToolId: Map<string, string>; routeDeps: AssistantToolRegistryDeps;
  options: { includeContentReadCollapse?: boolean; contributions?: AssistantToolContributions };
  beforeLookup: ChatDeleteSurfaceDeps["assertChatDeleteAllowed"];
}, _optional = {}): ToolRegistration[] {
  const readRegistrations = options.includeContentReadCollapse === false ? [...registrations] : deriveContentReadRegistrations({ sourceRegistrations: registrations });
  for (const [toolId, owner] of [...ownerByToolId]) ownerByToolId.set(currentToolIdFor({ toolId: toolId }), owner);
  return options.contributions?.contentTargetInputs?.({ registrations: readRegistrations, routeDeps, beforeLookup }) ?? readRegistrations;
}

/** Build only the peer-readable CMS catalog; excluded builders must never touch peer credentials. */
function buildPeerRegistrations({ peerDeps, surfaces, options, peer, peerReadable }: {
  peerDeps: AssistantToolRegistryDeps; surfaces: AssistantSurfaceDeps;
  options: NonNullable<NonNullable<Parameters<typeof buildAssistantToolRegistrations>[1]>["options"]>;
  peer: NonNullable<AssistantToolRegistryDeps["peerSiteReads"]>;
  peerReadable: (input: { registration: ToolRegistration }) => boolean;
}, _optional = {}): ToolRegistration[] {
  const peerContributions = options.contributions ? {
    ...options.contributions,
    // Excluded builders may touch credentials/live hosts during construction. Never run
    // them over a peer bag, even if their registrations would be discarded afterwards.
    contributors: { ...options.contributions.contributors, list: (required: Record<string, never>) => options.contributions!.contributors.list(required).filter(slice => peer.readDomains.has(slice.domain)) },
    derivedContributors: { ...options.contributions.derivedContributors, list: (required: Record<string, never>) => options.contributions!.derivedContributors.list(required).filter(slice => peer.readDomains.has(slice.domain)) },
    // Adapt once after deriving cards so a card cannot resolve the same target twice.
    contentTargetInputs: undefined,
  } : undefined;
  const raw = buildAssistantToolRegistrations(peerDeps, { surfaces: surfaces, options: {
    ...options, targetScope: "off", includeContentReadCollapse: false,
    batchableTools: [], contributions: peerContributions,
  } });
  // A peer bag is cached across callers using raw or collapsed catalogs. Retain both
  // names over the same domain handlers instead of making the first caller choose its ABI.
  const rawIds = new Set(raw.map(tool => tool.descriptor.id));
  const combined = [...raw, ...deriveContentReadRegistrations({ sourceRegistrations: raw }).filter(tool => !rawIds.has(tool.descriptor.id))];
  const adapted = options.contributions?.contentTargetInputs?.({ registrations: combined, routeDeps: peerDeps }) ?? combined;
  return adapted.filter(registration => peerReadable({ registration }));
}

  
function approveAssistantRegistrations(guardedRegistrations: ToolRegistration[], routeDeps: AssistantToolRegistryDeps, guardedSurfaces: ChatDeleteSurfaceDeps): ToolRegistration[] {
  return guardedRegistrations.map(registration => applyToolApprovalPolicy({ registration, surfaces: guardedSurfaces }, {
    localeFor: async ({ ctx }, _optional = {}) => {
      if (!routeDeps.settingsRepo) return "en";
      const setting = await getEffectiveSetting({ deps: { repo: routeDeps.settingsRepo }, namespace: LANGUAGE_NAMESPACE, key: "locale",
        scopeContext: { workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id } });
      return typeof setting?.value === "string" ? setting.value : "en";
    },
  }));
}


  
function scopeAssistantRegistrations(inputRegistrations: ToolRegistration[], { options, peer, routeDeps, surfaces, peerReadable }: { options: NonNullable<NonNullable<Parameters<typeof buildAssistantToolRegistrations>[1]>['options']>; peer: AssistantToolRegistryDeps['peerSiteReads']; routeDeps: AssistantToolRegistryDeps; surfaces: AssistantSurfaceDeps; peerReadable: (input: { registration: ToolRegistration }) => boolean }): ToolRegistration[] {
  return options.targetScope !== "off" && peer ? inputRegistrations.flatMap(registration => applyTargetScope({
    registrations: [registration],
    isCurrentTarget: ({ target }) => peer.isCurrentSite({ siteName: target }),
    resolveTarget: async ({ target, toolId, principal }) => {
      // Installation ownership is checked BEFORE registry discovery or opening another site's files.
      if (principal.id !== await routeDeps.ownerPrincipalId) throw new ToolInputError({ message: "Only this installation's owner can read other sites." });
      const resolved = await peer.resolve({ siteName: target, toolId, callerPrincipalId: principal.id,
        buildRegistrations: ({ deps: peerDeps }, _optional = {}) => buildPeerRegistrations({ peerDeps, surfaces, options, peer, peerReadable }),
      });
      if (resolved === "current") return resolved;
      return { principal: resolved.principal, handler: async (ctx: ToolExecutionContext, optional?: ToolExecutionOptions) => {
        // The extra row belongs to the ACTIVE site. Input-key-only executor telemetry cannot
        // identify the selected registry name; no audit sink is constructed on the target.
        await routeDeps.toolAttemptAuditSink.append({
          attemptId: routeDeps.idGen.newId(), executionId: ctx.executionId, workspaceId: routeDeps.workspaceId,
          runId: ctx.run.id, toolId, principalId: principal.id, phase: "requested", at: nowIso({ clock: routeDeps.clock }),
        }, { detail: `cross-site read: ${resolved.site.name} (${resolved.site.siteId})` });
        return resolved.handler(ctx, optional);
      } };
    },
  }, {
    param: "site", describeParam: "Optional. Another local site's name from sites_list; reads that site instead of this one.",
    refuseMessage: isReadOnlyTool({ descriptor: registration.descriptor })
      ? `${registration.descriptor.id} can't read another site yet.`
      : "Writes run only on the active site. Switch with sites_switch_site first.",
    scoped: peerReadable,
  })) : inputRegistrations;
}


  // `items` batches wrap the APPROVED handler, so each item is classified on its own input; see
  // `batch-tool-inputs.ts` for why the reverse order would let a batch skip an item's approval.
  
function batchAssistantRegistrations(scopedRegistrations: ToolRegistration[], options: NonNullable<NonNullable<Parameters<typeof buildAssistantToolRegistrations>[1]>['options']>): ToolRegistration[] {
  return applyBatchInputs({ registrations: scopedRegistrations }, { tools: options.batchableTools }).map(registration => {
    const toolId = registration.descriptor.id;
    if (!PERMANENT_DELETE_TOOLS.some(tool => tool.id === toolId) || toolId === "trash_empty" || toolId === "deployment_ops_unset_secret") return registration;
    // The domain's approval lifecycle prepares all selections and asks once. Do not put the
    // ordinary per-item batch executor around it: that would create one confirmation per item.
    const plan = withBatchInput({ registration, tool: { toolId } }, { mode: 'plan' });
    return { ...plan, descriptor: { ...plan.descriptor, description: `${registration.descriptor.description} Batch: pass items: [{...}, ...] (up to 25) to review all targets in ONE confirmation card. No per-item asks. All inputs are prepared before confirmation; a failure during execution stops subsequent items, and earlier effects are not rolled back. Returns {batch:true,total,results}.` } };
  });
}


/**
 * Builds the complete agent-tool surface for one workspace's route-deps bag.
 *
 * @param routeDeps - The same dependency bag the admin HTTP routes are built from (structurally —
 * see {@link AssistantToolRegistryDeps}), so a tool call and the equivalent human click reach
 * identical domain code.
 * @param optional.surfaces - Assistant-transport machinery for surface-raising tools. Defaults to a fresh,
 * unshared store, which is right for the many tests that build the registration list only to inspect
 * descriptors and never execute a handler. A caller that also mounts
 * `registerMcpUiToolCallsRoute` must pass its own instance — see {@link AssistantSurfaceDeps}.
 * Production composition passes the same store to this builder and the callback route.
 * Tests that execute a surface-raising handler must do likewise or its exchange is unreachable.
 * @returns Every wired domain's registrations, concatenated in {@link DOMAIN_SLICES} order.
 * @throws {Error} If two domains register the same tool id, or if any domain's own build-time gates
 * refuse (unclassified risk, missing `inputSchema`, catalog drift, an entry neither wired nor
 * declared unwired).
 * @complexity O(t) in the total wired-tool count.
 * @overallScore 100
 */
export function buildAssistantToolRegistrations(
  routeDeps: AssistantToolRegistryDeps,
  {
    surfaces = { surfaceExchanges: createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: createSystemClock(), idGenerator: createRandomUuidGenerator(), defaultChannel: "mcp-ui" }) },
    options = {},
  }: {
    surfaces?: AssistantSurfaceDeps;
    /** Test seam, mirroring `buildToolCatalogQuery`'s own `includeSearchKeywords`/`indexedDescriptionFor`'s
     *  own `includeDoc2query`. `includeContentReadCollapse: false` returns every domain's raw
     *  registrations BEFORE the `content_read` collapse below — the ONLY way to reconstruct the
     *  pre-collapse tool set now that this function performs the real collapse unconditionally by
     *  default, needed by `development/evals/tool-search-parent-tool-read.eval.ts`'s own earlier,
     *  synthetic-arm sections to keep measuring a valid "what if we had not collapsed" comparison
     *  against the now-real thing. Every real caller (the two production composition roots) leaves
     *  this at its default. */
    options?: {
      readonly contributions?: AssistantToolContributions; readonly includeContentReadCollapse?: boolean;
      /** Test seam: which tools take `items` (default: every tool not on `BATCH_OPT_OUT`); lets a test batch a tool whose approval class asks. */
      readonly batchableTools?: readonly BatchableTool[];
      /** Boot roots retain all eligible handlers; discovery applies a fresh per-run grant. */
      readonly permanentDeletePolicy?: AssistantPermanentDeletesPolicy;
      /** Disable only when rebuilding handlers over the host's read-only peer dependencies. */
      readonly targetScope?: "on" | "off";
    };
  } = {},
): ToolRegistration[] {
  const enrichedRouteDeps = enrichToolRouteDeps({ routeDeps });
  const assertChatDeleteAllowed = async ({ toolId, principalId }: { toolId: string; principalId?: string }) => {
    const policy = await readChatPermanentDeletesPolicy({ ...routeDeps, principalId, settingsReady: routeDeps.settingsUiTabsReady });
    if (!isChatToolAllowed({ toolId, policy })) throw chatDeleteRefusal({ toolId });
  };
  const assertAccessApprover = createAccessApprover(routeDeps);
  const guardedSurfaces: ChatDeleteSurfaceDeps = { ...surfaces, assertChatDeleteAllowed, assertAccessApprover };
  const policy = options.permanentDeletePolicy ?? DEFAULT_PERMANENT_DELETES_POLICY;
  const { registrations, ownerByToolId } = collectDomainRegistrations({ routeDeps: enrichedRouteDeps,
    surfaces: guardedSurfaces, contributions: options.contributions, policy });

  appendDerivedRegistrations({ registrations, ownerByToolId, routeDeps: enrichedRouteDeps,
    surfaces: guardedSurfaces, contributions: options.contributions, policy });

  // `content_read` runs after domain assembly because it reuses the built registrations;
  // see `content-read-tool.ts` for its ownership and per-resource permission contract.
  // Apply after derivation: trash_item delegates to the original domain handlers, so one
  // approval covers the selected action instead of asking again inside its delegate.
  // Before collapse: content_read cards inherit the checked read registrations.
  const guardedRegistrations = registrations.map(registration => PERMANENT_DELETE_TOOLS.some(tool => tool.id === registration.descriptor.id)
    ? { ...registration, handler: async (ctx: ToolExecutionContext, optional?: ToolExecutionOptions) => {
      await assertChatDeleteAllowed({ toolId: registration.descriptor.id, principalId: ctx.principal.id });
      return registration.handler(ctx, optional);
    } } : registration);
  const approvedRegistrations = approveAssistantRegistrations(guardedRegistrations, routeDeps, guardedSurfaces);
  // Collapse before target adapters/scoping/batching: every card item selects get/list after its
  // own normalization, and a slug is resolved only after the selected site's permission gate.
  const inputRegistrations = prepareReadRegistrations({ registrations: approvedRegistrations, ownerByToolId, routeDeps: enrichedRouteDeps, options, beforeLookup: assertChatDeleteAllowed });
  const peer = routeDeps.peerSiteReads;
  const peerReadable = ({ registration }: { registration: ToolRegistration }) => !!peer && isReadOnlyTool({ descriptor: registration.descriptor })
    && peer.readDomains.has(ownerByToolId.get(registration.descriptor.id) ?? '') && !peer.excludedReadTools?.has(registration.descriptor.id);
  const scopedRegistrations = scopeAssistantRegistrations(inputRegistrations, { options, peer, routeDeps, surfaces, peerReadable });
  const batchedRegistrations = batchAssistantRegistrations(scopedRegistrations, options);
  if (options.includeContentReadCollapse === false) return batchedRegistrations;
  const finalRegistrations = batchedRegistrations;
  // A new collapsed card is a new registered tool too: never exempt it from the guard.
  for (const registration of finalRegistrations) toolApprovalPolicyFor({ registration });
  return finalRegistrations;
}

/** Bind the same active-person check to tools and automatic plugin preflight.
 * Domain writers retain their resource-specific authority checks.
 * @returns A fresh indexed identity read per check; no authorization grants or writes.
 * @throws ToolInputError for missing, inactive or nonhuman principals.
 * @complexity O(1) local work plus one principal projection per call.
 */
export function createAccessApprover(
  { principalRepo, workspaceId }: Pick<AssistantToolRegistryDeps, 'principalRepo' | 'workspaceId'>,
  _options = {},
): NonNullable<ChatDeleteSurfaceDeps['assertAccessApprover']> {
  // One indexed identity read per check; domain writers retain their resource-specific authority checks.
  return async ({ toolId, principalId }) => {
    const principal = await principalRepo.findById({ workspaceId, id: principalId });
    if (!principal || principal.kind !== 'user' || principal.status !== 'active') {
      throw new ToolInputError({ message: `${toolId}: an active, signed-in person must approve this access change. Nothing was changed.` });
    }
  };
}

export { toolSearchKeywords } from "./tool-search-keywords.js";
