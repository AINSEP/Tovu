import { buildSiteProfile } from "@jini-ai/cms/site-inspection/site-profile";
import { toSiteProfileDeps, type SiteProfileSourceDeps } from "#src/features/site-inspection/index";
import type { GuideFact as SiteFact } from "@jini-ai/agentic/core";
import type { PluginMaturity } from "@jini-ai/core/contracts/site/lifecycle-host-tools";

/** Only read ports: live registries and host module status. No settings or credential values. */
export interface SiteGuideFactsDeps extends SiteProfileSourceDeps {
  readonly listWidgetTypes: () => readonly string[];
  readonly listFormFieldTypes: () => readonly string[];
  readonly listMarkers: () => readonly string[];
  readonly listLayouts: () => readonly string[];
  readonly readMembersEnabled: () => Promise<boolean | null>;
  readonly readAgentPlugins: () => Promise<readonly { id: string; name: string; version: string | null; enabled: boolean | null; pluginId?: string; description?: string | null; provides?: readonly string[]; maturity?: PluginMaturity }[]>;
}

type RegistryFact = Extract<SiteFact, { status: "ok" }>;
const MAX_REGISTRY_ENTRIES = 256;

function registryFact({ field, values }: { field: string; values: readonly unknown[] }, { extra = {} }: { extra?: Record<string, unknown> } = {}): RegistryFact {
  return {
    status: "ok",
    data: { [field]: values.slice(0, MAX_REGISTRY_ENTRIES), ...extra },
    ...(values.length > MAX_REGISTRY_ENTRIES ? { truncated: true } : {}),
  };
}

/** Read a registry/status only after its domain permission passes. A failed read reports unknown.
 * Error text may contain storage values, so it is neither logged nor returned here.
 */
async function readScoped(input: { deps: SiteGuideFactsDeps; principalId: string; permission: string; read: () => Promise<RegistryFact> }): Promise<SiteFact> {
  try {
    const decision = await input.deps.authorize({ principalId: input.principalId, workspaceId: input.deps.workspaceId, permission: input.permission });
    if (!decision.allowed) return { status: "forbidden" };
    return await input.read();
  } catch { return { status: "unavailable" }; }
}

const PROFILE_TOPICS = [["themes", "theme"], ["plugins", "plugins"], ["content", "contentTypes"]] as const;

async function readProfileFacts({ deps, caller, requested }: {
  deps: SiteGuideFactsDeps; caller: { principalId: string }; requested: ReadonlySet<string>;
}, _options: Record<string, never> = {}): Promise<Record<string, SiteFact>> {
  const sections = PROFILE_TOPICS.filter(([topic]) => requested.has(topic)).map(([, section]) => section);
  const profile = sections.length ? await buildSiteProfile({ deps: toSiteProfileDeps(deps), input: caller }, { sections }) : undefined;
  const facts: Record<string, SiteFact> = {};
  for (const [topic, section] of PROFILE_TOPICS) {
    const read = profile?.sections[section];
    if (!read) continue;
    facts[topic] = read.status === "ok" ? { status: "ok", data: read.data, ...(read.truncated ? { truncated: true } : {}) } : { status: read.status };
  }
  return facts;
}

function mergeProfileRegistryFact({ prior, extra }: { prior: SiteFact | undefined; extra: SiteFact }, _options: Record<string, never> = {}): SiteFact {
  // A partial read stays explicitly partial; a missing roster must never look empty.
  if (prior?.status === "ok" && extra.status === "ok") {
    return { status: "ok", data: { profile: prior.data, registry: extra.data }, ...(prior.truncated || extra.truncated ? { truncated: true } : {}) };
  }
  return { status: prior?.status === "forbidden" || extra.status === "forbidden" ? "forbidden" : "unavailable" };
}

/** Read THIS booted site's projected facts. Site Inspection owns theme/plugin aggregation;
 * denied topics perform no registry or storage read. No cache: edits must be visible next call.
 * @returns Topic-keyed safe DTOs, with explicit forbidden/unavailable status.
 * @complexity O(t) requested topics, at most one profile aggregation plus fixed registry reads.
 * @example readSiteGuideFacts({ deps, caller: { principalId }, topics: ['forms'] });
 */
export async function readSiteGuideFacts(input: {
  deps: SiteGuideFactsDeps; caller: { principalId: string }; topics: readonly string[];
}, _options: Record<string, never> = {}): Promise<Readonly<Record<string, SiteFact>>> {
  const { deps, caller } = input;
  const requested = new Set(input.topics);
  const facts = await readProfileFacts({ deps, caller, requested });
  const reads: Record<string, { permission: string; read: () => Promise<RegistryFact> }> = {
    widgets: { permission: "widgets.read", read: async () => registryFact({ field: "types", values: deps.listWidgetTypes() }) },
    forms: { permission: "admin.forms.manage", read: async () => registryFact({ field: "fieldTypes", values: deps.listFormFieldTypes() }) },
    members: { permission: "member.manage", read: async () => {
      const enabled = await deps.readMembersEnabled();
      if (enabled === null) throw new Error("Membership enablement is unavailable: the host has no membership toggle.");
      return { status: "ok", data: { enabled } };
    } },
    themes: { permission: "theme.set", read: async () => registryFact({ field: "markers", values: deps.listMarkers() }, { extra: { layouts: deps.listLayouts() } }) },
    plugins: { permission: "admin.plugins.read", read: async () => registryFact({ field: "agentPlugins", values: await deps.readAgentPlugins() }) },
  };
  for (const [topic, spec] of Object.entries(reads)) {
    if (!requested.has(topic)) continue;
    const extra = await readScoped({ deps, principalId: caller.principalId, ...spec });
    if (topic === "themes" || topic === "plugins") {
      facts[topic] = mergeProfileRegistryFact({ prior: facts[topic], extra });
    } else facts[topic] = extra;
  }
  return facts;
}
