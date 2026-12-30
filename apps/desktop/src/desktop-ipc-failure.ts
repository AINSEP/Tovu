import { UNAVAILABLE_ERROR_ID, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { DesktopIpcFailure, DesktopIpcFailureCode } from "./contracts/desktop-ipc-failure.ts";

export class DesktopIpcRefusal extends Error {}

/** Fixed refusals travel to MCP separately from exceptions raised by process operations. */
export class SitePowerRefusal extends DesktopIpcRefusal {
  readonly guidance: string;
  constructor({ guidance }: { guidance: string }, _optional = {}) {
    super(guidance);
    this.guidance = guidance;
  }
}

/** A trusted host boundary already recorded this failure and supplied its reference. */
export class RecordedDesktopIpcError extends Error {
  readonly errorId: string;
  constructor({ errorId }: { errorId: string }, { message = "An incident was recorded for this desktop operation" }: { message?: string } = {}) {
    super(message);
    this.errorId = errorId;
  }
}

export function recordDesktopIpcFailure(
  { reporter, error, operation, code }: { reporter?: Pick<ErrorReporter, "record">; error: unknown; operation: string; code: DesktopIpcFailureCode },
  { runId }: { runId?: string } = {},
): DesktopIpcFailure {
  const errorId = error instanceof RecordedDesktopIpcError ? error.errorId
    : reporter?.record({ error, operation, step: operation }).errorId ?? UNAVAILABLE_ERROR_ID;
  return { kind: "desktop-failure", code, errorId, ...(runId === undefined ? {} : { runId }) };
}
