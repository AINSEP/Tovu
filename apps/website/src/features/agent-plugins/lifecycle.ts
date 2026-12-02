import { orFallback } from "@jini-ai/core/errors/idioms";
import type { Tracker } from "@jini-ai/core/contracts/site/diagnostics-observability";
/** Tovu host binding for the single Jini lifecycle owner. Only ABI translation and product policy
 * live here; extraction, containment, trust, digest selection, activation and rollback stay in Jini.
 */
import path from "node:path";
import { createTovuAgentPluginLock } from "./lock-diagnostics.js";
import * as nodeFs from "node:fs/promises";
import {
  createAgentPluginLifecycle, type AgentPluginLifecycleOptional,
  type InstallAgentPluginRequired as JiniInstallRequired,
  type SeedBundledAgentPluginsRequired as JiniSeedRequired,
  type RetireBundledAgentPluginsRequired as JiniRetireRequired,
  type TrustedPluginPackagesQuery as JiniTrustedQuery, type TrustedPluginPackage,
  type AgentPluginDeliveryMode, type PluginContributionDefinition,
  type LoadPluginContributionsOptional, type FilesystemPort,
} from "@jini-ai/agent-plugins/lifecycle";
import { createNodeAgentPluginEffects } from "@jini-ai/node-adapters/agent-plugins";
import { writeJsonFileAtomicAsync } from "@jini-ai/platform/fs";
import { readBootIdentity, withFileLock } from "@jini-ai/platform/fs/file-lock";
import type { AgentPluginLayout, AgentPluginWorkspaceLayout } from "@jini-ai/core/contracts/headless/plugin-host";
import { migrateSiblingAgentPluginLayouts, migrateSiteAgentPluginLayouts, withAgentPluginWorkspaceLock } from "./memory.js";
import { carryPluginRenameActivation } from "@jini-ai/agent-plugins/site/deploy-split-activation";
import type { BundledIdUpgradeOutcome, BundledIdUpgradePort } from "@jini-ai/agent-plugins/site/bundled-id-upgrade";
import { seedWithTovuRenamedBundledPlugins } from "./bundled-id-upgrade.js";
import { UNTESTED_PLUGIN_GUIDANCE } from "@jini-ai/agent-plugins/lifecycle/host-tools";
import { assertAgentPluginReady, findSoonAgentPlugin, readHostPluginMaturity, type SoonCatalogPort } from "@jini-ai/agent-plugins/site/soon-lock";
import { readHostPluginRefOverlays, removeChatRefusedToolPermissions, splitHostPluginRefRequest, type HostPluginRefOptions } from "@jini-ai/agent-plugins/site/host-plugin-guidance";
import { TOVU_LEGACY_MCP_ALIASES } from "./mcp-host-bindings.js";
import { agentPluginOverlaysDir } from "./host-overlays-dir.js";
import { BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED, HOST_SOON_AGENT_PLUGINS, RETIRED_BUNDLED_AGENT_PLUGINS, formatPluginToolPointer } from "./bundled-catalog.js";
import {
  readSupersessions, supersededDescriptorRefusal, supersededPackageRefusal, createBundledSourceManifestReader,
  type SupersessionManifestsPort,
} from "@jini-ai/agent-plugins/site/supersession";
import type {
  AgentPluginArchiveEntry as JiniArchiveEntry, AgentPluginArchiveReaderPort as JiniArchiveReader,
  AgentPluginLayoutPort, UninstallAgentPluginRequired as JiniUninstallRequired,
  InstalledAgentPlugin as JiniInstalledAgentPlugin,
} from "@jini-ai/core/contracts/site/agent-plugins-lifecycle";

