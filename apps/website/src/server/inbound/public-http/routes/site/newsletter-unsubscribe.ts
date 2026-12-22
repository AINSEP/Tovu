import type { RouteErrorPorts } from "@jini-ai/core/contracts/server";
import { reportServerFailure } from "#src/server/inbound/shared/failure-recording";
import type { Express } from "express";

import { processUnsubscribe } from "@jini-ai/user-management/newsletter/unsubscribe";
import { newsletterUnsubscribeGetRoute, newsletterUnsubscribePostRoute } from "@jini-ai/user-management/public-http/routes/newsletter/unsubscribe";
import { mountPublicRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import { stampNewsletterFailure } from "./newsletter-failure-stamp.js";
import { buildUnsubscribeDeps } from "#src/features/newsletter/deps-builders";
import type { NewsletterPublicRouteDeps } from "./newsletter-deps.js";

/**
 * `GET|POST /newsletter/unsubscribe?token=...` — the Jini specs (`@jini-ai/user-management/public-http/routes/newsletter/unsubscribe`)
 * own the steps and the pages (one handler for both methods, RFC 8058 one-click `POST` included); Tovu binds
 * the unsubscribe service and incident tracker. Public, cookie-less, no-login by design: never reads or sets a
 * session cookie. Everything is read per request, as the hand-written route did.
 */
export function registerPublicNewsletterUnsubscribeRoute({ app, deps, errors }: { app: Express; deps: NewsletterPublicRouteDeps; errors: RouteErrorPorts }, _optional: Record<string, never> = {}): void {
  const record = ({ error }: { error: unknown }) => reportServerFailure({ error, operation: "public:newsletter-unsubscribe" }, { reporter: errors.reporter });
  const routeDeps = {
    ready: () => deps.newsletterReady,
    unsubscribe: ({ rawToken }: { rawToken: string }) => processUnsubscribe({ deps: buildUnsubscribeDeps({ deps }), input: { rawToken } }),
    reportFailure: record,
  };
  const failure = { operation: "public:newsletter-unsubscribe", visitorError: "The site couldn’t complete unsubscription." };
  for (const spec of [newsletterUnsubscribeGetRoute, newsletterUnsubscribePostRoute]) {
    mountPublicRawRoute({ errors, app, handlerName: "forwardRejection", spec: stampNewsletterFailure({ spec, record }), deps: routeDeps, failure });
  }
}
