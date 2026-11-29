/** The parts of a `spawnSync` result that decide the staged-closure check's verdict. */
export interface ClosureCheckRun {
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: Error & { code?: string };
}

/**
 * The exit code for `verify-package` after its staged-closure child ran. Why it speaks: a child
 * stopped by its time limit or a signal has no status, and `status ?? 1` alone failed the 0.1.34
 * Intel build with no message at all.
 * @complexity O(1).
 */
export function closureCheckExitCode(
  { result, timeoutMs }: { result: ClosureCheckRun; timeoutMs: number },
  { writeError = (line: string) => { process.stderr.write(line); } }: { writeError?: (line: string) => void } = {},
): number {
  if (result.error?.code === "ETIMEDOUT") {
    writeError(`verify-package: the staged-closure check did not finish within ${timeoutMs / 1000} seconds and was stopped. Raise its limit in scripts/verify-package.ts or find what slowed it.\n`);
    return 1;
  }
  if (result.status === null) {
    writeError(`verify-package: the staged-closure check was killed by ${result.signal ?? "an unknown signal"}.\n`);
    return 1;
  }
  return result.status;
}
