/** Reporter binding and request diagnostics shared by visitor, API, and admin adapters. */
import type { Request, Response } from "express";
import { UNAVAILABLE_ERROR_ID, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { OperationAttributes } from "@jini-ai/core/contracts/observability";
import { wasAdmittedInRequest } from "#src/server/inbound/shared/request-admissions";

type Reporter = Pick<ErrorReporter, "record">;

export interface FailureResponse {
  status(code: number): { json(body: unknown): unknown };
  locals?: Response["locals"];
  app?: Pick<Response["app"], "locals">;
  req?: Pick<Response["req"], "method" | "route">;
}

/** The composed reporter is the sole incident sink for the failure site. */
export interface BoundFailurePorts {
  /** The site's one incident path. When bound it alone writes the host record and the tracker report. */
  reporter: Reporter;
  /** True only when this request's tracker already admitted THIS error object (`request-admissions.ts`). */
  trackerAlreadyReported?: boolean;
}

export function failureReporterOf({ res }: { res: FailureResponse }, _optional = {}): Reporter {
  const reporter: unknown = res.locals?.failureReporter ?? res.app?.locals?.failureReporter;
  if (reporter !== null && typeof reporter === "object" && "record" in reporter && typeof reporter.record === "function") return reporter as Reporter;
  return { record: ({ operation }) => {
    console.error("[admin-failure] reporter unavailable", { operation });
    throw new Error("failure reporter unavailable");
  } };
}

/** Record through the composed incident sink and return the reference for the caller's reply.
 * Response locals provide exact-error admission history. The writer or stream closer owns the
 * terminal marker, since recording can also happen during work that recovers and continues.
 */
export function reportServerFailure(
  { error, operation }: { error: unknown; operation: string },
  { reporter, errorId, trackerAlreadyReported = false, res, attributes, exactSecrets }: BoundFailurePorts & {
    errorId?: string; res?: FailureResponse; attributes?: OperationAttributes; exactSecrets?: readonly string[];
  },
): { errorId: string } {
  try {
    // Skip the tracker copy only when this request's tracker already admitted this very error (a tracked
    // operation reported it before passing it on). Any other earlier report in the request is a
    // different incident and must not silence this one's report.
    return reporter.record({ error, step: operation, operation }, {
      ...(errorId === undefined ? {} : { errorId }),
      ...((trackerAlreadyReported || wasAdmittedInRequest({ scope: res?.locals?.adminFailureReportScope, error })) ? { tracker: "skip" as const } : {}),
      ...(attributes ? { attributes } : {}),
      ...(exactSecrets ? { exactSecrets } : {}),
    });
  } catch {
    // A reporter breach answers with the fixed unavailable ID: no fallback mint (an ID nothing recorded
    // would send the owner looking for a missing incident) and no raw console line in its place.
    return { errorId: UNAVAILABLE_ERROR_ID };
  }
}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "CONNECT", "TRACE"]);

export function routeTemplate({ req, res }: { req: Request; res: Response }, _optional = {}): string {
  const path: unknown = req.route?.path;
  const prefix = res.locals.httpMountTemplate as string | undefined;
  if (typeof path === "string") return `${prefix ?? ""}${path}`;
  return prefix ?? "unmatched";
}

export function methodFor({ req }: { req: Request }, _optional = {}): string {
  return METHODS.has(req.method) ? req.method : "OTHER";
}

/** Attach the registered route template and request coordinates to the incident. */
export function recordHttpFailure(
  { req, res, error, operation }: { req: Request; res: Response; error: unknown; operation: string },
  { reporter = failureReporterOf({ res }), status = 500 }: { reporter?: Reporter; status?: number } = {},
): { errorId: string } {
  return reportServerFailure({ error, operation }, {
    reporter, res, attributes: { route: routeTemplate({ req, res }), method: methodFor({ req }), status, ...(typeof res.locals.requestId === "string" ? { requestId: res.locals.requestId } : {}) },
  });
}