export {
  AgentPluginInstallError, AgentPluginNotFoundError, AgentPluginNotUninstallableError,
  AgentPluginChangedSincePreviewError, PackagePathViolation, BUNDLED_DIGESTS_FILENAME,
  defineExecutablePluginContribution, defineProviderContribution, contributeProviders,
} from "@jini-ai/agent-plugins/lifecycle";
export type {
  AgentPluginInstallErrorCode, InstallAgentPluginOptional, StagedTree, SeededAgentPluginOutcome,
  SeedBundledAgentPluginsResult, RetiredAgentPluginOutcome, RetiredAgentPluginSuccessorOutcome,
  RetireBundledAgentPluginsOptional, BundledAgentPluginDigests, SeededBundledAgentPluginDigest,
  InstalledDigestIdentity, PackedAgentPluginArchive, AgentPluginSearchSkill,
  AgentPluginSearchCandidate, AgentPluginSearchMatch, TrustedPluginPackage, TrustedPluginVerdict,
  AgentPluginDeliveryMode, ResolveAgentPluginRefsResult, PluginContributionDefinition,
} from "@jini-ai/agent-plugins/lifecycle";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "./identity-read-policy.js";
export { BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED, RETIRED_BUNDLED_AGENT_PLUGINS } from "./bundled-catalog.js";

/** The host exposes zero-argument entry streams while the owner receives object arguments. */
export type AgentPluginArchiveEntry = Exclude<JiniArchiveEntry, { readonly kind: "file" }> |
  (Omit<Extract<JiniArchiveEntry, { readonly kind: "file" }>, "openReadStream"> & { readonly openReadStream: () => AsyncIterable<Uint8Array> });
/** Entries remain a pure function of archive bytes: metadata and extraction iterate twice. */
export interface AgentPluginArchiveReaderPort {
  entries(required: { archive: Uint8Array }, optional?: Record<string, never>): AsyncIterable<AgentPluginArchiveEntry>;
}
export type InstallAgentPluginRequired = Omit<JiniInstallRequired, "layout" | "archiveReader"> & { readonly layout: AgentPluginLayout; readonly archiveReader: AgentPluginArchiveReaderPort };
export type UninstallAgentPluginRequired = Omit<JiniUninstallRequired, "layout"> & { readonly layout: AgentPluginLayout };
export type SeedBundledAgentPluginsRequired = Omit<JiniSeedRequired, "layout"> & { readonly layout: AgentPluginLayout };
export type RetireBundledAgentPluginsRequired = Omit<JiniRetireRequired, "layout"> & { readonly layout: AgentPluginLayout };
/** Jini's seed report plus this host's publisher-ID upgrade outcomes (`bundled-id-upgrade.ts`), when any ran. */
export type TovuSeedBundledAgentPluginsResult = import("@jini-ai/agent-plugins/lifecycle").SeedBundledAgentPluginsResult & {
  readonly idUpgrades?: readonly BundledIdUpgradeOutcome[] | undefined;
};
export type TrustedPluginPackagesQuery = Omit<JiniTrustedQuery, "onInactive"> & { readonly onInactive?: (plugin: TrustedPluginPackage) => Promise<void> };

/** Adapt the host's validated workspace layout to the lifecycle owner's port. */
function ownerLayout(layout: AgentPluginLayout): AgentPluginLayoutPort {
  return { root: layout.root, forWorkspace: ({ workspaceId }) => {
    const workspace = layout.forWorkspace({ workspaceId });
    return { ...workspace, pluginDataDir: ({ pluginId }) => workspace.pluginDataDir({ pluginId }) };
  } };
}
function hostLayout(layout: AgentPluginLayoutPort): AgentPluginLayout {
  return { root: layout.root, workspacesDir: path.join(layout.root, "ws"), forWorkspace: ({ workspaceId }, _optional = {}) => {
    const workspace = layout.forWorkspace({ workspaceId });
    return { ...workspace, pluginDataDir: ({ pluginId }, _optional = {}) => workspace.pluginDataDir({ pluginId }) };
  } };
}
function ownerReader(reader: AgentPluginArchiveReaderPort): JiniArchiveReader {
  return { async *entries({ archive }) {
    for await (const entry of reader.entries({ archive })) {
      yield entry.kind === "file" ? { ...entry, openReadStream: (_input = {}) => entry.openReadStream() } : entry;
    }
  } };
}

/** Reads the delivery mode for this process. An unset or unrecognised value is inject — an A/B
 * affordance must never change production behaviour by typo. */
export function resolveAgentPluginDeliveryMode(env: { readonly TOVU_AGENT_PLUGIN_DELIVERY?: string } = process.env): AgentPluginDeliveryMode {
  return env.TOVU_AGENT_PLUGIN_DELIVERY === "pointer" ? "pointer" : "inject";
}

// Preview and write paths reindex the same package; preserve its first diagnostic per process.
const reportedIdentityWarnings = new Set<string>();

