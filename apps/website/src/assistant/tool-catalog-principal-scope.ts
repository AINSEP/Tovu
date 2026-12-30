/**
 * @file Per-principal tool discovery: the `catalogFor` factory for `@jini-ai/daemon/http`'s
 * `toolCatalogRoutes`. Least privilege lives in the contract: a read-only principal discovers (and
 * can describe) only read-only tools, a full principal discovers everything. The view is built
 * per request and never kept, so one principal's catalog cannot be served to another. A request
 * whose principal cannot be resolved throws, which the route turns into an internal error; it
 * never falls back to the unscoped catalog.
 *
 * Search also leaves out page tools the calling run cannot use, because no tab is bound to it or
 * the tab does not offer them: each such call would be refused. A tool stays listed when the run
 * cannot be named.
 */
import type { Principal, ToolRegistry } from "@jini-ai/core";
import { DEFAULT_TOOL_SEARCH_LIMIT } from "@jini-ai/core/tool-call-text";
import type { ToolCatalogQuery } from "@jini-ai/daemon/http";
import { filterReadOnlyToolCatalog } from "@jini-ai/daemon/read-only-tools";
import { bearerTokenFromHeader } from "@jini-ai/core/contracts/server";
import type { RunScopedCallerResolver } from "@jini-ai/daemon/run-credentials";

/** The part of the daemon's frontend control that says which page tools a run can use. */
export interface PageToolControl {
  readonly toolRegistrations: readonly { readonly descriptor: { readonly id: string } }[];
  advertisesTool(required: { readonly runId: string; readonly toolId: string }): boolean;
}

interface ToolCatalogPrincipalScopeDeps {
  readonly catalog: ToolCatalogQuery;
  readonly registry: Pick<ToolRegistry, "list">;
  /** Throws when the request names no resolvable principal. */
  readonly resolvePrincipal: (required: { request: Request }) => Principal;
  /** Absent on a host with no page tools, where search lists everything the principal may see. */
  readonly pageTools?: { readonly control: PageToolControl; readonly runCredentials: RunScopedCallerResolver };
}

/** @returns The `catalogFor` the daemon catalog routes call once per request.
 *   O(p) per call in page tools. */
export function createToolCatalogFor(
  { catalog, registry, resolvePrincipal, pageTools }: ToolCatalogPrincipalScopeDeps,
  _optional: Record<string, never> = {},
): (required: { request: Request }) => ToolCatalogQuery {
  return ({ request }) => {
    const scoped = filterReadOnlyToolCatalog({ principal: resolvePrincipal({ request }), registry, catalog });
    return pageTools ? withoutSearchHits(scoped, unusablePageTools({ ...pageTools, request })) : scoped;
  };
}

function callerRunId(request: Request, runCredentials: RunScopedCallerResolver): string | undefined {
  const token = bearerTokenFromHeader({ header: request.headers.get("authorization") ?? undefined });
  return token ? runCredentials.resolveCaller({ token })?.runId : undefined;
}

function unusablePageTools({ control, runCredentials, request }: { control: PageToolControl; runCredentials: RunScopedCallerResolver; request: Request }): ReadonlySet<string> {
  const runId = callerRunId(request, runCredentials);
  return runId === undefined ? new Set() : unavailableFrontendToolIds({ control, runId });
}

/** Exclude registrations the current tab cannot carry from lists offered to the agent. */
export function unavailableFrontendToolIds({ control, runId }: { control: PageToolControl; runId: string }, _optional = {}): ReadonlySet<string> {
  const ids = control.toolRegistrations.map(({ descriptor }) => descriptor.id);
  return new Set(ids.filter((toolId) => !control.advertisesTool({ runId, toolId })));
}

/** Describe is left alone: it is a lookup by id, and the call itself says why a page tool cannot run.
 *  The start-up read is kept too, so the server's own reads stay out of the tool-call history. */
function withoutSearchHits(catalog: ToolCatalogQuery, hidden: ReadonlySet<string>): ToolCatalogQuery {
  if (hidden.size === 0) return catalog;
  const { describeForStartup } = catalog;
  return {
    ...(describeForStartup ? { describeForStartup } : {}),
    search: (input, { limit = DEFAULT_TOOL_SEARCH_LIMIT } = {}) =>
      // At most `hidden.size` hits can be dropped, so asking for that many more keeps the page full.
      catalog.search(input, { limit: limit + hidden.size }).filter((hit) => !hidden.has(hit.id)).slice(0, limit),
    describe: (input, options) => catalog.describe(input, options),
  };
}

/**
 * Resolves the principal the way discovery auth already does: the per-run bearer credential names a
 * live run, and the run's tracked principal is the identity. Never reads a principal off the wire.
 * @throws when the bearer is missing, unknown, or its run is no longer tracked.
 */
export function discoveryPrincipalResolver(
  { runCredentials, principalByRunId }: { runCredentials: RunScopedCallerResolver; principalByRunId: ReadonlyMap<string, Principal> },
  _optional: Record<string, never> = {},
): (required: { request: Request }) => Principal {
  return ({ request }) => {
    const runId = callerRunId(request, runCredentials);
    const principal = runId === undefined ? undefined : principalByRunId.get(runId);
    if (!principal) throw new Error("tool discovery needs a live run; no principal could be resolved for this request");
    return principal;
  };
}
