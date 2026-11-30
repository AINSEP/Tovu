import {
  importConfirmRoute,
  importExecuteRoute,
  importPlanRoute,
  importRunStatusRoute,
  type ImportConfirmRouteDeps,
  type ImportExecuteRouteDeps,
  type ImportPlanRouteDeps,
  type ImportRouteBaseDeps,
  type ImportRunStatusRouteDeps,
  type OverwriteEntityKeys,
} from "@jini-ai/cms/admin-http/routes/publish-content/import";
import { executePublishContentImport } from "@jini-ai/cms/publish/content/execute-import";
import { buildConfirmOnlyHooks, planHashOf, resolveActorClassIdentity } from "#src/contracts/core/gated-mutations/composition";
import { authorizeForHooks, confirm, execute, plan } from "#src/contracts/core/gated-mutations/gateway";
import type { GatedMutationHooks } from "@jini-ai/core/gated-mutations";
import { startOperation, endOnce } from "@jini-ai/core/errors/reporter";
import type { OperationTrackingOutcome } from "@jini-ai/core/contracts/observability";
import { PluginHookFailedError } from "@jini-ai/plugins/host";
import { DatabaseDiskSpaceError } from "@jini-ai/db/sqlite";
import { buildBackstopPreview } from "@jini-ai/cms/publish/content/backstop-preview";
import { BACKSTOP_RAW_POLICY } from "#src/features/publish-content/backstop-policy";
import { readBackstopMetadata } from "#src/features/publish-content/backstop-service";
import { buildPublishContentImportHooks, type PublishContentImportResult } from "@jini-ai/cms/publish/content/gated-hooks";
import type { PublishContentReport } from "@jini-ai/cms/publish/content/plan-rows";
import { getPublishContentRunStatus } from "@jini-ai/cms/publish/content/run-repo";
import { buildPublishContentCatalog, registeredPublishTypePermissions, type PackedEntity } from "#src/features/publish-content/type-registry";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { type AdminJsonRouteMountOptions, type AdminJsonRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import { adminPublishTrustFor, adminRequestFactsFor } from "#src/server/inbound/admin-http/admin-request-facts";
import { gatedPrincipalKindFor, type OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import { withGrantAuthorize, withGrantContentAuthorize } from "#src/server/inbound/admin-http/publish-trust-auth";
import { IMPORT_FAILURE, knownImportErrorResponse } from "#src/server/inbound/admin-http/routes/publish-content/import-errors";
import { actorForMutation } from "../mutation-actor.js";
import { toPublishContentDeps, type PublishContentRouteDeps, type PublishContentRouteRegistrar } from "#src/server/inbound/admin-http/routes/publish-content/deps";

/**
 * @file K1 (w3 C3c): the gated import ceremony (`import/{plan,confirm,execute}`, `runs/:runId`) as Jini
 * route specs (`@jini-ai/cms/admin-http/routes/publish-content/import`) behind the admin ports. The
 * gateway, the per-request import hooks, the publishing-grant attenuation and the typed error classes
 * stay here and reach the specs as functions keyed on the spec's `context` — the grant through
 * `adminPublishTrustFor`, the credential kind through `adminRequestFactsFor`, never `res`.
 */

type Context = { id: string } | undefined;
const principalRecord = (context: Context) => context as OperatorPrincipalRecord | undefined;
const grantOf = (context: Context) => adminPublishTrustFor({ context: principalRecord(context) });
const principalKindOf = (context: Context) => gatedPrincipalKindFor(adminRequestFactsFor({ context: principalRecord(context) }).credentialKind);

/** The ports plus the typed-error mapping every import spec reads; `authorize` read per request. */
function importBaseDeps({ deps }: { deps: PublishContentRouteDeps }, _optional: Record<string, never> = {}): ImportRouteBaseDeps & AdminJsonRoutePortDeps {
  return {
    workspaceId: deps.workspaceId,
    authorize: (params) => deps.authorize(params),
    importRefusal: ({ error }) => knownImportErrorResponse({ err: error }),
  };
}

/** The gateway bag, attenuated to the request's publishing grant when it carries one. */
const gatewayDepsFor = ({ deps, context }: { deps: PublishContentRouteDeps; context: Context }) =>
  withGrantAuthorize({ grant: grantOf(context), deps: deps.gatedMutations.gatewayDeps });

/** The confirm-only hooks the `confirm` step and `execute`'s authorization pre-check both use. */
function confirmOnlyHooks({ workspaceId }: { workspaceId: string }, _optional: Record<string, never> = {}) {
  return buildConfirmOnlyHooks({ domain: "publish_content.import", readPermission: "publish_content.read", mutatePermission: "publish_content.apply", scopeId: workspaceId });
}

function buildHooks({ deps, context, bundleId, overwriteEntityKeys }: { deps: PublishContentRouteDeps; context: { id: string }; bundleId: string; overwriteEntityKeys: OverwriteEntityKeys }, _optional: Record<string, never> = {}) {
  const publishContentDeps = toPublishContentDeps(deps);
  return buildPublishContentImportHooks({
    workspaceId: deps.workspaceId, bundleId, actorId: context.id,
    // The import ceremony is an authenticated admin command (session or publishing credential, both
    // owned by this principal): its writes are the operator's, attributed as `user` (P10-H2).
    actor: actorForMutation({ principalId: context.id, origin: "admin" }), clock: deps.clock, idGen: deps.idGen,
    planHashOf, resolveActorClassIdentity, catalog: { build: buildPublishContentCatalog },
    // The apply loop authorizes each entity against its TYPE's own write permission. For a human
    // that is RBAC, unchanged. For a publishing credential it has to be the grant, or the
    // ceremony fails at execute — see `withPublishTrustContentAuthorize`'s own doc.
    publishContentDeps: withGrantContentAuthorize({ grant: grantOf(context), deps: publishContentDeps, typePermissions: registeredPublishTypePermissions(publishContentDeps) }),
    bundleRepo: deps.publishContentBundleRepo, baselineRepo: deps.publishContentBaselineRepo, blobStore: deps.blobStore,
    dbOps: deps.dbOps, restorePointsRepo: deps.restorePointsRepo, applyPort: deps.publishContentApplyPort, getSeedHash: deps.publishContentSeedHash,
    // publish-overwrite-live-plan §4/S6 — closed over fresh per request, exactly like `bundleId`
    // itself (this function's own doc), so a caller's ticks changing between plan/confirm and
    // execute changes the re-derived report and is caught by the existing PLAN_STALE mechanism
    // (`gated-hooks.ts`'s own doc on `forcedEntityKeys`), not by anything bespoke here.
    ...(overwriteEntityKeys === null ? {} : { forcedEntityKeys: new Set(overwriteEntityKeys) }),
  });
}

/** A read-capable account cannot turn the raw plan into a private-data reader. Both the
 *  separate capability and each explicitly granted raw type are checked by this port.
 *  @complexity O(t) sequential `authorize()` calls, one per distinct entity type; stops at the first denial. */
async function mayReadRawValues({ deps, context, report }: { deps: PublishContentRouteDeps; context: { id: string }; report: { rows: readonly { entityType: string }[] } }, _optional: Record<string, never> = {}): Promise<boolean> {
  const projection = toPublishContentDeps(deps);
  const authorized = withGrantContentAuthorize({ grant: grantOf(context), deps: { authorize: deps.authorize }, typePermissions: registeredPublishTypePermissions(projection) });
  for (const publishType of new Set(report.rows.map((row) => row.entityType))) {
    const allowed = await authorized.authorize({ principalId: context.id, permission: "publish.backstop", workspaceId: deps.workspaceId, publishType } as Parameters<typeof deps.authorize>[0]);
    if (!allowed.allowed) return false;
  }
  return true;
}

/** The manual-send value preview of the staged bundle, or `undefined` when there is none to show. */
async function backstopPreview({ deps, bundleId }: { deps: PublishContentRouteDeps; bundleId: string }, _optional: Record<string, never> = {}): Promise<unknown> {
  const backstop = toPublishContentDeps(deps).backstop;
  const staged = await deps.publishContentBundleRepo.findById({ workspaceId: deps.workspaceId, id: bundleId });
  if (!staged || !backstop) return undefined;
  const entities = JSON.parse(staged.entitiesJson) as PackedEntity[];
  readBackstopMetadata({ entities });
  return buildBackstopPreview({
    entities, backstop, workspaceId: deps.workspaceId, policy: BACKSTOP_RAW_POLICY,
    warn: ({ message, detail }) => console.warn(`[publish-content] ${message}`, detail),
  });
}

function planDeps({ deps }: { deps: PublishContentRouteDeps }, _optional: Record<string, never> = {}): ImportPlanRouteDeps & AdminJsonRoutePortDeps {
  return {
    ...importBaseDeps({ deps }),
    credentialKind: ({ context }) => adminRequestFactsFor({ context: principalRecord(context) }).credentialKind,
    planImport: async ({ context, bundleId, overwriteEntityKeys }) => {
      const hooks = buildHooks({ deps, context, bundleId, overwriteEntityKeys });
      const result = await plan({ deps: gatewayDepsFor({ deps, context }), principalId: context.id, principalKind: principalKindOf(context), hooks: hooks as unknown as GatedMutationHooks<unknown, unknown> });
      return { result: result as unknown as Record<string, unknown>, report: result.details as PublishContentReport };
    },
    mayReadRawValues: ({ context, report }) => mayReadRawValues({ deps, context, report }),
    backstopPreview: ({ bundleId }) => backstopPreview({ deps, bundleId }),
  };
}

function confirmDeps({ deps }: { deps: PublishContentRouteDeps }, _optional: Record<string, never> = {}): ImportConfirmRouteDeps & AdminJsonRoutePortDeps {
  return {
    ...importBaseDeps({ deps }),
    // Reports the credential that actually authenticated this request: a session is a human, an
    // api_key is a peer push, and a `publish_key` is the zero-setup publishing handshake. No
    // `agent`-kind principal can reach this handler — nothing authenticates as an agent through the
    // admin HTTP gate — so the "agent cannot confirm" property is still proved directly against
    // `gateway.confirm()` in this feature's unit tests, not via HTTP (`gated-hooks.test.ts`).
    confirmImport: ({ context, planId, planHash }) => confirm({ deps: gatewayDepsFor({ deps, context }), principalId: context.id, principalKind: principalKindOf(context), hooks: confirmOnlyHooks({ workspaceId: deps.workspaceId }), planId, planHash }),
  };
}

type ImportExecution = { deps: PublishContentRouteDeps } & Parameters<ImportExecuteRouteDeps["executeImport"]>[0];
type ExecutedImport = { result: PublishContentImportResult; refused: boolean };

/** The site's existing import ceremony; authorization stays with the spec and the gateway. */
async function executeSiteImport({ deps, context, bundleId, confirmationToken, overwriteEntityKeys }: ImportExecution, _optional: Record<string, never> = {}): Promise<ExecutedImport> {
  const importHooks = buildHooks({ deps, context, bundleId, overwriteEntityKeys });
  let refused = false;
  const hooks = { ...importHooks, executeMutation: async (verified: Parameters<typeof importHooks.executeMutation>[0]) => {
    // The real apply port omits the report for abandoned runs. Read the gateway-verified decision,
    // without recomputing the plan or changing the result shape returned to the operator.
    refused = verified.details.refused;
    return importHooks.executeMutation(verified);
  } };
  const capabilities = await deps.dbOps.getCapabilities();
  const result = await executePublishContentImport({
    workspaceId: deps.workspaceId,
    costClass: capabilities.restorePoint.costClass,
    gatewayExecute: () => execute({ deps: gatewayDepsFor({ deps, context }), principalId: context.id, principalKind: principalKindOf(context), hooks: hooks as unknown as GatedMutationHooks<unknown, PublishContentImportResult>, confirmationToken }),
  });
  return { result, refused };
}

/** Site composition only: the owning HTTP boundary still classifies and reports the original error. */
async function observeSiteImport(required: ImportExecution, _optional: Record<string, never> = {}): Promise<PublishContentImportResult> {
  const tracker = startOperation({ observability: required.deps.observability, name: "site.import" });
  let verdict: OperationTrackingOutcome = { outcome: "failed", failed: true };
  try {
    const { result, refused } = await tracker.run(() => executeSiteImport(required));
    // A resolved ceremony can carry a whole-report refusal; it did not apply the bundle.
    verdict = { outcome: refused || result.report?.refused ? "refused" : "completed", failed: false };
    return result;
  } catch (error) {
    // The plugin arm logs its cause; leave that side effect to the owning route's single mapping.
    // Other typed arms are pure, and none of their potentially private words become attributes.
    const refusal = error instanceof PluginHookFailedError ? undefined : knownImportErrorResponse({ err: error });
    // The shared admin boundary treats full disk (507) as an owner-actionable refusal too.
    if (error instanceof DatabaseDiskSpaceError || (refusal && refusal.status < 500)) verdict = { outcome: "refused", failed: false };
    throw error;
  } finally {
    endOnce({ tracker, verdict });
  }
}

function executeDeps({ deps }: { deps: PublishContentRouteDeps }, _optional: Record<string, never> = {}): ImportExecuteRouteDeps & AdminJsonRoutePortDeps {
  return {
    ...importBaseDeps({ deps }),
    credentialKind: ({ context }) => adminRequestFactsFor({ context: principalRecord(context) }).credentialKind,
    authorizeExecute: ({ context }) => authorizeForHooks({ deps: gatewayDepsFor({ deps, context }), hooks: confirmOnlyHooks({ workspaceId: deps.workspaceId }), required: { principalId: context.id, permission: "publish_content.apply" } }),
    executeImport: async (input) => {
      const result = await observeSiteImport({ deps, ...input });
      return result as Record<string, unknown> & { runId: string };
    },
    backstopAudit: () => toPublishContentDeps(deps).backstop?.audit,
  };
}

function runStatusDeps({ deps }: { deps: PublishContentRouteDeps }, _optional: Record<string, never> = {}): ImportRunStatusRouteDeps & AdminJsonRoutePortDeps {
  return {
    ...importBaseDeps({ deps }),
    runStatus: ({ runId }) => getPublishContentRunStatus({ repo: deps.publishContentRunRepo, input: { workspaceId: deps.workspaceId, runId } }),
  };
}

/** Every import mount: `"guarded"` (only the run status asks the authorizer itself), the import copy for an unmapped error. */
const IMPORT_MOUNT: AdminJsonRouteMountOptions = { authorization: "guarded", failure: { ...IMPORT_FAILURE }, failureCopy: "operation" };

/**
 * `POST .../import/{plan,confirm,execute}` and `GET .../runs/:runId` (Task 7): four Jini specs behind
 * the admin ports, registered in the hand-written order. An unmapped error answers `importErrorResponse`'s
 * redacted 500 (same operation and copy, the request's tracker) through `failureCopy: "operation"`.
 */
export const registerPublishContentImportRoutes: PublishContentRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: importPlanRoute, deps: planDeps({ deps }) }, IMPORT_MOUNT);
  mountAdminJsonRoute({ app, errors, spec: importConfirmRoute, deps: confirmDeps({ deps }) }, IMPORT_MOUNT);
  mountAdminJsonRoute({ app, errors, spec: importExecuteRoute, deps: executeDeps({ deps }) }, IMPORT_MOUNT);
  mountAdminJsonRoute({ app, errors, spec: importRunStatusRoute, deps: runStatusDeps({ deps }) }, IMPORT_MOUNT);
};