type LifecycleOwner = ReturnType<typeof createAgentPluginLifecycle>;
type TovuLifecycleOptional = { readonly lock?: typeof withFileLock; readonly warnLock?: (message: string) => void; readonly bundledSourceRoot?: string; readonly productTracker?: () => Pick<Tracker, 'capture'>; readonly filesystem?: FilesystemPort; readonly identityAdmission?: AgentPluginLifecycleOptional["identityAdmission"]; readonly mcpProvisioning?: import("@jini-ai/agent-plugins/lifecycle").AgentPluginMcpProvisioningPort; readonly supersessionManifests?: SupersessionManifestsPort; readonly hostOverlaysDir?: string };
const UNBOUND_LIFECYCLE_MESSAGE = "This lifecycle binding does not provide network installation or MCP provisioning";

/** Product policy for the owner: activation analytics, identity warnings, layout migration and recovery text.
 * `ownerRef` resolves the owner lazily because the policy is an input to constructing it. */
function buildLifecyclePolicy({ optional, ownerRef }: { optional: TovuLifecycleOptional; ownerRef: () => LifecycleOwner }): AgentPluginLifecycleOptional {
  return {
    onActivationChanged: ({ pluginId, actor, enabled }) => optional.productTracker?.().capture({ name: enabled ? "agent_plugin_enabled" : "agent_plugin_disabled", userId: actor }, { properties: { pluginId, pluginKind: "agent", source: "shared" } }),
    ...(optional.identityAdmission ? { identityAdmission: optional.identityAdmission } : {}),
    onEvent: ({ event, message, pluginId }) => {
      if (event === 'agent-plugin-identity-warning' && pluginId !== undefined) {
        const key = JSON.stringify([pluginId, message]);
        if (reportedIdentityWarnings.has(key)) return;
        reportedIdentityWarnings.add(key);
      }
      // Installed mcp.json metadata warnings keep this host's `[agent-plugins]` log prefix.
      console.warn(event.startsWith("migration") ? `[agent-plugins:${event}] ${message}` : event === "agent-plugin-metadata-warning" ? `[agent-plugins] ${message}` : message);
    },
    // Layout first, then preserve explicit Cloudflare rename decisions before seeding.
    // Hosting now seeds disabled; retirement still preserves an enabled deploy decision.
    // `owner` is bound below; this runs only at seed time, after it exists.
    // `ownership`: the seed window already holds this workspace's migration lock; never reacquire it.
    migrateBeforeSeed: async ({ layout, workspaceId }, { ownership } = {}) => {
      const migration = await migrateSiteAgentPluginLayouts({ contain: ({ root, entryPath }) => ownerRef().assertContainedOnDisk({ packageRoot: root, entryPath }), layout: hostLayout(layout), workspaceId }, ownership ? { ownership } : {});
      if (migration.complete) {
        const required = { workspaceRoot: layout.forWorkspace({ workspaceId }).root, activations: ownerRef(), fromPluginId: "cloudflare-pages", toPluginId: "cloudflare", actor: "migration:cloudflare-plugin" };
        await carryPluginRenameActivation(required);
      }
      return migration;
    },
    formatBundledUninstallRecovery: ({ pluginId }) => `used, disable it instead: call plugins_set_enabled with family 'agent-plugin', pluginId '${pluginId}', ` +
      "enabled false (disabling needs no confirmation), or turn it off from the Agent Plugins admin screen.",
  };
}

/** Apply host disclosure after Jini's trust/activation checks, for pinned and automatic guidance.
 * Order: maturity notices, each plugin's overlay `GUIDANCE.md` (`@jini-ai/agent-plugins/site/host-plugin-guidance`; not in
 * pointer delivery, whose tool call carries it), the owner's sections, then a requested `host/`
 * file — the owner is asked without that file, which is Tovu's, not the plugin's.
 * @throws A manifest read failure; never deliver guidance while hiding its maturity.
 * @complexity One catalog scan plus one contained manifest read and one overlay read per selected plugin.
 */
