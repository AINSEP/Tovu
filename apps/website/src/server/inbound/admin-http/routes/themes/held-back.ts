import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";
import { TokenAlreadyRedeemedError, TokenExpiredError } from "@jini-ai/core/gated-mutations";
import { isReservedThemePreviewPath } from "#src/features/theme/preview-policy";
import { type ExplainThemeTree } from "#src/features/theme/held-back-themes";
import { HeldBackThemeError } from "#src/features/theme/held-back-choice";
import { requestThemePreviewRefresh } from "@jini-ai/cms/themes/preview/refresh";
import {
  heldBackApprovalRoute, heldBackCheckRoute, heldBackListRoute, heldBackRestoreRoute,
  type HeldBackFailureDeps, type HeldBackGatewayFailure, type HeldBackServiceFailure,
} from "@jini-ai/cms/admin-http/routes/themes/held-back";
import { gatedPrincipalKindFor, type OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import { adminRequestFactsFor } from "#src/server/inbound/admin-http/admin-request-facts";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { type AdminJsonRouteMountOptions } from "#src/server/inbound/admin-http/admin-request-ports";
import { ForbiddenError, PlanStaleError } from "@jini-ai/core/gated-mutations";
import { bindHeldBackOperations, type HeldBackOperations } from "#src/features/theme/held-back-gated-hooks";
import type { RouteDeps } from "#src/server/routes/types";

/**
 * @file The Themes screen's "Held back on import" section: list the themes site import left in
 * `.import-quarantine/`, re-check one, and restore one the owner approved. Held-back ids carry a
 * slash (`static/foo`), so they travel in the body; the path is `held-back-themes`, not
 * `themes/...`, because `GET themes/:themeId` is registered earlier and would swallow it.
 *
 * Restore is the shared plan -> confirm -> execute ceremony: a passing `/check` returns a plan,
 * the approval card's click posts it to `/restore/approval` (which mints a single-use token only
 * for an explicit `"approve"`), and `/restore` redeems that token. The digest the check returned
 * still travels with the restore, but only as the version check — it is no longer the approval.
 */

/** Only what these three routes read — never the whole `RouteDeps` locator. */
export type HeldBackRouteDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "themes" | "themesDir" | "siteBinding" | "presentationRepo" | "gatedMutations"> & {
  /** Site import's placement check, bound by the composition (the theme feature may not import site-backup). */
  explainThemeTree: ExplainThemeTree;
};

/** The held-back service's refusal, read off the thrown error (the status and body rules are the Jini spec's). */
function heldBackFailure({ err }: { err: unknown }): HeldBackServiceFailure | undefined {
  return err instanceof HeldBackThemeError ? { code: err.code, message: err.message, problems: err.problems } : undefined;
}

/** The approval gateway's refusals (same mapping as the other gated routes), or `undefined`. */
function gatewayFailure({ err }: { err: unknown }): HeldBackGatewayFailure | undefined {
  if (!(err instanceof Error)) return undefined;
  if (err instanceof ForbiddenError) return { status: 403, code: err.reasonCode, message: err.message };
  if (err instanceof PlanStaleError) return { status: 409, code: "PLAN_STALE", message: err.message };
  if (err instanceof TokenExpiredError) return { status: 409, code: "TOKEN_EXPIRED", message: err.message };
  if (err instanceof TokenAlreadyRedeemedError) return { status: 409, code: "TOKEN_ALREADY_REDEEMED", message: err.message };
  return undefined;
}

const failures: HeldBackFailureDeps = { heldBackFailure, gatewayFailure };

/** The gateway's view of who is asking: id plus actor class (an agent may never confirm). */
function actor(context: OperatorPrincipalRecord): { principalId: string; principalKind: ReturnType<typeof gatedPrincipalKindFor> } {
  return { principalId: context.id, principalKind: gatedPrincipalKindFor(adminRequestFactsFor({ context }).credentialKind) };
}

/** Hooks for one theme at one version; `restore` defaults to a tripwire because plan() never restores.
 * Bind the same operations for the route and assistant. */
export function heldBackOperationsForSite({ deps }: { deps: HeldBackRouteDeps }, _optional = {}): HeldBackOperations {
  const { siteBinding, themesDir, themes, explainThemeTree, workspaceId } = deps;
  return bindHeldBackOperations({ siteDir: siteBinding.dir, themesDir, themes, explainThemeTree, workspaceId,
    gateway: () => deps.gatedMutations.gatewayDeps,
    readActiveThemeId: async () => (await deps.presentationRepo.findByWorkspaceId({ workspaceId }))?.activeThemeId ?? null,
    refreshPreviews: () => { requestThemePreviewRefresh({ themesDir, isReservedPath: isReservedThemePreviewPath }); },
  });
}

const checkRoute = heldBackCheckRoute<OperatorPrincipalRecord>();
const approvalRoute = heldBackApprovalRoute<OperatorPrincipalRecord>();
const restoreRoute = heldBackRestoreRoute<OperatorPrincipalRecord>();

/** These routes never consulted a publishing grant: RBAC answers directly, and an unexpected failure names its step. */
const mountOptions = (step: string): AdminJsonRouteMountOptions => ({ authorization: "direct", failure: { operation: `routes/themes/held-back/${step}`, code: "INTERNAL_ERROR" } });

/**
 * Registers the four held-back routes: the specs are Jini's (`@jini-ai/cms/admin-http/routes/themes/held-back`);
 * this binds the held-back check, the plan -> confirm -> execute gateway, the theme move and the
 * preview refresh as their injected ops. Reading (list, check) is `theme.set`, the themes list's
 * own read gate; approving and restoring create live theme source, so they are `theme.edit` (as
 * Duplicate is). Restore never activates the theme — the screen's Activate button stays a separate,
 * deliberate step.
 * @complexity O(1) registration.
 */
export function registerAdminHeldBackThemeRoutes(required: { errors: RouteErrorPorts; app: Express; deps: HeldBackRouteDeps }, _optional: Record<string, never> = {}): void {
  const { app, deps } = required;
  const operations = heldBackOperationsForSite({ deps });
  mountAdminJsonRoute({ errors: required.errors, app, spec: heldBackListRoute, deps: { ...deps, ...failures,
    listHeldBack: () => operations.list({}),
  } }, mountOptions("list"));
  mountAdminJsonRoute({ errors: required.errors, app, spec: checkRoute, deps: { ...deps, ...failures,
    checkTheme: ({ themeId }) => ({ ...operations.check({ themeId }) }),
    planRestore: ({ principal, themeId, digest }) => operations.plan({ actor: actor(principal), themeId, digest }),
  } }, mountOptions("check"));
  mountAdminJsonRoute({ errors: required.errors, app, spec: approvalRoute, deps: { ...deps, ...failures,
    confirmRestore: ({ principal, planId, planHash }) => operations.confirm({ actor: actor(principal), planId, planHash }),
  } }, mountOptions("approval"));
  mountAdminJsonRoute({ errors: required.errors, app, spec: restoreRoute, deps: { ...deps, ...failures,
    restoreTheme: ({ principal, themeId, approvedDigest, confirmationToken }) =>
      operations.execute({ actor: actor(principal), themeId, digest: approvedDigest, confirmationToken }),
    refreshPreviews: () => operations.refreshPreviews({}),
  } }, mountOptions("restore"));
}
