import { endOnce, startOperation, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { ObservabilityPort, OperationTracker } from '@jini-ai/core/contracts/observability';
import { acquireOwnerLock } from '@jini-ai/db/pglite';
import { createSettlementWorker, type CommerceWorkerRequired, type CommerceWorkerOptional } from '@jini-ai/commerce/payments/kernel';

/** Bind host timer and filesystem ownership to the reusable settlement state machine. */
export function createCommerceWorker(required: CommerceWorkerRequired & { directory: string }, optional: Partial<CommerceWorkerOptional> & { acquire?: () => () => void; reporter?: Pick<ErrorReporter, 'record'> } = {},
): ReturnType<typeof createSettlementWorker> {
  const acquire = optional.acquire ?? (() => acquireOwnerLock({ dataDir: required.directory, lockFileName: 'commerce-worker.lock' }));
  return createSettlementWorker({ ...required,
    warn: (notice, detail) => {
      if (!optional.reporter || !detail || !Object.hasOwn(detail, 'error')) {
        required.warn(notice, detail);
        return;
      }
      recordSettlementFailure({ error: detail.error, reporter: optional.reporter });
    },
    withOwnership: optional.withOwnership ?? (async run => {
      const release = acquire();
      try { await run(); return { acquired: true }; } finally { release(); }
    }),
    schedule: optional.schedule ?? ((run, delayMs) => {
      const timer = setTimeout(run, delayMs); timer.unref?.(); return () => clearTimeout(timer);
    }),
  });
}

type SettlementStage = 'schema' | 'binding' | 'inbox' | 'projection' | 'reconcile';

class SettlementPassFailure extends Error {
  readonly stage: SettlementStage;
  readonly tracker: OperationTracker;

  constructor(required: { cause: unknown; stage: SettlementStage; tracker: OperationTracker }) {
    super('The settlement pass could not finish. Durable payment work remains queued.', { cause: required.cause });
    this.stage = required.stage;
    this.tracker = required.tracker;
  }
}

function recordSettlementFailure(
  { error, reporter }: { error: unknown; reporter: Pick<ErrorReporter, 'record'> },
  _optional = {},
): void {
  if (error instanceof SettlementPassFailure) {
    reporter.record({ error, operation: 'commerce.settlement', step: 'Settle recorded payments', tracker: error.tracker },
      { attributes: { settlementStage: error.stage } });
    return;
  }
  reporter.record({ error, operation: 'commerce.settlement', step: 'Check settlement ownership and pending work' },
    { attributes: { settlementStage: 'ownership' } });
}

/** The worker decides when a delayed state becomes an incident. The pass only ends its span. */
export async function traceSettlementPass(
  { run }: { run: (required: { setStage: (stage: SettlementStage) => void }) => Promise<void> },
  { observability }: { observability?: Pick<ObservabilityPort, 'trackOperation'> } = {},
): Promise<void> {
  const tracker = startOperation({ name: 'commerce.settlement', observability });
  let stage: SettlementStage = 'schema';
  try {
    await tracker.run(() => run({ setStage: next => { stage = next; } }));
  } catch (cause) {
    endOnce({ tracker, verdict: { outcome: 'failed', failed: true, attributes: { settlementStage: stage } } });
    // One failure object per pass keeps reporter deduplication scoped to this occurrence.
    throw new SettlementPassFailure({ stage, cause, tracker });
  }
  endOnce({ tracker, verdict: { outcome: 'completed', failed: false } });
}