async function resolveHostPluginRefs({ owner, optional }: { owner: LifecycleOwner; optional: TovuLifecycleOptional }, input: { pluginRefIds: readonly string[]; workspaceLayout: Pick<AgentPluginWorkspaceLayout, "packages" | "root"> }, options: HostPluginRefOptions = {}): Promise<import("@jini-ai/agent-plugins/lifecycle").ResolveAgentPluginRefsResult> {
  const request = splitHostPluginRefRequest({ options, defaultDeliveryMode: resolveAgentPluginDeliveryMode() });
  const result = await owner.resolveAgentPluginRefs(input, request.ownerOptions);
  if (!result.ok || input.pluginRefIds.length === 0) return result;
  const overlays = await readHostPluginRefOverlays({ pluginRefIds: input.pluginRefIds, ...request.overlay, overlaysDir: optional.hostOverlaysDir ?? agentPluginOverlaysDir() });
  if (!overlays.ok) return overlays;
  const installed = owner.preferBundledAgentPluginDigests({
    installed: await owner.listInstalledPlugins({ workspaceRoot: input.workspaceLayout.root }),
    bundled: await owner.readBundledAgentPluginDigests({ workspaceRoot: input.workspaceLayout.root }),
  });
  const selected = new Set(input.pluginRefIds);
  const notices = await Promise.all(installed.filter(plugin => selected.has(plugin.pluginId)).map(async plugin => {
    const manifest = JSON.parse(await owner.readTrustedPluginFile({ plugin, filename: "plugin.json" }));
    // Every maturity flag ("untested", "soon") means not tested end to end, so both carry the caution.
    return readHostPluginMaturity({ manifest, pluginId: plugin.pluginId, hostSoonPluginIds: HOST_SOON_AGENT_PLUGINS }, TOVU_AGENT_PLUGIN_IDENTITY_READ) ? `Plugin '${plugin.pluginId}' is untested. ${UNTESTED_PLUGIN_GUIDANCE}` : '';
  }));
  const promptPrefix = [...notices, ...overlays.guidance, result.promptPrefix, ...overlays.fileSections].filter(Boolean).join('\n\n');
  return { ...result, promptPrefix: removeChatRefusedToolPermissions({ text: promptPrefix }) };
}

/** Soon-lock and supersession policy wrapped around the owner's activation and contribution writers. */
function buildPolicyGuardedMethods({ owner, soonCatalog, manifests, required, optional }: { owner: LifecycleOwner; soonCatalog: SoonCatalogPort<JiniInstalledAgentPlugin>; manifests: SupersessionManifestsPort; required: { layout: AgentPluginLayout }; optional: TovuLifecycleOptional }) {
  return {
    setAgentPluginEnabled: async (input: Parameters<typeof owner.setAgentPluginEnabled>[0], options: Parameters<typeof owner.setAgentPluginEnabled>[1] = {}) => {
      if (input.enabled) await assertAgentPluginReady({ catalog: soonCatalog, workspaceRoot: required.layout.forWorkspace({ workspaceId: input.workspaceId }).root, pluginId: input.pluginId, hostSoonPluginIds: HOST_SOON_AGENT_PLUGINS }, TOVU_AGENT_PLUGIN_IDENTITY_READ);
      return owner.setAgentPluginEnabled(input, options);
    },
    // A Soon face never follows its provider plugin on; one that is on is switched off.
    reconcileAgentPluginActivation: async (input: Parameters<typeof owner.reconcileAgentPluginActivation>[0], options: Parameters<typeof owner.reconcileAgentPluginActivation>[1] = {}) => {
      const soon = await findSoonAgentPlugin({ catalog: soonCatalog, workspaceRoot: input.workspaceRoot, pluginId: input.pluginId, hostSoonPluginIds: HOST_SOON_AGENT_PLUGINS }, TOVU_AGENT_PLUGIN_IDENTITY_READ);
      return owner.reconcileAgentPluginActivation(soon ? { ...input, resolveEnabled: async () => false } : input, options);
    },
    // Select the trusted replacement at the contribution owner BEFORE duplicate-id validation.
    // A failed retirement may leave both packages on disk; a disabled successor must stay disabled.
    // What a replacement supersedes is declared by that plugin (`supersession.ts`), never named here.
    loadPluginContributions: async <D, T>(input: { readonly workspaceId: string; readonly definition: PluginContributionDefinition<D, T> }, options: LoadPluginContributionsOptional = {}) => {
      const verdicts = await owner.findTrustedPluginPackages({ workspaceId: input.workspaceId, filename: input.definition.filename,
        contribution: input.definition.contribution, requireActive: false });
      const supersessions = await readSupersessions({ verdicts, manifests, orFallback }, TOVU_AGENT_PLUGIN_IDENTITY_READ);
      const definition = { ...input.definition, load: async (context: Parameters<typeof input.definition.load>[0]) =>
        supersededDescriptorRefusal({ supersessions, pluginId: context.plugin.pluginId, descriptor: context.descriptor }) ?? input.definition.load(context) };
      return owner.loadPluginContributions({ ...input, definition }, { ...options, packageRefusal: ({ plugin }) =>
        supersededPackageRefusal({ supersessions, pluginId: plugin.pluginId }) ?? options.packageRefusal?.({ plugin }) });
    },
    resolveAgentPluginRefs: ({ pluginRefIds, workspaceLayout }: { pluginRefIds: readonly string[]; workspaceLayout: Pick<AgentPluginWorkspaceLayout, "packages" | "root"> }, { deliveryMode = resolveAgentPluginDeliveryMode() }: { deliveryMode?: AgentPluginDeliveryMode } = {}) => resolveHostPluginRefs({ owner, optional }, { pluginRefIds, workspaceLayout }, { deliveryMode }),
    resolveAgentPluginGuidance: (input: Parameters<typeof resolveHostPluginRefs>[1], options: HostPluginRefOptions = {}) => resolveHostPluginRefs({ owner, optional }, input, options),
  };
}

