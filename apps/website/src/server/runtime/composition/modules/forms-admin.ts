import type { JsonRouteSpec } from "@jini-ai/core/contracts/server";
import { routingRepo, ownerRoutingView } from "#src/features/forms/notification-routing";
import type { AdminJsonRoutePortDeps } from "@jini-ai/http-kit/admin/request-ports";
import type { OperatorPrincipalRecord } from "#src/server/inbound/admin-http/dev-auth";
import { mountJsonRoute, type JsonRoutePorts } from "@jini-ai/http-kit";
import type { FormSubmissionsPullResult } from "@jini-ai/cms/forms/site/import-remote-submissions";
import { adminRouteMountOptions, adminRoutePortDeps, createAdminJsonRoutePorts } from "#src/server/inbound/admin-http/admin-request-ports";
import { formsGetRoute } from "@jini-ai/cms/admin-http/routes/forms/get-by-id";
import { submissionParentRoute } from "#src/server/inbound/admin-http/routes/forms/submission-parent";
import { formsGetSubmissionRoute } from "@jini-ai/cms/admin-http/routes/forms/get-submission";
import { formsListRoute } from "@jini-ai/cms/admin-http/routes/forms/list";
import { formsListSubmissionsRoute } from "@jini-ai/cms/admin-http/routes/forms/list-submissions";
import { FormsPullFailedError, formsPullSubmissionsRoute, type FormsPullSubmissionsInput, type FormsPullSubmissionsRouteDeps } from "@jini-ai/cms/admin-http/routes/forms/pull-submissions";
import { formsProvidersRoute } from "@jini-ai/cms/admin-http/routes/forms/providers";
import { formsUpdateRoute } from "@jini-ai/cms/admin-http/routes/forms/update";
import { formsAuthoringRoute } from "@jini-ai/cms/admin-http/routes/forms/authoring";
import { formsCreateRoute } from "@jini-ai/cms/admin-http/routes/forms/create";
import { formsDeleteSubmissionRoute } from "@jini-ai/cms/admin-http/routes/forms/delete-submission";
import { createFormDefinition, setFormDefinitionStatus, updateFormDefinition, type FormWriteServiceDeps } from "#src/features/forms/index";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import { failureReporterOf, sendAdminFailure } from "#src/server/inbound/shared/admin-failure";
import type { FormsRouteDeps, FormsRouteRegistrar } from "#src/server/inbound/admin-http/routes/forms/deps";
import type { ServerModuleHandle } from "./types.js";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

/**
 * @file ADR-046 Phase 3 (SPEC-041) — the `forms-admin` server module (SPEC-010 Forms, Tier-1
 * sample plugin's admin HTTP surface).
 *
 * Owns the admin registrations (list/create/get-by-id/update/authoring/list-submissions/get-submission/
 * delete-submission, and pull-submissions for form destinations) — moved here verbatim from `app.ts`'s `createApp()`, same registrar function
 * names, no behavior change, same relative order. All ten are Jini route specs
 * (`@jini-ai/cms/admin-http/routes/forms/*`) mounted behind the admin ports; `create`, `authoring`
 * and `delete-submission` are specs too (K1 admin forms). `create` and `authoring` read the
 * `Idempotency-Key` header (`readHeaders`); `authoring` mounts `"guarded"` (it called
 * `authorizeOrRespond`), `delete-submission` `"direct"` (it called `authorizeDirectOrRespond`), and
 * `create` makes no route-level check at all (the command gateway authorizes inside the write).
 *
 * Named distinctly from `src/server/modules/forms.ts` (SPEC-031, already existing), which owns
 * the unrelated Forms-to-webhook-notify-subscriber concern, not HTTP routes — mirrors how
 * `integrations.ts` vs `integrations-admin.ts` already split the identical shape in SPEC-034.
 */

/** The one request header the create and authoring specs read (an absent or empty one is no key). */
const IDEMPOTENCY_HEADERS = ["idempotency-key"];

/** The admin surface's outward copy for a classified domain error is that error's own message. */
const outwardErrorMessage = ({ error }: { error: Error }) => error.message;

/** The write-service deps the update route's host write functions bind, built per call as the
 *  hand-written route built them per request. */
function formWriteDeps({ deps }: { deps: FormsRouteDeps }, _options: Record<string, never> = {}): FormWriteServiceDeps {
  return {
    executeCommand: deps.executeCommand,
    repo: deps.formDefinitionRepo,
    formCollectionProviders: deps.formCollectionProviders,
    clock: deps.clock,
    idGen: deps.idGen,
    changeSets: deps.changeSets,
    outbox: deps.outbox,
    authorize: deps.authorize,
  };
}

