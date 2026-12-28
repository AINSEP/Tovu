import type { ErrorReporter } from "@jini-ai/core/errors/reporter";

/**
 * @file The process's incident owner as one forwarding reporter, for the host bindings that are made
 * once at module load (backup source reads, static copy, agent-plugin memory, site import). Jini
 * 0.7.43 shows a fixed sentence for those failures and keeps the cause only in the incident record
 * of a bound reporter, so a binding with no reporter loses the cause everywhere. Every process entry
 * binds its reporter (through `installProcessErrorReporting`, or directly in a one-shot CLI); until then a record is refused and Jini falls back to the plain
 * sentence, which is also what a unit test that binds nothing sees.
 */

/** `describe` is what a process channel needs to answer a failed request with an incident id. */
type IncidentReporter = Pick<ErrorReporter, "record"> & Partial<Pick<ErrorReporter, "describe">>;

let bound: IncidentReporter | undefined;

/** Binds the process's reporter; returns the previous one so a test can restore it. */
export function bindProcessIncidentReporter(required: { reporter: IncidentReporter | undefined }, _optional: Record<string, never> = {}): IncidentReporter | undefined {
  const previous = bound;
  bound = required.reporter;
  return previous;
}

/** Records through the reporter bound at the time of the failure, not the one bound at module load. */
export const processIncidentReporter: Pick<ErrorReporter, "describe" | "record"> = {
  describe(required, options) {
    if (!bound?.describe) throw new Error("No incident reporter is bound for this process.");
    return bound.describe(required, options);
  },
  record(input, options) {
    if (!bound) throw new Error("No incident reporter is bound for this process.");
    return bound.record(input, options);
  },
};
