import { eventDirectory } from "#src/features/webhooks/event-directory";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { authorizeIntegrations } from "@jini-ai/cms/admin-http/routes/integrations/shared";
import { trashWebhookSubscription } from "#src/features/webhooks/webhook-trash";
import { getAuthedPrincipal } from "#src/server/inbound/admin-http/admin-request-auth";
import { adminRouteMountOptions, adminRoutePortDeps } from "#src/server/inbound/admin-http/admin-request-ports";
import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import type { Express } from "express";

import { integrationsCreateRoute } from "@jini-ai/cms/admin-http/routes/integrations/create";
import { integrationsDeleteRoute } from "@jini-ai/cms/admin-http/routes/integrations/delete";
import { integrationsDeliveriesRoute } from "@jini-ai/cms/admin-http/routes/integrations/deliveries";
import { integrationsListRoute } from "@jini-ai/cms/admin-http/routes/integrations/list";
import { integrationsPauseRoute } from "@jini-ai/cms/admin-http/routes/integrations/pause";
import {
  createSubscription,
  pauseSubscription,
  WebhookSubscriptionNotFoundError,
  WebhookSubscriptionValidationError,
  type WebhookSubscriptionDeps,
} from "@jini-ai/integrations/webhooks/site/subscriptions";
import { mountAdminJsonRoute } from "#src/server/inbound/admin-http/admin-json-route-ports";
import type { RouteDeps, WebhooksDeps } from "#src/server/routes/types";
import type { RouteRegistration, ServerModuleHandle } from "./types.js";

/**
 * @file ADR-046 Phase 3 (SPEC-034) — the `integrations-admin` server module.
 *
 * Owns the 5 webhooks/integrations ADMIN routes (list/create/pause/delete/deliveries, ADR-036).
 * K1 (RT-K1-adm-integrations): all five are Jini route specs (`@jini-ai/cms/admin-http/routes/integrations/*`)
 * mounted behind the admin ports. `RouteDeps` is read only here, at registration: each mount builds
 * that route's own small deps object, so a spec never sees the whole bag. The webhook feature stays
 * Tovu's (`#src/features/webhooks`), injected as the three lifecycle services plus the two matchers
 * that recognise its validation and not-found errors.
 *
 * Distinct from `modules/integrations.ts` (already shipped in SPEC-031): that module owns the
 * Forms-to-webhook fan-out SUBSCRIBER — an internal, event-driven delivery-enqueue concern with
 * no HTTP surface. This module owns the admin CRUD/read HTTP surface over webhook subscriptions
 * and their delivery log — a different concern that happens to live in the same `integrations`
 * library. Two separate `ServerModuleHandle`s, two separate names, deliberately not merged into
 * one: `modules/integrations.ts`'s `start()` and this module's `registerRoutes()` have no shared
 * state and no ordering dependency on each other.
 */

/**
 * Integrations admin composition contract (ADR-036, ADR-046/SPEC-034).
 *
 * Subscription CRUD/delivery-list routes consume `WebhooksDeps` plus their identity,
 * clock, id-generation and origin ports. The origin registry has redirects/origin
 * ownership; see `WebhooksDeps` in `server/routes/types.ts`.
 *
 * This admin HTTP surface is distinct from the internal Forms-to-webhook subscriber.
 * The type is a local composition alias, not a port (ADR-006).
 */
export type IntegrationsRouteDeps = Pick<RouteDeps, "workspaceId" | "authorize" | "clock" | "idGen" | "originRegistry" | "trash"> & WebhooksDeps;

type IntegrationsRouteRegistrar = (required: { app: Express; deps: IntegrationsRouteDeps; errors: RouteErrorPorts }, optional?: Record<string, never>) => void;

/**
 * The subscription-lifecycle deps every service bound below hands `#src/features/webhooks`
 * (create, pause and delete), built in one place so each route uses the same target policy.
 *
 * ADR-PIPE-015 GAP-06: `isAllowedTarget` is the real core/origin egress oracle, replacing the
 * dev-only permitAllHttpsTargets stand-in. Fails closed on any parse failure or ambiguity.
 * Only create (and update) consult it — pause and delete never re-validate `targetUrl`.
 */
function toWebhookSubscriptionDeps(deps: IntegrationsRouteDeps, _optional: Record<string, never> = {}): WebhookSubscriptionDeps {
  return {
    clock: deps.clock,
    repo: deps.webhookSubscriptionRepo,
    idGenerator: deps.idGen,
    isAllowedTarget: ({ url }: { url: string }, _o = {}) =>
      deps.originRegistry.isAllowedEgressTarget({ context: { workspaceId: deps.workspaceId }, url: url }),
  };
}

/** How the specs recognise the webhook feature's two anticipated failures, without importing its classes. */
const isValidationError = ({ err }: { err: unknown }, _optional: Record<string, never> = {}): boolean => err instanceof WebhookSubscriptionValidationError;
const isNotFoundError = ({ err }: { err: unknown }, _optional: Record<string, never> = {}): boolean => err instanceof WebhookSubscriptionNotFoundError;

