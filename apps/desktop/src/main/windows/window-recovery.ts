import type { ErrorReporter } from "@jini-ai/core/errors/reporter";

type RecordFailure = ErrorReporter["record"];
type WindowFailure = Parameters<RecordFailure>[0];
type LiveWindow = { isDestroyed(): boolean };

type RecoverWindow<W> = (required: WindowFailure & { window: W; retry: () => void }, optional?: Parameters<RecordFailure>[1]) => { errorId: string } | undefined;

/** A native recovery prompt owns one failed navigation until an explicit reload or a successful load. */
export function createWindowRecovery<W extends LiveWindow>(
  { reporter, askToRetry }: {
    reporter: Pick<ErrorReporter, "record">;
    askToRetry: (required: { window: W; errorId: string }) => Promise<boolean>;
  },
  _optional = {},
): RecoverWindow<W> & { reset(required: { window: W }): void } {
  const recovering = new WeakMap<W, { errorId: string }>();
  const recover: RecoverWindow<W> = ({ window, retry, ...failure }, optional = {}) => {
    if (window.isDestroyed()) return;
    const existing = recovering.get(window);
    if (existing) return existing;
    const result = reporter.record(failure, optional);
    const { errorId } = result;
    recovering.set(window, result);
    // A process-gone event and the rejected load may describe the same lost navigation.
    // Keep the claim after a dismissal too: the pending load may still reject.
    const isCurrent = () => !window.isDestroyed() && recovering.get(window) === result;
    // A successful load can clear this claim while the prompt is still queued.
    void Promise.resolve().then(() => isCurrent() && askToRetry({ window, errorId })).then(
      shouldRetry => {
        if (!shouldRetry || !isCurrent()) return;
        recovering.delete(window);
        retry();
      },
      error => {
        reporter.record({ error, step: "Show desktop window recovery", operation: "desktop.window-recovery" });
      },
    ).catch(error => {
      reporter.record({ error, step: "Reload desktop window", operation: "desktop.window-recovery" });
    });
    return result;
  };
  return Object.assign(recover, { reset: ({ window }: { window: W }): void => { recovering.delete(window); } });
}
