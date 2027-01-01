import { stalePagesMetadata, stalePagesToolId as name } from "#src/contracts/core/tool-metadata/stale-pages";
import type { AnalyticsToolDeps } from "@jini-ai/analytics/site/tool-registrations";
import { adaptLegacyAuthorize, buildDomainRegistrations, indexCatalogById, requireInputRecord, requireToolPermission, ToolInputError,
  type AgentToolDefinition, type ToolContributor } from "@jini-ai/core";
import { publicContent } from "../seo/public-content.js";
import { postPublicPath } from "#src/platform/routing/index";

type Deps = AnalyticsToolDeps & Parameters<typeof publicContent>[0];

const permission = "analytics.read";
const domain = "stale-pages";
const risk = new Map([[name, "none" as const]]);
export const invalidDays = "Choose a whole number of days between 1 and 36500.";

export function validDays(days: unknown): days is number {
  return typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= 36500;
}

async function recentViews({ analyticsSink, workspaceId }: Deps) {
  const counts = new Map<string, number>();
  const hits = await analyticsSink.list({}, { limit: 500 });
  for (const hit of hits) {
    if (hit.workspaceId !== workspaceId || hit.kind !== "pageview") continue;
    const path = hit.path.split(/[?#]/)[0].replace(/\/$/, "") || "/";
    counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return counts;
}

export async function stalePages(deps: Deps, days: number) {
  const cutoff = Date.parse(deps.seoDeps.clock.nowIso()) - days * 86_400_000;
  const pages = (await publicContent(deps)).filter(post => post.kind === "page" && Date.parse(post.updatedAt) <= cutoff);
  // The sink exposes only its recent buffer. A failed read still permits an age-only report.
  const views = await recentViews(deps).catch((error: unknown) => {
    console.warn("Showing page age without recent views", { reason: error instanceof TypeError ? "invalid analytics data" : "read unavailable" });
    return null;
  });
  const items = pages.map(({ id, title, slug, updatedAt }) => {
    const path = postPublicPath({ slug });
    return { id, title, path, updatedAt, recentViews: views ? views.get(path) ?? 0 : null };
  });
  items.sort((a, b) => (b.recentViews ?? 0) - (a.recentViews ?? 0) || a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
  return { days, items };
}

export const stalePagesCatalog: AgentToolDefinition[] = [{
  name, authorization: { permission }, sideEffects: "none",
  description: "List public pages unchanged for at least days (default 90), ordered by page views in the latest 500 hits, then oldest update. Read only.",
  inputSchema: { type: "object", additionalProperties: false, properties: { days: { type: "integer", minimum: 1, maximum: 36500 } } },
}];

export function contributeStalePages(): ToolContributor<Deps, unknown> {
  return { domain, risk, build: deps => buildDomainRegistrations({
    domain, derivedRisk: risk, catalogModule: "features/analytics/stale-pages.ts",
    metadata: stalePagesMetadata,
    catalog: indexCatalogById({ catalog: stalePagesCatalog }),
    handlers: { [name]: async ctx => {
      const { days = 90 } = requireInputRecord({ input: ctx.input });
      if (!validDays(days)) throw new ToolInputError({ message: invalidDays });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }), workspaceId: deps.workspaceId, principalId: ctx.principal.id, permission }, { entityType: "analytics-hit" });
      return stalePages(deps, days);
    } },
  }) };
}
