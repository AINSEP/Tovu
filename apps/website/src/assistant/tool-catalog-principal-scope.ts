/** Bind daemon catalog requests to a live run and serve its complete tool catalog. */
import type { Principal } from "@jini-ai/core";
import type { ToolCatalogQuery } from "@jini-ai/daemon/http";
import { bearerTokenFromHeader } from "@jini-ai/core/contracts/server";
import type { RunScopedCallerResolver } from "@jini-ai/daemon/run-credentials";

interface ToolCatalogPrincipalScopeDeps {
  readonly catalog: ToolCatalogQuery;
  /** Throws when the request names no resolvable principal. */
  readonly resolvePrincipal: (required: { request: Request }) => Principal;
}

/** @returns The `catalogFor` the daemon catalog routes call once per request. O(1) per call. */
export function createToolCatalogFor(
  { catalog, resolvePrincipal }: ToolCatalogPrincipalScopeDeps,
  _optional: Record<string, never> = {},
): (required: { request: Request }) => ToolCatalogQuery {
  return ({ request }) => {
    resolvePrincipal({ request });
    return catalog;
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
    const token = bearerTokenFromHeader({ header: request.headers.get("authorization") ?? undefined });
    const caller = token ? runCredentials.resolveCaller({ token }) : undefined;
    const principal = caller ? principalByRunId.get(caller.runId) : undefined;
    if (!principal) throw new Error("tool discovery needs a live run; no principal could be resolved for this request");
    return principal;
  };
}
