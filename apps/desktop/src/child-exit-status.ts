/** @file How a child process ended, in words. A child killed by a signal has no exit code, so naming the code alone reads "null". */

/** The signal when there was one, else the exit code.
 * @complexity O(1). */
export function childExitStatus(
  { code, signal }: { code: number | null; signal: NodeJS.Signals | string | null | undefined },
  _options: Record<string, never> = {},
): string {
  return signal ? `stopped by signal ${signal}` : `exit code ${code}`;
}

/** A killed or silent child leaves no words of its own, so say how it ended.
 * @complexity O(n) in the detail length. */
export function withExitStatus(
  { detail, code, signal }: { detail: string; code: number | null; signal: NodeJS.Signals | string | null | undefined },
  _options: Record<string, never> = {},
): string {
  if (!signal && detail) return detail;
  const status = childExitStatus({ code, signal });
  return detail ? `${detail} (${status})` : `it printed nothing before it ${signal ? "was" : "ended with"} ${status}`;
}
