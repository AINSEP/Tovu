import { randomUUID } from "node:crypto";
import { createMediaAccessEvidence } from "@jini-ai/cms/media/site/access-evidence";
import { InMemoryWorkspaceRepo } from "@jini-ai/cms/workspace";
/**
 * @file In-memory {@link ToolAttemptAuditSink} — the test double for the SQLite adapter, and the
 * sink `TOVU_DB=memory` gets.
 *
 * Architectural role:
 * `features/tool-audit` adapter. Depends only on this package's own `types.ts`.
 */
// Now: the sink lives in `@jini-ai/diagnostics/tool-audit/repo.memory`; this hermetic composition binds it.
import { createInMemoryToolAttemptAuditSink } from "@jini-ai/diagnostics/tool-audit/repo.memory";
import { InMemoryPluginActivationRepo, deferDeclaredContentTypePorts } from "@jini-ai/plugins/host";
import { bindProviderFacePorts, followProviderActivations } from "@jini-ai/agent-plugins/site/provider-plugin-link";
import { InMemoryPostRepo } from "#src/features/post/index";
import { InMemoryPresentationSettingsRepo } from "#src/features/presentation/index";
import { InMemorySettingsRepo } from "#src/features/settings/index";
import { TOVU_AGENT_PLUGIN_IDENTITY_READ } from "#src/features/agent-plugins/identity-read-policy";
import { providerFaceLifecycle, warnProviderFace } from "#src/features/agent-plugins/provider-plugin-link";
import { seededPosts, seededPresentation, seededWorkspace } from "../../configuration/seed.js";
import { RECHARTS_RUNTIME_SOURCE, RECHARTS_BROWSER_APPROVAL } from "../charts-recharts-source.js";
import { BUILT_IN_RUNTIME_SOURCES } from "../built-in-plugin-sources.js";
import { TOVU_CORE_EXTENSION_CLAIMS } from "../core-extension-claims.js";
import { composePluginRuntime } from "../plugin-runtime.js";
import type { createDeclaredContentTypePorts } from "../declared-content-types.js";
import type { CreateRouteDepsOptions } from "./create-route-deps-options.js";
import type { MemoryRootContext, MemoryRouteDeps } from "./route-deps/context.js";

export interface MemoryRuntimeRequired {
  options: CreateRouteDepsOptions;
  references: {
    routeDeps: () => Pick<MemoryRouteDeps, "pluginHost">;
    agentPluginLayout: () => MemoryRootContext["agentPluginLayout"];
    declaredContentTypes: () => ReturnType<typeof createDeclaredContentTypePorts>;
  };
}

/** Preserve optional plugin-runtime overrides without turning absent values into explicit options.
 * @complexity O(1), no I/O. */
function inMemoryPluginRuntimeOptions({ options }: { options: CreateRouteDepsOptions }, _optional = {}) {
  return {
    ...(options.installDir === undefined ? {} : { installDir: options.installDir }),
    ...(options.pluginFailureThreshold === undefined ? {} : { failureThreshold: options.pluginFailureThreshold }),
  };
}

/** Memory-specific adapter construction; the root still owns route assembly and plugin attachment. */
export function createMemoryRuntime(
  { options, references }: MemoryRuntimeRequired,
  { composeRuntime = composePluginRuntime }: { composeRuntime?: typeof composePluginRuntime } = {},
) {
  // TOVU_DB=memory can still serve public routes; anonymous audit traffic shares this bounded sink.
  const toolAttemptAuditSink = createInMemoryToolAttemptAuditSink({});
  const workspaceRepo = new InMemoryWorkspaceRepo({}, { initialRows: [seededWorkspace] });
  // The ONE evidence store of this memory root: the post and entry repos clear it, the media-rendition route reads it.
  const mediaAccessEvidence = createMediaAccessEvidence();
  const postRepo = new InMemoryPostRepo({}, { initialRows: seededPosts, mediaAccessEvidence });
  const presentationRepo = new InMemoryPresentationSettingsRepo({}, { initialRows: [seededPresentation] });
  const settingsRepo = new InMemorySettingsRepo();
  // Canonical Jini clocks use milliseconds; existing CMS/DB host ports still read ISO timestamps.
  const clock = { nowMs: () => Date.now(), nowIso: () => new Date().toISOString() };
  const idGen = { newId: () => randomUUID() };
  // Same one-switch rule as the SQLite composition (deps.ts): a provider plugin's linked agent plugin
  // face follows every write of its activation row. `agentPluginLayout` is declared further down;
  // the thunk only runs on a write, after composition finishes.
  const pluginActivationRepo = followProviderActivations({ repo: new InMemoryPluginActivationRepo(), workspaceId: seededWorkspace.id, reportFollowFailure: warnProviderFace,
    ports: bindProviderFacePorts({ workspaceRoot: () => references.agentPluginLayout().forWorkspace({ workspaceId: seededWorkspace.id }).root, ...providerFaceLifecycle }, TOVU_AGENT_PLUGIN_IDENTITY_READ) });
  const pluginRuntime = composeRuntime({
    getPluginHost: () => references.routeDeps().pluginHost,
    workspaceId: seededWorkspace.id,
    clock,
    activationRepo: pluginActivationRepo,
    // content-analyzer (AW-7 Tier 2) is tier-2: compiled in, disabled until enabled, and its code
    // only ever runs in a fresh worker per call (`plugin-runtime.ts`'s tier-2 import seam).
    sources: BUILT_IN_RUNTIME_SOURCES,
    browserProviderApprovals: [RECHARTS_BROWSER_APPROVAL],
    bundledEnabledIds: [RECHARTS_RUNTIME_SOURCE.manifest.id],
    coreClaims: TOVU_CORE_EXTENSION_CLAIMS,
    // AW-7 Tier 1: plugins' declared content types go through core's own `registerContentType`.
    // Deferred: `contentTypeRepo`/`outbox` are declared further down, and enable never runs during
    // composition.
    declaredContentTypes: deferDeclaredContentTypePorts({
      build: references.declaredContentTypes,
    }),
    ...inMemoryPluginRuntimeOptions({ options }),
  });
  return { toolAttemptAuditSink, mediaAccessEvidence, workspaceRepo, postRepo, presentationRepo, settingsRepo, clock, idGen, pluginActivationRepo, pluginRuntime };
}
