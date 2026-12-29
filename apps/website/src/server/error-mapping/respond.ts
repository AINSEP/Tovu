/** Tovu route policy; Jini owns the taxonomy, status defaults and wire serialization. */
import type { Response } from 'express';
import { createApiError, type ApiErrorCode, type JsonValue } from '@jini-ai/protocol';
import { sendApiError } from '@jini-ai/http-kit';
import { statusForError } from '@jini-ai/core/contracts/server';

/** Reply with reviewed caller-safe copy and the request tracker's existing correlation id.
 * A code Jini does not know defaults to 500, so a route that owns such a code passes `status`.
 * @complexity O(1); sends one JSON response, never serializes a raw exception.
 */
export function respondToApiError(
  { res, code, message }: { res: Response; code: ApiErrorCode; message: string },
  { details, status }: { details?: JsonValue; status?: number } = {},
): void {
  const requestId: unknown = res.locals?.requestId;
  const error = createApiError({ code, message }, { ...(typeof requestId === 'string' ? { requestId } : {}), ...(details === undefined ? {} : { details }) });
  sendApiError({ res, status: status ?? statusForError({ error }), error });
}
