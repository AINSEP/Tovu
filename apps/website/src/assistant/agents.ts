/**
 * @file ADR-049 Decision 5: probe the full `@jini-ai/agent-runtime` AGENT_DEFS registry.
 * Every def reports its own availability and diagnostic, preventing a picker from offering a CLI
 * whose run would fail. The host owns discovery, timeouts, caching and PATH/environment policy;
 * the transport serializes safe summaries.
 *
 * PATH probing performs filesystem I/O. Cache it across session-lifetime health polls because
 * installed CLIs do not change each turn; explicit rescan refreshes that fact.
 */
import { AGENT_DEFS, detectAgents, probeAgentModels, type DetectedAgent, runtimeSupportsExternalTools, runtimeSupportsSubagents, runtimeSupportsChromeIntegration, createNativeAgentRuntime, type NativeAgentRuntime } from "@jini-ai/agent-runtime";
import { collectSettledAgents, createCliProbeCache, createCliProbeQueue } from "@jini-ai/agent-runtime/cli-probe-cache";
/** One process-wide probe queue: every detection cache shares it, so CLI sweeps never overlap. */
const CLI_PROBE_QUEUE = createCliProbeQueue();
import { MODEL_NEGATIVE_TTL_MS } from "@jini-ai/agent-runtime/model-discovery";
import type { AgentSummary } from "@jini-ai/daemon/http";
import { requiresPersonalMcp } from "@tovu/contracts/assistant-run-personal-mcp";

/**
 * `AgentSummary` plus one extra, Tovu-only field the shared `@jini-ai/daemon/http` wire type doesn't
 * declare — added here rather than upstream because it is a Tovu-side transport decision
 * (`assistant-transport.ts`'s prompt-assembly gate), not a `@jini-ai/daemon/http` transport concern.
 * The extra key rides the same JSON body `AgentSummary` already serializes to; a consumer that only
 * knows `AgentSummary` (e.g. `@jini-ai/chat`'s `ChatPaneAgent`) simply never reads it.
 *
 * @see {@link probeAssistantAgents} for where `carriesOwnMemory` is derived.
 */
export type AssistantAgentSummary = AgentSummary & {
  readonly discoveryPending?: boolean;
  /** Engine launch requirement, used by the dock's advisory policy. */
  readonly requiresPersonalMcp?: boolean;
  /** Structural bridge until @jini-ai/agent-runtime publishes declarative failure hints. */
  readonly failureHints?: readonly {
    readonly category: "auth" | "unsupported-client";
    readonly patterns: readonly string[];
    readonly hint: string;
    readonly suggestedAgentId?: string;
  }[];
  /**
   * True when this def's own CLI/ACP session already carries its multi-turn conversation memory
   * across spawns — the client-safe projection of `@jini-ai/agent-runtime`'s
   * `resumesSessionViaCli`/`resumesSessionViaAcpLoad` (`types.ts`), whose own doc says a caller
   * "should skip resending the rendered transcript on follow-up turns and send just the latest user
   * message" for such a def. `apps/admin/src/lib/assistant-transport.ts`'s `startRun` reads this to
   * decide whether a turn needs the full transcript or just the newest message.
   */
  readonly carriesOwnMemory: boolean;
  /** The runtime has a native subagent tool (`@jini-ai/agent-runtime`'s `runtimeSupportsSubagents`);
   *  the admin hides the "Prefer subagents" preference for a runtime without one. */
  readonly supportsSubagents: boolean;
  /** The runtime honors Claude in Chrome (`runtimeSupportsChromeIntegration`); the admin hides the
   *  "Use Claude in Chrome" preference for a runtime without it. */
  readonly supportsClaudeInChrome: boolean;
};

