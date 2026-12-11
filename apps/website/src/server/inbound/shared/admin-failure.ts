/**
 * @file The shared admin failure lifecycle (redact, log, report, correlated reply). Lives under
 * `inbound/shared/` rather than `admin-http/` because the agent daemon's tool-access route uses it
 * and the daemon's runtime graph may not reach `admin-http/` (ADR-070, agent-daemon-import-graph).
 */
import { TOVU_ERROR_REDACTION_OPTIONS } from "@tovu/contracts/secret-redaction";
import { ADMIN_FAILURE_VOCABULARY } from "@tovu/contracts/admin-failure-copy";
import { markRouteErrorAnswer } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { describeRequestFailure, formatUserFacingError, type UserFacingError, type UserFacingErrorOptions } from "@jini-ai/core";
import { DatabaseDiskSpaceError } from "@jini-ai/db/sqlite";
import { markTerminalResponse } from "./request-admissions.js";
import { reportServerFailure, type BoundFailurePorts, type FailureResponse } from "./failure-recording.js";

export { failureReporterOf, reportServerFailure, type BoundFailurePorts } from "./failure-recording.js";


export interface FailureOptions {
  status?: 503 | 507;
  operation?: string;
  code?: string;
  message?: string;
  field?: "error" | "message";
  details?: Record<string, unknown>;
  method?: string;
  route?: string;
  /** The HTTP boundary disables details before an authenticated principal is established. */
  discloseDetails?: boolean;
  /** Only the export pilot may supply its authorized, redacted cause. */
  failure?: { action: string; step: string; cause?: unknown; metadata?: UserFacingErrorOptions };
}

const UNEXPECTED_CAUSE = "The error ID identifies the server report.";

/** The shared admin failure lifecycle: redact before either sink, then correlate a safe reply.
 * Ports stay request-scoped; no global tracker is retained. Expected refusals belong to callers,
 * except the typed disk-space refusal, which every admin route returns as-is (no incident).
 * @complexity Core redaction over the diagnostic/explanation plus fixed log/report/envelope work.
 */
export function adminFailureResponse(
  { error, reporter, trackerAlreadyReported, res }: { error: unknown; res?: FailureResponse } & BoundFailurePorts,
  options: FailureOptions = {},
): { status: number; body: { error: string; code: string; errorId?: string; details?: { failure: UserFacingError } } } {
  // C115: a full disk is the owner's to fix, not a server incident. Classify it before anything is
  // logged or reported; the backup owner's closed, human-safe message is the whole reply, with no
  // error ID because no incident carries one.
  // It stays ahead of the reporter too: asking the reporter first would write a host record and spend
  // an ERR ID for a refusal the owner fixes by freeing space.
  // The backup owner supplies this closed, human-safe refusal. Preserve it for every admin route.
  if (options.status === undefined && error instanceof DatabaseDiskSpaceError) {
    const body = { code: error.code, error: error.message };
    if (res) markAdminAnswer({ res, status: error.status, body });
    return { status: error.status, body };
  }
  const { operation = "admin-route" } = options;
  // Classify, then record, then build the reply from the recorded ID. An approved disclosure cause may
  // already carry the ERR ID of an incident another path wrote (a tool failure); the formatter's own
  // rule finds it, and the record is offered that ID instead of minting a second one.
  // The shared formatter preserves a cause's existing ERR ID. Use it for both sinks and reply.
  const causeErrorId = formatApprovedFailure({ options }, {}).failure.errorId;
  const incident = reportServerFailure({ error, operation }, { reporter, errorId: causeErrorId, trackerAlreadyReported, res });
  const status = options.status ?? 500;
  const body = unexpectedAdminBody({ errorId: incident.errorId, options });
  if (res) markAdminAnswer({ res, status, body, incident });
  return { status, body };
}

// Jini checks the receipt on the Express response. Request tracking checks response locals.
function markAdminAnswer({ res, status, body, incident }: {
  res: FailureResponse; status: number; body: { code: string; error: string }; incident?: ReturnType<ErrorReporter["record"]>;
}): void {
  markRouteErrorAnswer({ answer: res, failure: {
    kind: incident ? "incident" : "refusal", status, receipt: incident?.receipt,
    error: { code: body.code, message: body.error, requestId: incident?.errorId },
  } });
  markTerminalResponse({ res }, { errorId: incident?.errorId });
}

/** Only the export pilot opts into its authorized, redacted cause. Other routes retain the
 * private-diagnostic policy and disclose an approved explanation plus its report ID.
 * @complexity Core redaction over one bounded explanation; no I/O beyond the boundary's timestamp.
 */