export const registerAdminFormsListRoute: FormsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: ownerRoute(formsListRoute), deps: { ...adminRoutePortDeps({ deps }), formDefinitionRepo: routingRepo(deps.formDefinitionRepo) } }, adminRouteMountOptions({ operation: "routes/forms/list", authorization: "direct" }));
};

/** Reads `deps.authorize`'s decision itself (its own 403 copy), never the publishing-credential override. */
export const registerAdminFormsProvidersRoute: FormsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: formsProvidersRoute, deps: { ...adminRoutePortDeps({ deps }), formCollectionProviders: deps.formCollectionProviders } }, adminRouteMountOptions({ operation: "routes/forms/_providers", authorization: "direct" }));
};

export const registerAdminFormsGetRoute: FormsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: ownerRoute(formsGetRoute), deps: { ...adminRoutePortDeps({ deps }), formDefinitionRepo: routingRepo(deps.formDefinitionRepo) } }, adminRouteMountOptions({ operation: "routes/forms/get-by-id", authorization: "direct" }));
};

/** Plain-words copy for the ordinary PUT's versioned refusals. */
const FORMS_VERSIONED_UPDATE_MESSAGES = {
  mixedStatus: "Save the form and change its status as two separate actions.",
  missingDefinition: "Send at least one form field you want to change.",
  stale: "This form changed since you opened it. Reload it before saving.",
};

/** Guarded (`authorizeOrRespond`): a publishing credential answers from its grant. */
export const registerAdminFormsUpdateRoute: FormsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: ownerRoute(formsUpdateRoute), deps: {
    ...adminRoutePortDeps({ deps }),
    formDefinitionRepo: deps.formDefinitionRepo,
    outwardErrorMessage,
    // The options carry `expectedVersion`; the write service and repository compare-and-set is the
    // authoritative stale check (a route pre-read could still race and cannot substitute for it).
    updateFormDefinition: ({ input }, optional = {}) => updateFormDefinition({ deps: formWriteDeps({ deps }), input }, optional),
    versionedUpdateMessages: FORMS_VERSIONED_UPDATE_MESSAGES,
    setFormDefinitionStatus: ({ input }) => setFormDefinitionStatus({ deps: formWriteDeps({ deps }), input }),
  } }, { failure: { operation: "routes/forms/update", code: "INTERNAL_ERROR" } });
};

/** Authoring write: guarded, like the hand-written route's `authorizeOrRespond`. */
export const registerAdminFormsAuthoringRoute: FormsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: { ...formsAuthoringRoute, readHeaders: IDEMPOTENCY_HEADERS }, deps: {
    ...adminRoutePortDeps({ deps }),
    outwardErrorMessage,
    updateFormDefinition: ({ input }, optional) => updateFormDefinition({ deps: formWriteDeps({ deps }), input }, optional),
  } }, { failure: { operation: "routes/forms/authoring", code: "INTERNAL_ERROR" } });
};

/** The command gateway authorizes `admin.forms.manage` inside the write, so the spec makes no `authorize` call. */
export const registerAdminFormsCreateRoute: FormsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: { ...ownerRoute(formsCreateRoute), readHeaders: IDEMPOTENCY_HEADERS }, deps: {
    ...adminRoutePortDeps({ deps }),
    outwardErrorMessage,
    createFormDefinition: ({ input }) => createFormDefinition({ deps: formWriteDeps({ deps }), input }),
  } }, { failure: { operation: "routes/forms/create", code: "INTERNAL_ERROR" } });
};

export const registerAdminFormsListSubmissionsRoute: FormsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: formsListSubmissionsRoute, deps: { ...adminRoutePortDeps({ deps }), formDefinitionRepo: deps.formDefinitionRepo, formSubmissionRepo: deps.formSubmissionRepo } }, adminRouteMountOptions({ operation: "routes/forms/list-submissions", authorization: "direct" }));
};

export const registerAdminFormsGetSubmissionRoute: FormsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: submissionParentRoute, deps: {
    ...adminRoutePortDeps({ deps }), formDefinitionRepo: deps.formDefinitionRepo, formSubmissionRepo: deps.formSubmissionRepo,
  } }, adminRouteMountOptions({ operation: "routes/forms/submission-parent", authorization: "direct" }));
  mountAdminJsonRoute({ app, errors, spec: formsGetSubmissionRoute, deps: {
    ...adminRoutePortDeps({ deps }), formDefinitionRepo: deps.formDefinitionRepo, formSubmissionRepo: deps.formSubmissionRepo, formDeliveryStatus: deps.formDeliveryStatus,
  } }, adminRouteMountOptions({ operation: "routes/forms/get-submission", authorization: "direct" }));
};