/** Tovu projections and background inventory lifecycle bound to one native runtime. */
export interface AssistantAgentInventory {
  readonly runtime: NativeAgentRuntime;
  readonly listDetectedAssistantAgents: typeof listDetectedAssistantAgents;
  readonly assistantAgentDiscoveryPending: typeof assistantAgentDiscoveryPending;
  readonly listAssistantAgents: typeof listAssistantAgents;
  readonly rescanAssistantAgents: typeof rescanAssistantAgents;
  dispose(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
}

/**
 * Test port for one available def's model list — `@jini-ai/agent-runtime`'s `probeAgentModels`, which runs
 * the def's own `fetchModels`/`listModels` (e.g. `claude`'s credential-free `initialize` probe,
 * `codex debug models`) and falls back to `fallbackModels` on any failure. Live discovery keeps
 * the Local CLI picker current. Swappable so tests never spawn real CLIs.
 */
type AgentModelProber = typeof probeAgentModels;
/** The agent-def registry an inventory projects; `AGENT_DEFS` unless a host/test injects one. A def
 * may carry the Tovu-side `failureHints` bridge (see {@link AssistantAgentSummary}). */
export type AssistantAgentDefs = readonly ((typeof AGENT_DEFS)[number] & Pick<AssistantAgentSummary, "failureHints">)[];
let agentModelProber: AgentModelProber | null = null;

/** Compatibility test wrapper: install a fake model prober (or `null` to restore the real one)
 * and replace the default inventory. Native host inventories keep their own bindings. */
export function setAgentModelProberForTesting({ prober }: { prober: AgentModelProber | null }, _options = {}): void {
  agentModelProber = prober;
  defaultInventory = createAssistantAgentInventory({ runtime: createNativeAgentRuntime({ env: process.env }) });
}

/**
 * The actual probe — one PATH check per `AGENT_DEFS` entry, plus one model-listing call per
 * AVAILABLE def, plus its version/capability/auth checks. Never called directly by a route; only through
 * {@link listAssistantAgents}/{@link rescanAssistantAgents} below, which own when it re-runs.
 * `force` bypasses Jini's catalog cache on rescan; structured default evidence travels with
 * the catalog so the picker can show and dispatch the same concrete model.
 *
 * @complexity Time: O(d) in `AGENT_DEFS.length` (24 today): a PATH walk each, and for installed
 * defs read-only metadata processes bounded by each def's timeout and the shared process queue. Space: O(d).
 * @overallScore 100
 */
async function* probeAssistantAgents({ force, preferredAgentIds }: { force: boolean; preferredAgentIds?: readonly string[] },
  { modelProber, runtime, defs }: { modelProber: AgentModelProber | null; runtime: NativeAgentRuntime; defs: AssistantAgentDefs }): AsyncGenerator<DetectedAgent> {
  if (!modelProber) {
    const stream = runtime.detectAgentsStream({ agentIds: defs.map(def => def.id) }, {
      force, ...(preferredAgentIds ? { preferredAgentIds } : {}),
    });
    for await (const agent of stream) yield distinguishModelLabels(agent);
    return;
  }
  for (const def of defs) {
    const launch = runtime.resolveAgentLaunch({ def });
    const modelResult = launch.launchPath
      ? await modelProber({ def }, { force, state: runtime.state, env: runtime.hostEnv })
      : { models: def.fallbackModels, source: "fallback" as const };
    yield distinguishModelLabels(toDetectedAgent({ def, launch, modelResult }));
  }
}

/** One prober-path detection result: availability from the resolved launch, models from the probe.
 * Split out of {@link probeAssistantAgents} purely to keep it under the shop complexity ceiling.
 * @complexity O(1). */
function toDetectedAgent({ def, launch, modelResult }: {
  def: AssistantAgentDefs[number];
  launch: ReturnType<NativeAgentRuntime["resolveAgentLaunch"]>;
  modelResult: Awaited<ReturnType<AgentModelProber>>;
}): DetectedAgent {
  return { ...def, available: Boolean(launch.launchPath), models: modelResult.models,
    modelsSource: modelResult.source, ...(launch.selectedPath ? { path: launch.selectedPath } : {}),
    ...(modelResult.catalog ? { modelCatalog: modelResult.catalog } : {}),
    ...(modelResult.defaultModelResolution ? { defaultModelResolution: modelResult.defaultModelResolution } : {}) };
}

/** The optional def/model-derived summary fields, split out of {@link projectAssistantAgent} to keep it
 * under the shop complexity ceiling.
 * @complexity O(1). */
function optionalSummaryFields({ def, modelResult }: {
  def: AssistantAgentDefs[number];
  modelResult: Awaited<ReturnType<AgentModelProber>>;
}): Partial<AssistantAgentSummary> {
  const { failureHints } = def;
  const { catalog, defaultModelResolution } = modelResult;
  return {
    ...(failureHints ? { failureHints } : {}),
    ...(catalog ? { modelCatalog: catalog } : {}),
    ...(defaultModelResolution ? { defaultModelResolution } : {}),
    ...(def.supportsConcreteModelSelection !== undefined ? { supportsConcreteModelSelection: def.supportsConcreteModelSelection } : {}),
    ...(def.reasoningInModelId ? { reasoningInModelId: def.reasoningInModelId } : {}),
  };
}

/** The same projection serves cheap PATH-only snapshots and completed live discovery. */
function projectAssistantAgent({ def, launch, modelResult }: {
  def: AssistantAgentDefs[number];
  launch: { launchPath?: string; diagnostic?: string };
  modelResult: Awaited<ReturnType<AgentModelProber>>;
}): AssistantAgentSummary {
  const available = Boolean(launch.launchPath);
  const { models, source } = modelResult;
  return {
    id: def.id,
    name: def.name,
    available,
    supportsCustomModel: def.supportsCustomModel,
    models,
    modelsSource: source,
    ...optionalSummaryFields({ def, modelResult }),
    // See `runtimeSupportsExternalTools`'s own doc (`@jini-ai/agent-runtime`'s `registry.ts`):
    // the single derivation point for "can this runtime receive Tovu/Jini tools at all,"
    // keyed off the def's own `externalMcpInjection` declaration rather than a hardcoded
    // runtime-id list here.
    supportsTools: runtimeSupportsExternalTools({ def }),
    supportsNativeToolAccess: def.supportsNativeToolAccess === true,
    requiresPersonalMcp: requiresPersonalMcp({ def }),
    ...(def.fullCliAccessOnly ? { fullCliAccessOnly: true } : {}),
    ...(def.fullCliAccessNote ? { fullCliAccessNote: def.fullCliAccessNote } : {}),
    // See `AssistantAgentSummary.carriesOwnMemory`'s own doc — either resume mechanism means
    // the CLI itself, not this transport, owns the def's multi-turn memory.
    carriesOwnMemory: Boolean(def.resumesSessionViaCli) || Boolean(def.resumesSessionViaAcpLoad),
    supportsSubagents: runtimeSupportsSubagents({ def }),
    supportsClaudeInChrome: runtimeSupportsChromeIntegration({ def }),
    ...(def.reasoningOptions ? { reasoningOptions: def.reasoningOptions } : {}),
    ...(available ? {} : { diagnostic: launch.diagnostic ?? `${def.name} CLI not found on PATH` }),
  };
}

/** Both pickers need distinct labels. Keep aliases of the same choice together and never
 * discard a model ID, its effort options or the runtime's original catalog evidence. */
function distinguishModelLabels(agent: DetectedAgent): DetectedAgent {
  const ids = new Map<string, string>();
  const collisions = new Set<string>();
  for (const model of agent.models) {
    const id = model.identityKind === "alias" && model.resolvedId ? model.resolvedId : model.id;
    if (ids.has(model.label) && ids.get(model.label) !== id) collisions.add(model.label);
    ids.set(model.label, id);
  }
  if (!collisions.size) return agent;
  return { ...agent, models: agent.models.map(model => collisions.has(model.label)
    ? { ...model, label: `${model.label} (${model.id})` } : model) };
}

/** The runtime owns discovery; this host owns the shared snapshot consumed by both HTTP routes.
 * An injected detector supplies an isolated inventory for embedding hosts and route tests; injected
 * `defs` (default: the runtime's own `AGENT_DEFS`) is the registry both the cheap PATH-only snapshot
 * and the projection read from, so a host or test can supply a def shape Jini does not ship yet. */
export function createAssistantDetectionCache(
  { detector, runtime = createNativeAgentRuntime({ env: process.env }), defs = AGENT_DEFS }: { detector?: typeof detectAgents; runtime?: NativeAgentRuntime; defs?: AssistantAgentDefs },
  _options: Record<string, never> = {},
) {
  const modelProber = agentModelProber;
  let selectedAgentId: string | undefined;
  const cache = createCliProbeCache<DetectedAgent[]>({
    initial: (): DetectedAgent[] => defs.map<DetectedAgent>((def) => {
      const launch = runtime.resolveAgentLaunch({ def });
      return { ...def, available: Boolean(launch.launchPath), models: def.fallbackModels.filter(model => model.id !== "default"),
        modelsSource: "fallback", ...(launch.selectedPath ? { path: launch.selectedPath } : {}) };
    }).map(distinguishModelLabels),
    probe: async ({ force }, progress): Promise<DetectedAgent[]> => {
      const preferred = selectedAgentId ? { preferredAgentIds: [selectedAgentId] } : {};
      if (detector) return (await detector({}, { force, ...preferred })).map(distinguishModelLabels);
      // Root: waiting for the whole sweep withheld a completed catalog until the slowest CLI finished.
      // During a probe, read returns the retained snapshot without scheduling another scan.
      const current = await cache.read({});
      const stream = probeAssistantAgents({ force, ...preferred }, { modelProber, runtime, defs });
      return collectSettledAgents({ stream, current, progress });
    },
    probeQueue: CLI_PROBE_QUEUE,
  }, {
    retryAfterMs: MODEL_NEGATIVE_TTL_MS,
    // Catalogs own their retry/refresh lifetimes; executable detection stays cached in Jini.
    expiresAt: ({ snapshot }) => Math.min(Infinity, ...snapshot.flatMap(agent =>
      agent.available && agent.modelCatalog ? [Date.parse(agent.modelCatalog.expiresAt)] : [])),
  });
  return { ...cache,
    // Capture the caller's picker before the queued scan starts. A settings-only read
    // has no picker context, so it leaves the most recent caller's preference intact.
    read(input: { force?: boolean; selectedAgentId?: string | undefined }) {
      if ("selectedAgentId" in input) selectedAgentId = input.selectedAgentId;
      return cache.read(input);
    },
  };
}
function projectDetectedAgent({ agent, discoveryPending, defs }: { agent: DetectedAgent; discoveryPending: boolean; defs: AssistantAgentDefs }): AssistantAgentSummary {
  const registered = defs.find(candidate => candidate.id === agent.id)!;
  const def = { ...registered, ...(agent.reasoningOptions ? { reasoningOptions: agent.reasoningOptions } : {}) };
  // Keep the detector's repair reason for a broken executable.
  const diagnostic = agent.diagnostics?.find(issue => issue.severity === "error")?.message;
  return { ...projectAssistantAgent({ def, launch: { launchPath: agent.available ? agent.path : undefined, diagnostic }, modelResult: {
    models: agent.models, source: agent.modelsSource,
    ...(agent.modelCatalog ? { catalog: agent.modelCatalog } : {}),
    ...(agent.defaultModelResolution ? { defaultModelResolution: agent.defaultModelResolution } : {}),
  } }), discoveryPending,
    ...(agent.version ? { version: agent.version } : {}),
    ...(agent.authStatus ? { authStatus: agent.authStatus } : {}),
  };
}

/** Tovu's picker and settings projection over one host-owned Jini runtime.
 * @param required - The runtime created by the native composition root, plus an optional detector.
 * @returns One inventory shared by both HTTP surfaces, with cleanup after background scans settle.
 * @example const inventory = createAssistantAgentInventory({ runtime });
 */
export function createAssistantAgentInventory(
  { runtime, detector, defs = AGENT_DEFS }: { runtime: NativeAgentRuntime; detector?: typeof detectAgents; defs?: AssistantAgentDefs },
  _optional: Record<string, never> = {},
): AssistantAgentInventory {
  const cachedAgents = createAssistantDetectionCache({ runtime, defs, ...(detector ? { detector } : {}) });
  let projectedSource: Promise<DetectedAgent[]> | undefined;
  let projectedPending = false;
  let lastRead: Promise<DetectedAgent[]> | undefined;
  let provisional = true;
  let forced = false;
  let projectedAgents: Promise<AssistantAgentSummary[]> | undefined;

  /** Admin detection and the chat picker read one settled inventory. No request waits for probes. */
  function listDetectedAssistantAgents(input: AssistantAgentSelection & { force?: boolean } = {}, _options = {}): Promise<DetectedAgent[]> {
    const source = cachedAgents.read(input);
    // Root: a failed first probe retains PATH hints, which cannot establish model readiness.
    if (lastRead && source !== lastRead) provisional = false;
    lastRead = source;
    if (input.force) {
      forced = true;
      projectedAgents = undefined;
    } else if (!cachedAgents.isPending({})) forced = false;
    return source;
  }

  function assistantAgentDiscoveryPending(_input = {}, _options = {}): boolean { return cachedAgents.isPending({}); }

  /** Preserve promise identity until the runtime snapshot changes, including while a scan runs. */
  function listAssistantAgents(input: AssistantAgentSelection = {}, { waitForProbe = false } = {}): Promise<AssistantAgentSummary[]> {
    const source = listDetectedAssistantAgents(input);
    if (waitForProbe) return cachedAgents.settled({}).then(() => listAssistantAgents());
    const scanning = cachedAgents.isPending({});
    if (source !== projectedSource || scanning !== projectedPending || !projectedAgents) {
      projectedPending = scanning;
      projectedSource = source;
      // Root: the earliest catalog expiry started a shared refresh and blocked even unexpired agents.
      projectedAgents = source.then(agents => agents.map(agent => {
        const unexpired = agent.modelCatalog && Date.parse(agent.modelCatalog.expiresAt) > Date.now();
        const pending = cachedAgents.isPending({ key: agent.id }) && (forced || !unexpired);
        return projectDetectedAgent({ agent, discoveryPending: provisional || pending, defs });
      }));
    }
    return projectedAgents;
  }

  /** Explicit Rescan schedules a forced refresh while retaining the previous inventory.
   * The optional completion port is for diagnostics/tests; HTTP never opts into waiting. */
  function rescanAssistantAgents(input: AssistantAgentSelection = {}, { waitForProbe = false } = {}): Promise<AssistantAgentSummary[]> {
    listDetectedAssistantAgents({ ...input, force: true });
    return waitForProbe ? cachedAgents.settled({}).then(() => listAssistantAgents()) : listAssistantAgents();
  }

  return { runtime, listDetectedAssistantAgents, assistantAgentDiscoveryPending, listAssistantAgents, rescanAssistantAgents,
    /** Dispose only after the host stops admitting requests; a pending scan finishes before cache clear. */
    async dispose(_required: Record<string, never>, _optional: Record<string, never> = {}): Promise<void> {
      await cachedAgents.settled({});
      await runtime.dispose({});
    },
  };
}

// Published process-level functions remain compatibility wrappers; native hosts create inventories.
let defaultInventory: AssistantAgentInventory | undefined;
/** Compatibility callers share a lazy process inventory; injected daemon scopes never create it. */
function processInventory(): AssistantAgentInventory {
  return defaultInventory ??= createAssistantAgentInventory({ runtime: createNativeAgentRuntime({ env: process.env }) });
}
type AssistantAgentSelection = { selectedAgentId?: string | undefined };

export function listDetectedAssistantAgents(input: AssistantAgentSelection & { force?: boolean } = {}, options = {}): Promise<DetectedAgent[]> {
  return processInventory().listDetectedAssistantAgents(input, options);
}
export function assistantAgentDiscoveryPending(input = {}, options = {}): boolean {
  return processInventory().assistantAgentDiscoveryPending(input, options);
}
export function listAssistantAgents(input: AssistantAgentSelection = {}, options: { waitForProbe?: boolean } = {}): Promise<AssistantAgentSummary[]> {
  return processInventory().listAssistantAgents(input, options);
}
export function rescanAssistantAgents(input: AssistantAgentSelection = {}, options: { waitForProbe?: boolean } = {}): Promise<AssistantAgentSummary[]> {
  return processInventory().rescanAssistantAgents(input, options);
}
