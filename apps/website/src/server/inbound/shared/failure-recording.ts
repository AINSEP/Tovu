/** Reporter binding and request diagnostics shared by visitor, API, and admin adapters. */
import { describeErrorForLog } from "@jini-ai/core/model-facing-tool-errors";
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

function hasRecordMethod(input: { reporter: unknown }, _optional = {}): input is { reporter: Reporter } {
  const { reporter } = input;
  return reporter !== null && typeof reporter === "object" && "record" in reporter && typeof reporter.record === "function";
}

export function failureReporterOf({ res }: { res: FailureResponse }, _optional = {}): Reporter {
  const candidate = { reporter: res.locals?.failureReporter ?? res.app?.locals?.failureReporter };
  if (hasRecordMethod(candidate)) return candidate.reporter;
  return { record: ({ operation }) => {
    console.error("[admin-failure] reporter unavailable", { operation });
    throw new Error("failure reporter unavailable");
  } };
}

/** An earlier report only owns the tracker copy when it admitted this exact error. */
function trackerHasFailure(
  { error, res, trackerAlreadyReported }: { error: unknown; res?: FailureResponse; trackerAlreadyReported: boolean },
  _optional = {},
): boolean {
  return trackerAlreadyReported || wasAdmittedInRequest({ scope: res?.locals?.adminFailureReportScope, error });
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
): ReturnType<ErrorReporter["record"]> {
  try {
    return reporter.record({ error, step: operation, operation }, {
      ...(errorId === undefined ? {} : { errorId }),
      ...(trackerHasFailure({ error, res, trackerAlreadyReported }) ? { tracker: "skip" as const } : {}),
      ...(attributes ? { attributes } : {}),
      ...(exactSecrets ? { exactSecrets } : {}),
    });
  } catch (reportError) {
    // A reporter breach answers with the fixed unavailable ID: no fallback mint (an ID nothing recorded
    // would send the owner looking for a missing incident) and no raw console line in its place.
    console.warn("Could not record the request incident", describeErrorForLog({ err: reportError }));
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