/** Moves verified pre-rename bundled revisions aside (`bundled-id-upgrade.ts`), seeds, then puts back
 * any whose canonical replacement did not seed. The step is optional: its own fault never blocks
 * seeding, which then reports the same-slot conflict exactly as it did before this step existed.
 * Lock order (Jini's `seedWithBundledIdUpgrade`): sibling workspaces migrate first, each under its own
 * lock; then this workspace's migration lock is held from before the move through seed and put-back,
 * and the seed's nested migration runs under that held ownership. A held id never reaches install.
 * @complexity One package listing per boot once a site is upgraded; see the step for the first run. */
async function seedWithIdUpgrade({ owner, filesystem }: { owner: LifecycleOwner; filesystem: BundledIdUpgradePort["filesystem"] }, input: SeedBundledAgentPluginsRequired): Promise<TovuSeedBundledAgentPluginsResult> {
  const contain = ({ root, entryPath }: { root: string; entryPath: string }) => owner.assertContainedOnDisk({ packageRoot: root, entryPath });
  await migrateSiblingAgentPluginLayouts({ contain, layout: input.layout, workspaceId: input.workspaceId });
  const port: BundledIdUpgradePort = {
    listInstalledPlugins: ({ workspaceRoot }) => owner.listInstalledPlugins({ workspaceRoot }),
    readBundledAgentPluginDigests: ({ workspaceRoot }) => owner.readBundledAgentPluginDigests({ workspaceRoot }),
    packAgentPluginDirectory: ({ sourceDir }) => owner.packAgentPluginDirectory({ sourceDir }),
    readBundledSourceManifest: createBundledSourceManifestReader({ bundledSourceRoot: input.sourceRoot }),
    filesystem,
  };
  const { seeded, idUpgrades } = await seedWithTovuRenamedBundledPlugins({
    workspaceRoot: input.layout.forWorkspace({ workspaceId: input.workspaceId }).root, port, withWorkspaceLock: withAgentPluginWorkspaceLock,
    seed: ({ ownership, heldPluginIds }) => owner.seedBundledAgentPlugins({ ...input, layout: ownerLayout(input.layout) }, { ownership, heldPluginIds }),
  });
  return idUpgrades.length === 0 ? seeded : { ...seeded, idUpgrades };
}

