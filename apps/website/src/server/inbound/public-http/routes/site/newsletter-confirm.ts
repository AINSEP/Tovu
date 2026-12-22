import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { reportServerFailure } from "#src/server/inbound/shared/failure-recording";
import { captureVisitorEvent } from "@jini-ai/analytics/site/visitor-analytics";
import type { Express } from "express";

import { consumeConfirmationToken } from "@jini-ai/user-management/newsletter/confirmation";
import { newsletterConfirmRoute } from "@jini-ai/user-management/public-http/routes/newsletter/confirm";
import { mountPublicRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import { stampNewsletterFailure } from "./newsletter-failure-stamp.js";
import { buildConfirmationDeps } from "#src/features/newsletter/deps-builders";
import type { NewsletterPublicRouteDeps } from "./newsletter-deps.js";

/**
 * `GET /newsletter/confirm?token=...` — the Jini spec (`@jini-ai/user-management/public-http/routes/newsletter/confirm`)
 * owns the steps and the three pages; Tovu binds its confirmation service, visitor analytics and incident
 * tracker. Public, cookie-less, no-login by design: this registrar must NEVER read or set a session cookie.
 * Everything is read per request, as the hand-written route did: tests swap repository methods after registration.
 */
export function registerPublicNewsletterConfirmRoute({ app, deps, errors }: { app: Express; deps: NewsletterPublicRouteDeps; errors: RouteErrorPorts }, _optional: Record<string, never> = {}): void {
  const record = ({ error }: { error: unknown }) => reportServerFailure({ error, operation: "public:newsletter-confirm" }, { reporter: errors.reporter });
  mountPublicRawRoute({
    errors,
    app, handlerName: "forwardRejection",
    spec: stampNewsletterFailure({ spec: newsletterConfirmRoute, record }),
    deps: {
      ready: () => deps.newsletterReady,
      consume: ({ rawToken }) => consumeConfirmationToken({ deps: buildConfirmationDeps({ deps }), input: { workspaceId: deps.workspaceId, rawToken } }),
      onSubscribed: (_required: { listId: string; eventId: string }): void => { throw new Error("bound per request by requestDeps"); },
      reportFailure: record,
    },
    failure: { operation: "public:newsletter-confirm", visitorError: "The site couldn’t complete subscription confirmation." },
  }, {
    requestDeps: ({ req, deps: base }) => ({ ...base,
      onSubscribed: ({ listId, eventId }) => {
        void captureVisitorEvent({ deps, request: req, name: "newsletter_subscribed", properties: { listId, method: "double_opt_in", eventId } });
      },
    }),
  });
}
