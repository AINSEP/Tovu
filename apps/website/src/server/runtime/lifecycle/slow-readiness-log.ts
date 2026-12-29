/** A first message waits on the daemon readiness gate, so a slow one says which half was slow: the
 * boot seeders or the child's own start. A warm child answers at once and adds nothing to the log.
 * @complexity O(1); at most one log line. */
export function logSlowReadiness({ askedAt, preparedAt, outcome }: { askedAt: number; preparedAt: number | undefined; outcome: string }): void {
  const doneAt = performance.now();
  if (doneAt - askedAt < 2_000) return;
  // If preparation failed, the daemon start was never reached.
  const preparationEndedAt = preparedAt ?? doneAt;
  console.log(`[daemon-supervisor] agent daemon ${outcome} after ${Math.round(doneAt - askedAt)}ms: preparation ${Math.round(preparationEndedAt - askedAt)}ms, start ${Math.round(doneAt - preparationEndedAt)}ms`);
}

/** Report time spent preparing the daemon separately from time spent waiting for its child. */
export async function ensureWithReadinessTiming({ prepareStart, ensureReady, signal }: {
  prepareStart?: () => Promise<void>;
  ensureReady: () => Promise<unknown>;
  signal?: AbortSignal;
}): Promise<void> {
  const askedAt = performance.now();
  let preparedAt: number | undefined;
  let outcome = "failed";
  try {
    await prepareStart?.();
    preparedAt = performance.now();
    signal?.throwIfAborted();
    await ensureReady();
    outcome = "ready";
  } finally {
    logSlowReadiness({ askedAt, preparedAt, outcome });
  }
}