/** The owner's install-side writers, with this host's layout and archive reader adapted to the owner's ports. */
function buildLayoutAdaptedMethods({ owner, filesystem }: { owner: LifecycleOwner; filesystem: BundledIdUpgradePort["filesystem"] }) {
  return {
    installAgentPlugin: (input: InstallAgentPluginRequired, options: Parameters<typeof owner.installAgentPlugin>[1] = {}) => owner.installAgentPlugin({ ...input, layout: ownerLayout(input.layout), archiveReader: ownerReader(input.archiveReader) }, options),
    updateAgentPlugin: (input: Omit<import("@jini-ai/agent-plugins/lifecycle").UpdateAgentPluginRequired, "layout" | "archiveReader"> & { layout: AgentPluginLayout; archiveReader: AgentPluginArchiveReaderPort }) => owner.updateAgentPlugin({ ...input, layout: ownerLayout(input.layout), archiveReader: ownerReader(input.archiveReader) }),
    uninstallAgentPlugin: (input: UninstallAgentPluginRequired, options: Parameters<typeof owner.uninstallAgentPlugin>[1] = {}) => owner.uninstallAgentPlugin({ ...input, layout: ownerLayout(input.layout) }, options),
    previewAgentPluginUninstall: (input: UninstallAgentPluginRequired) => owner.previewAgentPluginUninstall({ ...input, layout: ownerLayout(input.layout) }),
    seedBundledAgentPlugins: (input: SeedBundledAgentPluginsRequired) => seedWithIdUpgrade({ owner, filesystem }, input),
    retireBundledAgentPlugins: (input: RetireBundledAgentPluginsRequired, options: Parameters<typeof owner.retireBundledAgentPlugins>[1] = {}) => owner.retireBundledAgentPlugins({ ...input, layout: ownerLayout(input.layout) }, options),
  };
}

/** Read-side and containment helpers re-exposed with object arguments. */
function buildPassthroughMethods({ owner }: { owner: LifecycleOwner }) {
  return {
    listInstalledPlugins: ({ workspaceRoot }: { workspaceRoot: string }, _optional: Record<string, never> = {}) => owner.listInstalledPlugins({ workspaceRoot }),
    isInstalledDigestPresent: ({ packagesDir, archiveDigest }: { packagesDir: string; archiveDigest: string }, _optional: Record<string, never> = {}) => owner.isInstalledDigestPresent({ packagesDir, archiveDigest }),
    indexInstalledRoot: ({ packageRoot, archiveDigest }: { packageRoot: string; archiveDigest: string }, _optional: Record<string, never> = {}) => owner.indexInstalledRoot({ packageRoot, archiveDigest }),
    maxAgentPluginInstallArchiveBytes: () => owner.maxAgentPluginInstallArchiveBytes({}),
    normalizePackageEntryPath: ({ rawEntryPath }: { rawEntryPath: string }, _optional: Record<string, never> = {}) => owner.normalizePackageEntryPath({ rawEntryPath }),
    assertContainedOnDisk: ({ packageRoot, entryPath }: { packageRoot: string; entryPath: string }, _optional: Record<string, never> = {}) => owner.assertContainedOnDisk({ packageRoot, entryPath }),
    readBundledAgentPluginDigests: ({ workspaceRoot }: { workspaceRoot: string }, _optional: Record<string, never> = {}) => owner.readBundledAgentPluginDigests({ workspaceRoot }),
    normalizeBundledDigests: ({ value }: { value: unknown }, _optional: Record<string, never> = {}) => owner.normalizeBundledDigests({ value }),
    preferBundledAgentPluginDigests: <T extends { readonly pluginId: string; readonly archiveDigest: string }>(installed: readonly T[], bundled: Parameters<typeof owner.preferBundledAgentPluginDigests>[0]['bundled']) => owner.preferBundledAgentPluginDigests({ installed, bundled }),
    recordBundledAgentPluginDigests: (input: Parameters<typeof owner.recordBundledAgentPluginDigests>[0], optional: { readonly now?: () => Date } = {}) => owner.recordBundledAgentPluginDigests(input, optional),
    rankInstalledAgentPlugins: ({ query, candidates, limit }: { query: string; candidates: Parameters<typeof owner.rankInstalledAgentPlugins>[0]['candidates']; limit: number }, optional: { automatic?: boolean } = {}) => owner.rankInstalledAgentPlugins({ query, candidates, limit }, optional),
    packAgentPluginDirectory: ({ sourceDir }: { sourceDir: string }, _optional: Record<string, never> = {}) => owner.packAgentPluginDirectory({ sourceDir }),
    createBundledSourceArchiveReader: (): AgentPluginArchiveReaderPort => {
      const reader = owner.createBundledSourceArchiveReader({});
      return { async *entries({ archive }) {
        for await (const entry of reader.entries({ archive })) yield entry.kind === "file" ? { ...entry, openReadStream: () => entry.openReadStream({}) } : entry;
      } };
    },
    findTrustedPluginPackages: ({ onInactive, ...input }: TrustedPluginPackagesQuery) => owner.findTrustedPluginPackages(input, onInactive ? { onInactive: ({ plugin }) => onInactive(plugin) } : {}),
    readTrustedPluginFile: ({ plugin, filename }: { plugin: TrustedPluginPackage; filename: string }, _optional: Record<string, never> = {}) => owner.readTrustedPluginFile({ plugin, filename }),
    importContainedModule: ({ plugin, modulePath }: { plugin: TrustedPluginPackage; modulePath: string }, _optional: Record<string, never> = {}) => owner.importContainedModule({ plugin, modulePath }),
  };
}

