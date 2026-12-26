import { respondToApiError } from "#src/server/error-mapping/respond";
import { markRouteErrorAnswer, type RouteErrorPorts } from "@jini-ai/core/contracts/server";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { MailFeedbackRoute } from "@jini-ai/platform/mail";
import { mailFeedbackRoute } from "@jini-ai/user-management/public-http/routes/mail/feedback";
import { mountPublicRawRoute } from "#src/server/inbound/admin-http/admin-raw-route-ports";
import { reportServerFailure } from "#src/server/inbound/shared/failure-recording";

/**
 * @file Mounts `POST /hooks/mail/:providerId` (provider bounce/complaint webhooks; unauthenticated,
 * the provider's signature is the credential). Must be registered BEFORE the app-level public JSON
 * parser: once body-parser has read a request a later raw parser is a no-op, and the signature is
 * over the exact bytes. Any content type is read raw, capped at the route's own body limit.
 */

/** Responds to the raw parser's own refusals (oversized, aborted) the way the ingest would. */
function rawBody(route: MailFeedbackRoute) {
  const parse = express.raw({ type: () => true, limit: route.maxBodyBytes });
  return (req: Request, res: Response, next: NextFunction): void => {
    parse(req, res, (error?: unknown) => {
      if (error === undefined) {
        next();
        return;
      }
      const tooLarge = (error as { type?: unknown }).type === "entity.too.large";
      respondToApiError({ res, code: tooLarge ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST", message: tooLarge ? "body too large" : "unreadable body" },
        { status: tooLarge ? 413 : 400 });
    });
  };
}

/** The redacted 500 of an ingest failure. */
function writeMailFeedbackFailure({ res, error, reporter }: { res: Response; error: unknown; reporter: RouteErrorPorts["reporter"] }): void {
  // Never echo internals to an unauthenticated caller; the provider retries a 5xx.
  const { errorId, receipt } = reportServerFailure({ error, operation: "mail-feedback:record" }, { reporter });
  const message = "The mail provider's delivery report could not be recorded. The provider retries it.";
  // Why: Jini records any 500 that carries no receipt, so an unmarked answer logs the same fault twice.
  markRouteErrorAnswer({ answer: res, failure: { kind: "incident", status: 500, receipt, error: { code: "INTERNAL_ERROR", message, requestId: errorId } } });
  respondToApiError({ res, code: "INTERNAL_ERROR", message }, { status: 500, details: { errorId } });
}

/** @example registerMailFeedbackRoute({ app, errors, route: createMailFeedbackRoute(deps) }) */
export function registerMailFeedbackRoute({ app, route, errors }: { app: Express; route: MailFeedbackRoute; errors: RouteErrorPorts }, _optional: Record<string, never> = {}): void {
  mountPublicRawRoute({ app, errors, spec: mailFeedbackRoute, deps: { ingest: route, requestHeaders: {} }, failure: ({ res, error }) => writeMailFeedbackFailure({ res, error, reporter: errors.reporter }) }, {
    bodyParsers: [rawBody(route)],
    requestDeps: ({ req, deps }) => ({ ...deps, requestHeaders: req.headers }),
  });
}
