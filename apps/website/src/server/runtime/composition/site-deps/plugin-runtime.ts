import type { SqlContentTypeRepo } from "@jini-ai/cms/content-types/sql";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { RECHARTS_BROWSER_APPROVAL } from "#plugin-adapters/default-chart";
import { RECHARTS_RUNTIME_SOURCE } from "#plugin-adapters/default-chart";
import { TOVU_CORE_EXTENSION_CLAIMS } from "../core-extension-claims.js";
import { BUILT_IN_RUNTIME_SOURCES } from "../built-in-plugin-sources.js";
import { composePluginRuntime } from "../plugin-runtime.js";
import { createDeclaredContentTypePorts } from "../declared-content-types.js";
import { deferDeclaredContentTypePorts } from "@jini-ai/plugins/host";
import { pluginsInstallDir } from "../site-paths.js";
import type { RouteDeps } from "../../../routes/types.js";
import { type CreateSiteRouteDepsOverrides, type resolveSiteBindingOverride, pluginFailureThresholdOverride } from "./overrides.js";
import type { followProviderActivations } from "@jini-ai/agent-plugins/site/provider-plugin-link";
import type { SqliteOutboxAdapter } from "#src/platform/db/sqlite/outbox-repo.sqlite";

interface ComposeSitePluginRuntimeRequired {
  lifecycleTracker: () => Pick<RouteDeps['tracker'], 'capture'>;
  routeDepsBuiltForPluginHost: () => { readonly pluginHost?: RouteDeps["pluginHost"] } | undefined;
  workspaceId: string;
  clock: { nowMs: () => number; nowIso: () => string };
  pluginActivationRepo: ReturnType<typeof followProviderActivations>;
  resolvedSiteBinding: ReturnType<typeof resolveSiteBindingOverride>;
  contentTypeRepo: () => SqlContentTypeRepo;
  idGen: { newId: () => string };
  outbox: () => SqliteOutboxAdapter;
  overrides: Partial<CreateSiteRouteDepsOverrides>;
}

export function composeSitePluginRuntime(required: ComposeSitePluginRuntimeRequired, { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {}) {
  const { lifecycleTracker, routeDepsBuiltForPluginHost, workspaceId, clock, pluginActivationRepo, resolvedSiteBinding, contentTypeRepo, idGen, outbox, overrides } = required;
  const pluginRuntime = composePluginRuntime({
    ...(reporter ? { reporter } : {}),
    productTracker: lifecycleTracker,
    getPluginHost: () => routeDepsBuiltForPluginHost()?.pluginHost,
    workspaceId,
    clock,
    activationRepo: pluginActivationRepo,
    // content-analyzer (AW-7 Tier 2) is tier-2: compiled in, disabled until enabled, and its code
    // only ever runs in a fresh worker per call (`plugin-runtime.ts`'s tier-2 import seam).
    sources: BUILT_IN_RUNTIME_SOURCES,
    browserProviderApprovals: [RECHARTS_BROWSER_APPROVAL],
    bundledEnabledIds: [RECHARTS_RUNTIME_SOURCE.manifest.id],
    // Reachability fix: previously omitted entirely, so `discoverPlugins()` only ever scanned the
    // compiled-in built-in registry — a plugin placed on disk (REQ-02's install layout) was
    // invisible to every real boot of this composition root, no matter how it got there.
    installDir: pluginsInstallDir({ siteDir: resolvedSiteBinding.dir }),
    coreClaims: TOVU_CORE_EXTENSION_CLAIMS,
    // Install has no approval card, so it must not also run the package's code.
    enableInstalledPlugins: false,
    // AW-7 Tier 1: plugins' declared content types go through core's own `registerContentType`.
    // Deferred: `contentTypeRepo`/`outbox` are declared further down, and enable never runs during
    // composition.
    declaredContentTypes: deferDeclaredContentTypePorts({
      build: () => createDeclaredContentTypePorts({ repo: contentTypeRepo(), clock, ids: idGen, outbox: outbox() }),
    }),
    ...pluginFailureThresholdOverride(overrides),
  });
  return { pluginRuntime };
}