/** Bind once per host; DI permits real-filesystem failure tests without replacing modules.
 * Network installation and MCP provisioning have separate host owners and are not used by this
 * binding. Refuse those unbound capabilities rather than bypassing their guards.
 * @complexity O(1) composition. All operations delegate to the lifecycle owner. */
export function createTovuAgentPluginLifecycle(required: { layout: AgentPluginLayout }, optional: TovuLifecycleOptional = {}) {
  const unbound = async (): Promise<never> => { throw new Error(UNBOUND_LIFECYCLE_MESSAGE); };
  const policy = buildLifecyclePolicy({ optional, ownerRef: () => owner });
  const owner = createAgentPluginLifecycle({
    ...createNodeAgentPluginEffects({ withFileLock: createTovuAgentPluginLock({ lock: optional.lock ?? withFileLock, warn: optional.warnLock ?? console.warn }), writeJsonFileAtomicAsync, readBootIdentity }, optional),
    // Boot chooses the site root before binding this owner; requests keep that same layout.
    layout: ownerLayout(required.layout),
    productName: "Tovu", extensionNamespace: "jini", bundledArchiveMagic: "TOVUPKG1\n",
    seededEnabledPluginIds: BUNDLED_AGENT_PLUGINS_SEEDED_ENABLED,
    retiredBundledPlugins: RETIRED_BUNDLED_AGENT_PLUGINS,
    deliveryMode: resolveAgentPluginDeliveryMode(), formatPluginToolPointer,
    fetch: unbound, outboundGuard: { assertAllowed: unbound },
    mcpProvisioning: optional.mcpProvisioning ?? { provision: unbound, setEnabled: unbound, remove: unbound, notifyRosterChanged: unbound },
  }, { ...policy, legacyMcpAliases: TOVU_LEGACY_MCP_ALIASES, ...TOVU_AGENT_PLUGIN_IDENTITY_READ });
  const manifests: SupersessionManifestsPort = optional.supersessionManifests ?? {
    readInstalled: ({ plugin }) => owner.readTrustedPluginFile({ plugin, filename: "plugin.json" }),
    readBundledSource: optional.bundledSourceRoot === undefined ? unbound : createBundledSourceManifestReader({ bundledSourceRoot: optional.bundledSourceRoot }),
  };
  // Soon plugins are locked off (`soon-lock.ts`, owner 2026-11-10). Product policy, so it wraps the
  // owner's enable writers here: the admin switch, plugins_set_enabled and connect defaults
  // (`setAgentPluginEnabled`) and the provider-face mirror (`reconcileAgentPluginActivation`). The raw
  // `setAgentPluginActivation` stays unwrapped: tests use it as a fixture and a backup import writes a
  // Soon plugin off itself (`site-backup/import-plugin-state.ts`); boot's lock catches anything else.
  // Turning OFF is never refused.
  const soonCatalog: SoonCatalogPort<JiniInstalledAgentPlugin> = {
    list: ({ workspaceRoot }) => owner.listInstalledPlugins({ workspaceRoot }),
    readManifest: ({ plugin }) => owner.readTrustedPluginFile({ plugin, filename: "plugin.json" }),
  };
  return {
    ...owner,
    soonCatalog,
    ...buildPolicyGuardedMethods({ owner, soonCatalog, manifests, required, optional }),
    ...buildLayoutAdaptedMethods({ owner, filesystem: optional.filesystem ?? nodeFs }),
    ...buildPassthroughMethods({ owner }),
  };
}

