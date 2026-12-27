/** Schedule one unref'd main-process task at a time. A slow pass must not stack up work, and
 * cancellation during a pass must prevent the completed pass from rearming on Quit.
 * @complexity O(1) timer and state per registration.
 */
export function startPeriodicWork(
  { ms, run }: { ms: number; run: () => void | Promise<void> },
  _optional = {},
): { cancel(): void } {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout>;

  function arm(): void {
    if (!cancelled) timer = setTimeout(() => { void tick(); }, ms).unref();
  }

  async function tick(): Promise<void> {
    try {
      await run();
    } finally {
      arm();
    }
  }

  arm();
  return {
    cancel() {
      cancelled = true;
      clearTimeout(timer);
    },
  };
}
