import { createRetentionRunner } from "@jini-ai/platform/retention";

/** The same serialized, draining scheduler as site retention, with a separate clock for short jobs. */
export function scheduleMaintenance(id: string, intervalMs: number, run: () => Promise<void>, reportError: (error: Error) => void) {
  const runner = createRetentionRunner({
    scheduler: globalThis, clock: Date, reportError,
    policies: [{ id, kind: "old-copy", measure: async () => ({ bytes: null }), sweep: async () => {
      await run();
      return { removed: 0, freedBytes: null };
    } }],
  }, { intervalMs, scheduledDryRun: false });
  runner.start();
  return () => runner.stop();
}
