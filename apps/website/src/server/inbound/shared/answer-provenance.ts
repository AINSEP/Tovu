/**
 * @file Provenance for an answer a Jini raw spec builds from a failure the host already recorded.
 * http-kit 0.7.43 reads an unmarked 5xx `Response` as a failure nobody reported: it records a second,
 * synthetic incident and replaces the body with its generic JSON. A spec that renders its own failure
 * (the newsletter pages' HTML, the share routes' `SHARE_FAILED` body) only sees the host's `{ errorId }`
 * or `{ status, body }`, so it cannot mark the `Response` it returns. The host stamps the mark instead:
 * the failure dep hands the spec's answer its provenance, and the wrapped `handle` copies it on.
 */
import type { Response as ExpressResponse } from "express";
import { markRouteErrorAnswer, type ServerApiError } from "@jini-ai/core/contracts/server";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { FailureResponse } from "./failure-recording.js";

/** A stand-in for the response the spec has not built yet. The failure lifecycle marks it exactly as it
 * would mark the real one; {@link stampAnswer} then copies that mark onto the answer built from it. */
export interface AnswerProvenance extends FailureResponse, ServerApiError {
  locals: ExpressResponse["locals"];
}

/** An unmarked stand-in: pass it as `res` to the failure lifecycle, or mark it with {@link incidentProvenance}.
 * @complexity O(1). */
export function answerProvenance(_optional: Record<string, never> = {}): AnswerProvenance {
  return { code: "INTERNAL_ERROR", message: "", status: () => ({ json: () => undefined }), locals: {} };
}

/** The provenance of an incident the host recorded for a failure page of its own. A record that
 * yielded no receipt (the reporter itself broke) stays unmarked, so http-kit still records the fault.
 * @complexity O(1). */
export function incidentProvenance(
  { incident }: { incident: ReturnType<ErrorReporter["record"]> },
  _optional: Record<string, never> = {},
): AnswerProvenance {
  const provenance = answerProvenance();
  markRouteErrorAnswer({ answer: provenance, failure: {
    kind: "incident", status: 500, receipt: incident.receipt,
    error: { code: provenance.code, message: provenance.message, requestId: incident.errorId },
  } });
  return provenance;
}

/** Copy the mark a failure lifecycle left on `from` onto the answer built from it; an unmarked `from` leaves it as is.
 * @complexity O(1). */
export function stampAnswer<A extends object>({ answer, from }: { answer: A; from: AnswerProvenance }, _optional: Record<string, never> = {}): A {
  return markRouteErrorAnswer({ answer, failure: from });
}

/** A spec's `handle` that stamps its answer with the provenance of the failure its failure dep recorded.
 * `bind` returns the request's args with that dep wrapped to call `adopt`; an answer no failure dep
 * produced goes through `unrecorded` (default: untouched).
 * @complexity O(1) beyond the wrapped `handle`. */
export function stampRecordedFailure<Args, Optional>(
  { handle, bind }: {
    handle: (args: Args, optional: Optional) => Promise<Response>;
    bind: (args: Args, adopt: (from: AnswerProvenance) => void) => Args;
  },
  { unrecorded = (response: Response) => response }: { unrecorded?: (response: Response) => Response } = {},
): (args: Args, optional: Optional) => Promise<Response> {
  return async (args, optional) => {
    const adopted: AnswerProvenance[] = [];
    const response = await handle(bind(args, (from) => { adopted.push(from); }), optional);
    const last = adopted.at(-1);
    return last ? stampAnswer({ answer: response, from: last }) : unrecorded(response);
  };
}
