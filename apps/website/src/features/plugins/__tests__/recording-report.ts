import type { Logger } from "@jini-ai/core/primitives";

/**
 * A `declareDataModule` reporter that keeps every call. A failed declaration's result names only the
 * plugin and the rollback; the native cause (e.g. "post-DDL verification failed: ...") goes to the
 * reporter alone, so tests read it here instead of from `result.error.message`.
 * @complexity O(1) per report.
 */
export function recordingReport(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
  const errors: Array<{ message: string; cause: unknown }> = [];
  const warnings: string[] = [];
  const report: Pick<Logger, "warn" | "error"> = {
    warn: ({ message }) => { warnings.push(message); },
    error: ({ message }, options) => { errors.push({ message, cause: options?.error }); },
  };
  return { report, errors, warnings, causeText: () => errors.map(entry => String((entry.cause as Error | undefined)?.message ?? entry.cause)).join("\n") };
}