/** The two repos the read routes use, read at registration like the hand-written routes read them per call. */
function integrationsReadDeps({ deps }: { deps: IntegrationsRouteDeps }, _optional: Record<string, never> = {}) {
  return { ...adminRoutePortDeps({ deps }), webhookSubscriptionRepo: deps.webhookSubscriptionRepo, webhookDeliveryRepo: deps.webhookDeliveryRepo };
}

export const registerAdminIntegrationsListRoute: IntegrationsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: integrationsListRoute, deps: integrationsReadDeps({ deps }) }, adminRouteMountOptions({ operation: "routes/integrations/list", authorization: "direct" }));
};

export const registerAdminIntegrationsCreateRoute: IntegrationsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  const createDeps = {
    ...adminRoutePortDeps({ deps }),
    // ADR-PIPE-015 GAP-06: the real core/origin egress oracle (see `toWebhookSubscriptionDeps`); built per request.
    createSubscription: ({ actorPrincipalId, ...input }: { workspaceId: string; actorPrincipalId: string; label: string; targetUrl: string; topics: string[] }) => createSubscription({
      deps: toWebhookSubscriptionDeps(deps),
      input: {
        ...input,
        // The signed-in operator who made the request (dev auth's session still stamps its fixed
        // `"user-local"` subject, so a dev install records that same value through the session).
        ownerPrincipalId: actorPrincipalId,
        createdByPrincipalId: actorPrincipalId,
      },
    }),
    isValidationError,
  };
  mountAdminJsonRoute({ app, errors, spec: integrationsCreateRoute, deps: createDeps }, adminRouteMountOptions({ operation: "routes/integrations/create", authorization: "guarded" }));
};

export const registerAdminIntegrationsPauseRoute: IntegrationsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  const pauseDeps = {
    ...adminRoutePortDeps({ deps }),
    // The shared egress policy is not exercised here: pause never re-validates targetUrl.
    pauseSubscription: ({ workspaceId, subscriptionId, paused }: { workspaceId: string; subscriptionId: string; paused: boolean }) =>
      pauseSubscription({ deps: toWebhookSubscriptionDeps(deps), input: { workspaceId, id: subscriptionId } }, { paused }),
    isNotFoundError,
    isValidationError,
  };
  mountAdminJsonRoute({ app, errors, spec: integrationsPauseRoute, deps: pauseDeps }, adminRouteMountOptions({ operation: "routes/integrations/pause", authorization: "guarded" }));
};

export const registerAdminIntegrationsDeleteRoute: IntegrationsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  const deleteDeps = {
    ...adminRoutePortDeps({ deps }),
    // The shared egress policy is not exercised here: delete never re-validates targetUrl.
    deleteSubscription: async (_input: { workspaceId: string; subscriptionId: string }): ReturnType<typeof trashWebhookSubscription> => {
      throw new Error("Missing webhook removal actor");
    },
    isNotFoundError,
  };
  mountAdminJsonRoute({ app, errors, spec: integrationsDeleteRoute, deps: deleteDeps }, {
    ...adminRouteMountOptions({ operation: "routes/integrations/delete", authorization: "direct" }),
    requestDeps: ({ res, deps: mounted }) => ({
      ...mounted, deleteSubscription: input => trashWebhookSubscription({
        deps, ...input, actor: { principalId: getAuthedPrincipal(res).id },
      }),
    }),
  });
};

export const registerAdminIntegrationsDeliveriesRoute: IntegrationsRouteRegistrar = ({ app, deps, errors }, _options = {}) => {
  mountAdminJsonRoute({ app, errors, spec: integrationsDeliveriesRoute, deps: integrationsReadDeps({ deps }) }, adminRouteMountOptions({ operation: "routes/integrations/deliveries", authorization: "direct" }));
};

export function createIntegrationsAdminModule(deps: IntegrationsRouteDeps): ServerModuleHandle<RouteRegistration> {
  return {
    name: "integrations-admin",
    registerRoutes: ({ app, errors }, _options = {}) => {
      registerAdminIntegrationsListRoute({ app, deps, errors });
      mountAdminJsonRoute({ app, errors, spec: eventsRoute, deps: adminRoutePortDeps({ deps }) }, adminRouteMountOptions({ operation: "routes/integrations/events", authorization: "direct" }));
      registerAdminIntegrationsCreateRoute({ app, deps, errors });
      registerAdminIntegrationsPauseRoute({ app, deps, errors });
      registerAdminIntegrationsDeleteRoute({ app, deps, errors });
      registerAdminIntegrationsDeliveriesRoute({ app, deps, errors });
    },
  };
}

export const eventsRoute = defineJsonRoute<{ query: string }, ReturnType<typeof eventDirectory>, { workspaceId: string }, unknown>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/integrations/events",
  parse: raw => ok({ value: { query: typeof raw.query.q === "string" ? raw.query.q : "" } }),
  handle: async ({ input, authorize }) => {
    await authorizeIntegrations({ authorize });
    return ok({ value: eventDirectory(input.query) });
  },
});
