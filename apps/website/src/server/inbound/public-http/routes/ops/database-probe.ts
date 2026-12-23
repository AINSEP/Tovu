/**
 * @file Whether the database still answers a read, for `/readyz`.
 *
 * A failed health check takes the only machine out of service, so slowness alone must not fail it:
 * a read that throws is unreadable at once, but one that is merely late is given until a later
 * check finds that same read still unanswered.
 */

export interface DatabaseProbeOptions {
  /** How long one `/readyz` request waits. Under the desktop probe's 1.5 s and the platform's 5 s. */
  readonly waitMs?: number;
  /** A read still unanswered after this long counts as unreadable. */
  readonly stuckMs?: number;
  readonly now?: () => number;
  readonly reportError?: (required: { error: unknown }) => void;
}

/** `false` only when the database cannot be read. */
export type DatabaseProbe = () => Promise<boolean>;

interface PendingRead {
  readonly answered: Promise<boolean>;
  readonly since: number;
}

function answerWithin({ answered, waitMs }: { answered: Promise<boolean>; waitMs: number }): Promise<boolean | "late"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { resolve("late"); }, waitMs);
    void answered.then((readable) => { clearTimeout(timer); resolve(readable); });
  });
}

/**
 * Concurrent checks share one outstanding read, so a hung database is not piled onto.
 * @complexity One read per check at most.
 */
export function createDatabaseProbe({ read }: { read: () => Promise<unknown> }, options: DatabaseProbeOptions = {}): DatabaseProbe {
  const { waitMs = 1000, stuckMs = 10_000, now = Date.now, reportError } = options;
  let pending: PendingRead | null = null;
  const start = (): PendingRead => {
    const answered = Promise.resolve().then(read).then(() => true, (error: unknown) => {
      reportError?.({ error });
      return false;
    }).finally(() => { pending = null; });
    return { answered, since: now() };
  };
  return async () => {
    const current = pending ?? (pending = start());
    const answer = await answerWithin({ answered: current.answered, waitMs });
    return answer === "late" ? now() - current.since < stuckMs : answer;
  };
}
