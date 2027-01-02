import { adaptLegacyAuthorize, ForbiddenError, requireToolPermission } from "@jini-ai/cms/core";
import {
  createPostBackedContentLookup, HierarchyCycleDetectedError, importTerm, ParentCrossTaxonomyError,
  TaxonomyNotHierarchicalError, TaxonomyVersionConflictError, TermNotFoundError, toTaxonomyOutbox,
  type RenameTermRequired, type Term,
} from "@jini-ai/cms/taxonomy";
import { taxonomyRenameTermRoute } from "@jini-ai/cms/admin-http/routes/taxonomy/rename-term";
import { ok, type JsonRouteSpec } from "@jini-ai/core/contracts/server";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import { ToolInputError } from "@jini-ai/core";

type RouteArgs = Parameters<typeof taxonomyRenameTermRoute.handle>[0];
type Deps = RouteArgs["deps"];
/** The move words its own refusals, so it needs no wording from the route. */
type MoveDeps = Omit<Deps, "outwardErrorMessage">;
type Move = { termId: string; parentId: string | null; newName?: string };

export function readMove(termId: string, body: Record<string, unknown>): Move {
  const { parentId, newName } = body;
  if (parentId !== null && (typeof parentId !== "string" || !parentId.trim())) {
    throw new ToolInputError({ message: "Choose a parent term or use null to move to the top level." });
  }
  if (newName !== undefined && (typeof newName !== "string" || !newName.trim())) {
    throw new ToolInputError({ message: "Enter a non-empty term name." });
  }
  return { termId, parentId, newName };
}

function moveFailure(error: unknown): never {
  if (error instanceof HierarchyCycleDetectedError) throw new ToolInputError({ message: "That parent would create a loop. Choose a term outside this branch." });
  if (error instanceof ParentCrossTaxonomyError) throw new ToolInputError({ message: "Choose a parent in the same taxonomy." });
  if (error instanceof TaxonomyNotHierarchicalError) throw new ToolInputError({ message: "This taxonomy does not allow parent terms." });
  if (error instanceof TermNotFoundError) throw new ToolInputError({ message: "The parent term could not be found." });
  if (error instanceof TaxonomyVersionConflictError) throw new ToolInputError({ message: "The term changed. Read it again before moving it." });
  throw error;
}

async function saveMove(deps: MoveDeps, principalId: string, move: Move): Promise<Term> {
  const current = await deps.termRepo.findByIdFull({ id: move.termId });
  if (!current) throw new ToolInputError({ message: "The term could not be found." });
  // importTerm always writes active status. Moving a retired term must never revive it.
  if (current.status !== "active") throw new ToolInputError({ message: "Only active terms can be moved." });
  return importTerm({
    principalId, actor: deps.mutationActor?.({ principalId }),
    id: current.id, taxonomyId: current.taxonomyId, expectedVersion: current.version, name: move.newName ?? current.name,
    deps: {
      workspaceId: deps.workspaceId, clock: deps.clock, idGen: deps.idGen,
      authorize: (params) => deps.authorize({ ...params, workspaceId: deps.workspaceId }),
      taxonomies: deps.taxonomyRepo, terms: deps.termRepo, revisions: deps.taxonomyRevisionRepo,
      entryTerms: deps.entryTermRepo, stampWatermark: deps.stampWatermark, outbox: toTaxonomyOutbox(deps),
      contentLookup: createPostBackedContentLookup(deps),
    },
  }, { parentId: move.parentId });
}

export async function moveTerm(deps: MoveDeps, principalId: string, move: Move) {
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: deps.authorize }),
    workspaceId: deps.workspaceId, principalId, permission: "admin.taxonomy.manage" });
  const terms: RenameTermRequired["deps"]["terms"] = deps.termRepo;
  const termIds = move.parentId ? [...new Set([move.termId, move.parentId])].sort() : [move.termId];
  const fn = () => saveMove(deps, principalId, move);
  try {
    return await deps.taxonomyRepo.transaction({ fn: () => terms.withMergeLock ? terms.withMergeLock({ termIds, fn }) : fn() });
  } catch (error) {
    return moveFailure(error);
  }
}

function refuseMove(error: unknown): never {
  if (error instanceof ToolInputError) rejectRoute({ status: 400, code: "VALIDATION_ERROR", error: error.message });
  if (error instanceof ForbiddenError) rejectRoute({ status: 403, code: "FORBIDDEN", error: "You cannot move terms." });
  throw error;
}

export const termUpdateRoute: JsonRouteSpec<RouteArgs["input"] | Move, { term: Term }, Deps, NonNullable<RouteArgs["context"]>> = {
  ...taxonomyRenameTermRoute,
  parse(raw) {
    const body = raw.body;
    if (!body || typeof body !== "object" || !("parentId" in body)) return taxonomyRenameTermRoute.parse(raw);
    try {
      return ok({ value: readMove(String(raw.params.id), body) });
    } catch (error) {
      return refuseMove(error);
    }
  },
  async handle(args, options) {
    const { input, deps, context } = args;
    if (!("parentId" in input)) return taxonomyRenameTermRoute.handle({ ...args, input }, options);
    if (!context) throw new Error("Missing admin context");
    try {
      return ok({ value: { term: await moveTerm(deps, context.id, input) } });
    } catch (error) {
      return refuseMove(error);
    }
  },
};