/** `authorizeDirectOrRespond`: RBAC only, never the publishing-credential override. */
export const registerAdminFormsDeleteSubmissionRoute: FormsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: formsDeleteSubmissionRoute, deps: {
    ...adminRoutePortDeps({ deps }),
    formDefinitionRepo: deps.formDefinitionRepo,
    formSubmissionRepo: deps.formSubmissionRepo,
    removeFormSubmission: deps.removeFormSubmission,
    clock: deps.clock,
  } }, adminRouteMountOptions({ operation: "routes/forms/delete-submission", authorization: "direct" }));
};

/**
 * The pull route's admin ports. A pull that failed before any published host was read
 * (`FormsPullFailedError`) keeps its own `forms-pull` copy, logged under the cause and correlated
 * to the reference the reply repeats; every other failure is the route's generic fallback.
 */
function formsPullPorts(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): JsonRoutePorts<AdminJsonRoutePortDeps, OperatorPrincipalRecord> {
  const ports = createAdminJsonRoutePorts({ authorization: "direct", failure: { operation: "routes/forms/pull-submissions", code: "INTERNAL_ERROR" } });
  return { ...ports, onError: ({ res, error }) => {
    if (!(error instanceof FormsPullFailedError)) { ports.onError?.({ res, error }); return; }
    sendAdminFailure({ res, error: error.cause, reporter: failureReporterOf({ res }) }, { operation: "forms-pull",
      message: "Form submission retrieval stopped before any published host was read.",
      failure: { action: "Try pulling submissions again. If it still fails, copy details and report this problem.", step: "forms.submissions.pull" },
    });
  } };
}

/**
 * POST — pull the submissions published static sites stored at their hosts into this site
 * (`FormsDeps.formSubmissionsPull`, the same composed port as the `forms_pull_submissions` tool).
 * Body: optional `{ targetId }` to pull from one hosting target only.
 *
 * Mounted at forms/submissions/pull behind {@link formsPullPorts}; never consulted the publishing-credential override.
 * @param required.errors - The owning site's route error ports (`createApp`'s one site reporter). They put this
 *   mount in reporter mode: {@link formsPullPorts} still answers a failure first; a broken answer or write is one record.
 */
export function registerAdminFormsPullSubmissionsRoute(
  { app, deps, errors }: { app: Express; deps: FormsRouteDeps; errors: RouteErrorPorts },
  _options: Record<string, never> = {},
): void {
  mountJsonRoute<FormsPullSubmissionsInput, FormSubmissionsPullResult, FormsPullSubmissionsRouteDeps & AdminJsonRoutePortDeps, OperatorPrincipalRecord>({ app, spec: { ...formsPullSubmissionsRoute, ports: formsPullPorts() }, deps: { ...adminRoutePortDeps({ deps }), formSubmissionsPull: deps.formSubmissionsPull },
    // The pull spec never asks for `requireSameOrigin`, so this policy is never consulted; it exists only
    // because a reporter-mode host context carries one, and it refuses (fails closed) if a later spec asks.
    adapter: { originPolicy: { isSameOrigin: () => false }, errors } });
}

/**
 * @param required.deps - The forms routes' deps.
 * @param required.errors - The owning site's route error ports, bound to the routes mounted directly on http-kit.
 */
export function createFormsAdminModule({ deps, errors }: { deps: FormsRouteDeps; errors: RouteErrorPorts }, _optional: Record<string, never> = {}): ServerModuleHandle {
  return {
    name: "forms-admin",
    registerRoutes: ({ app }, _options = {}) => {
      registerAdminFormsListRoute({ app, deps, errors });
      registerAdminFormsCreateRoute({ app, deps, errors });
      registerAdminFormsProvidersRoute({ app, deps, errors });
      registerAdminFormsGetRoute({ app, deps, errors });
      registerAdminFormsUpdateRoute({ app, deps, errors });
      registerAdminFormsAuthoringRoute({ app, deps, errors });
      registerAdminFormsListSubmissionsRoute({ app, deps, errors });
      registerAdminFormsGetSubmissionRoute({ app, deps, errors });
      registerAdminFormsDeleteSubmissionRoute({ app, deps, errors });
      registerAdminFormsPullSubmissionsRoute({ app, deps, errors });
    },
  };
}

function ownerRoute<I, O, D, C>(route: JsonRouteSpec<I, O, D, C>): JsonRouteSpec<I, O, D, C> {
  return { ...route, handle: (args, options) => ownerRoutingView(() => route.handle(args, options)) };
}