/** Compatibility exports below accept explicit roots/layouts. Site-dependent operations must use
 * a lifecycle bound at boot; importing this module must never select a site from process state. */
export const unboundSiteAgentPluginLayout: AgentPluginLayout = {
  root: "", workspacesDir: "",
  forWorkspace() { throw new Error("Agent Plugin layout must be supplied by the booted site binding"); },
};
const explicitRootLifecycle = createTovuAgentPluginLifecycle({ layout: unboundSiteAgentPluginLayout });
export const {
  installAgentPlugin, uninstallAgentPlugin, previewAgentPluginUninstall, stageForRemoval,
  restoreStagedTrees, removeFrozenPackageTree, seedBundledAgentPlugins, retireBundledAgentPlugins,
  resolveAgentPluginRefs, resolveAgentPluginGuidance, listInstalledPlugins, isInstalledDigestPresent, indexInstalledRoot,
  maxAgentPluginInstallArchiveBytes, normalizePackageEntryPath, assertContainedOnDisk,
  readBundledAgentPluginDigests, normalizeBundledDigests, preferBundledAgentPluginDigests,
  recordBundledAgentPluginDigests, removeBundledAgentPluginDigest, rankInstalledAgentPlugins,
  packAgentPluginDirectory, createBundledSourceArchiveReader,
  readTrustedPluginFile, importContainedModule, loadPluginContributionsFromSource,
  readInstalledSkillFile, readInstalledSkillMarkdown, readInstalledMcpServerIds, readInstalledMcpServers,
  classifyAgentPluginMcpServerTrust,
} = explicitRootLifecycle;

/** The federation/connect planners take a positional `classifyTrust(server)` callback; this adapts
 * the lifecycle owner's single object-shaped trust rule to it rather than keeping a second classifier. */
export const mcpServerTrustClassifier = (server: Parameters<typeof classifyAgentPluginMcpServerTrust>[0]['server']) => classifyAgentPluginMcpServerTrust({ server });

/** This boot's lifecycle owner; installed contributions always use its fixed site layout. */
export type TovuAgentPluginLifecycle = ReturnType<typeof createTovuAgentPluginLifecycle>;
export type LoadPluginContributions = TovuAgentPluginLifecycle["loadPluginContributions"];

/** Installed packages and manifests by explicit workspace root, for the Soon lock (`soon-lock.ts`). */
export const explicitRootSoonCatalog = explicitRootLifecycle.soonCatalog;

/** Compatibility activation effects take explicit workspace roots and cannot discover a site. */
export const explicitRootAgentPluginActivations = {
  reconcileAgentPluginActivation: explicitRootLifecycle.reconcileAgentPluginActivation,
  setAgentPluginActivation: explicitRootLifecycle.setAgentPluginActivation,
  recordBundledAgentPluginIfAbsent: explicitRootLifecycle.recordBundledAgentPluginIfAbsent,
  enableBundledAgentPluginUnlessOperatorDisabled: explicitRootLifecycle.enableBundledAgentPluginUnlessOperatorDisabled,
  deleteAgentPluginActivation: explicitRootLifecycle.deleteAgentPluginActivation,
  isAgentPluginActive: explicitRootLifecycle.isAgentPluginActive,
  filterActiveAgentPlugins: explicitRootLifecycle.filterActiveAgentPlugins,
  readAgentPluginActivations: explicitRootLifecycle.readAgentPluginActivations,
  assertAgentPluginActivationsWritable: explicitRootLifecycle.assertAgentPluginActivationsWritable,
  isAgentPluginRecordedAsBundled: explicitRootLifecycle.isAgentPluginRecordedAsBundled,
  resolveAgentPluginActivation: explicitRootLifecycle.resolveAgentPluginActivation,
  normalizeActivations: explicitRootLifecycle.normalizeActivations,
};

/** Object-shaped state containment port over the existing lifecycle path guard. @complexity O(path depth). */
export function containAgentPluginStatePath(required: { root: string; entryPath: string }, _optional: Record<string, never> = {}): Promise<string> {
  return explicitRootLifecycle.assertContainedOnDisk({ packageRoot: required.root, entryPath: required.entryPath });
}