function unexpectedAdminBody({ errorId, options }: { errorId: string; options: FailureOptions }) {
  const { code = "INTERNAL_ERROR", discloseDetails = true } = options;
  const first = formatApprovedFailure({ options }, { errorId });
  // The recorded ID wins. The shared formatter prefers an ERR ID found in the cause, but when the
  // reporter already held a different ID for this error (it recorded it earlier), the owner must see the
  // ID the host record and tracker carry, in the reply AND in Copy details. So the competing ID is
  // suppressed for this formatting pass instead of being allowed to replace the recorded one.
  const { failure: formatted, includeAction } = first.failure.errorId === undefined || first.failure.errorId === errorId
    ? first
    : formatApprovedFailure({ options }, { errorId, cause: first.failure.cause.replace(ERR_ID_IN_TEXT, "[earlier error ID]") });
  const failure = pinRecordedId({ failure: formatted, errorId });
  const correlatedId = failure.errorId ?? errorId;
  const explanation = includeAction ? `${failure.message} ${failure.action}` : failure.message;
  return { code, errorId: correlatedId, error: `${explanation} (error ${correlatedId})`, ...(discloseDetails ? { details: { failure } } : {}) };
}

/** PII redaction reads an all-decimal ERR ID (the reporter's unavailable ID) as a card number and blanks
 * it in the metadata field. A boundary-shaped ERR ID is a public reference, so restore the recorded one
 * in both the field and the Copy details line; anything not of that exact shape stays as redacted.
 * @complexity O(copy text length).
 */
function pinRecordedId({ failure, errorId }: { failure: UserFacingError; errorId: string }): UserFacingError {
  if (failure.errorId === errorId || failure.errorId === undefined || !ERR_ID_SHAPE.test(errorId)) return failure;
  return { ...failure, errorId, copyText: failure.copyText.replace(`Error ID: ${failure.errorId}`, `Error ID: ${errorId}`) };
}

const ERR_ID_SHAPE = /^ERR-[A-Fa-f0-9]{4}(?:-[A-Fa-f0-9]{4}){3}$/;

/** The formatter's own ERR ID shape, used only to blank a competing ID in an already-formatted approved cause. */
const ERR_ID_IN_TEXT = /\bERR-[A-Fa-f0-9]{4}(?:-[A-Fa-f0-9]{4}){3}\b/g;

/** Format the approved copy for this route. Without `errorId` the result's ID is only one the approved
 * cause already carries (the formatter's rule), which is how a caller finds an eligible existing ID.
 * @complexity Core redaction over one bounded explanation.
 */
function formatApprovedFailure(
  { options }: { options: FailureOptions },
  { errorId, cause }: { errorId?: string; cause?: string },
): { failure: UserFacingError; includeAction: boolean } {
  const { message, context, includeAction } = approvedFailureCopy({ options });
  const failure = formatUserFacingError({ message, action: context.action, step: context.step, cause: cause ?? context.cause ?? UNEXPECTED_CAUSE },
    { ...context.metadata, ...TOVU_ERROR_REDACTION_OPTIONS, ...(errorId === undefined ? {} : { errorId }), time: context.metadata?.time ?? new Date().toISOString() });
  return { failure, includeAction };
}

/** Anonymous boundaries use only approved vocabulary, even if an override contains private facts.
 * @complexity O(route tokens) through the pure descriptor; no I/O or retained state.
 */
function approvedFailureCopy({ options }: { options: FailureOptions }): { message: string; context: NonNullable<FailureOptions["failure"]>; includeAction: boolean } {
  const copy = describeRequestFailure({ method: options.method, route: options.route, operation: options.operation, vocabulary: ADMIN_FAILURE_VOCABULARY });
  if (options.discloseDetails === false) return {
    message: copy.message,
    context: { ...copy, action: copy.action.replace(/copy details and report this problem\./i, 'Report this error ID.') },
    includeAction: true,
  };
  return { message: options.message ?? copy.message, context: options.failure ?? copy, includeAction: !!options.failure || options.message === undefined };
}

/** Only the registered template is safe: req.path, query and a mounted baseUrl may contain IDs.
 * @complexity O(1); reads request-owned metadata only.
 */
function httpFailureOptions({ res, options }: { res: FailureResponse; options: FailureOptions }): FailureOptions {
  const discloseDetails = !res.req || !!res.locals?.principal;
  const route = typeof res.req?.route?.path === "string" ? res.req.route.path : undefined;
  return { ...options, method: res.req?.method, route, discloseDetails };
}

/** Send the shared failure envelope using the reporter injected by the HTTP composition root.
 * The reporter skips its tracker copy only for a failure this request already admitted.
 * @complexity The shared redaction cost plus O(1) envelope construction.
 */
export function sendAdminFailure(
  {
    res, error, reporter,
  }: { res: FailureResponse; error: unknown; reporter: Pick<ErrorReporter, "record"> },
  options: FailureOptions = {},
): void {
  const resolved = httpFailureOptions({ res, options });
  const reply = adminFailureReply({ res, error, reporter }, resolved);
  res.status(reply.status).json(reply.body);
}

/** Maps the shared failure envelope to the HTTP route's body keys and disclosure policy. */
export function adminFailureReply(
  required: { error: unknown; res?: FailureResponse } & BoundFailurePorts,
  options: FailureOptions,
): { status: number; body: unknown } {
  const { status, body } = adminFailureResponse(required, options);
  const { error: message, ...identity } = body;
  return { status, body: { ...(options.discloseDetails ? options.details : {}), ...identity, [options.field ?? "error"]: message } };
}
