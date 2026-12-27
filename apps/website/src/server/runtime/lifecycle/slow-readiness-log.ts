/** A first message waits on the daemon readiness gate, so a slow one says which half was slow: the
 * boot seeders or the child's own start. A warm child answers at once and adds nothing to the log.
 * @complexity O(1); at most one log line. */
export function logSlowReadiness({ askedAt, preparedAt, outcome }: { askedAt: number; preparedAt: number; outcome: string }): void {
  const doneAt = performance.now();
  if (doneAt - askedAt < 2_000) return;
  console.log(`[daemon-supervisor] agent daemon ${outcome} after ${Math.round(doneAt - askedAt)}ms: preparation ${Math.round(preparedAt - askedAt)}ms, start ${Math.round(doneAt - preparedAt)}ms`);
}
